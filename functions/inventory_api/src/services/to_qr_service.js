'use strict';
// QR box labels for a Transfer Order (Section 8 photo/QR idea): one label per
// physical box of a line, scanned once while packing at the source and once
// on arrival at the destination. Counting becomes "how many labels were
// scanned", not "how many loose units are visible in a photo" -- reliable
// even when a box holds exactly one bulky item, which is the common case
// this was built for (furniture/lighting: QTY per box is usually 1).
const crypto = require('crypto');
const { q, inList } = require('../lib/db');
const time = require('../lib/time');
const { forbidden, conflict, badRequest } = require('../lib/errors');
const { OPEN_FINDING } = require('../guardrails/common');
const to = require('./to_service');
const findings = require('./findings_service');

// finishSent compares the scanned "Sent" tally against the declared quantity
// (every line's generated box count); finishReceived compares "Received"
// against "Sent", not the original declared quantity, so a deliberate partial
// shipment is never itself flagged as a mismatch.
const FINISH_TYPE = { sent: 'TO_QR_SENT_SHORT', received: 'TO_QR_RECEIVED_SHORT' };

function canHandle(ctx) {
  return ctx.has('REQUESTER') || ctx.has('RESOLVER') || ctx.has('ADMIN');
}

// Labels are generated once per request (idempotent): calling it again just
// returns what's already there, so a second click (or a page reload) never
// doubles up the boxes a line expects.
async function generate(ctx, requestId) {
  if (!canHandle(ctx)) throw forbidden();
  const { request, lines } = await to.load(ctx, requestId);
  const existing = await ctx.db.queryAll('to_qr_labels', `request_id = ${q(request.ROWID)}`);
  if (existing.length) return list(ctx, requestId);
  if (!lines.length) throw conflict('This transfer has no lines to generate boxes for.');
  const now = time.now();
  const inserts = [];
  for (const l of lines) {
    const boxes = Math.max(1, Math.round(Number(l.qty) || 0));
    for (let i = 1; i <= boxes; i++) {
      inserts.push({
        request_id: String(request.ROWID), line_id: String(l.ROWID), sku: l.sku, item_name: l.item_name,
        box_seq: i, code: crypto.randomUUID(), created_at: now,
      });
    }
  }
  await ctx.db.insertMany('to_qr_labels', inserts);
  return list(ctx, requestId);
}

async function tallyFor(ctx, requestId) {
  const { request } = await to.load(ctx, requestId);
  const labels = await ctx.db.queryAll('to_qr_labels', `request_id = ${q(request.ROWID)}`);
  const bySku = new Map();
  for (const l of labels) {
    const key = l.sku || l.line_id;
    if (!bySku.has(key)) bySku.set(key, { sku: l.sku, item_name: l.item_name, expected: 0, sent: 0, received: 0 });
    const row = bySku.get(key);
    row.expected += 1;
    if (l.scanned_sent_at) row.sent += 1;
    if (l.scanned_received_at) row.received += 1;
  }
  return { request, labels, tally: [...bySku.values()] };
}

async function list(ctx, requestId) {
  const { request, labels, tally } = await tallyFor(ctx, requestId);
  return { request_no: request.request_no, labels, tally };
}

function dedupKeyFor(findingType, requestRowId, sku) {
  return [findingType, 'TO_REQUEST', String(requestRowId), sku, ''].join('|');
}

// Called once a side (packing at source, or arrival at destination) is done
// scanning -- not after every single scan, since a partially-scanned batch is
// not yet a mismatch, just incomplete. Any SKU short of its target is flagged
// into the TO module's Findings Inbox; a SKU that now matches, but had an
// open flag from an earlier call, is auto-resolved.
async function finish(ctx, requestId, stage) {
  if (!canHandle(ctx)) throw forbidden();
  if (!['sent', 'received'].includes(stage)) throw badRequest('stage must be "sent" or "received".');
  const { request, tally } = await tallyFor(ctx, requestId);
  if (!tally.length) throw conflict('No boxes generated for this transfer yet.');
  const findingType = FINISH_TYPE[stage];
  const keys = tally.map((t) => dedupKeyFor(findingType, request.ROWID, t.sku));
  const existing = await ctx.db.queryAll('findings', `dedup_key IN ${inList(keys)}`);
  const byKey = new Map(existing.map((e) => [e.dedup_key, e]));
  const toFlag = [];
  for (const t of tally) {
    const actual = stage === 'sent' ? t.sent : t.received;
    const target = stage === 'sent' ? t.expected : t.sent;
    const open = byKey.get(dedupKeyFor(findingType, request.ROWID, t.sku));
    if (actual < target) {
      toFlag.push({
        module: 'TO', finding_type: findingType, reference_type: 'TO_REQUEST', reference_id: String(request.ROWID),
        reference_no: request.request_no, sku: t.sku, item_id: '', warehouse_id: '',
        evidence: JSON.stringify({ stage, expected: t.expected, sent: t.sent, received: t.received }),
        suggested_action: stage === 'sent'
          ? 'Recount the boxes before dispatch -- the scanned "Sent" count is short of the declared quantity.'
          : 'Investigate the missing boxes -- the scanned "Received" count is short of what was marked Sent.',
        blocks_sku: false,
      });
    } else if (open && OPEN_FINDING.includes(open.status)) {
      await ctx.db.update('findings', open.ROWID, { status: 'RESOLVED', resolved_at: time.now() });
      await findings.addAction(ctx, open, 'AUTO_RESOLVED', `Box count now matches (${actual}/${target}) after further scanning.`);
    }
  }
  if (toFlag.length) await findings.ingest(ctx, { run_id: `TO-QR-${request.ROWID}-${stage}-${Date.now()}`, findings: toFlag });
  return { ...(await list(ctx, requestId)), mismatches: toFlag.length };
}

// `type` is 'sent' (scanned while packing at the source) or 'received'
// (scanned on arrival at the destination). Each label can be scanned once
// per type -- scanning the same box's QR twice does not double-count it.
async function scan(ctx, requestId, code, type) {
  if (!canHandle(ctx)) throw forbidden();
  if (!['sent', 'received'].includes(type)) throw badRequest('type must be "sent" or "received".');
  const { request } = await to.load(ctx, requestId);
  const label = (await ctx.db.queryAll('to_qr_labels', `request_id = ${q(request.ROWID)} AND code = ${q(String(code || '').trim())}`))[0];
  if (!label) throw conflict('That QR code is not one of the boxes generated for this transfer.');
  const atField = type === 'sent' ? 'scanned_sent_at' : 'scanned_received_at';
  const byField = type === 'sent' ? 'scanned_sent_by' : 'scanned_received_by';
  if (label[atField]) throw conflict(`This box was already scanned (${type}) ${label[atField]}.`);
  await ctx.db.update('to_qr_labels', label.ROWID, { [atField]: time.now(), [byField]: ctx.user.name });
  return { sku: label.sku, item_name: label.item_name, box_seq: label.box_seq, ...(await list(ctx, requestId)) };
}

module.exports = { generate, list, scan, finish };
