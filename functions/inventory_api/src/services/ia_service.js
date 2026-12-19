'use strict';
// Module 1 — Inventory Adjustment (architecture Section 7).
const { makeService } = require('./requests');
const { rules } = require('../guardrails/ia_rules');
const { q, inList } = require('../lib/db');
const time = require('../lib/time');
const { boolSetting } = require('../lib/settings');
const { conflict } = require('../lib/errors');
const { OPEN_FINDING } = require('../guardrails/common');
const findings = require('./findings_service');

const IA_GUARDRAIL_BLOCKED = 'IA_GUARDRAIL_BLOCKED';
const IA_GUARDRAIL_REVIEW = 'IA_GUARDRAIL_REVIEW';
const ALL_IA_FINDING_TYPES = [IA_GUARDRAIL_BLOCKED, IA_GUARDRAIL_REVIEW];
const iaGuardrailKey = (type, requestRowId) => `${type}|IA_REQUEST|${requestRowId}`;

function newestFinding(rows) {
  return rows.slice().sort((a, b) => String(b.resolved_at || b.last_seen || '').localeCompare(String(a.resolved_at || a.last_seen || ''))
    || (String(b.ROWID).length - String(a.ROWID).length)
    || String(b.ROWID).localeCompare(String(a.ROWID)))[0] || null;
}

async function autoResolveRow(ctx, row, note) {
  if (!row || !OPEN_FINDING.includes(row.status)) return;
  await ctx.db.update('findings', row.ROWID, { status: 'RESOLVED', resolved_at: time.now() });
  await findings.addAction(ctx, row, 'AUTO_RESOLVED', note);
}

// Mirrors Transfer Order Findings routing: whenever an Inventory Adjustment is
// blocked or flagged for manual review (high value, large %, wipeout, repeat,
// drifted count, or guardrail flag), open/update an entry in IA Findings Inbox
// and auto-resolve it once cleared or approved.
async function syncGuardrailFindings(ctx, request, lines, check, { isResubmit = false } = {}) {
  const s = await ctx.settings();
  if (!boolSetting(s, 'ia_route_to_findings')) return;
  const results = (check && check.results) || [];
  const blocked = results.filter((r) => r.outcome === 'BLOCK');
  const reviews = results.filter((r) => r.outcome === 'NEEDS_APPROVAL' || r.outcome === 'FLAG');
  const blockedKey = iaGuardrailKey(IA_GUARDRAIL_BLOCKED, request.ROWID);
  const reviewKey = iaGuardrailKey(IA_GUARDRAIL_REVIEW, request.ROWID);
  const existing = await ctx.db.queryAll('findings', `dedup_key IN ${inList([blockedKey, reviewKey])}`);
  const blockedRow = newestFinding(existing.filter((e) => e.dedup_key === blockedKey));
  const reviewRow = newestFinding(existing.filter((e) => e.dedup_key === reviewKey));
  const firstSku = (lines && lines[0] && lines[0].sku) || '';
  const toFlag = [];

  if (blocked.length) {
    toFlag.push({
      dedup_key: blockedKey,
      module: 'IA',
      finding_type: IA_GUARDRAIL_BLOCKED,
      reference_type: 'IA_REQUEST',
      reference_id: String(request.ROWID),
      reference_no: request.request_no,
      sku: firstSku,
      item_id: '',
      warehouse_id: String(request.warehouse_id || ''),
      evidence: JSON.stringify({
        stage: 'guardrail',
        outcome: 'BLOCK',
        rules: blocked.map((r) => ({ rule_id: r.rule_id, name: r.name, outcome: r.outcome, message: r.message })),
        message: blocked.map((r) => `${r.rule_id}: ${r.message}`).join(' | '),
      }),
      suggested_action: 'Blocked by Inventory Adjustment guardrail(s) — fix the conflict (e.g. use Transfer Order, clear SO/PO/TO, or fix item setup) and resubmit.',
      blocks_sku: false,
    });
    await autoResolveRow(ctx, reviewRow, `${request.request_no} is currently blocked by another guardrail.`);
  } else {
    await autoResolveRow(ctx, blockedRow, `${request.request_no} guardrail block is now cleared.`);
    if (reviews.length) {
      const alreadyVerified = !isResubmit
        && reviewRow
        && ['RESOLVED', 'RESOLVED_VERIFIED'].includes(reviewRow.status)
        && String(reviewRow.resolved_at || '') >= String(request.submitted_at || '');
      if (!alreadyVerified) {
        toFlag.push({
          dedup_key: reviewKey,
          module: 'IA',
          finding_type: IA_GUARDRAIL_REVIEW,
          reference_type: 'IA_REQUEST',
          reference_id: String(request.ROWID),
          reference_no: request.request_no,
          sku: firstSku,
          item_id: '',
          warehouse_id: String(request.warehouse_id || ''),
          evidence: JSON.stringify({
            stage: 'guardrail',
            outcome: check.needsApproval ? 'NEEDS_APPROVAL' : 'FLAG',
            rules: reviews.map((r) => ({ rule_id: r.rule_id, name: r.name, outcome: r.outcome, message: r.message })),
            message: reviews.map((r) => `${r.rule_id}: ${r.message}`).join(' | '),
          }),
          suggested_action: 'Approver: manually verify the flagged variance/risk and resolve this finding to approve and push the Inventory Adjustment to Zoho.',
          blocks_sku: false,
        });
      }
    } else {
      await autoResolveRow(ctx, reviewRow, `${request.request_no} now passes all Inventory Adjustment guardrails.`);
    }
  }

  if (toFlag.length) {
    await findings.ingest(ctx, { run_id: `IA-GUARDRAIL-${request.ROWID}-${Date.now()}`, findings: toFlag });
  }
}

async function closeOpenFindings(ctx, request, { types = ALL_IA_FINDING_TYPES, note = '' } = {}) {
  const rows = await ctx.db.queryAll('findings', `reference_type = 'IA_REQUEST' AND reference_id = ${q(request.ROWID)}`);
  for (const r of rows) {
    if (types.includes(r.finding_type) && OPEN_FINDING.includes(r.status)) {
      await autoResolveRow(ctx, r, note || `${request.request_no} closed.`);
    }
  }
}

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
  onGuardrailsEvaluated: syncGuardrailFindings,
  onApproved: (ctx, request, approverName) => closeOpenFindings(ctx, request, {
    note: `${request.request_no} approved by ${approverName}.`,
  }),
  onClosed: (ctx, request, reason) => closeOpenFindings(ctx, request, { note: reason }),
  async extraDetail(ctx, request) {
    const rows = await ctx.db.queryAll('findings', `reference_type = 'IA_REQUEST' AND reference_id = ${q(request.ROWID)}`);
    const byId = new Map(rows.map((f) => [String(f.ROWID), f]));
    const actionRank = { OPENED: 10, REOPENED: 20, RESOLVED: 30, AUTO_RESOLVED: 40 };
    let findingHistory = [];
    if (rows.length) {
      for (const f of rows) {
        if (!f.first_seen) continue;
        let evMsg = '';
        try {
          const ev = typeof f.evidence === 'string' ? JSON.parse(f.evidence) : (f.evidence || {});
          evMsg = ev.message || '';
        } catch (e) { /* ignore malformed evidence */ }
        findingHistory.push({
          finding_id: String(f.ROWID),
          finding_type: f.finding_type || '',
          sku: f.sku || '',
          status: f.status || '',
          action: 'OPENED',
          user_name: 'Automation',
          notes: evMsg,
          action_at: f.first_seen,
        });
      }
      const fids = rows.map((f) => String(f.ROWID));
      const actions = await ctx.db.queryAll('finding_actions', `finding_id IN ${inList(fids)}`);
      for (const a of actions) {
        if (!['REOPENED', 'RESOLVED', 'AUTO_RESOLVED'].includes(a.action)) continue;
        const f = byId.get(String(a.finding_id)) || {};
        findingHistory.push({
          finding_id: String(a.finding_id),
          finding_type: f.finding_type || '',
          sku: f.sku || '',
          status: f.status || '',
          action: a.action,
          user_name: a.user_name || '',
          notes: a.notes || '',
          action_at: a.action_at || '',
        });
      }
      findingHistory.sort((a, b) => String(a.action_at || '').localeCompare(String(b.action_at || ''))
        || ((actionRank[a.action] || 99) - (actionRank[b.action] || 99)));
    }
    return {
      open_findings: rows
        .filter((f) => OPEN_FINDING.includes(f.status))
        .map((f) => ({ ROWID: f.ROWID, finding_type: f.finding_type, sku: f.sku || '', status: f.status })),
      finding_history: findingHistory,
    };
  },
  async beforeApprove(ctx, request, lines, { isAuto = false, viaFinding = false } = {}) {
    if (!isAuto && !viaFinding) {
      const openF = (await ctx.db.queryAll('findings', `reference_type = 'IA_REQUEST' AND reference_id = ${q(request.ROWID)}`))
        .filter((f) => OPEN_FINDING.includes(f.status) && ALL_IA_FINDING_TYPES.includes(f.finding_type));
      if (openF.length) {
        throw conflict('This Inventory Adjustment is in IA Findings — an Approver must review and resolve the open finding in IA Findings Inbox to approve it.');
      }
    }
  },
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
