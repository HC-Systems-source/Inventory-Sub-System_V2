'use strict';
// Admin: users & roles, warehouses, reason codes, settings, health checks.
const express = require('express');
const { wrap, forbidden, badRequest, notFound } = require('../lib/errors');
const { q, bool, newestFirst } = require('../lib/db');
const { ROLES, parseRoles } = require('../lib/context');
const { DEFAULTS, loadSettings } = require('../lib/settings');
const { checkSchema, errorText, buildDDL } = require('../schema');
const config = require('../lib/config');
const auth = require('../lib/auth');
const llm = require('../lib/llm');
const jev = require('../lib/jev');
const samples = require('../services/samples_service');
const digestSummary = require('../services/digest_summary');

const r = express.Router();
r.use((req, res, next) => (req.ctx.has('ADMIN') ? next() : next(forbidden('Admin only.'))));

// ---- Users & roles ----
r.get('/users', wrap(async (req, res) => {
  const rows = await req.ctx.db.queryAll('users_roles');
  res.json({ rows: rows.map(({ password_hash, ...rest }) => rest), roles: ROLES });
}));

// Create or update by email. Creating a brand-new user requires a password
// (there is no Catalyst login screen to add them to any more); updating an
// existing user may optionally reset it the same way.
r.post('/users', wrap(async (req, res) => {
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (!email) throw badRequest('Email is required.');
  const roles = parseRoles(Array.isArray(b.roles) ? b.roles.join(',') : b.roles).join(',');
  const existing = (await req.ctx.db.query(`SELECT * FROM users_roles WHERE email = ${q(email)}`))[0];
  if (!existing && !b.password) throw badRequest('A password is required when creating a new user.');
  const fields = {
    email, roles, active: b.active === undefined ? true : bool(b.active),
    can_delete_requests: bool(b.can_delete_requests),
    can_edit_requests: bool(b.can_edit_requests),
    zoho_staff_name: String(b.zoho_staff_name || '').trim().slice(0, 255),
  };
  if (b.name) fields.name = String(b.name).slice(0, 255);
  else if (!existing) fields.name = email;
  if (b.password) fields.password_hash = await auth.hashPassword(b.password);
  if (existing && String(existing.ROWID) === String(req.ctx.user.id) && !roles.includes('ADMIN')) {
    throw badRequest('You cannot remove your own Admin role.');
  }
  const row = existing ? await req.ctx.db.update('users_roles', existing.ROWID, fields) : await req.ctx.db.insert('users_roles', fields);
  const { password_hash, ...safeRow } = row;
  res.json({ row: safeRow });
}));

// ---- Warehouses ----
r.get('/warehouses', wrap(async (req, res) => res.json({ rows: await req.ctx.db.queryAll('warehouses') })));

// Pulls warehouses/locations from Zoho. A warehouse that has bins in Zoho is
// marked bin-tracked (Zoho refuses writes without a bin there); where Zoho has
// none, the Admin's own choice is kept.
r.post('/warehouses/sync', wrap(async (req, res) => {
  const zohoList = await req.ctx.zoho.listWarehouses();
  const rows = await req.ctx.db.queryAll('warehouses');
  const byId = new Map(rows.map((w) => [String(w.zoho_warehouse_id), w]));
  let created = 0;
  let updated = 0;
  for (const w of zohoList) {
    let hasBins = false;
    try { hasBins = (await req.ctx.zoho.listBins(w.zoho_warehouse_id)).length > 0; } catch (e) { /* key cannot read bins: leave as is */ }
    const isPrimary = Boolean(w.raw && (w.raw.is_primary === true || w.raw.is_org_level_primary === true));
    const cur = byId.get(w.zoho_warehouse_id);
    if (cur) {
      await req.ctx.db.update('warehouses', cur.ROWID, { name: w.name, active: w.active, is_primary: isPrimary, ...(hasBins ? { bin_tracked: true } : {}) });
      updated++;
    } else {
      await req.ctx.db.insert('warehouses', { zoho_warehouse_id: w.zoho_warehouse_id, name: w.name, active: w.active, is_primary: isPrimary, bin_tracked: hasBins });
      created++;
    }
  }
  const zohoIds = new Set(zohoList.map((w) => w.zoho_warehouse_id));
  let deactivated = 0;
  for (const w of rows) {
    if (!zohoIds.has(String(w.zoho_warehouse_id)) && bool(w.active)) {
      await req.ctx.db.update('warehouses', w.ROWID, { active: false });
      deactivated++;
    }
  }
  res.json({ created, updated, deactivated, zoho_count: zohoList.length });
}));

r.put('/warehouses/:id', wrap(async (req, res) => {
  const w = await req.ctx.db.get('warehouses', req.params.id);
  if (!w) throw notFound();
  const row = await req.ctx.db.update('warehouses', w.ROWID, { bin_tracked: bool((req.body || {}).bin_tracked) });
  res.json({ row });
}));

// ---- Reason codes ----
r.get('/reasons', wrap(async (req, res) => res.json({ rows: await req.ctx.db.queryAll('reason_codes') })));

r.post('/reasons', wrap(async (req, res) => {
  const b = req.body || {};
  const module = String(b.module || '').toUpperCase();
  const code = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (!['IA', 'TO'].includes(module) || !code || !String(b.label || '').trim()) throw badRequest('Module (IA/TO), code and label are required.');
  const fields = {
    module, code, label: String(b.label).trim().slice(0, 255),
    requires_reference: bool(b.requires_reference), requires_so_number: bool(b.requires_so_number), pair_mode: bool(b.pair_mode),
    active: b.active === undefined ? true : bool(b.active),
  };
  const existing = (await req.ctx.db.query(`SELECT * FROM reason_codes WHERE module = ${q(module)} AND code = ${q(code)}`))[0];
  const row = existing ? await req.ctx.db.update('reason_codes', existing.ROWID, fields) : await req.ctx.db.insert('reason_codes', fields);
  res.json({ row });
}));

// ---- Settings ----
r.get('/settings', wrap(async (req, res) => {
  const { values } = await loadSettings(req.ctx.db);
  res.json({ values, help: Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, d.help])), defaults: Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, d.value])) });
}));

r.put('/settings', wrap(async (req, res) => {
  const incoming = (req.body || {}).values || {};
  const { rowIds } = await loadSettings(req.ctx.db);
  let saved = 0;
  for (const [k, v] of Object.entries(incoming)) {
    if (!DEFAULTS[k]) continue;
    const value = String(v === null || v === undefined ? '' : v).trim().slice(0, 255);
    if (rowIds[k]) await req.ctx.db.update('settings', rowIds[k], { setting_value: value });
    else await req.ctx.db.insert('settings', { setting_key: k, setting_value: value });
    saved++;
  }
  res.json({ saved });
}));

// ---- Health checks ----
r.get('/schema-check', wrap(async (req, res) => res.json(await checkSchema(req.ctx.db))));

// Applies any table/column added to src/schema.js since the last deploy.
// Safe to run any time: CREATE TABLE IF NOT EXISTS and ADD COLUMN IF NOT
// EXISTS never touch a table or column that is already there.
r.post('/schema-apply', wrap(async (req, res) => {
  await req.ctx.db.pool.query(buildDDL());
  res.json(await checkSchema(req.ctx.db));
}));

r.get('/zoho-test', wrap(async (req, res) => {
  const out = { org_id_set: !!config.zohoOrgId(), location_mode: config.locationMode(), steps: [] };
  try {
    const w = await req.ctx.zoho.listWarehouses();
    out.steps.push({ step: 'List warehouses/locations', ok: true, count: w.length, sample: w.slice(0, 5).map((x) => ({ id: x.zoho_warehouse_id, name: x.name, active: x.active })) });
    const items = await req.ctx.zoho.searchItems(String(req.query.search || 'a'));
    out.steps.push({ step: 'Search items', ok: true, count: items.length, sample: items.slice(0, 3) });
    if (items[0] && w[0]) {
      const s = await req.ctx.zoho.stockOnHand(items[0].item_id, w[0].zoho_warehouse_id);
      out.steps.push({ step: 'Stock on Hand per warehouse', ok: true, result: s, note: s.found ? 'Field names OK' : 'Warehouse not found in item stock array — check ZOHO_LOCATION_MODE' });
    }
  } catch (e) {
    out.steps.push({ step: 'Error', ok: false, message: e.message, body: e.body });
  }
  res.json(out);
}));

r.get('/runs', wrap(async (req, res) => res.json({ rows: newestFirst(await req.ctx.db.queryAll('balance_audit_runs', '', 3), 'started_at') })));
// Email sending is deferred for the Railway migration (core pass): in-app
// notifications work as before; this just reports that plainly instead of
// calling a mail provider that is not wired up yet.
r.post('/email-test', wrap(async (req, res) => {
  res.json({ ok: false, message: 'Email is not wired up yet on Railway (deferred to a later pass). In-app notifications still work.' });
}));

r.post('/jev-test', wrap(async (req, res) => {
  res.json(await jev.testConnection(req.ctx));
}));

// Builds the digest paragraph now and reports what happened, so a wrong
// endpoint URL, a missing scope or an unrecognised answer shape shows up here
// instead of silently falling back at 07:00. Reads only.
r.post('/llm-test', wrap(async (req, res) => {
  const s = await req.ctx.settings();
  const started = Date.now();
  const out = {
    enabled: String(s.llm_enabled).toLowerCase() === 'true',
    digest_summary_on: String(s.llm_digest_summary).toLowerCase() === 'true',
    endpoint_set: llm.configured(),
    payload_style: s.llm_payload_style,
    response_path: s.llm_response_path || '(the usual fields)',
  };
  // The figures are built whatever the switches say: they need no endpoint and
  // no model, and they are what the digest carries today. Only the last step —
  // asking Qwen to phrase them — depends on any of the settings above.
  let built;
  try {
    built = await digestSummary.build(req.ctx);
  } catch (e) {
    return res.json({ ...out, ok: false, ms: Date.now() - started, message: errorText(e) });
  }
  const message = !out.endpoint_set
    ? 'No endpoint yet: QUICKML_ENDPOINT_URL is not set in secrets.json, so no call was made. The sentence below is what the morning digest carries as it stands — check the figures in it are right. See setup/QUICKML_QWEN_SETUP.md.'
    : !out.enabled
      ? 'Setting llm_enabled is false, so no call was made. The sentence below is what the morning digest carries. Turn the setting on in Admin → Settings → AI summaries.'
      : !out.digest_summary_on
        ? 'Setting llm_digest_summary is false, so no call was made. The sentence below is what the morning digest carries.'
        : built.generated
          ? 'Qwen answered. The paragraph below is what the morning digest would carry, and the figures it was given are underneath.'
          : 'No answer came back, so the digest would use the plain sentence below. What went wrong is in last_error.';
  res.json({
    ...out,
    ok: built.generated,
    ms: Date.now() - started,
    message,
    // Why the call produced nothing, so this page answers it instead of
    // sending the reader to the function logs.
    last_error: llm.lastError ? llm.lastError() : '',
    generated: built.generated,
    text: built.text,
    plain: built.plain,
    facts: built.facts,
  });
}));

// CLAIM rows are the push lock (services/requests.js), not writes to Zoho.
// Tries a handful of request bodies against the QuickML endpoint and reports
// what each one answers, so the shape a new endpoint wants is found in one
// call instead of a deploy per guess. Reads only.
r.post('/llm-probe', wrap(async (req, res) => {
  const prompt = String((req.body || {}).prompt || 'Reply with the single word OK.');
  const FormData = require('form-data');
  // A 1x1 transparent PNG: the smallest way to ask whether a vision model
  // insists on an image when the question is entirely textual.
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const B64 = PNG.toString('base64');

  const make = (fill) => {
    const build = () => { const f = new FormData(); fill(f); f.createClone = build; return f; };
    return build();
  };
  const shapes = [
    ['prompt only', () => make((f) => f.append('prompt', prompt))],
    ['prompt + png file', () => make((f) => { f.append('prompt', prompt); f.append('images', PNG, { filename: 'a.png', contentType: 'image/png' }); })],
    ['prompt + base64 field', () => make((f) => { f.append('prompt', prompt); f.append('images', B64); })],
    ['png file only', () => make((f) => f.append('images', PNG, { filename: 'a.png', contentType: 'image/png' }))],
    ['prompt + images[] file', () => make((f) => { f.append('prompt', prompt); f.append('images[]', PNG, { filename: 'a.png', contentType: 'image/png' }); })],
    ['json prompt (control)', () => ({ prompt })],
  ];

  const out = [];
  const urls = Array.isArray((req.body || {}).urls) && req.body.urls.length ? req.body.urls : [llm.endpointUrl()];
  for (const url of urls) {
    for (const [label, bodyOf] of shapes) {
      // eslint-disable-next-line no-await-in-loop
      const r2 = await llm.rawCall(req.ctx, bodyOf(), url);
      out.push({ url, shape: label, status: r2.status, answer: r2.text || null, raw: r2.raw });
      if (r2.text) return res.json({ found: { url, shape: label }, tried: out });
    }
  }
  res.json({ endpoint: llm.endpointUrl(), tried: out });
}));

r.get('/push-log', wrap(async (req, res) => {
  const rows = newestFirst((await req.ctx.db.queryAll('zoho_push_log', '', 5)).filter((p) => p.operation !== 'CLAIM'), 'logged_at').slice(0, 50);
  // Show the request number people know, not the row ID.
  const numbers = new Map();
  for (const [type, table] of [['IA', 'ia_requests'], ['TO', 'to_requests']]) {
    for (const x of await req.ctx.db.queryAll(table, '', 10)) numbers.set(`${type}|${x.ROWID}`, x.request_no);
  }
  res.json({ rows: rows.map((p) => ({ ...p, request_no: numbers.get(`${p.request_type}|${p.request_id}`) || '' })) });
}));

// ---- Sample data (rows marked SAMPLE; safe to remove at any time) ----
r.post('/samples/seed', wrap(async (req, res) => res.json({ added: await samples.seed(req.ctx, req.ctx.user) })));
r.post('/samples/clear', wrap(async (req, res) => res.json({ removed: await samples.clear(req.ctx) })));

module.exports = r;
