'use strict';
// QR box labels for a Transfer Order (Section 8 photo/QR idea): one label per
// physical box of a line, scanned once while packing at the source and once
// on arrival at the destination. Counting becomes "how many labels were
// scanned", not "how many loose units are visible in a photo" -- reliable
// even when a box holds exactly one bulky item, which is the common case
// this was built for (furniture/lighting: QTY per box is usually 1).
const crypto = require('crypto');
const { q } = require('../lib/db');
const time = require('../lib/time');
const { forbidden, conflict, badRequest } = require('../lib/errors');
const to = require('./to_service');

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

async function list(ctx, requestId) {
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
  return { request_no: request.request_no, labels, tally: [...bySku.values()] };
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

module.exports = { generate, list, scan };
