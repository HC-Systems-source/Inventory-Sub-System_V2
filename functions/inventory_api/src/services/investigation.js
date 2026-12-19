'use strict';
// System investigation of a finding: instead of telling the resolver to
// "investigate", the subsystem reads Zoho and its own requests, lists what it
// found in plain words, and recommends one action (with the corrective request
// pre-filled where there is one). It only reads — nothing is written here.
const { q, idList } = require('../lib/db');
const time = require('../lib/time');
const { OPEN_FINDING } = require('../guardrails/common');
const { notFound } = require('../lib/errors');

const WAITING = ['PENDING_APPROVAL', 'APPROVED', 'PUSH_FAILED'];
const num = (v) => { const n = Number(v); return isNaN(n) ? 0 : n; };
const units = (n) => `${n} ${Math.abs(n) === 1 ? 'unit' : 'units'}`;
const signed = (n) => (n > 0 ? `+${n}` : String(n));
// SKUs typed into Zoho sometimes carry a stray tab or double space.
const clean = (v) => String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();

function parseEvidence(raw) {
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
}

// The reason for a correction the system recommends: the one named in Settings,
// or the only active reason of that module. Otherwise the person chooses.
async function correctiveReason(ctx, module) {
  const s = await ctx.settings();
  const active = (await ctx.db.queryAll('reason_codes', `module = ${q(module)}`)).filter((r) => r.active === true || String(r.active) === 'true');
  const wanted = String(s[`corrective_reason_${module.toLowerCase()}`] || '').trim();
  if (wanted && active.some((r) => r.code === wanted)) return wanted;
  return active.length === 1 ? active[0].code : '';
}

// The corrective request a finding opens with. investigateItem builds its own
// from live stock; these two are for findings that hang off a Zoho document,
// where the quantity comes from what the document says.
const findingRef = (f) => `FINDING-${String(f.ROWID).slice(-6)}`;

async function activeWarehouses(ctx) {
  return (await ctx.db.queryAll('warehouses')).filter((w) => w.active === true || String(w.active) === 'true');
}

async function correctiveIaPrefill(ctx, f, qty) {
  const item = f.item_id ? await ctx.zoho.getItem(f.item_id) : {};
  let bin = null;
  if (f.item_id && f.warehouse_id) {
    try { bin = (await ctx.zoho.listBins(f.warehouse_id, f.item_id)).filter((b) => b.qty !== 0).sort((a, b) => b.qty - a.qty)[0] || null; } catch (e) { bin = null; }
  }
  return {
    mod: 'ia',
    header: { warehouse_id: String(f.warehouse_id || ''), reason_code: await correctiveReason(ctx, 'IA'), reference_no: findingRef(f) },
    lines: [{ item_id: String(f.item_id || ''), sku: clean(item.sku || f.sku), item_name: item.name, qty, bin_qty: Math.abs(qty), ...(bin ? { bin_id: bin.id } : {}) }],
  };
}

async function correctiveToPrefill(ctx, f, qty, sourceWh, destWh) {
  const item = f.item_id ? await ctx.zoho.getItem(f.item_id) : {};
  return {
    mod: 'to',
    header: { source_wh: String(sourceWh || ''), dest_wh: String(destWh || ''), reason_code: await correctiveReason(ctx, 'TO'), reference_no: findingRef(f) },
    lines: [{ item_id: String(f.item_id || ''), sku: clean(item.sku || f.sku), item_name: item.name, qty }],
  };
}

// Requests of this subsystem that touch the item: [{ type, request, qty, line }].
// The requests are read in one query per module, not one per request: reading
// them one at a time spends a Data Store call for every adjustment an item has
// ever had, which is metered on the plan.
async function requestsForItem(ctx, itemId) {
  const out = [];
  for (const [type, table, linesTable] of [['IA', 'ia_requests', 'ia_lines'], ['TO', 'to_requests', 'to_lines']]) {
    const lines = await ctx.db.queryAll(linesTable, `item_id = ${q(itemId)}`);
    const ids = [...new Set(lines.map((l) => String(l.request_id)).filter(Boolean))];
    if (!ids.length) continue;
    const byId = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      for (const r of await ctx.db.queryAll(table, `ROWID IN ${idList(ids.slice(i, i + 100))}`)) byId.set(String(r.ROWID), r);
    }
    for (const l of lines) {
      const request = byId.get(String(l.request_id));
      if (request) out.push({ type, request, qty: num(l.qty), line: l });
    }
  }
  return out;
}

// ---- Findings about an item in a warehouse (IA / TO inboxes) ----
async function investigateItem(ctx, f, facts) {
  const item = await ctx.zoho.getItem(f.item_id);
  const zf = ctx.zoho.f;
  const whs = (await ctx.db.queryAll('warehouses')).filter((w) => String(w.active) === 'true' || w.active === true);
  const whName = (id) => (whs.find((w) => String(w.zoho_warehouse_id) === String(id)) || {}).name || id;
  const stockAt = (id) => {
    const row = (item[zf.itemStockArray] || []).find((w) => String(w[zf.id]) === String(id));
    return row ? num(row[zf.stockOnHand]) : 0;
  };
  const sku = clean(item.sku || f.sku);
  const line = (qty, extra) => ({ item_id: String(f.item_id), sku, item_name: item.name, qty, ...(extra || {}) });
  const here = String(f.warehouse_id || '');
  const stock = here ? stockAt(here) : num(item.stock_on_hand);

  facts.push({ label: `Stock on Hand in Zoho${here ? `, ${whName(here)}` : ''}`, value: units(stock), tone: stock < 0 ? 'bad' : '' });
  const others = whs.filter((w) => String(w.zoho_warehouse_id) !== here).map((w) => ({ id: String(w.zoho_warehouse_id), name: w.name, stock: stockAt(w.zoho_warehouse_id) }));
  if (here && others.length) {
    const items = others.map((o) => `${o.name}: ${o.stock}`);
    facts.push({ label: 'Other warehouses', value: items.join(', '), list: items });
  }

  let bins = [];
  if (here) {
    try { bins = (await ctx.zoho.listBins(here, f.item_id)).filter((b) => b.qty !== 0); } catch (e) { bins = []; }
    if (bins.length) {
      const items = bins.map((b) => `${b.name}: ${b.qty}`);
      facts.push({ label: 'Bins holding it', value: items.join(', '), list: items });
    }
  }

  const touching = await requestsForItem(ctx, f.item_id);
  const inTransitIn = touching.filter((t) => t.type === 'TO' && t.request.status === 'PUSHED' && String(t.request.dest_wh) === here);
  const inTransitOut = touching.filter((t) => t.type === 'TO' && t.request.status === 'PUSHED' && String(t.request.source_wh) === here);
  const waitingIa = touching.filter((t) => t.type === 'IA' && WAITING.includes(t.request.status) && String(t.request.warehouse_id) === here);
  const waitingTo = touching.filter((t) => t.type === 'TO' && WAITING.includes(t.request.status) && [String(t.request.source_wh), String(t.request.dest_wh)].includes(here));
  const recentIa = touching.filter((t) => t.type === 'IA' && ['PUSHED', 'VERIFIED'].includes(t.request.status) && String(t.request.warehouse_id) === here
    && (time.ageDays(t.request.pushed_at || t.request.submitted_at) || 99) <= 7);
  const itemsOf = (rows) => rows.map((t) => `${t.request.request_no} (${t.type === 'IA' ? signed(t.qty) : t.qty})`);
  const list = (rows) => itemsOf(rows).join(', ');
  facts.push({ label: 'On the way in (in transit)', value: inTransitIn.length ? list(inTransitIn) : 'None', list: itemsOf(inTransitIn) });
  if (inTransitOut.length) facts.push({ label: 'On the way out (in transit)', value: list(inTransitOut), list: itemsOf(inTransitOut) });
  const waitingAll = [...waitingIa, ...waitingTo];
  const waitingItems = waitingAll.map((t) => `${t.request.request_no} ${t.request.status.replace(/_/g, ' ').toLowerCase()} (${t.type === 'IA' ? signed(t.qty) : t.qty})`);
  facts.push({ label: 'Requests still waiting', value: waitingAll.length ? waitingItems.join(', ') : 'None', list: waitingItems });
  facts.push({ label: 'Adjustments in the last 7 days', value: recentIa.length ? list(recentIa) : 'None', list: itemsOf(recentIa) });

  // What the corrective form opens with, so the resolver only has to check and submit.
  const ref = `FINDING-${String(f.ROWID).slice(-6)}`;
  const mainBin = bins.length ? bins.slice().sort((a, b) => b.qty - a.qty)[0] : null; // where most of the item sits
  const iaPrefill = async (qty) => ({
    mod: 'ia',
    header: { warehouse_id: here, reason_code: await correctiveReason(ctx, 'IA'), reference_no: ref },
    lines: [line(qty, qty === '' ? {} : { bin_qty: Math.abs(qty), ...(mainBin ? { bin_id: mainBin.id } : {}) })],
  });
  const open = (t) => ({ kind: 'OPEN_REQUEST', label: `Open ${t.request.request_no}`, link: `#/${t.type.toLowerCase()}/${t.request.ROWID}` });
  const ev = parseEvidence(f.evidence);
  const counted = [ev.counted, ev.physical_count, ev.expected].map((v) => (v === undefined || v === null || v === '' ? NaN : Number(v))).find((v) => !isNaN(v));

  // 1. A physical count is known: explain the gap, or correct it.
  if (counted !== undefined) {
    const gap = counted - stock;
    facts.unshift({ label: 'Counted on the floor', value: units(counted) }, { label: 'Difference (count − Zoho)', value: signed(gap), tone: gap ? 'warn' : 'ok' });
    if (gap === 0) return { conclusion: 'Zoho now matches the count. Nothing needs correcting.', action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Zoho Stock on Hand (${stock}) matches the count (${counted}).` } };
    const inQty = inTransitIn.reduce((a, t) => a + t.qty, 0);
    if (gap > 0 && inTransitIn.length && inQty === gap) {
      const t = inTransitIn[0];
      return { conclusion: `The ${units(gap)} counted but missing in Zoho ${gap === 1 ? 'is' : 'are'} already in transit to this warehouse on ${list(inTransitIn)}. The stock arrived but receipt was never confirmed.`, action: { ...open(t), kind: 'CONFIRM_RECEIPT', label: `Confirm receipt of ${t.request.request_no}` } };
    }
    const match = waitingIa.find((t) => t.qty === gap);
    if (match) return { conclusion: `${match.request.request_no} already asks for exactly this correction (${signed(gap)}) and is ${match.request.status.replace(/_/g, ' ').toLowerCase()}. A second correction would double it.`, action: { ...open(match), label: `Open ${match.request.request_no} to finish it` } };
    return {
      conclusion: `Nothing in transit or waiting explains the difference. Zoho should be corrected by ${signed(gap)} in ${whName(here)}${mainBin ? `, ${gap < 0 ? 'taken from' : 'added to'} ${mainBin.name}, where most of this item is kept` : ''}.${recentIa.length ? ` Note the recent adjustments (${list(recentIa)}): check they were not the cause before submitting.` : ''}`,
      action: { kind: 'CORRECTIVE_IA', label: `Start corrective adjustment (${signed(gap)})`, prefill: await iaPrefill(gap) },
    };
  }

  // 2. Negative stock: bring it back to zero from where the stock really is.
  if (stock < 0) {
    const need = -stock;
    const donor = others.filter((o) => o.stock >= need).sort((a, b) => b.stock - a.stock)[0];
    if (donor) {
      return {
        conclusion: `${whName(here)} is ${units(need)} below zero while ${donor.name} holds ${donor.stock}. The stock was most likely issued from the wrong warehouse: move ${units(need)} from ${donor.name}.`,
        action: { kind: 'CORRECTIVE_TO', label: `Start corrective transfer (${need} from ${donor.name})`, prefill: { mod: 'to', header: { source_wh: donor.id, dest_wh: here, reason_code: await correctiveReason(ctx, 'TO'), reference_no: ref }, lines: [line(need)] } },
      };
    }
    return {
      conclusion: `${whName(here)} is ${units(need)} below zero and no other warehouse holds enough to cover it. After a count confirms it, add ${units(need)} back.`,
      action: { kind: 'CORRECTIVE_IA', label: `Start corrective adjustment (+${need})`, prefill: await iaPrefill(need) },
    };
  }

  // 2b. A sales order raised against a warehouse that does not hold the stock.
  // Section 10.5 routes this to a corrective transfer: the stock exists, it is
  // in the wrong place, so moving it is the fix — never a write-off.
  if (f.finding_type === 'WRONG_WAREHOUSE_SO') {
    const needed = num(ev.still_to_ship);
    const short = Math.max(needed - stock, 0);
    if (!short) {
      return {
        conclusion: `${whName(here)} now holds ${units(stock)}, enough for the ${units(needed)} still to ship on ${f.reference_no || 'the sales order'}. Nothing needs moving.`,
        action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `${whName(here)} has enough stock for ${f.reference_no || 'the sales order'}.` },
      };
    }
    const donor = others.filter((o) => o.stock >= short).sort((a, b) => b.stock - a.stock)[0];
    if (donor) {
      return {
        conclusion: `${f.reference_no || 'The sales order'} ships ${units(needed)} from ${whName(here)}, which holds ${units(stock)}, while ${donor.name} holds ${donor.stock}. Move ${units(short)} from ${donor.name}, or change the warehouse on the sales order in Zoho before it is picked.`,
        action: { kind: 'CORRECTIVE_TO', label: `Start corrective transfer (${short} from ${donor.name})`, prefill: { mod: 'to', header: { source_wh: donor.id, dest_wh: here, reason_code: await correctiveReason(ctx, 'TO'), reference_no: ref }, lines: [line(short)] } },
      };
    }
    return {
      conclusion: `${f.reference_no || 'The sales order'} ships ${units(needed)} from ${whName(here)}, which holds ${units(stock)}, and no other warehouse holds enough either. This is a stock shortage, not a warehouse mix-up: tell sales before the order is picked.`,
      action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `No warehouse holds enough for ${f.reference_no || 'the sales order'}.` },
    };
  }

  // 2c. A sales order assigned to a warehouse other than Zoho's own Primary
  // Warehouse (Settings -> Warehouses). Not auto-corrected — it may be a
  // deliberate pick from where the stock actually sits — so both warehouses'
  // stock is shown for the Resolver to judge.
  if (f.finding_type === 'SO_NOT_PRIMARY_WAREHOUSE') {
    const primary = whs.find((w) => w.is_primary === true || String(w.is_primary) === 'true');
    if (!primary) return { conclusion: 'No warehouse is marked Primary in Zoho Inventory Settings, so this cannot be checked automatically. Confirm the correct warehouse by hand.', action: null };
    if (String(primary.zoho_warehouse_id) === here) {
      return { conclusion: `${f.reference_no || 'This sales order'} is already on the Primary Warehouse (${primary.name}). Nothing is left to do.`, action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `${whName(here)} is the Primary Warehouse.` } };
    }
    const atPrimary = stockAt(primary.zoho_warehouse_id);
    return {
      conclusion: `${f.reference_no || 'This sales order'} is set to ${whName(here)} (holds ${units(stock)}), not the Primary Warehouse ${primary.name} (holds ${units(atPrimary)}). Confirm with sales whether it should route through ${primary.name} instead, or leave it here if this warehouse was chosen on purpose.`,
      action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Checked ${f.reference_no || 'the sales order'}'s warehouse against the Primary Warehouse (${primary.name}): ` },
    };
  }

  // 3. Something is still moving: finish that first.
  if (inTransitIn.length) return { conclusion: `Stock for this item is in transit to ${whName(here)} and not yet received. Confirm the receipt before deciding on any correction.`, action: { ...open(inTransitIn[0]), kind: 'CONFIRM_RECEIPT', label: `Confirm receipt of ${inTransitIn[0].request.request_no}` } };
  const waiting = [...waitingIa, ...waitingTo];
  if (waiting.length) return { conclusion: `${waiting[0].request.request_no} for this item is still ${waiting[0].request.status.replace(/_/g, ' ').toLowerCase()}. Finish it before starting another correction.`, action: open(waiting[0]) };

  // 4. No number to work from.
  return {
    conclusion: 'The system found nothing in transit, waiting or recently adjusted that explains this finding, and the finding carries no counted quantity to compare with Zoho. Count the item, then start a corrective adjustment for the difference.',
    action: { kind: 'CORRECTIVE_IA', label: 'Start corrective adjustment', prefill: await iaPrefill('') },
  };
}

// ---- Purchase Order findings ----
async function investigatePo(ctx, f, facts) {
  const po = await ctx.zoho.getPurchaseOrder(f.reference_id);
  const receives = po.purchasereceives || [];
  const bills = po.bills || [];
  const age = Math.floor(time.ageDays(po.date) || 0);
  facts.push({ label: 'Purchase order', value: `${po.purchaseorder_number} · ${po.vendor_name || ''} · dated ${po.date} (${age} days ago)` });
  facts.push({ label: 'Status in Zoho', value: String(po.status || '').replace(/_/g, ' ') });
  const poLines = po.line_items || [];
  const lineItems = poLines.map((l) => `${clean(l.sku || l.name)}: ${num(l.quantity_received)} of ${num(l.quantity)}`);
  const poTable = {
    columns: ['Item', 'SKU', 'Unit', 'Ordered', 'Received', 'Billed'],
    rows: poLines.map((l) => [
      clean(l.name) || '—', clean(l.sku) || '—', clean(l.unit) || '—',
      num(l.quantity), num(l.quantity_received), num(l.quantity_billed),
    ]),
  };
  facts.push({ label: 'Ordered / received', value: lineItems.join(', '), list: lineItems, table: poTable });
  const receiveItems = receives.map((r) => `${r.receive_number} on ${r.date}`);
  facts.push({ label: 'Receives', value: receives.length ? receiveItems.join(', ') : 'None', list: receiveItems });
  const billItems = bills.map((b) => `${b.bill_number} (${b.status})`);
  facts.push({ label: 'Bills', value: bills.length ? billItems.join(', ') : 'None', tone: bills.length ? '' : 'warn', list: billItems });

  if (f.finding_type === 'PO_RECEIVED_NO_BILL') {
    const draft = bills.find((b) => String(b.status).toLowerCase() === 'draft');
    if (draft) return { conclusion: `Draft bill ${draft.bill_number} exists in Zoho but is not finalized. Accounting should review and approve it in Zoho. Balance Audit stops reporting this purchase order now that it has a bill, so the finding closes on its next run.`, action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Draft bill ${draft.bill_number} is waiting to be finalized in Zoho.` } };
    if (bills.length) return { conclusion: `${po.purchaseorder_number} is now billed (${bills.map((b) => b.bill_number).join(', ')}). Nothing is left to do.`, action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Billed in Zoho: ${bills.map((b) => b.bill_number).join(', ')}.` } };
    const received = (po.line_items || []).reduce((a, l) => a + num(l.quantity_received), 0);
    return { conclusion: `${units(received)} received and not billed. Create the draft bill for what was received; accounting finalizes it in Zoho.`, action: { kind: 'DRAFT_BILL', label: 'Create Draft Bill' } };
  }
  const ev = parseEvidence(f.evidence);

  if (f.finding_type === 'PO_BILL_DRAFT_STUCK') {
    const stillDraft = bills.filter((b) => String(b.status).toLowerCase() === 'draft');
    if (!stillDraft.length) return { conclusion: `${po.purchaseorder_number}'s bill(s) are no longer stuck as drafts in Zoho. Nothing is left to do.`, action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Bill(s) finalized in Zoho: ${bills.map((b) => b.bill_number).join(', ')}.` } };
    return {
      conclusion: `${stillDraft.map((b) => b.bill_number).join(', ')} on ${po.purchaseorder_number} ${stillDraft.length > 1 ? 'are' : 'is'} still a draft in Zoho and ${stillDraft.length > 1 ? 'have' : 'has'} not been finalized. Ask accounting to review and approve it in Zoho.`,
      action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Asked accounting to finalize ${stillDraft.map((b) => b.bill_number).join(', ')} in Zoho: ` },
    };
  }

  if (f.finding_type === 'DUPLICATE_EARLY_RECEIPT') {
    // One order may carry the same item on several lines (split deliveries or
    // two destinations), so the quantities are added up: looking at the first
    // line alone can show nothing wrong while another line is over-received.
    const dupLines = (po.line_items || []).filter((l) => String(l.item_id) === String(f.item_id));
    const ordered = dupLines.reduce((a, l) => a + num(l.quantity), 0);
    const received = dupLines.reduce((a, l) => a + num(l.quantity_received), 0);
    const over = received - ordered;
    if (num(ev.over_by) > 0) {
      if (over <= 0) {
        return {
          conclusion: `${po.purchaseorder_number} is no longer over-received in Zoho (${received} of ${ordered}${dupLines.length > 1 ? `, over ${dupLines.length} lines` : ''}). The receipt was corrected; nothing is left to do.`,
          action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Zoho now shows ${received} received of ${ordered} ordered on ${po.purchaseorder_number}.` },
        };
      }
      return {
        conclusion: `${units(over)} more than ordered ${over === 1 ? 'is' : 'are'} booked in on ${po.purchaseorder_number} (${received} received of ${ordered}${dupLines.length > 1 ? `, over ${dupLines.length} lines` : ''}), most often the same delivery received twice. Count the item: if the extra is not on the floor, take it back out with a corrective adjustment. If it really arrived, the purchase order needs a line for it in Zoho instead.`,
        action: { kind: 'CORRECTIVE_IA', label: `Start corrective adjustment (-${over})`, prefill: await correctiveIaPrefill(ctx, f, -over) },
      };
    }
    return {
      conclusion: `A receipt on ${po.purchaseorder_number} is dated before the order itself (received ${ev.received_on}, ordered ${ev.ordered_on}). Either the receipt date is wrong in Zoho, or stock was booked in against the wrong order. Check with the warehouse, then correct the date in Zoho or write off what is not there.`,
      action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Checked the receipt dated ${ev.received_on} on ${po.purchaseorder_number}: ` },
    };
  }

  if (f.finding_type === 'RECEIVING_WAREHOUSE_MISMATCH') {
    const whs = await activeWarehouses(ctx);
    const byName = (name) => (whs.find((w) => clean(w.name) === clean(name)) || {}).zoho_warehouse_id;
    const from = String(ev.received_into_id || f.warehouse_id || byName(ev.received_into) || '');
    const to = String(ev.ordered_for_id || byName(ev.ordered_for) || '');
    const qty = num(ev.quantity);
    const name = (id) => (whs.find((w) => String(w.zoho_warehouse_id) === String(id)) || {}).name || id;
    if (from && to && from !== to && qty > 0) {
      return {
        conclusion: `${po.purchaseorder_number} asked for ${units(qty)} to go to ${name(to)}, but the receipt booked it into ${name(from)}. The stock is real and in the wrong place: move it with a transfer, not an adjustment.`,
        action: { kind: 'CORRECTIVE_TO', label: `Start corrective transfer (${qty} to ${name(to)})`, prefill: await correctiveToPrefill(ctx, f, qty, from, to) },
      };
    }
    return {
      conclusion: `${po.purchaseorder_number} was received into a different warehouse than it was ordered for, but the system cannot tell which two warehouses to move between (${ev.ordered_for || '?'} → ${ev.received_into || '?'}). Check the receipt in Zoho and start the transfer by hand.`,
      action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Checked the receiving warehouse on ${po.purchaseorder_number}: ` },
    };
  }

  if (f.finding_type === 'PO_NOT_ISSUED') {
    if (ev.approved_at) facts.push({ label: 'Approved', value: `${ev.approved_at}${ev.approved_by ? ` by ${ev.approved_by}` : ''}${ev.hours_since_approval ? ` (${ev.hours_since_approval} hours ago)` : ''}` });
    const status = String(po.status || '').toLowerCase();
    if (status !== 'approved') return { conclusion: `${po.purchaseorder_number} is now ${status.replace(/_/g, ' ')} in Zoho. Nothing is left to do.`, action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Status in Zoho is now ${status.replace(/_/g, ' ')}.` } };
    return {
      conclusion: `${po.purchaseorder_number} was approved but still hasn't been issued to ${po.vendor_name || 'the supplier'}. Issue it in Zoho (email it or mark it Issued) so the order actually reaches the vendor.`,
      action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Issued ${po.purchaseorder_number} to ${po.vendor_name || 'the supplier'} in Zoho: ` },
    };
  }

  // PO_NOT_RECEIVED / PREORDER_OVERDUE
  if (receives.length) return { conclusion: `${po.purchaseorder_number} has now been received (${receives.map((r) => r.receive_number).join(', ')}). Nothing is left to do.`, action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Received in Zoho: ${receives.map((r) => r.receive_number).join(', ')}.` } };
  if (['cancelled', 'void'].includes(String(po.status).toLowerCase())) return { conclusion: `${po.purchaseorder_number} was cancelled in Zoho. Nothing is left to do.`, action: { kind: 'RESOLVE', label: 'Resolve the finding', note: 'Purchase order cancelled in Zoho.' } };
  return { conclusion: `Nothing has been received on ${po.purchaseorder_number} after ${age} days. No correction can be made in the system until the goods arrive: ask ${po.vendor_name || 'the vendor'} for a delivery date and record the answer here.`, action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Asked ${po.vendor_name || 'the vendor'} for a delivery date for ${po.purchaseorder_number}: ` } };
}

// ---- Sales Return findings ----
async function investigateSr(ctx, f, facts) {
  const sr = await ctx.zoho.getSalesReturn(f.reference_id);
  const cns = sr.creditnotes || [];
  const soNumber = sr.salesorder_number || '';
  facts.push({ label: 'Sales return', value: `${sr.salesreturn_number} · ${sr.customer_name || ''} · dated ${sr.date}` });
  facts.push({ label: 'Sales order', value: soNumber || '—' });
  const receivedItems = (sr.salesreturnreceives || []).map((r) => `${r.receive_number} on ${r.date}`);
  facts.push({ label: 'Received', value: receivedItems.length ? receivedItems.join(', ') : 'Not received yet', list: receivedItems });
  const returnedItems = (sr.line_items || []).map((l) => {
    const name = clean(l.name);
    const sku = clean(l.sku);
    return `${name ? (sku ? `${name} (${sku})` : name) : (sku || '—')}: ${num(l.quantity)}`;
  });
  facts.push({ label: 'Returned', value: returnedItems.join(', '), list: returnedItems });
  const cnItems = cns.map((c) => `${c.creditnote_number} (${c.status})`);
  facts.push({ label: 'Credit notes', value: cns.length ? cnItems.join(', ') : 'None', tone: cns.length ? '' : 'warn', list: cnItems });

  const draft = cns.find((c) => String(c.status).toLowerCase() === 'draft');
  if (draft) return { conclusion: `Draft credit note ${draft.creditnote_number} exists in Zoho but is not finalized. Accounting should review and approve it in Zoho. Balance Audit stops reporting this return now that it has a credit note, so the finding closes on its next run.`, action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Draft credit note ${draft.creditnote_number} is waiting to be finalized in Zoho.` } };
  if (cns.length && f.finding_type === 'SR_NO_CREDIT_NOTE') return { conclusion: `${sr.salesreturn_number} now has a credit note (${cns.map((c) => c.creditnote_number).join(', ')}). Nothing is left to do.`, action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Credited in Zoho: ${cns.map((c) => c.creditnote_number).join(', ')}.` } };
  if (f.finding_type === 'CN_QTY_MISMATCH') return { conclusion: 'The credit note quantity differs from the returned quantity. This has to be corrected on the credit note in Zoho by accounting; the system cannot edit a finalized credit note.', action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: 'Asked accounting to correct the credit note quantity in Zoho.' } };

  // Zoho only allows a credit note when the sales order of the return has an invoice.
  let invoiced = true;
  try {
    await ctx.zoho.creditNoteFromSalesReturn(sr.salesreturn_id);
  } catch (e) {
    if (/invoice/i.test(e.message)) invoiced = false; else throw e;
  }
  facts.push({ label: `Invoice on ${soNumber || 'the sales order'}`, value: invoiced ? 'Yes' : 'None', tone: invoiced ? '' : 'bad' });
  if (!invoiced) return { conclusion: `Zoho cannot create a credit note yet: sales order ${soNumber} has no invoice. Ask accounting to create the invoice in Zoho first, then come back and create the draft credit note.`, action: { kind: 'FOLLOW_UP', label: 'Record a follow-up', note: `Asked accounting to invoice ${soNumber} so the credit note for ${sr.salesreturn_number} can be created.` } };
  return { conclusion: 'The return was received and has an invoice but no credit note. Create the draft credit note for the returned quantity; accounting finalizes it in Zoho.', action: { kind: 'DRAFT_CREDIT_NOTE', label: 'Create Draft Credit Note' } };
}

// ---- Inventory Adjustment request findings (guardrails & risk/anomaly checks) ----
async function investigateIaRequest(ctx, f, facts) {
  const iaReq = await ctx.db.get('ia_requests', f.reference_id);
  if (!iaReq) {
    return {
      conclusion: 'The linked Inventory Adjustment no longer exists. You can resolve this finding.',
      action: { kind: 'RESOLVE', label: 'Resolve the finding', note: 'Linked Inventory Adjustment was removed.' },
    };
  }
  const whs = await activeWarehouses(ctx);
  const whName = (id) => (whs.find((w) => String(w.zoho_warehouse_id) === String(id)) || {}).name || id;
  const lines = await ctx.db.queryAll('ia_lines', `request_id = ${q(iaReq.ROWID)}`);
  facts.push({ label: 'Inventory Adjustment', value: `${iaReq.request_no || `IA #${iaReq.ROWID}`} · ${iaReq.status}` });
  facts.push({ label: 'Warehouse', value: whName(iaReq.warehouse_id) || '—' });
  facts.push({ label: 'Submitted by', value: iaReq.submitter_name || '—' });
  if (iaReq.reference_no) facts.push({ label: 'Reference', value: iaReq.reference_no });
  if (lines.length) {
    facts.push({
      label: 'Adjustment lines',
      table: {
        columns: ['SKU', 'Item', 'Qty'],
        rows: lines.map((l) => [l.sku || l.item_id, l.item_name || '—', `${Number(l.qty) > 0 ? '+' : ''}${l.qty}`]),
      },
    });
  }
  if (['VERIFIED', 'PUSHED', 'CANCELLED', 'REJECTED'].includes(iaReq.status)) {
    return {
      conclusion: `${iaReq.request_no} is already ${iaReq.status}. Open the Inventory Adjustment to confirm or resolve this finding.`,
      action: { kind: 'OPEN', label: 'Open Inventory Adjustment', link: `#/ia/${iaReq.ROWID}` },
    };
  }
  if (f.finding_type === 'IA_GUARDRAIL_BLOCKED') {
    return {
      conclusion: `${iaReq.request_no} was blocked by one or more Inventory Adjustment guardrails (such as disguised transfer, committed sales order, in-transit transfer, or item/bin setup). Fix the underlying issue or edit the adjustment and resubmit — this finding closes automatically once all blocks are cleared.`,
      action: { kind: 'OPEN', label: 'Open Inventory Adjustment', link: `#/ia/${iaReq.ROWID}` },
    };
  }
  if (f.finding_type === 'IA_GUARDRAIL_REVIEW') {
    return {
      conclusion: `${iaReq.request_no} passed all blocking guardrails but triggered an automated manual-review check (value/quantity limit, variance %, sudden zero/wipeout, repeat adjustment, missing unit cost, or stock drift during count). An Approver (not the submitter) verifying and resolving this finding will immediately approve and push the adjustment to Zoho.`,
      action: { kind: 'OPEN', label: 'Open Inventory Adjustment', link: `#/ia/${iaReq.ROWID}` },
    };
  }
  return {
    conclusion: `Review ${iaReq.request_no} and resolve this finding once verified.`,
    action: { kind: 'OPEN', label: 'Open Inventory Adjustment', link: `#/ia/${iaReq.ROWID}` },
  };
}

// ---- Transfer Order request findings (guardrails & Jev photo checks) ----
async function investigateToRequest(ctx, f, facts) {
  const toReq = await ctx.db.get('to_requests', f.reference_id);
  if (!toReq) {
    return {
      conclusion: 'The linked Transfer Order no longer exists. You can resolve this finding.',
      action: { kind: 'RESOLVE', label: 'Resolve the finding', note: 'Linked Transfer Order was removed.' },
    };
  }
  const whs = await activeWarehouses(ctx);
  const whName = (id) => (whs.find((w) => String(w.zoho_warehouse_id) === String(id)) || {}).name || id;
  const toPhoto = require('./to_photo_service');
  const photoData = await toPhoto.list(ctx, toReq.ROWID).catch(() => null);
  const stageLabel = (st) => {
    if (!st) return 'Unknown';
    if (st.matched) return 'Verified (Jev MATCH)';
    if (st.resolved_override) return 'Verified via resolved finding';
    if (!st.photos.length) return 'No photo uploaded yet';
    if (!st.is_current) return 'Needs fresh Jev check';
    if (st.latest_check && st.latest_check.status === 'MISMATCH') return 'Jev MISMATCH (open in findings)';
    if (st.latest_check && st.latest_check.status === 'ERROR') return `Jev error: ${st.latest_check.error_message || 'error'}`;
    return 'Not checked yet';
  };
  facts.push({ label: 'Transfer Order', value: `${toReq.request_no || `TO #${toReq.ROWID}`} · ${toReq.status}` });
  facts.push({ label: 'Route', value: `${whName(toReq.source_wh)} → ${whName(toReq.dest_wh)}` });
  facts.push({ label: 'Submitted by', value: toReq.submitter_name || '—' });
  if (photoData) {
    facts.push({ label: 'Dispatch Jev check', value: stageLabel(photoData.dispatch), tone: photoData.dispatch.cleared ? '' : 'warn' });
    facts.push({ label: 'Receiving Jev check', value: stageLabel(photoData.receiving), tone: photoData.receiving.cleared ? '' : '' });
  }
  if (['TRANSFERRED', 'CANCELLED', 'REJECTED'].includes(toReq.status)) {
    return {
      conclusion: `${toReq.request_no} is already ${toReq.status}. Open the Transfer Order to confirm or resolve this finding.`,
      action: { kind: 'OPEN', label: 'Open Transfer Order', link: `#/to/${toReq.ROWID}` },
    };
  }
  if (f.finding_type === 'TO_GUARDRAIL_BLOCKED') {
    return {
      conclusion: `${toReq.request_no} was blocked by one or more Transfer Order guardrails. Fix the issue on the Transfer Order and resubmit it — this finding closes automatically once all guardrails pass.`,
      action: { kind: 'OPEN', label: 'Open Transfer Order', link: `#/to/${toReq.ROWID}` },
    };
  }
  if (f.finding_type === 'TO_GUARDRAIL_REVIEW') {
    const waitingJev = photoData && !photoData.dispatch.cleared;
    return {
      conclusion: waitingJev
        ? `${toReq.request_no} was flagged by a guardrail and also still needs Jev dispatch photo verification. An Approver (not the submitter) can verify & resolve this finding; once Jev dispatch check is also cleared, the Transfer Order will be approved and sent to Zoho.`
        : `${toReq.request_no} was flagged by a guardrail while its Jev dispatch check is cleared. An Approver (not the submitter) resolving this finding will immediately approve and push the Transfer Order to Zoho.`,
      action: { kind: 'OPEN', label: 'Open Transfer Order', link: `#/to/${toReq.ROWID}` },
    };
  }
  if (f.finding_type === 'TO_PHOTO_DISPATCH_MISMATCH') {
    return {
      conclusion: `Jev reported a dispatch photo mismatch on ${toReq.request_no}. Re-upload clear dispatch photos to re-check with Jev, or an Approver (not the submitter) can verify physically and resolve this finding to approve and push the Transfer Order (once all guardrails are also cleared).`,
      action: { kind: 'OPEN', label: 'Open Transfer Order', link: `#/to/${toReq.ROWID}` },
    };
  }
  if (f.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH') {
    return {
      conclusion: `Jev reported a receiving photo mismatch on ${toReq.request_no}. Re-upload clear receiving photos to re-check with Jev, or an Approver can verify physically and resolve this finding to mark the Transfer Order as Transferred in Zoho.`,
      action: { kind: 'OPEN', label: 'Open Transfer Order', link: `#/to/${toReq.ROWID}` },
    };
  }
  return {
    conclusion: `Review ${toReq.request_no} and resolve this finding once verified.`,
    action: { kind: 'OPEN', label: 'Open Transfer Order', link: `#/to/${toReq.ROWID}` },
  };
}

async function investigate(ctx, findingId) {
  const f = await ctx.db.get('findings', findingId);
  if (!f) throw notFound('Finding not found.');
  const facts = [];
  const out = { checked_at: time.now(), facts, conclusion: '', action: null };
  if (!OPEN_FINDING.includes(f.status)) return { ...out, conclusion: `This finding is ${f.status.replace(/_/g, ' ').toLowerCase()}. Nothing is left to do.` };
  try {
    let r;
    if (f.reference_type === 'IA_REQUEST' && f.reference_id) r = await investigateIaRequest(ctx, f, facts);
    else if (f.reference_type === 'TO_REQUEST' && f.reference_id) r = await investigateToRequest(ctx, f, facts);
    else if (f.reference_type === 'PO' && f.reference_id) r = await investigatePo(ctx, f, facts);
    else if (f.reference_type === 'SR' && f.reference_id) r = await investigateSr(ctx, f, facts);
    else if (f.item_id) r = await investigateItem(ctx, f, facts);
    else r = { conclusion: 'This finding names no item and no purchase order or sales return the system can look up. Review the details below.', action: null };
    return { ...out, ...r };
  } catch (e) {
    return { ...out, conclusion: `The system could not finish the investigation: ${e.message}`, failed: true };
  }
}

module.exports = { investigate };
