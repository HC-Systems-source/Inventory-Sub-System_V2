'use strict';
// Machine-to-machine endpoints: Balance Audit ingestion and scheduled jobs.
// Protected by the shared SUBSYSTEM_SECRET (header x-subsystem-secret, or
// ?secret= for schedulers that cannot send headers).
const express = require('express');
const crypto = require('crypto');
const { wrap, AppError } = require('../lib/errors');
const config = require('../lib/config');
const findings = require('../services/findings_service');
const jobs = require('../services/jobs_service');
const { DEFAULTS, loadSettings } = require('../lib/settings');
const { checkSchema } = require('../schema');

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
    'negative_stock_preorder_aware', 'phantom_outside_subsystem', 'phantom_ignore_before', 'phantom_min_qty',
    'receipt_over_tolerance', 'discrepancy_sum_check', 'discrepancy_bin_check'];
  res.json(Object.fromEntries(keys.map((k) => [k, values[k] || DEFAULTS[k].value])));
}));
r.post('/ingest/runs/start', wrap(async (req, res) => res.json(await findings.startRun(req.ctx, req.body || {}))));
r.post('/ingest/findings', wrap(async (req, res) => res.json(await findings.ingest(req.ctx, req.body || {}))));
r.post('/ingest/runs/finish', wrap(async (req, res) => res.json(await findings.finishRun(req.ctx, req.body || {}))));

// Same schema check as Admin -> System Health, usable before anyone can log in.
r.get('/schema-check', wrap(async (req, res) => res.json(await checkSchema(req.ctx.db))));

r.all('/jobs/to-monitor', wrap(async (req, res) => res.json(await jobs.toMonitor(req.ctx))));
r.all('/jobs/daily-digest', wrap(async (req, res) => res.json(await jobs.dailyDigest(req.ctx))));

module.exports = r;
