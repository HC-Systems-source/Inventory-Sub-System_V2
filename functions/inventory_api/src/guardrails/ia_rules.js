'use strict';
// Inventory Adjustment rules (architecture Section 7.3). Rule text itself lives
// in "Guardrails & Audit Rules V3"; this file implements the execution table.
const { pass, block, needsApproval, flag } = require('./engine');
const { warehouseMap, reasonRow, skuLockRule, relatedRequests, bool } = require('./common');
const { numSetting, boolSetting, listSetting, outcomeSetting } = require('../lib/settings');
const time = require('../lib/time');

const LIVE_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'VERIFIED', 'VERIFY_FAILED', 'PUSH_FAILED'];
const PENDING_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'PUSH_FAILED'];

const itemIds = (rctx) => rctx.lines.map((l) => String(l.item_id));
const sign = (n) => (Number(n) > 0 ? 1 : Number(n) < 0 ? -1 : 0);
const label = (l) => l.sku || l.item_name || l.item_id;

// ---- Creator-parity helpers (IA-8 … IA-12) --------------------------------
// The Zoho Creator "Inventory Adjustment" form runs these checks in its own
// Deluge script before it writes anything. They read live Zoho data, so each
// answer is kept for the length of one check run (the same rules run again
// just before the push, with fresh data).
const outcomeFn = { BLOCK: block, NEEDS_APPROVAL: needsApproval, FLAG: flag };

async function once(rctx, key, fn) {
  if (rctx.cache[key] === undefined) rctx.cache[key] = await fn();
  return rctx.cache[key];
}
const commitments = (rctx, itemId) => once(rctx, `commit_${itemId}`, () => rctx.ctx.zoho.itemCommitments(itemId, rctx.request.warehouse_id));
const incomingPO = (rctx, itemId) => once(rctx, `po_${itemId}`, () => rctx.ctx.zoho.incomingPurchaseOrders(itemId));
const itemInfo = (rctx, itemId) => once(rctx, `item_${itemId}`, () => rctx.ctx.zoho.getItem(itemId).catch(() => null));

// Groups IA lines by SKU/item_id so multi-bin movements for the same item inside
// one warehouse (e.g. -5 in Bin A, +5 in Bin B -> net 0) are recognized accurately.
function summarizeByItem(lines) {
  const byItem = new Map();
  for (const l of lines) {
    const id = String(l.item_id);
    const cur = byItem.get(id) || { item_id: id, sku: label(l), netQty: 0, absQty: 0, pos: false, neg: false, lineCount: 0 };
    const qVal = Number(l.qty) || 0;
    cur.netQty += qVal;
    cur.absQty += Math.abs(qVal);
    if (qVal > 0) cur.pos = true;
    if (qVal < 0) cur.neg = true;
    cur.lineCount += 1;
    byItem.set(id, cur);
  }
  for (const cur of byItem.values()) {
    cur.isBinRelocation = cur.lineCount >= 2 && cur.pos && cur.neg && Math.abs(cur.netQty) < 1e-9;
  }
  return [...byItem.values()];
}

// Repaint / Variant Conversion moves stock between two SKUs of the same goods,
// so the sales-order, transfer and purchase-order checks do not apply to it
// (Creator script: every one of them is skipped when the reason is Repaint Goods).
async function isPairReason(rctx) {
  const r = await reasonRow(rctx, 'IA');
  return !!(r && bool(r.pair_mode));
}

// What the checks found for one line, kept on the line itself so the request
// page can show it the way the Creator grid does.
async function saveLineSnapshot(rctx, line, fields) {
  if (!rctx.linesTable || !line.ROWID) return;
  try {
    await rctx.ctx.db.update(rctx.linesTable, line.ROWID, fields);
    Object.assign(line, fields);
  } catch (e) { /* the snapshot is a convenience; never fail a check over it */ }
}

const rules = [
  {
    id: 'IA-FORM',
    name: 'Form completeness (warehouse and lines)',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const { request, lines } = rctx;
      const problems = [];
      const wh = (await warehouseMap(rctx)).get(String(request.warehouse_id));
      if (!request.warehouse_id) problems.push('Warehouse is required.');
      else if (!wh) problems.push('Warehouse is not in the subsystem warehouse list (Admin > Warehouses > Sync).');
      else if (!bool(wh.active)) problems.push(`Warehouse ${wh.name} is inactive.`);
      if (!lines.length) problems.push('At least one line is required.');
      lines.forEach((l, i) => {
        if (!l.item_id) problems.push(`Line ${i + 1}: item is required.`);
        const n = Number(l.qty);
        if (!l.qty || isNaN(n) || n === 0) problems.push(`Line ${i + 1}: quantity must be a non-zero number (+ adds stock, − removes stock).`);
      });
      const seen = new Set();
      lines.forEach((l, i) => {
        const k = `${l.item_id}|${l.bin_id || ''}`;
        if (seen.has(k)) problems.push(`Line ${i + 1}: the same item and bin appears twice — combine them into one line.`);
        seen.add(k);
      });
      // The fields the Creator form marks "must have". A dropdown with no values
      // configured yet is not part of this org's process, so it is not demanded.
      // A blank date is only possible on a request saved before the date field
      // existed; the push falls back to the submitted date, so it does not block.
      const date = String(request.adjustment_date || '').trim();
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) problems.push('Date must be a day in the form YYYY-MM-DD.');
      const type = String(request.adjustment_type || 'quantity').toLowerCase();
      if (!['quantity', 'value'].includes(type)) problems.push('Type must be either a quantity or a value adjustment.');
      if (type === 'value' && !boolSetting(rctx.s, 'ia_allow_value_adjustment')) {
        problems.push('Value adjustments are switched off (Settings > ia_allow_value_adjustment).');
      }
      const picklist = (key, value, name) => {
        const options = listSetting(rctx.s, key);
        if (!options.length) return;
        const v = String(value || '').trim();
        if (!v) problems.push(`${name} is required.`);
        else if (!options.includes(v)) problems.push(`${name} "${v}" is not one of: ${options.join(', ')}.`);
      };
      picklist('ia_account_options', request.account_label, 'Account');
      picklist('ia_branch_options', request.branch, 'Branch');
      picklist('ia_sub_reason_options', request.sub_reason, 'Sub-reason');
      const soValue = String(rctx.s.ia_sub_reason_so_value || '').trim();
      if (soValue && String(request.sub_reason || '').trim() === soValue && !String(request.so_number || '').trim()) {
        problems.push(`Sub-reason "${soValue}" needs the sales order number in "For SO #".`);
      }
      return problems.length ? block(problems.join(' '), { problems }) : pass('Form complete');
    },
  },
  {
    id: 'IA-2',
    name: 'Reason and reference',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const r = await reasonRow(rctx, 'IA');
      if (!rctx.request.reason_code) return block('Reason is required.');
      if (!r || !bool(r.active)) return block(`Reason "${rctx.request.reason_code}" is not an active IA reason code.`);
      if (bool(r.requires_reference) && !String(rctx.request.reference_no || '').trim()) {
        return block(`Reason "${r.label}" requires a reference number.`, { reason: r.code });
      }
      return pass('Reason and reference present', { reason: r.code, reference_no: rctx.request.reference_no || '' });
    },
  },
  {
    id: 'IA-6',
    name: 'Bin fields',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const wh = (await warehouseMap(rctx)).get(String(rctx.request.warehouse_id));
      if (!wh || !bool(wh.bin_tracked)) return pass('Warehouse is not bin-tracked — no bin needed', { bin_tracked: false });
      const missing = rctx.lines
        .map((l, i) => ({ i: i + 1, l }))
        .filter(({ l }) => !String(l.bin_id || '').trim() || l.bin_qty === '' || l.bin_qty === null || l.bin_qty === undefined || isNaN(Number(l.bin_qty)));
      if (missing.length) {
        return block(`Warehouse ${wh.name} is bin-tracked: bin and bin quantity are required on line(s) ${missing.map((m) => m.i).join(', ')}.`, { lines: missing.map((m) => m.i) });
      }
      return pass('All bin fields populated', { bin_tracked: true });
    },
  },
  {
    id: 'IA-5',
    name: 'Repaint / variant conversion pair',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const r = await reasonRow(rctx, 'IA');
      if (!r || !bool(r.pair_mode)) return pass('Not a repaint/variant reason — not applicable');
      const { lines } = rctx;
      if (lines.length < 2) return block('Repaint/Variant Conversion needs at least two lines: one or more source SKUs (−) and one or more target SKUs (+).');
      const src = lines.filter((l) => Number(l.qty) < 0);
      const tgt = lines.filter((l) => Number(l.qty) > 0);
      if (!src.length || !tgt.length) return block('At least one line must be negative (source SKU) and at least one positive (target SKU).');
      const srcIds = new Set(src.map((l) => String(l.item_id)));
      const overlap = tgt.filter((l) => srcIds.has(String(l.item_id)));
      if (overlap.length) return block(`Source and target SKUs must be different items — ${overlap.map((l) => l.sku || l.item_id).join(', ')} appears as both.`);
      const maxLines = numSetting(rctx.s, 'ia5_max_lines') ?? 6;
      if (lines.length > maxLines) {
        return flag(`${lines.length} lines on one Repaint/Variant Conversion — more than the usual ${maxLines}. Double-check before approving.`, {
          source: src.map((l) => l.sku || l.item_id), target: tgt.map((l) => l.sku || l.item_id),
        });
      }
      const srcTotal = src.reduce((sum, l) => sum + Math.abs(Number(l.qty)), 0);
      const tgtTotal = tgt.reduce((sum, l) => sum + Number(l.qty), 0);
      if (boolSetting(rctx.s, 'ia5_require_equal_qty') && srcTotal !== tgtTotal) {
        return block(`Source quantity (${srcTotal}) and target quantity (${tgtTotal}) must add up to the same total.`);
      }
      return pass('Valid source/target pair', {
        source: src.map((l) => `${l.sku || l.item_id} (${l.qty})`).join(', '),
        target: tgt.map((l) => `${l.sku || l.item_id} (+${l.qty})`).join(', '),
      });
    },
  },
  skuLockRule((rctx) => rctx.lines.map((l) => ({ item_id: String(l.item_id), sku: l.sku, warehouse_id: String(rctx.request.warehouse_id) }))),
  {
    id: 'IA-1',
    name: 'Disguised transfer',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const days = numSetting(rctx.s, 'ia1_lookback_days') ?? 3;
      const others = await relatedRequests(rctx, {
        table: 'ia_requests', linesTable: 'ia_lines', itemIds: itemIds(rctx), statuses: LIVE_STATUSES, since: time.daysAgo(days),
      });
      const hits = [];
      for (const l of rctx.lines) {
        for (const o of others) {
          if (String(o.warehouse_id) === String(rctx.request.warehouse_id)) continue;
          for (const ol of o.lines) {
            if (String(ol.item_id) === String(l.item_id) && sign(ol.qty) === -sign(l.qty) && sign(l.qty) !== 0) {
              hits.push({ sku: l.sku || l.item_id, this_qty: Number(l.qty), other_request: o.request_no, other_warehouse: o.warehouse_id, other_qty: Number(ol.qty) });
            }
          }
        }
      }
      if (!hits.length) return pass(`No opposite adjustment in another warehouse in the last ${days} days`, { lookback_days: days });
      return block(
        `This looks like a transfer: ${hits.map((h) => `${h.sku} ${h.this_qty > 0 ? '+' : ''}${h.this_qty} here vs ${h.other_qty > 0 ? '+' : ''}${h.other_qty} in another warehouse (${h.other_request})`).join('; ')}. Use the Transfer Order form instead.`,
        { hits, lookback_days: days, use_form: 'TO' },
      );
    },
  },
  {
    id: 'IA-4-PENDING',
    name: 'Existing pending adjustment',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const others = await relatedRequests(rctx, { table: 'ia_requests', linesTable: 'ia_lines', itemIds: itemIds(rctx), statuses: PENDING_STATUSES });
      const hits = others.filter((o) => String(o.warehouse_id) === String(rctx.request.warehouse_id));
      if (!hits.length) return pass('No other pending adjustment for these items in this warehouse');
      const outcome = String(rctx.s.ia4_pending_outcome || 'BLOCK').toUpperCase() === 'NEEDS_APPROVAL' ? needsApproval : block;
      return outcome(
        `A pending adjustment already exists for the same item/warehouse: ${hits.map((h) => `${h.request_no} (${h.status})`).join(', ')}. Wait until it is approved, rejected or cancelled.`,
        { pending: hits.map((h) => ({ request_no: h.request_no, status: h.status })) },
      );
    },
  },
  {
    id: 'IA-5-PO',
    name: 'Open PO on a repaint/variant SKU',
    stage: 'DATA',
    phases: ['SUBMIT'],
    async run(rctx) {
      const r = await reasonRow(rctx, 'IA');
      if (!r || !bool(r.pair_mode)) return pass('Not a repaint/variant reason — not applicable');
      const found = [];
      for (const l of rctx.lines) {
        const pos = await rctx.ctx.zoho.openPurchaseOrdersForItem(l.item_id);
        if (pos.length) found.push({ sku: l.sku || l.item_id, purchase_orders: pos.map((p) => p.purchaseorder_number) });
      }
      if (!found.length) return pass('No open PO on either SKU');
      return flag(`Open PO exists: ${found.map((f) => `${f.sku} (${f.purchase_orders.join(', ')})`).join('; ')}.`, { found });
    },
  },
  {
    id: 'IA-4-RECENT',
    name: 'Prior adjustment within 24 hours',
    stage: 'ROUTING',
    phases: ['SUBMIT'],
    async run(rctx) {
      const hours = numSetting(rctx.s, 'ia4_recent_hours') ?? 24;
      const others = await relatedRequests(rctx, {
        table: 'ia_requests', linesTable: 'ia_lines', itemIds: itemIds(rctx), statuses: LIVE_STATUSES, since: time.hoursAgo(hours),
      });
      const hits = others.filter((o) => String(o.warehouse_id) === String(rctx.request.warehouse_id));
      if (!hits.length) return pass(`No adjustment for these items in the last ${hours} hours`);
      return needsApproval(`Same item/warehouse was adjusted in the last ${hours} hours: ${hits.map((h) => h.request_no).join(', ')}.`, { recent: hits.map((h) => h.request_no) });
    },
  },
  {
    id: 'IA-3',
    name: 'Write-down or quantity above threshold',
    stage: 'ROUTING',
    phases: ['SUBMIT'],
    async run(rctx) {
      const isCycleCount = String(rctx.request.submitter_id || '') === 'SYSTEM_INV_COUNT';
      const allowReloc = boolSetting(rctx.s, 'ia_allow_bin_relocation_auto');
      const rawThreshold = numSetting(rctx.s, 'ia3_qty_threshold');
      const cycleMaxQty = numSetting(rctx.s, 'ia_auto_max_qty');
      const threshold = rawThreshold !== null ? rawThreshold : (isCycleCount ? cycleMaxQty : null);

      const items = summarizeByItem(rctx.lines);
      const effectiveItems = allowReloc ? items.filter((it) => !it.isBinRelocation) : items;
      if (!effectiveItems.length) {
        return pass('Same-warehouse bin relocation only (net warehouse quantity = 0)', { bin_relocation_only: true });
      }

      const reasons = [];
      const down = effectiveItems.filter((it) => it.netQty < 0);
      // Manual single-person write-downs always need approval. Dual-counted Cycle Count
      // write-downs within the small qty threshold proceed to IA-13-RISK (value/%/wipeout checks).
      if (down.length && !isCycleCount) {
        reasons.push(`write-down on ${down.map((it) => it.sku).join(', ')}`);
      }
      if (threshold === null) {
        reasons.push('no IA-3 quantity threshold is set yet, so every adjustment needs approval');
      } else {
        const big = effectiveItems.filter((it) => Math.abs(it.netQty) > threshold);
        if (big.length) reasons.push(`quantity above ${threshold} on ${big.map((it) => `${it.sku} (${it.netQty > 0 ? '+' : ''}${it.netQty})`).join(', ')}`);
      }
      if (!reasons.length) {
        return pass(
          isCycleCount
            ? `Dual-counted Cycle Count quantities within threshold (${threshold})`
            : 'No write-down and all quantities within threshold',
          { threshold, is_cycle_count: isCycleCount },
        );
      }
      return needsApproval(`Needs approval: ${reasons.join('; ')}.`, { threshold, is_cycle_count: isCycleCount });
    },
  },
  {
    id: 'IA-13-RISK',
    name: 'Value, percentage, wipeout, repeat & drift anomaly checks',
    stage: 'ROUTING',
    phases: ['SUBMIT'],
    async run(rctx) {
      const isPair = await isPairReason(rctx);
      const allowReloc = boolSetting(rctx.s, 'ia_allow_bin_relocation_auto');
      const maxVal = numSetting(rctx.s, 'ia_auto_max_value');
      const maxBatchVal = numSetting(rctx.s, 'ia_auto_max_batch_value');
      const maxPct = numSetting(rctx.s, 'ia_auto_max_pct');
      const wipeoutMin = numSetting(rctx.s, 'ia_wipeout_min_soh');
      const repeatDays = numSetting(rctx.s, 'ia_repeat_window_days') ?? 30;
      const repeatMax = numSetting(rctx.s, 'ia_repeat_max_count');
      const reqCostOnAdd = boolSetting(rctx.s, 'ia_require_cost_on_add');
      const flagDrifted = boolSetting(rctx.s, 'ia_flag_drifted_count');

      const anomalies = [];
      const flags = String(rctx.request.source_flags || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      if (flagDrifted && flags.includes('drifted')) {
        anomalies.push('Stock moved in Zoho during count (drifted override) — verify transaction timing before approving');
      }

      const items = summarizeByItem(rctx.lines);
      const effectiveItems = allowReloc ? items.filter((it) => !it.isBinRelocation) : items;

      let batchValue = 0;
      const checked = [];
      for (const it of effectiveItems) {
        const [zItem, c] = await Promise.all([
          itemInfo(rctx, it.item_id),
          commitments(rctx, it.item_id),
        ]);
        const unitCost = Number((zItem && zItem.purchase_rate) || 0);
        const lineValue = Math.abs(it.netQty) * unitCost;
        const soh = Number(c.stock_on_hand || 0);
        batchValue += lineValue;
        checked.push({ sku: it.sku, net_qty: it.netQty, unit_cost: unitCost, line_value: lineValue, soh });

        if (!isPair && reqCostOnAdd && it.netQty > 0 && unitCost <= 0) {
          anomalies.push(`${it.sku}: adding +${it.netQty} pcs with ₱0 purchase rate in Zoho — set unit cost before approving`);
        }
        if (maxVal !== null && maxVal > 0 && lineValue > maxVal) {
          anomalies.push(`${it.sku}: value impact ₱${Math.round(lineValue).toLocaleString()} (${it.netQty > 0 ? '+' : ''}${it.netQty} × ₱${Math.round(unitCost).toLocaleString()}) exceeds ₱${Math.round(maxVal).toLocaleString()} limit`);
        }
        if (!isPair && wipeoutMin !== null && wipeoutMin > 0 && it.netQty < 0 && soh >= wipeoutMin && soh + it.netQty <= 0) {
          anomalies.push(`${it.sku}: sudden zero / stock wipeout alert (Zoho SOH ${soh} → ${soh + it.netQty})`);
        }
        if (!isPair && maxPct !== null && maxPct > 0 && soh > 0) {
          const pct = (Math.abs(it.netQty) / soh) * 100;
          if (pct > maxPct) {
            anomalies.push(`${it.sku}: ${Math.round(pct)}% variance (${it.netQty > 0 ? '+' : ''}${it.netQty} vs Zoho SOH ${soh}) exceeds ${maxPct}% limit`);
          }
        }
      }

      if (maxBatchVal !== null && maxBatchVal > 0 && batchValue > maxBatchVal) {
        anomalies.push(`Total batch value impact ₱${Math.round(batchValue).toLocaleString()} exceeds ₱${Math.round(maxBatchVal).toLocaleString()} limit`);
      }

      // Repeat-offender check: same SKU & warehouse adjusted >= repeatMax times in last N days
      if (!isPair && repeatMax !== null && repeatMax > 1 && repeatDays > 0 && effectiveItems.length) {
        const others = await relatedRequests(rctx, {
          table: 'ia_requests',
          linesTable: 'ia_lines',
          itemIds: effectiveItems.map((it) => it.item_id),
          statuses: LIVE_STATUSES,
          since: time.daysAgo(repeatDays),
        });
        const sameWh = others.filter((o) => String(o.warehouse_id) === String(rctx.request.warehouse_id));
        const countsByItem = new Map();
        for (const o of sameWh) {
          const seenInReq = new Set();
          for (const ol of o.lines || []) {
            const id = String(ol.item_id);
            if (!seenInReq.has(id)) {
              seenInReq.add(id);
              countsByItem.set(id, (countsByItem.get(id) || 0) + 1);
            }
          }
        }
        for (const it of effectiveItems) {
          const prior = countsByItem.get(it.item_id) || 0;
          if (prior + 1 >= repeatMax) {
            anomalies.push(`${it.sku}: repeat adjustment (${prior} prior live adjustment${prior === 1 ? '' : 's'} at this warehouse in the last ${repeatDays} days)`);
          }
        }
      }

      if (anomalies.length) {
        return needsApproval(`Manual review needed: ${anomalies.join('; ')}.`, { anomalies, batch_value: batchValue, checked });
      }
      return pass('Value, percentage, wipeout, repeat and drift checks all clean', { batch_value: batchValue, checked });
    },
  },
  {
    id: 'IA-8-ITEM',
    name: 'Item is adjustable in Zoho',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const wh = (await warehouseMap(rctx)).get(String(rctx.request.warehouse_id));
      const whLabel = wh ? wh.name : rctx.request.warehouse_id;
      const whBinTracked = !wh || bool(wh.bin_tracked);
      const problems = [];
      const checked = [];
      for (const l of rctx.lines) {
        const c = await commitments(rctx, l.item_id);
        checked.push({ sku: label(l), found_at_warehouse: c.found, bin_enabled: c.bin_enabled, warehouse_bin_tracked: whBinTracked });
        if (boolSetting(rctx.s, 'ia8_item_warehouse_check') && !c.found) {
          problems.push(`${label(l)} is not enabled at ${whLabel} in Zoho — switch the item on for that warehouse first.`);
        }
        // Only enforce item bin tracking when the warehouse itself is bin-tracked (binless
        // warehouses like HC WH2 SPEAKER legitimately have bin_enabled === false in Zoho), and
        // only when Zoho explicitly reports it off.
        if (whBinTracked && boolSetting(rctx.s, 'ia8_item_bin_tracking') && c.bin_enabled === false) {
          problems.push(`${label(l)}: bin (storage location) tracking is switched off in Zoho — switch it on before adjusting this item.`);
        }
      }
      if (problems.length) return block(problems.join(' '), { checked });
      return pass(whBinTracked ? 'Every item is enabled at this warehouse and bin tracked' : 'Every item is enabled at this binless warehouse', { checked });
    },
  },
  {
    id: 'IA-9-STOCK',
    name: 'Stock, committed sales orders and incoming purchase orders',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const mode = outcomeSetting(rctx.s, 'ia9_stock_outcome');
      const isPair = await isPairReason(rctx);
      const problems = [];
      const evidence = [];
      for (const l of rctx.lines) {
        const qty = Number(l.qty) || 0;
        const c = await commitments(rctx, l.item_id);
        const po = await incomingPO(rctx, l.item_id);
        const notes = [];
        let lineBlocked = false;
        const afs = c.available_for_sale;
        const covered = po.total >= c.committed;

        if (qty < 0 && (afs < 0 || afs + qty < 0)) {
          const how = afs < 0 ? `Stock is already negative (${afs})` : `A decrease of ${qty} would leave ${afs + qty}`;
          if (c.committed === 0) notes.push(`${how}, but nothing is committed to an open sales order — the decrease is allowed.`);
          else if (covered) notes.push(`${how}, but incoming purchase orders (${po.total}) cover the committed ${c.committed} — the decrease is allowed.`);
          else {
            lineBlocked = true;
            notes.push(`${how}: below zero with ${c.committed} committed to open sales orders and only ${po.total} incoming.`);
          }
        }
        // Committed stock has to stay servable. Adding stock never puts it at
        // risk, so a positive correction passes with a note (same as Creator).
        if (!isPair && c.committed > 0) {
          if (covered) notes.push(`Incoming purchase orders (${po.total}) cover the ${c.committed} committed to open sales orders.`);
          else if (qty > 0) notes.push(`Adding ${qty} is a positive correction — allowed even though committed stock (${c.committed}) is short.`);
          else {
            lineBlocked = true;
            notes.push(`Committed sales order stock (${c.committed}) is not covered by incoming purchase orders (${po.total}) — short by ${c.committed - po.total}.`);
          }
        }
        // The bins holding this item, the way the Creator grid shows them.
        let binText = '';
        if (c.found) {
          try {
            const bins = await rctx.ctx.zoho.listBins(rctx.request.warehouse_id, l.item_id);
            binText = bins.length ? bins.map((b) => `${b.name} (${b.qty})`).join(', ') : 'No bin stock found at this warehouse.';
          } catch (e) { binText = ''; }
        }
        await saveLineSnapshot(rctx, l, {
          system_qty: afs,
          committed_stock: c.committed,
          incoming_po: po.total,
          bin_location: String(binText).slice(0, 2000),
          validation_status: lineBlocked ? 'Blocked' : 'Pass',
          validation_notes: (notes.join(' ') || 'Stock, committed sales orders and incoming purchase orders all check out.').slice(0, 5000),
        });
        evidence.push({ sku: label(l), qty, stock: afs, committed: c.committed, incoming_po: po.total, notes, blocked: lineBlocked });
        if (lineBlocked) problems.push(`${label(l)}: ${notes.join(' ')}`);
      }
      if (mode === 'OFF') return pass('Stock and commitment check switched off (ia9_stock_outcome)', { lines: evidence });
      if (problems.length) return (outcomeFn[mode] || block)(problems.join(' '), { lines: evidence });
      return pass('Stock stays servable for every line', { lines: evidence });
    },
  },
  {
    id: 'IA-10-PO',
    name: 'Open purchase orders cover the adjustment',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const mode = outcomeSetting(rctx.s, 'ia10_open_po_outcome');
      if (mode === 'OFF') return pass('Open purchase order check switched off (ia10_open_po_outcome)');
      if (await isPairReason(rctx)) return pass('Repaint / Variant Conversion — purchase orders are not affected');
      const problems = [];
      const notes = [];
      for (const l of rctx.lines) {
        const qty = Number(l.qty) || 0;
        const { purchase_orders: pos } = await incomingPO(rctx, l.item_id);
        for (const p of pos) {
          const where = `${label(l)}: purchase order ${p.purchaseorder_number} (${p.date})`;
          if (p.received >= qty) notes.push(`${where} is already received.`);
          else if (p.received === 0 && p.ordered >= qty) notes.push(`${where} is not received yet, but it is for enough quantity.`);
          else problems.push(`${where} is still incoming and is not for enough quantity for this adjustment (ordered ${p.ordered}, received ${p.received}, adjusting ${qty}).`);
        }
      }
      if (problems.length) return (outcomeFn[mode] || block)(problems.join(' '), { problems, notes });
      return pass(notes.length ? notes.join(' ') : 'No open purchase order stands in the way', { notes });
    },
  },
  {
    id: 'IA-11-TO',
    name: 'Transfer orders still in transit',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const mode = outcomeSetting(rctx.s, 'ia11_intransit_outcome');
      if (mode === 'OFF') return pass('In-transit transfer check switched off (ia11_intransit_outcome)');
      if (await isPairReason(rctx)) return pass('Repaint / Variant Conversion — transfers are not affected');
      const problems = [];
      const notes = [];
      for (const l of rctx.lines) {
        const qty = Number(l.qty) || 0;
        const tos = await once(rctx, `intransit_${l.item_id}`, () => rctx.ctx.zoho.inTransitTransfersForItem(l.item_id));
        for (const t of tos) {
          const where = `${label(l)}: transfer order ${t.transfer_order_number} (${t.date}) is still in transit`;
          if (qty < 0) problems.push(`${where} — finish it before removing stock.`);
          else notes.push(`${where}; adding stock does not put it at risk.`);
        }
      }
      if (problems.length) return (outcomeFn[mode] || block)(problems.join(' '), { problems, notes });
      return pass(notes.length ? notes.join(' ') : 'Nothing in transit for these items', { notes });
    },
  },
  {
    id: 'IA-12-SO',
    name: 'Open sales orders and unshipped packages',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const mode = outcomeSetting(rctx.s, 'ia12_open_so_outcome');
      if (mode === 'OFF') return pass('Open sales order check switched off (ia12_open_so_outcome)');
      if (await isPairReason(rctx)) return pass('Repaint / Variant Conversion — sales orders are not affected');
      const maxOrders = numSetting(rctx.s, 'ia12_max_sales_orders') ?? 20;
      const includePackages = boolSetting(rctx.s, 'ia12_check_packages');
      const problems = [];
      const notes = [];
      const partial = [];
      for (const l of rctx.lines) {
        const qty = Number(l.qty) || 0;
        const found = await once(rctx, `sales_${l.item_id}`, () => rctx.ctx.zoho.openSalesCommitments(l.item_id, { maxOrders, includePackages }));
        if (found.total_live > found.checked) partial.push({ sku: label(l), live_sales_orders: found.total_live, read: found.checked });
        for (const so of found.orders) {
          const where = `${label(l)}: sales order ${so.salesorder_number} (${so.date}, ${so.status}, ${so.quantity} pcs)`;
          if (qty < 0) problems.push(`${where} is still open — check whether the return for it was processed before removing stock.`);
          else notes.push(`${where} is open; adding stock does not put it at risk.`);
        }
        for (const pkg of found.packages) {
          const where = `${label(l)}: package ${pkg.package_number} (${pkg.date}, ${pkg.status}, ${pkg.quantity} pcs) has not shipped`;
          if (qty < 0) problems.push(`${where} — it still needs this stock.`);
          else notes.push(`${where}; adding stock does not put it at risk.`);
        }
      }
      if (problems.length) return (outcomeFn[mode] || block)(problems.join(' '), { problems, notes, partial });
      return pass(notes.length ? notes.join(' ') : 'No open sales order or unshipped package needs these items', { notes, partial });
    },
  },
];

module.exports = { rules, LIVE_STATUSES, PENDING_STATUSES };
