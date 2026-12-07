'use strict';
// Module 1 — Inventory Adjustment (architecture Section 7).
const { makeService } = require('./requests');
const { rules } = require('../guardrails/ia_rules');
const { q } = require('../lib/db');
const time = require('../lib/time');
const { boolSetting } = require('../lib/settings');

const str = (v, max = 255) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '');

async function reasonLabel(ctx, code) {
  const r = (await ctx.db.query(`SELECT * FROM reason_codes WHERE module = 'IA' AND code = ${q(code)}`))[0];
  return r ? r.label : code;
}

// IA-7 verification: status, warehouse, items and quantities. Stock on Hand
// before/after is deliberately NOT compared (Section 7.5).
function compareAdjustment(adj, request, lines, whField) {
  const mismatches = [];
  const status = String(adj.status || '').toLowerCase();
  if (status && status !== 'adjusted') mismatches.push(`Zoho status is "${adj.status}", expected "adjusted".`);
  // A value adjustment carries no quantities, so only its items are compared.
  const isValue = String(request.adjustment_type || '').toLowerCase() === 'value';
  const want = new Map();
  for (const l of lines) want.set(String(l.item_id), (want.get(String(l.item_id)) || 0) + Number(l.qty));
  const got = new Map();
  for (const li of adj.line_items || []) {
    got.set(String(li.item_id), (got.get(String(li.item_id)) || 0) + Number(li.quantity_adjusted));
    const wh = li[whField];
    if (wh && String(wh) !== String(request.warehouse_id)) mismatches.push(`Line ${li.item_id} is in warehouse ${wh}, expected ${request.warehouse_id}.`);
  }
  for (const [item, qty] of want) {
    if (!got.has(item)) mismatches.push(`Item ${item} missing in Zoho.`);
    else if (!isValue && Math.abs(got.get(item) - qty) > 1e-9) mismatches.push(`Item ${item}: Zoho qty ${got.get(item)}, requested ${qty}.`);
  }
  for (const item of got.keys()) if (!want.has(item)) mismatches.push(`Zoho has an extra item ${item}.`);
  return { ok: mismatches.length === 0, evidence: { zoho_adjustment_id: adj.inventory_adjustment_id, zoho_status: adj.status, mismatches } };
}

const service = makeService({
  type: 'IA',
  prefix: 'IA',
  table: 'ia_requests',
  linesTable: 'ia_lines',
  rules,
  normalizeHeader: (b) => ({
    warehouse_id: str(b.warehouse_id),
    reason_code: str(b.reason_code),
    // The Creator form's own header fields: sub-reason, account and branch ride
    // along to Zoho as custom fields; the date is the adjustment's own date.
    sub_reason: str(b.sub_reason),
    so_number: str(b.so_number, 100),
    account_label: str(b.account_label),
    branch: str(b.branch),
    adjustment_type: String(b.adjustment_type || '').toLowerCase() === 'value' ? 'value' : 'quantity',
    adjustment_date: day(b.adjustment_date) || time.today(),
    reference_no: str(b.reference_no),
    notes: str(b.notes, 5000),
  }),
  normalizeLine: (l) => ({
    item_id: str(l.item_id),
    sku: str(l.sku),
    item_name: str(l.item_name),
    qty: l.qty === '' || l.qty === undefined ? '' : Number(l.qty),
    bin_id: str(l.bin_id),
    bin_qty: l.bin_qty === '' || l.bin_qty === undefined || l.bin_qty === null ? null : Number(l.bin_qty),
  }),

  async pushToZoho(ctx, request, lines, { isRetry, log }) {
    // Duplicate guard: the request number always opens the description (see
    // buildAdjustmentPayload), whatever Zoho's own reference_number holds.
    const existing = await ctx.zoho.findAdjustmentByReference(request.request_no);
    if (existing) {
      await log('ADOPT_EXISTING', { reference_number: request.request_no, is_retry: isRetry }, existing, 'OK');
      return { fields: { zoho_adjustment_id: String(existing.inventory_adjustment_id) } };
    }
    const s = await ctx.settings();
    const submitter = request.submitter_id ? await ctx.db.get('users_roles', request.submitter_id) : null;
    const extra = {
      accountId: String(s.ia_adjustment_account_id || '').trim(),
      sendCustomFields: boolSetting(s, 'ia_send_custom_fields'),
      forSalesOrderId: '',
      submittedBy: (submitter && submitter.email) || request.submitter_name || '',
    };
    // "For SO #" is a lookup in Zoho, so the sales order ID has to be sent, not
    // its number. A number Zoho does not know is logged and left out — it never
    // stops the adjustment (same as the Creator script). Sent whenever a sales
    // order number was entered at all — not only on the one sub-reason whose
    // name happens to match "For SO#" (a real org also links it under other
    // sub-reasons, e.g. "Inventory Adjustment (IR)").
    if (extra.sendCustomFields && request.so_number) {
      try {
        extra.forSalesOrderId = await ctx.zoho.findSalesOrderIdByNumber(request.so_number);
        if (!extra.forSalesOrderId) await log('FOR_SO_LOOKUP', { so_number: request.so_number }, { message: 'Sales order not found in Zoho — cf_for_so left out.' }, 'MISMATCH');
      } catch (e) {
        await log('FOR_SO_LOOKUP', { so_number: request.so_number }, { message: e.message }, 'FAILED');
      }
    }
    const payload = ctx.zoho.buildAdjustmentPayload(request, lines, await reasonLabel(ctx, request.reason_code), extra);
    const adj = await ctx.zoho.createAdjustment(payload);
    await log('CREATE_ADJUSTMENT', payload, adj, 'OK');
    return { fields: { zoho_adjustment_id: String(adj.inventory_adjustment_id) } };
  },

  async verifyInZoho(ctx, request, lines) {
    const adj = await ctx.zoho.getAdjustment(request.zoho_adjustment_id);
    return { ...compareAdjustment(adj, request, lines, ctx.zoho.f.id), status: 'VERIFIED' };
  },
});

module.exports = service;
