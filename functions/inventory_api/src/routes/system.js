'use strict';
// Machine-to-machine endpoints: Balance Audit ingestion and scheduled jobs.
// Protected by the shared SUBSYSTEM_SECRET (header x-subsystem-secret, or
// ?secret= for schedulers that cannot send headers).
const express = require('express');
const crypto = require('crypto');
const { wrap, AppError } = require('../lib/errors');
const config = require('../lib/config');
const findings = require('../services/findings_service');
const reset = require('../services/reset_service');
const jobs = require('../services/jobs_service');
const invCount = require('../services/inventory_count_bridge');
const { syncWarehouses } = require('../services/warehouse_sync');
const { DEFAULTS, loadSettings } = require('../lib/settings');
const { checkSchema, buildDDL } = require('../schema');
const auth = require('../lib/auth');

const r = express.Router();

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

r.use((req, res, next) => {
  const secret = config.subsystemSecret();
  const given = req.get('x-subsystem-secret') || req.query.secret || '';
  if (!secret || secret.length < 16) return next(new AppError(500, 'SUBSYSTEM_SECRET is not configured (min 16 characters).'));
  if (!safeEqual(given, secret)) return next(new AppError(401, 'Invalid secret.'));
  return next();
});

// Balance Audit reads its thresholds from here, so settings live in one place.
r.get('/ingest/config', wrap(async (req, res) => {
  const { values } = await loadSettings(req.ctx.db);
  const keys = ['po5_bill_days', 'po5_receive_days', 'sr2_days', 'preorder_days',
    'po_issue_hours', 'po_bill_draft_hours',
    'negative_stock_preorder_aware', 'phantom_outside_subsystem', 'phantom_ignore_before', 'phantom_min_qty',
    'receipt_over_tolerance', 'discrepancy_sum_check', 'discrepancy_bin_check'];
  res.json(Object.fromEntries(keys.map((k) => [k, values[k] || DEFAULTS[k].value])));
}));
r.post('/ingest/runs/start', wrap(async (req, res) => res.json(await findings.startRun(req.ctx, req.body || {}))));
r.post('/ingest/findings', wrap(async (req, res) => res.json(await findings.ingest(req.ctx, req.body || {}))));
r.post('/ingest/runs/finish', wrap(async (req, res) => res.json(await findings.finishRun(req.ctx, req.body || {}))));

// Same schema check as Admin -> System Health, usable before anyone can log in.
r.get('/schema-check', wrap(async (req, res) => res.json(await checkSchema(req.ctx.db))));

// One-time setup, usable before anyone can log in: applies the table DDL
// (safe to re-run, CREATE TABLE IF NOT EXISTS) and creates or updates the
// first ADMIN user. Mirrors setup/create_admin.js, over HTTP, gated by the
// same SUBSYSTEM_SECRET as the rest of this router -- so a fresh Railway
// Postgres can be set up with no direct database network access needed.
r.post('/bootstrap', wrap(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password) throw new AppError(400, 'email and password are required.');
  await req.ctx.db.pool.query(buildDDL());
  const normalized = String(email).trim().toLowerCase();
  const hash = await auth.hashPassword(password);
  const { rows: existing } = await req.ctx.db.pool.query('SELECT rowid FROM users_roles WHERE email = $1', [normalized]);
  if (existing.length) {
    await req.ctx.db.pool.query(
      'UPDATE users_roles SET password_hash = $1, roles = $2, active = true, name = COALESCE($3, name) WHERE rowid = $4',
      [hash, 'ADMIN', name || null, existing[0].rowid],
    );
    return res.json({ ok: true, action: 'updated', email: normalized });
  }
  await req.ctx.db.pool.query(
    'INSERT INTO users_roles (email, name, roles, active, password_hash) VALUES ($1, $2, $3, true, $4)',
    [normalized, name || normalized, 'ADMIN', hash],
  );
  return res.json({ ok: true, action: 'created', email: normalized });
}));

// Clears the rows left behind by a previous Zoho organization (see
// reset_service.js). It reports the counts and deletes nothing unless
// apply=yes, and confirm must carry the organization id that is configured
// right now, so it cannot fire while the subsystem points somewhere else.
r.post('/reset-test-data', wrap(async (req, res) => {
  const org = String(config.zohoOrgId() || '');
  if (!org) throw new AppError(400, 'ZOHO_ORG_ID is not configured.');
  const given = String((req.query && req.query.confirm) || (req.body && req.body.confirm) || '');
  if (given !== org) throw new AppError(400, 'Pass confirm=<the organization id configured now> to run this.');
  const apply = String((req.query && req.query.apply) || (req.body && req.body.apply) || '') === 'yes';
  res.json(await reset.reset(req.ctx, { apply }));
}));

r.all('/jobs/to-monitor', wrap(async (req, res) => res.json(await jobs.toMonitor(req.ctx))));
r.all('/jobs/daily-digest', wrap(async (req, res) => res.json(await jobs.dailyDigest(req.ctx))));

// Inventory Count bridge (Cycle Count / End-of-Month -> automated IA requests
// through the real ia_service + 12-rule guardrail engine).
r.get('/inventory-count/meta', wrap(async (req, res) => res.json(await invCount.getMeta(req.ctx))));
r.post('/inventory-count/stock-snapshot', wrap(async (req, res) => res.json(await invCount.stockSnapshot(req.ctx, req.body || {}))));
r.post('/inventory-count/create-ia', wrap(async (req, res) => res.json(await invCount.createIaFromCount(req.ctx, req.body || {}))));
r.post('/warehouses/sync', wrap(async (req, res) => res.json(await syncWarehouses(req.ctx))));

module.exports = r;
