'use strict';
// Staff-facing API (logged-in Catalyst users only).
const express = require('express');
const { wrap, forbidden, badRequest } = require('../lib/errors');
const { q, bool, newestFirst } = require('../lib/db');
const { boolSetting } = require('../lib/settings');
const { investigate } = require('../services/investigation');
const { OPEN_FINDING } = require('../guardrails/common');
const ia = require('../services/ia_service');
const to = require('../services/to_service');
const toPhoto = require('../services/to_photo_service');
const findings = require('../services/findings_service');
const explain = require('../services/explain');
const { floatingTransfers } = require('../services/jobs_service');

const r = express.Router();

r.get('/me', wrap(async (req, res) => {
  const u = req.ctx.user;
  res.json({ user: u, location_mode: req.ctx.zoho.f.listKey });
}));

// Dropdown data for the forms.
const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
r.get('/meta', wrap(async (req, res) => {
  const db = req.ctx.db;
  const [warehouses, reasons] = await Promise.all([db.queryAll('warehouses'), db.queryAll('reason_codes')]);
  const s = await req.ctx.settings();
  res.json({
    warehouses: warehouses.map((w) => ({ id: w.zoho_warehouse_id, name: w.name, active: bool(w.active), bin_tracked: bool(w.bin_tracked) })),
    reasons: reasons.filter((x) => bool(x.active)).map((x) => ({
      module: x.module, code: x.code, label: x.label, requires_reference: bool(x.requires_reference), requires_so_number: bool(x.requires_so_number), pair_mode: bool(x.pair_mode),
    })),
    settings: {
      to_create_mode: s.to_create_mode,
      flag_mode: s.flag_mode,
      ia3_qty_threshold: s.ia3_qty_threshold,
      ia_auto_approve: boolSetting(s, 'ia_auto_approve'),
      ia_route_to_findings: boolSetting(s, 'ia_route_to_findings'),
      inventory_count_url: String(s.inventory_count_url || 'https://item-checker-web-production.up.railway.app').trim(),
      allow_self_approval: boolSetting(s, 'allow_self_approval'),
      to_auto_approve: boolSetting(s, 'to_auto_approve'),
      to_require_dispatch_check: boolSetting(s, 'to_require_dispatch_check'),
      to_require_receiving_check: boolSetting(s, 'to_require_receiving_check'),
    },
    // The Creator form's own dropdowns, kept in Settings so they change without a rebuild.
    ia_fields: {
      accounts: list(s.ia_account_options),
      branches: list(s.ia_branch_options),
      sub_reasons: list(s.ia_sub_reason_options),
      sub_reason_so_value: String(s.ia_sub_reason_so_value || '').trim(),
      allow_value_adjustment: String(s.ia_allow_value_adjustment).toLowerCase() === 'true',
    },
    to_fields: {
      sub_reasons: list(s.to_sub_reason_options),
      sub_reason_so_value: String(s.to_sub_reason_so_value || '').trim(),
    },
  });
}));

r.get('/dashboard', wrap(async (req, res) => {
  const ctx = req.ctx;
  const me = q(ctx.user.id);
  const myIaWhere = ctx.has('REQUESTER')
    ? `(submitter_id = ${me} OR submitter_id = 'SYSTEM_INV_COUNT')`
    : `submitter_id = ${me}`;
  const [myIa, myTo, openF, notes] = await Promise.all([
    ctx.db.query(`SELECT status FROM ia_requests WHERE ${myIaWhere}`),
    ctx.db.query(`SELECT status FROM to_requests WHERE submitter_id = ${me}`),
    ctx.db.queryAll('findings', `status IN ('${OPEN_FINDING.join("','")}')`),
    ctx.db.query(`SELECT ROWID FROM notifications WHERE user_id = ${me} AND is_read = false`),
  ]);
  let approvals = { ia: 0, to: 0 };
  if (ctx.has('APPROVER')) {
    const allowSelf = boolSetting(await ctx.settings(), 'allow_self_approval');
    // A Transfer Order waiting on a receipt claim also needs an Approver's
    // attention (just not the person who made the claim, unless allow_self_approval is on).
    const [a, b, c] = await Promise.all([
      ctx.db.query(`SELECT ROWID FROM ia_requests WHERE status = 'PENDING_APPROVAL'${allowSelf ? '' : ` AND submitter_id != ${me}`}`),
      ctx.db.query(`SELECT ROWID FROM to_requests WHERE status = 'PENDING_APPROVAL'${allowSelf ? '' : ` AND submitter_id != ${me}`}`),
      ctx.db.query(`SELECT ROWID FROM to_requests WHERE status = 'RECEIPT_REVIEW'${allowSelf ? '' : ` AND receipt_claimed_by != ${q(ctx.user.name)}`}`),
    ]);
    approvals = { ia: a.length, to: b.length + c.length };
  }
  const count = (rows, statuses) => rows.filter((x) => statuses.includes(x.status)).length;
  const byModule = (m) => openF.filter((f) => f.module === m).length;
  res.json({
    my: {
      ia_pending: count(myIa, ['PENDING_APPROVAL', 'APPROVED']), ia_blocked: count(myIa, ['BLOCKED', 'DRAFT']), ia_failed: count(myIa, ['PUSH_FAILED', 'VERIFY_FAILED']),
      to_pending: count(myTo, ['PENDING_APPROVAL', 'APPROVED', 'PUSHED']), to_blocked: count(myTo, ['BLOCKED', 'DRAFT']), to_failed: count(myTo, ['PUSH_FAILED', 'VERIFY_FAILED']),
    },
    approvals,
    findings: { IA: byModule('IA'), TO: byModule('TO'), PO: byModule('PO'), SR: byModule('SR'), SO: byModule('SO'), locked: openF.filter((f) => bool(f.blocks_sku)).length },
    unread: notes.length,
  });
}));

// ---- Zoho lookups for the forms ----
// Numbers behind the dashboard charts. One pass over each table, counted in
// memory: the Data Store is billed per read, so this must not grow a query per
// slice. Everything here is org-wide, which is what a chart is for.
r.get('/dashboard/charts', wrap(async (req, res) => {
  const db = req.ctx.db;
  const [ia, to, findings] = await Promise.all([
    db.query('SELECT status, reason_code, warehouse_id, created_at FROM ia_requests'),
    db.query('SELECT status, reason_code, source_wh, created_at FROM to_requests'),
    db.queryAll('findings'),
  ]);

  const tally = (rows, key) => {
    const m = new Map();
    rows.forEach((r2) => { const k = String((typeof key === 'function' ? key(r2) : r2[key]) || '').trim() || '—'; m.set(k, (m.get(k) || 0) + 1); });
    return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  };

  // The last 14 days, including the days nothing happened: a gap in a bar chart
  // has to be a visible zero, not a missing column.
  const days = [];
  const today = new Date();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    days.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  }
  const perDay = (rows) => {
    const m = new Map();
    rows.forEach((r2) => { const d = String(r2.created_at || '').slice(0, 10); if (d) m.set(d, (m.get(d) || 0) + 1); });
    return m;
  };
  const iaDay = perDay(ia);
  const toDay = perDay(to);

  res.json({
    ia_status: tally(ia, 'status'),
    to_status: tally(to, 'status'),
    ia_reason: tally(ia, 'reason_code'),
    ia_warehouse: tally(ia, 'warehouse_id'),
    findings_module: tally(findings.filter((f) => OPEN_FINDING.includes(f.status)), 'module'),
    findings_type: tally(findings.filter((f) => OPEN_FINDING.includes(f.status)), 'finding_type'),
    activity: days.map((d) => ({ day: d, ia: iaDay.get(d) || 0, to: toDay.get(d) || 0 })),
    totals: { ia: ia.length, to: to.length, findings_open: findings.filter((f) => OPEN_FINDING.includes(f.status)).length, findings_all: findings.length },
  });
}));

r.get('/zoho/items', wrap(async (req, res) => {
  const text = String(req.query.search || '').trim();
  if (text.length < 2) return res.json({ items: [] });
  res.json({ items: await req.ctx.zoho.searchItems(text) });
}));

// Bins of a warehouse for the form dropdowns; with item_id each bin also carries
// how many of that item it holds. A warehouse Zoho does not know has no bins.
r.get('/zoho/bins', wrap(async (req, res) => {
  const { item_id: itemId, warehouse_id: whId } = req.query;
  if (!whId) throw badRequest('warehouse_id is required.');
  try {
    const all = await req.ctx.zoho.listBins(whId);
    const held = itemId && all.length ? new Map((await req.ctx.zoho.listBins(whId, itemId)).map((b) => [b.id, b.qty])) : null;
    res.json({ bins: all.map((b) => ({ id: b.id, name: b.name, zone: b.zone, qty: held ? held.get(b.id) || 0 : null })) });
  } catch (e) {
    res.json({ bins: [], error: e.message });
  }
}));

r.get('/zoho/stock', wrap(async (req, res) => {
  const { item_id: itemId, warehouse_id: whId } = req.query;
  if (!itemId || !whId) throw badRequest('item_id and warehouse_id are required.');
  res.json(await req.ctx.zoho.stockOnHand(itemId, whId));
}));

// ---- Inventory Adjustment + Transfer Order (same shape) ----
function requestRoutes(prefix, svc) {
  r.get(`/${prefix}/requests`, wrap(async (req, res) => res.json({ rows: await svc.list(req.ctx, req.query.scope) })));
  r.get(`/${prefix}/requests/:id`, wrap(async (req, res) => {
    const d = await svc.detail(req.ctx, req.params.id);
    // A refused request says why in plain words. The rule ids and the audit
    // rows stay exactly as they were; this is an extra sentence, not a
    // replacement, and it is never stored.
    if (d && d.request && d.request.status === 'BLOCKED') {
      d.why_blocked = await explain.blocked(req.ctx, d.request, d.audit);
    }
    res.json(d);
  }));
  r.post(`/${prefix}/requests`, wrap(async (req, res) => res.json(await svc.save(req.ctx, null, req.body || {}))));
  r.put(`/${prefix}/requests/:id`, wrap(async (req, res) => res.json(await svc.save(req.ctx, req.params.id, req.body || {}))));
  r.post(`/${prefix}/requests/:id/submit`, wrap(async (req, res) => res.json(await svc.submit(req.ctx, req.params.id))));
  r.post(`/${prefix}/requests/:id/approve`, wrap(async (req, res) => res.json(await svc.approve(req.ctx, req.params.id))));
  r.post(`/${prefix}/requests/:id/reject`, wrap(async (req, res) => res.json(await svc.reject(req.ctx, req.params.id, (req.body || {}).reason))));
  r.post(`/${prefix}/requests/:id/cancel`, wrap(async (req, res) => res.json(await svc.cancel(req.ctx, req.params.id))));
  r.delete(`/${prefix}/requests/:id`, wrap(async (req, res) => res.json(await svc.remove(req.ctx, req.params.id))));
  r.post(`/${prefix}/requests/:id/retry`, wrap(async (req, res) => res.json(await svc.retry(req.ctx, req.params.id))));
}
requestRoutes('ia', ia);
requestRoutes('to', to);

r.post('/to/preview', wrap(async (req, res) => res.json(await to.preview(req.ctx, req.body || {}))));
r.post('/to/requests/:id/confirm-receipt', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await to.confirmReceipt(req.ctx, req.params.id, { notes: b.notes, photo: b.photo }));
}));
r.post('/to/requests/:id/approve-receipt', wrap(async (req, res) => res.json(await to.approveReceipt(req.ctx, req.params.id))));
r.post('/to/requests/:id/reject-receipt', wrap(async (req, res) => res.json(await to.rejectReceipt(req.ctx, req.params.id, (req.body || {}).notes))));
r.get('/to/open', wrap(async (req, res) => res.json({ rows: await floatingTransfers(req.ctx), all: await to.list(req.ctx, 'open') })));

r.get('/to/requests/:id/photos', wrap(async (req, res) => res.json(await toPhoto.list(req.ctx, req.params.id))));
r.post('/to/requests/:id/photos', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await toPhoto.upload(req.ctx, req.params.id, b.stage, b.photos, { runCheck: b.run_check !== false }));
}));
r.post('/to/requests/:id/photos/check', wrap(async (req, res) => {
  res.json(await toPhoto.check(req.ctx, req.params.id, (req.body || {}).stage));
}));
r.delete('/to/requests/:id/photos/:photoId', wrap(async (req, res) => {
  res.json(await toPhoto.removePhoto(req.ctx, req.params.id, req.params.photoId));
}));

// ---- Findings (IA / TO / PO / SR inboxes) ----
r.get('/findings', wrap(async (req, res) => res.json({ rows: await findings.list(req.ctx, { module: req.query.module, status: req.query.status }) })));
r.get('/findings/locks', wrap(async (req, res) => res.json({ rows: await findings.locks(req.ctx) })));
r.get('/findings/:id', wrap(async (req, res) => res.json(await findings.detail(req.ctx, req.params.id))));
// What the system itself found out about a finding, and the action it recommends (read-only).
r.get('/findings/:id/investigation', wrap(async (req, res) => {
  const inv = await investigate(req.ctx, req.params.id);
  // conclusion stays as the system wrote it; conclusion_plain is the same
  // thing in a colleague's words, and the screen prefers it when present.
  inv.conclusion_plain = await explain.finding(req.ctx, inv);
  res.json(inv);
}));
r.post('/findings/:id/pickup', wrap(async (req, res) => res.json(await findings.pickUp(req.ctx, req.params.id))));
r.post('/findings/:id/note', wrap(async (req, res) => res.json(await findings.note(req.ctx, req.params.id, (req.body || {}).notes))));
r.post('/findings/:id/followup', wrap(async (req, res) => res.json(await findings.note(req.ctx, req.params.id, (req.body || {}).notes, 'FOLLOW_UP'))));
r.post('/findings/:id/resolve', wrap(async (req, res) => res.json(await findings.resolve(req.ctx, req.params.id, (req.body || {}).notes))));
r.post('/findings/:id/draft-bill', wrap(async (req, res) => res.json(await findings.createDraftBill(req.ctx, req.params.id))));
r.post('/findings/:id/draft-credit-note', wrap(async (req, res) => res.json(await findings.createDraftCreditNote(req.ctx, req.params.id))));

// Finds the request a notification refers to (its reference is the request number).
r.get('/lookup', wrap(async (req, res) => {
  const ref = String(req.query.ref || '').trim();
  if (ref) {
    for (const [type, table] of [['ia', 'ia_requests'], ['to', 'to_requests']]) {
      const row = (await req.ctx.db.query(`SELECT ROWID FROM ${table} WHERE request_no = ${q(ref)}`))[0];
      if (row) return res.json({ type, id: String(row.ROWID) });
    }
  }
  return res.json({ type: '', id: '' });
}));

// ---- Notifications ----
r.get('/notifications', wrap(async (req, res) => {
  const rows = await req.ctx.db.queryAll('notifications', `user_id = ${q(req.ctx.user.id)}`, 3);
  res.json({ rows: newestFirst(rows, 'created_at') });
}));
r.post('/notifications/:id/read', wrap(async (req, res) => {
  const n = await req.ctx.db.get('notifications', req.params.id);
  if (!n || String(n.user_id) !== String(req.ctx.user.id)) throw forbidden();
  await req.ctx.db.update('notifications', n.ROWID, { is_read: true });
  res.json({ ok: true });
}));
r.post('/notifications/read-all', wrap(async (req, res) => {
  const rows = await req.ctx.db.queryAll('notifications', `user_id = ${q(req.ctx.user.id)} AND is_read = false`);
  await req.ctx.db.updateMany('notifications', rows.map((n) => ({ ROWID: n.ROWID, is_read: true })));
  res.json({ ok: true, count: rows.length });
}));

module.exports = r;
