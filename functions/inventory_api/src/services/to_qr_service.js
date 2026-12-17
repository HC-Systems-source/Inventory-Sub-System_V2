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
const { notify } = require('../lib/notify');
const { boolSetting } = require('../lib/settings');
const to = require('./to_service');
const findings = require('./findings_service');
const toPhoto = require('./to_photo_service');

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
  let totalTarget = 0;
  for (const t of tally) {
    const actual = stage === 'sent' ? t.sent : t.received;
    const target = stage === 'sent' ? t.expected : t.sent;
    totalTarget += target;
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
  // totalTarget > 0 guards against a vacuous "match" when nothing has been
  // sent yet (0 received meeting a 0 target is not a completed transfer).
  let autoCompleted = null;
  if (stage === 'received' && !toFlag.length && totalTarget > 0) {
    const s = await ctx.settings();
    if (boolSetting(s, 'to_require_receiving_check') && !(await toPhoto.isStageMatched(ctx, request.ROWID, 'receiving'))) {
      autoCompleted = 'awaiting_photo_check';
    } else {
      autoCompleted = await autoCompleteIfMatched(ctx, request);
    }
  }
  return { ...(await list(ctx, requestId)), mismatches: toFlag.length, auto_completed: autoCompleted };
}

async function isDispatchScanned(ctx, requestId) {
  const { labels, tally } = await tallyFor(ctx, requestId);
  const expected = tally.reduce((n, t) => n + t.expected, 0);
  const sent = tally.reduce((n, t) => n + t.sent, 0);
  return { ok: labels.length > 0 && expected > 0 && tally.every((t) => t.sent >= t.expected), expected, sent, hasLabels: labels.length > 0 };
}

async function isReceivingScanned(ctx, requestId) {
  const { labels, tally } = await tallyFor(ctx, requestId);
  const sent = tally.reduce((n, t) => n + t.sent, 0);
  const received = tally.reduce((n, t) => n + t.received, 0);
  return { ok: labels.length > 0 && sent > 0 && tally.every((t) => t.received >= t.sent), sent, received, hasLabels: labels.length > 0 };
}

// Called after a receiving Jev photo check matches: if QR Received scans also
// match Sent, complete the transfer automatically.
async function tryAutoComplete(ctx, requestId) {
  const { request } = await tallyFor(ctx, requestId);
  if (!['PUSHED', 'RECEIPT_REVIEW'].includes(request.status)) return null;
  const qr = await isReceivingScanned(ctx, requestId);
  if (!qr.ok) return null;
  const s = await ctx.settings();
  if (boolSetting(s, 'to_require_receiving_check') && !(await toPhoto.isStageMatched(ctx, requestId, 'receiving'))) return null;
  return autoCompleteIfMatched(ctx, request);
}

// Every box's QR code matching on arrival is itself the proof a human photo
// claim + a second Approver's confirm exists to establish -- so once Received
// fully matches Sent, the transfer is completed the same way approveReceipt
// does (Zoho markTransferred, then verify), just triggered by the scan match
// instead of waiting on that two-person round trip. Only runs for a transfer
// that already has boxes generated and is at a stage where completing it
// makes sense (PUSHED, or RECEIPT_REVIEW if a photo claim was also made).
async function autoCompleteIfMatched(ctx, request) {
  if (!['PUSHED', 'RECEIPT_REVIEW'].includes(request.status)) return null;
  let outcome = null;
  await to.withClaim(ctx, request, async () => {
    const { request: live } = await to.load(ctx, request.ROWID);
    if (!['PUSHED', 'RECEIPT_REVIEW'].includes(live.status)) return;
    const actorName = ctx.user ? ctx.user.name : 'Balance Audit';
    const today = time.today();
    const payload = { zoho_to_id: live.zoho_to_id, date: today };
    let res;
    try {
      res = await ctx.zoho.markTransferred(live.zoho_to_id, today);
    } catch (e) {
      await to.logPush(ctx, live, 'MARK_TRANSFERRED', payload, { message: e.message, body: e.body }, 0, 'FAILED');
      outcome = 'failed';
      return;
    }
    await to.logPush(ctx, live, 'MARK_TRANSFERRED', payload, res, 0, 'OK');
    const t = await ctx.zoho.getTransfer(live.zoho_to_id);
    const ok = String(t.status || '').toLowerCase() === 'transferred';
    await ctx.db.update('to_requests', live.ROWID, {
      status: ok ? 'TRANSFERRED' : 'VERIFY_FAILED', zoho_status: t.status || '',
      transferred_at: time.now(), received_by: live.receipt_claimed_by || actorName,
      receipt_approved_by: `${actorName} (auto via QR match)`,
      last_error: ok ? '' : `After receipt Zoho status is ${t.status}`,
    });
    outcome = ok ? 'transferred' : 'verify_failed';
    await notify(ctx, {
      userIds: [live.submitter_id], type: 'TO_RECEIVED', reference: live.request_no,
      message: `${live.request_no} was automatically marked Transferred -- every scanned box matched on arrival.`,
    });
  });
  return outcome;
}

// `type` is 'sent' (scanned while packing at the source) or 'received'
// (scanned on arrival at the destination). Each label can be scanned once
// per type -- scanning the same box's QR twice does not double-count it.
async function scan(ctx, requestId, code, type) {
  if (!canHandle(ctx)) throw forbidden();
  if (!['sent', 'received'].includes(type)) throw badRequest('type must be "sent" or "received".');
  const { request } = await to.load(ctx, requestId);
  const allLabels = await ctx.db.queryAll('to_qr_labels', `request_id = ${q(request.ROWID)}`);
  const label = allLabels.find((l) => l.code === String(code || '').trim());
  if (!label) throw conflict('That QR code is not one of the boxes generated for this transfer.');
  if (type === 'received' && !allLabels.some((l) => l.scanned_sent_at)) {
    throw conflict('No boxes have been scanned as Sent yet. Scan Sent first before scanning Received.');
  }
  const atField = type === 'sent' ? 'scanned_sent_at' : 'scanned_received_at';
  const byField = type === 'sent' ? 'scanned_sent_by' : 'scanned_received_by';
  if (label[atField]) throw conflict(`This box was already scanned (${type}) ${label[atField]}.`);
  await ctx.db.update('to_qr_labels', label.ROWID, { [atField]: time.now(), [byField]: ctx.user.name });
  return { sku: label.sku, item_name: label.item_name, box_seq: label.box_seq, ...(await list(ctx, requestId)) };
}

module.exports = { generate, list, scan, finish, isDispatchScanned, isReceivingScanned, tryAutoComplete };
