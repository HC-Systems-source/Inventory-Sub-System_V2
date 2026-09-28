'use strict';
// Inventory Adjustment rules (architecture Section 7.3). Rule text itself lives
// in "Guardrails & Audit Rules V3"; this file implements the execution table.
const { pass, block, needsApproval, flag } = require('./engine');
const { warehouseMap, reasonRow, skuLockRule, relatedRequests, bool } = require('./common');
const { numSetting, boolSetting } = require('../lib/settings');
const time = require('../lib/time');

const LIVE_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'VERIFIED', 'VERIFY_FAILED', 'PUSH_FAILED'];
const PENDING_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'PUSH_FAILED'];

const itemIds = (rctx) => rctx.lines.map((l) => String(l.item_id));
const sign = (n) => (Number(n) > 0 ? 1 : Number(n) < 0 ? -1 : 0);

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
      if (lines.length !== 2) return block('Repaint/Variant Conversion needs exactly two lines: a source SKU (−) and a target SKU (+).');
      const src = lines.find((l) => Number(l.qty) < 0);
      const tgt = lines.find((l) => Number(l.qty) > 0);
      if (!src || !tgt) return block('One line must be negative (source SKU) and one positive (target SKU).');
      if (String(src.item_id) === String(tgt.item_id)) return block('Source and target SKU must be different items.');
      if (boolSetting(rctx.s, 'ia5_require_equal_qty') && Math.abs(Number(src.qty)) !== Math.abs(Number(tgt.qty))) {
        return block(`Source quantity (${Math.abs(src.qty)}) and target quantity (${tgt.qty}) must be equal.`);
      }
      return pass('Valid source/target pair', { source: src.sku || src.item_id, target: tgt.sku || tgt.item_id });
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
      const threshold = numSetting(rctx.s, 'ia3_qty_threshold');
      const reasons = [];
      const down = rctx.lines.filter((l) => Number(l.qty) < 0);
      if (down.length) reasons.push(`write-down on ${down.map((l) => l.sku || l.item_id).join(', ')}`);
      if (threshold === null) {
        reasons.push('no IA-3 quantity threshold is set yet, so every adjustment needs approval');
      } else {
        const big = rctx.lines.filter((l) => Math.abs(Number(l.qty)) > threshold);
        if (big.length) reasons.push(`quantity above ${threshold} on ${big.map((l) => l.sku || l.item_id).join(', ')}`);
      }
      if (!reasons.length) return pass('No write-down and all quantities within threshold', { threshold });
      return needsApproval(`Needs approval: ${reasons.join('; ')}.`, { threshold });
    },
  },
];

module.exports = { rules, LIVE_STATUSES, PENDING_STATUSES };
