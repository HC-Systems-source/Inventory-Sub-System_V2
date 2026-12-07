'use strict';
// Transfer Order rules (architecture Section 8.3).
const { pass, block, needsApproval, flag } = require('./engine');
const { warehouseMap, reasonRow, skuLockRule, relatedRequests, bool } = require('./common');
const { numSetting, listSetting } = require('../lib/settings');
const time = require('../lib/time');

const itemIds = (rctx) => rctx.lines.map((l) => String(l.item_id));

function qtyByItem(lines) {
  const m = new Map();
  for (const l of lines) m.set(String(l.item_id), (m.get(String(l.item_id)) || 0) + Number(l.qty));
  return m;
}

// Runs fn over items a few at a time (keeps order), so a long request does not
// wait for one Zoho call after another.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

// Used by TO-1 and by the TO-7 confirmation screen.
async function sourceBalances(zoho, sourceWh, lines) {
  return mapLimit([...qtyByItem(lines)], 4, async ([itemId, qty]) => {
    const s = await zoho.stockOnHand(itemId, sourceWh);
    return { item_id: itemId, sku: s.sku, name: s.name, requested: qty, stock_on_hand: s.stock_on_hand, enough: s.stock_on_hand >= qty };
  });
}

// Used by TO-9: Stock on Hand alone (TO-1) can pass while the line still eats
// into stock already promised to an open sales order at the source.
async function once(rctx, key, fn) {
  if (rctx.cache[key] === undefined) rctx.cache[key] = await fn();
  return rctx.cache[key];
}
const sourceCommitments = (rctx, itemId) => once(rctx, `src_commit_${itemId}`, () => rctx.ctx.zoho.itemCommitments(itemId, rctx.request.source_wh));
const incomingPO = (rctx, itemId) => once(rctx, `po_${itemId}`, () => rctx.ctx.zoho.incomingPurchaseOrders(itemId));

const rules = [
  {
    id: 'TO-FORM',
    name: 'Form completeness',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const problems = [];
      if (!rctx.request.source_wh) problems.push('Source warehouse is required.');
      if (!rctx.request.dest_wh) problems.push('Destination warehouse is required.');
      const date = String(rctx.request.transfer_date || '').trim();
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) problems.push('Date must be a day in the form YYYY-MM-DD.');
      // The sub-reason is only demanded when this org has one configured.
      const subs = listSetting(rctx.s, 'to_sub_reason_options');
      if (subs.length) {
        const chosen = String(rctx.request.sub_reason || '').trim();
        if (!chosen) problems.push('Sub-reason is required.');
        else if (!subs.includes(chosen)) problems.push(`Sub-reason "${chosen}" is not one of: ${subs.join(', ')}.`);
        const soValue = String(rctx.s.to_sub_reason_so_value || '').trim();
        if (soValue && chosen === soValue && !String(rctx.request.so_number || '').trim()) problems.push('For SO # is required for this sub-reason.');
      }
      if (!rctx.lines.length) problems.push('At least one line is required.');
      rctx.lines.forEach((l, i) => {
        if (!l.item_id) problems.push(`Line ${i + 1}: item is required.`);
        const n = Number(l.qty);
        if (isNaN(n) || n <= 0) problems.push(`Line ${i + 1}: quantity must be greater than zero.`);
      });
      return problems.length ? block(problems.join(' '), { problems }) : pass('Form complete');
    },
  },
  {
    id: 'TO-2',
    name: 'Same or inactive warehouse',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const { source_wh: s, dest_wh: d } = rctx.request;
      if (s && d && String(s) === String(d)) return block('Source and destination warehouse must be different.');
      const map = await warehouseMap(rctx);
      const problems = [];
      for (const [label, id] of [['Source', s], ['Destination', d]]) {
        const w = map.get(String(id));
        if (!w) problems.push(`${label} warehouse is not in the subsystem warehouse list.`);
        else if (!bool(w.active)) problems.push(`${label} warehouse ${w.name} is inactive.`);
      }
      return problems.length ? block(problems.join(' ')) : pass('Both warehouses active and different');
    },
  },
  {
    id: 'TO-3',
    name: 'Reason and SO number',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      if (!rctx.request.reason_code) return block('Reason is required.');
      const r = await reasonRow(rctx, 'TO');
      if (!r || !bool(r.active)) return block(`Reason "${rctx.request.reason_code}" is not an active TO reason code.`);
      if (bool(r.requires_so_number) && !String(rctx.request.so_number || '').trim()) {
        return block(`Reason "${r.label}" requires a Sales Order number.`);
      }
      if (bool(r.requires_reference) && !String(rctx.request.reference_no || '').trim()) {
        return block(`Reason "${r.label}" requires a reference number.`);
      }
      return pass('Reason present', { reason: r.code, so_number: rctx.request.so_number || '' });
    },
  },
  {
    id: 'TO-8',
    name: 'Bin fields',
    stage: 'FORM',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const map = await warehouseMap(rctx);
      const srcBin = bool((map.get(String(rctx.request.source_wh)) || {}).bin_tracked);
      const dstBin = bool((map.get(String(rctx.request.dest_wh)) || {}).bin_tracked);
      const missing = [];
      rctx.lines.forEach((l, i) => {
        if (srcBin && !String(l.source_bin || '').trim()) missing.push(`line ${i + 1} source bin`);
        if (dstBin && !String(l.dest_bin || '').trim()) missing.push(`line ${i + 1} destination bin`);
      });
      if (missing.length) return block(`Bin-tracked warehouse: missing ${missing.join(', ')}.`, { missing });
      return pass('Bin fields populated', { source_bin_tracked: srcBin, dest_bin_tracked: dstBin });
    },
  },
  {
    id: 'TO-7',
    name: 'Confirmation screen',
    stage: 'FORM',
    phases: ['SUBMIT'],
    async run(rctx) {
      if (!rctx.request.confirmed_at || !rctx.request.balances_shown) {
        return block('The transfer must be confirmed on the confirmation screen before submitting.');
      }
      let shown;
      try { shown = JSON.parse(rctx.request.balances_shown); } catch (e) { shown = rctx.request.balances_shown; }
      return pass('Confirmed by the requester', { confirmed_at: rctx.request.confirmed_at, balances_shown: shown });
    },
  },
  skuLockRule((rctx) => rctx.lines.flatMap((l) => [
    { item_id: String(l.item_id), sku: l.sku, warehouse_id: String(rctx.request.source_wh) },
    { item_id: String(l.item_id), sku: l.sku, warehouse_id: String(rctx.request.dest_wh) },
  ])),
  {
    id: 'TO-1',
    name: 'Source Stock on Hand ≥ quantity',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const balances = await sourceBalances(rctx.ctx.zoho, rctx.request.source_wh, rctx.lines);
      const short = balances.filter((b) => !b.enough);
      if (short.length) {
        return block(`Not enough Stock on Hand at the source: ${short.map((b) => `${b.sku || b.item_id} needs ${b.requested}, has ${b.stock_on_hand}`).join('; ')}.`, { balances });
      }
      return pass('Source Stock on Hand covers every line', { balances });
    },
  },
  {
    id: 'TO-9',
    name: 'Source stock committed to open sales orders',
    stage: 'DATA',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const hits = [];
      for (const [itemId, qty] of qtyByItem(rctx.lines)) {
        const c = await sourceCommitments(rctx, itemId);
        if (c.committed <= 0 || c.available_for_sale - qty >= 0) continue;
        const po = await incomingPO(rctx, itemId);
        if (po.total >= c.committed) continue; // incoming purchase orders cover the committed stock
        hits.push(`${c.sku || itemId} (${qty} requested, ${c.committed} committed to open sales orders, ${po.total} incoming)`);
      }
      if (!hits.length) return pass('Source stock is not needed for any open sales order');
      return needsApproval(`Taking this out of the source would dip into stock committed to an open sales order: ${hits.join('; ')}.`, { hits });
    },
  },
  {
    id: 'TO-4',
    name: 'Duplicate pending / in-transit TO',
    stage: 'DATA',
    phases: ['SUBMIT'],
    async run(rctx) {
      const others = await relatedRequests(rctx, {
        table: 'to_requests', linesTable: 'to_lines', itemIds: itemIds(rctx), statuses: ['PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'RECEIPT_REVIEW', 'PUSH_FAILED'],
      });
      const hits = others.filter((o) => String(o.source_wh) === String(rctx.request.source_wh) && String(o.dest_wh) === String(rctx.request.dest_wh));
      if (!hits.length) return pass('No pending or in-transit transfer for the same items and route');
      return flag(`A pending/in-transit transfer already exists for the same items and route: ${hits.map((h) => `${h.request_no} (${h.status})`).join(', ')}.`, { hits: hits.map((h) => h.request_no) });
    },
  },
  {
    id: 'TO-5',
    name: 'Round trip within 30 days',
    stage: 'ROUTING',
    phases: ['SUBMIT'],
    async run(rctx) {
      const days = numSetting(rctx.s, 'to5_roundtrip_days') ?? 30;
      const others = await relatedRequests(rctx, {
        table: 'to_requests', linesTable: 'to_lines', itemIds: itemIds(rctx),
        statuses: ['PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'RECEIPT_REVIEW', 'TRANSFERRED'], since: time.daysAgo(days),
      });
      const hits = others.filter((o) => String(o.source_wh) === String(rctx.request.dest_wh) && String(o.dest_wh) === String(rctx.request.source_wh));
      if (!hits.length) return pass(`No reverse transfer of these items in the last ${days} days`);
      return needsApproval(`Round trip: these items moved the opposite way within ${days} days (${hits.map((h) => h.request_no).join(', ')}).`, { hits: hits.map((h) => h.request_no) });
    },
  },
];

module.exports = { rules, sourceBalances, mapLimit };
