'use strict';
// Module 2 — Transfer Order (architecture Section 8).
const { makeService } = require('./requests');
const { rules, sourceBalances, mapLimit } = require('../guardrails/to_rules');
const time = require('../lib/time');
const { notify } = require('../lib/notify');
const { forbidden, conflict, badRequest } = require('../lib/errors');
const { boolSetting } = require('../lib/settings');
const { q } = require('../lib/db');
const toPhoto = require('./to_photo_service');

const str = (v, max = 255) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '');

// Zoho's "Sub-Reason" dropdown (cf_reason) is fed from our own Reason's label.
async function reasonLabel(ctx, code) {
  const r = (await ctx.db.query(`SELECT * FROM reason_codes WHERE module = 'TO' AND code = ${q(code)}`))[0];
  return r ? r.label : code;
}

const inTransitMode = async (ctx) => String((await ctx.settings()).to_create_mode || 'in_transit').toLowerCase() !== 'transferred';

function compareTransfer(t, request, lines, f, expectStatuses) {
  const mismatches = [];
  const status = String(t.status || '').toLowerCase();
  if (status && !expectStatuses.includes(status)) mismatches.push(`Zoho status is "${t.status}", expected ${expectStatuses.join(' or ')}.`);
  if (t[f.toFrom] && String(t[f.toFrom]) !== String(request.source_wh)) mismatches.push('Source warehouse differs.');
  if (t[f.toTo] && String(t[f.toTo]) !== String(request.dest_wh)) mismatches.push('Destination warehouse differs.');
  const want = new Map();
  for (const l of lines) want.set(String(l.item_id), (want.get(String(l.item_id)) || 0) + Number(l.qty));
  const got = new Map();
  for (const li of t.line_items || []) got.set(String(li.item_id), (got.get(String(li.item_id)) || 0) + Number(li.quantity_transfer));
  for (const [item, qty] of want) {
    if (!got.has(item)) mismatches.push(`Item ${item} missing in Zoho.`);
    else if (Math.abs(got.get(item) - qty) > 1e-9) mismatches.push(`Item ${item}: Zoho qty ${got.get(item)}, requested ${qty}.`);
  }
  for (const item of got.keys()) if (!want.has(item)) mismatches.push(`Zoho has an extra item ${item}.`);
  return { ok: mismatches.length === 0, evidence: { zoho_to_id: t.transfer_order_id, zoho_status: t.status, mismatches } };
}

function formatJevStage(label, st) {
  if (!st || !st.cleared || !st.latest_check) return '';
  if (st.matched) {
    const items = (st.latest_check.results || []).map((x) => {
      const sp = Math.round((Number(x.sku_prob) || 0) * 100);
      const qp = Math.round((Number(x.qty_prob) || 0) * 100);
      return `${x.sku} x${x.expected_qty} (SKU ${sp}%, Qty ${qp}%)`;
    }).join(', ');
    return `Jev ${label} Verified (MATCH)${items ? `: ${items}` : ''}`;
  }
  const fids = (st.resolved_findings || []).map((f) => `#${String(f.ROWID).slice(-6)}`).join(', ');
  const items = (st.latest_check.results || []).map((x) => `${x.sku} x${x.expected_qty}`).join(', ');
  return `Jev ${label} Verified via Finding ${fids || ''}${items ? `: ${items}` : ''}`.trim();
}

function formatJevReason(photoData) {
  if (!photoData) return '';
  return [
    formatJevStage('Dispatch', photoData.dispatch),
    formatJevStage('Receiving', photoData.receiving),
  ].filter(Boolean).join(' | ');
}

function photoMismatchSummary(latest) {
  const bad = ((latest && latest.results) || []).filter((x) => !x.matched);
  if (!bad.length) return 'SKU/quantity mismatch';
  return bad.map((x) => {
    const why = !x.sku_match && !x.qty_match ? 'SKU & Qty mismatch' : (!x.sku_match ? 'SKU mismatch' : 'Qty mismatch');
    return `${x.sku}: ${why}`;
  }).join(', ');
}

const service = makeService({
  type: 'TO',
  prefix: 'TO',
  table: 'to_requests',
  linesTable: 'to_lines',
  rules,
  openStatuses: ['PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'RECEIPT_REVIEW', 'PUSH_FAILED', 'VERIFY_FAILED'],
  normalizeHeader: (b) => ({
    source_wh: str(b.source_wh),
    dest_wh: str(b.dest_wh),
    reason_code: str(b.reason_code),
    // The Zoho transfer screen's own fields: a sub-reason, and the date the
    // transfer carries (not the day it happened to be submitted).
    sub_reason: str(b.sub_reason),
    transfer_date: day(b.transfer_date) || time.today(),
    so_number: str(b.so_number),
    reference_no: str(b.reference_no),
    notes: str(b.notes, 5000),
    // TO-7: set only when the requester confirmed on the confirmation screen.
    confirmed_at: b.confirmed ? time.now() : null,
    balances_shown: b.confirmed ? JSON.stringify(b.balances_shown || []).slice(0, 30000) : '',
  }),
  normalizeLine: (l) => ({
    item_id: str(l.item_id),
    sku: str(l.sku),
    item_name: str(l.item_name),
    qty: l.qty === '' || l.qty === undefined ? '' : Number(l.qty),
    source_bin: str(l.source_bin),
    dest_bin: str(l.dest_bin),
  }),

  // Dispatch Jev photo check (SKU & quantity match) must pass before a
  // Transfer Order can be approved. Manual Approvers may also approve when a
  // Resolver has manually resolved the Jev mismatch finding (Option B); auto-
  // approval still requires a clean Jev MATCH.
  async beforeApprove(ctx, request, lines, { isAuto = false } = {}) {
    const s = await ctx.settings();
    if (!boolSetting(s, 'to_require_dispatch_check')) return;
    const photoData = await toPhoto.list(ctx, request.ROWID);
    const ok = isAuto ? photoData.dispatch.matched : photoData.dispatch.cleared;
    if (!ok) {
      const latest = photoData.dispatch.latest_check;
      let reason = 'Jev dispatch photo check not completed';
      if (!photoData.dispatch.photos.length) reason = 'dispatch photo not uploaded';
      else if (!photoData.dispatch.is_current) reason = 'dispatch photo needs a fresh Jev verification';
      else if (latest && latest.status === 'MISMATCH') reason = `Jev dispatch photo check failed (${photoMismatchSummary(latest)} — flagged in TO Findings)`;
      else if (latest && latest.status === 'ERROR') reason = `Jev dispatch photo check failed (${latest.error_message || 'error'})`;
      throw conflict(`Cannot approve yet — ${reason}.`);
    }
  },

  async pushToZoho(ctx, request, lines, { isRetry, log }) {
    if (isRetry) {
      const existing = await ctx.zoho.findTransferByRequestNo(request);
      if (existing) {
        await log('ADOPT_EXISTING', { request_no: request.request_no }, existing, 'OK');
        return { fields: { zoho_to_id: String(existing.transfer_order_id), zoho_status: existing.status || '' } };
      }
    }
    const s = await ctx.settings();
    const [submitter, photoData] = await Promise.all([
      request.submitter_id ? ctx.db.get('users_roles', request.submitter_id) : null,
      toPhoto.list(ctx, request.ROWID).catch(() => null),
    ]);
    const extra = {
      sendCustomFields: boolSetting(s, 'to_send_custom_fields'),
      forSalesOrderId: '',
      reasonLabel: await reasonLabel(ctx, request.reason_code),
      jevSummary: formatJevReason(photoData),
      // Only sent when this submitter has been mapped to one of Zoho's fixed
      // "Created by" names (Admin > Users & Roles) — an unmapped submitter
      // just means the field is left out, not guessed at.
      zohoCreatedBy: (submitter && submitter.zoho_staff_name) || '',
    };
    // "For SO #" is a lookup in Zoho, so the number has to become an ID first.
    // A number Zoho does not know is logged and left out, never fatal.
    if (extra.sendCustomFields && request.so_number) {
      try {
        extra.forSalesOrderId = await ctx.zoho.findSalesOrderIdByNumber(request.so_number);
        if (!extra.forSalesOrderId) await log('FOR_SO_LOOKUP', { so_number: request.so_number }, { found: false }, 'MISMATCH');
      } catch (e) {
        await log('FOR_SO_LOOKUP', { so_number: request.so_number }, { error: e.message }, 'FAILED');
      }
    }
    const payload = ctx.zoho.buildTransferPayload(request, lines, await inTransitMode(ctx), extra);
    const t = await ctx.zoho.createTransfer(payload);
    await log('CREATE_TRANSFER', payload, t, 'OK');
    return { fields: { zoho_to_id: String(t.transfer_order_id), zoho_status: t.status || '' } };
  },

  async verifyInZoho(ctx, request, lines) {
    const t = await ctx.zoho.getTransfer(request.zoho_to_id);
    const inTransit = await inTransitMode(ctx);
    const expect = inTransit ? ['in_transit', 'transferred'] : ['transferred'];
    const v = compareTransfer(t, request, lines, ctx.zoho.f, expect);
    const zs = String(t.status || '').toLowerCase();
    return {
      ...v,
      // In-transit transfers stay PUSHED until the destination confirms receipt.
      status: zs === 'transferred' ? 'TRANSFERRED' : 'PUSHED',
      fields: { zoho_status: t.status || '', ...(zs === 'transferred' ? { transferred_at: time.now() } : {}) },
    };
  },
});

// TO-7 confirmation screen data: balances at source and destination.
async function preview(ctx, body) {
  const lines = (body.lines || []).filter((l) => l.item_id && Number(l.qty) > 0);
  if (!body.source_wh || !body.dest_wh || !lines.length) throw badRequest('Choose both warehouses and at least one line first.');
  const src = await sourceBalances(ctx.zoho, body.source_wh, lines);
  // The item was just read for the source balance, so this comes from the short cache.
  const out = await mapLimit(src, 4, async (b) => {
    const d = await ctx.zoho.stockOnHand(b.item_id, body.dest_wh);
    return { ...b, dest_stock_on_hand: d.stock_on_hand, source_after: b.stock_on_hand - b.requested, dest_after: d.stock_on_hand + b.requested };
  });
  return { balances: out, checked_at: time.now(), mode: (await inTransitMode(ctx)) ? 'in_transit' : 'transferred' };
}

// Destination claims receipt inside the subsystem (proposed answer to OPEN-5).
// This used to mark it TRANSFERRED immediately; it now only claims receipt —
// an Approver (not the person claiming it) has to confirm before Zoho is
// actually told markastransferred, the same two-person pattern as Approve on
// the original request. An optional photo rides along as proof.
async function confirmReceipt(ctx, requestId, { notes, photo } = {}) {
  if (!ctx.has('REQUESTER') && !ctx.has('RESOLVER') && !ctx.has('ADMIN')) throw forbidden();
  if (photo && photo.data && Buffer.byteLength(photo.data, 'base64') > 10 * 1024 * 1024) {
    throw badRequest("Photo is larger than Zoho's 10MB attachment limit.");
  }
  const first = (await service.load(ctx, requestId)).request;
  if (first.status !== 'PUSHED') throw conflict(`Only in-transit (PUSHED) transfers can have a receipt claimed (this one is ${first.status}).`);
  await service.withClaim(ctx, first, async () => {
    const { request } = await service.load(ctx, requestId);
    if (request.status !== 'PUSHED') return;
    await ctx.db.update('to_requests', request.ROWID, {
      status: 'RECEIPT_REVIEW',
      receipt_claimed_by: ctx.user.name,
      receipt_claimed_at: time.now(),
      receipt_notes: str(notes, 2000),
      receipt_photo_b64: photo && photo.data ? String(photo.data) : '',
      receipt_photo_mime: photo && photo.mime ? str(photo.mime) : '',
      receipt_photo_name: photo && photo.name ? str(photo.name) : '',
    });
    await notify(ctx, {
      roles: ['APPROVER'], exclude: [String(ctx.user.id)], type: 'TO_RECEIPT_NEEDS_APPROVAL', reference: request.request_no,
      message: `${ctx.user.name} says ${request.request_no} was received at the destination — needs an Approver to confirm.`,
    });
  });
  return service.detail(ctx, first.ROWID);
}

// An Approver confirms the receipt claim: only now does Zoho get told
// markastransferred, and the photo (if any) is pushed as an attachment.
async function approveReceipt(ctx, requestId) {
  if (!ctx.has('APPROVER')) throw forbidden();
  const first = (await service.load(ctx, requestId)).request;
  if (first.status !== 'RECEIPT_REVIEW') throw conflict(`No receipt claim is waiting on this transfer (it is ${first.status}).`);
  if (String(first.receipt_claimed_by) === String(ctx.user.name)) throw forbidden('You cannot confirm your own receipt claim.');
  const s = await ctx.settings();
  if (boolSetting(s, 'to_require_receiving_check')) {
    const photoData = await toPhoto.list(ctx, first.ROWID);
    if (!photoData.receiving.cleared) {
      const latest = photoData.receiving.latest_check;
      let reason = 'Jev receiving photo check not completed';
      if (!photoData.receiving.photos.length) reason = 'receiving photo not uploaded';
      else if (!photoData.receiving.is_current) reason = 'receiving photo needs a fresh Jev verification';
      else if (latest && latest.status === 'MISMATCH') reason = `Jev receiving photo check failed (${photoMismatchSummary(latest)} — flagged in TO Findings)`;
      else if (latest && latest.status === 'ERROR') reason = `Jev receiving photo check failed (${latest.error_message || 'error'})`;
      throw conflict(`Cannot mark as Transferred yet — ${reason}.`);
    }
  }
  await service.withClaim(ctx, first, async () => {
    const { request, lines } = await service.load(ctx, requestId);
    if (request.status !== 'RECEIPT_REVIEW') return;
    await syncReceivingReasonToZoho(ctx, request, lines);
    const sent = { zoho_to_id: request.zoho_to_id, date: time.today(), received_by: request.receipt_claimed_by, confirmed_by: ctx.user.name };
    let res;
    try {
      res = await ctx.zoho.markTransferred(request.zoho_to_id, sent.date);
    } catch (e) {
      // Keep Zoho's refusal on the request page; the claim stays in review so the Approver can try again.
      await service.logPush(ctx, request, 'MARK_TRANSFERRED', sent, { message: e.message, body: e.body }, 0, 'FAILED');
      throw e;
    }
    await service.logPush(ctx, request, 'MARK_TRANSFERRED', sent, res, 0, 'OK');
    if (request.receipt_photo_b64) {
      try {
        const up = await ctx.zoho.uploadAttachment(`/transferorders/${request.zoho_to_id}/attachment`, {
          data: request.receipt_photo_b64, mime: request.receipt_photo_mime, name: request.receipt_photo_name,
        });
        await service.logPush(ctx, request, 'UPLOAD_RECEIPT_PHOTO', { name: request.receipt_photo_name }, up, 0, 'OK');
      } catch (e) {
        // A failed attachment upload never blocks the receipt itself — the photo already lives in the subsystem.
        await service.logPush(ctx, request, 'UPLOAD_RECEIPT_PHOTO', { name: request.receipt_photo_name }, { message: e.message, body: e.body }, 0, 'FAILED');
      }
    }
    const t = await ctx.zoho.getTransfer(request.zoho_to_id);
    const ok = String(t.status || '').toLowerCase() === 'transferred';
    await ctx.db.update('to_requests', request.ROWID, {
      status: ok ? 'TRANSFERRED' : 'VERIFY_FAILED', zoho_status: t.status || '',
      transferred_at: time.now(), received_by: request.receipt_claimed_by, receipt_approved_by: ctx.user.name,
      last_error: ok ? '' : `After receipt Zoho status is ${t.status}`,
    });
    // A corrective transfer is only finished when it arrives: keep that on the
    // finding's own timeline, next to the push and verify entries.
    if (request.finding_id) {
      await ctx.db.insert('finding_actions', {
        finding_id: String(request.finding_id), user_id: String(ctx.user.id || 'system'), user_name: ctx.user.name,
        action: ok ? 'CORRECTIVE_TO_RECEIVED' : 'CORRECTIVE_TO_RECEIPT_FAILED',
        notes: `${request.request_no} received at the destination`, action_at: time.now(),
      });
    }
    await notify(ctx, {
      userIds: [request.submitter_id], type: 'TO_RECEIVED', reference: request.request_no,
      message: `${request.request_no} was received at the destination by ${request.receipt_claimed_by}, confirmed by ${ctx.user.name}.`,
    });
  });
  return service.detail(ctx, first.ROWID);
}

// An Approver sends a receipt claim back — e.g. the photo doesn't match, or
// the claim looks wrong. The transfer goes back to PUSHED so receipt can be
// claimed again; the rejection reason stays on the record either way.
async function rejectReceipt(ctx, requestId, notes) {
  if (!ctx.has('APPROVER')) throw forbidden();
  const first = (await service.load(ctx, requestId)).request;
  if (first.status !== 'RECEIPT_REVIEW') throw conflict(`No receipt claim is waiting on this transfer (it is ${first.status}).`);
  if (String(first.receipt_claimed_by) === String(ctx.user.name)) throw forbidden('You cannot reject your own receipt claim.');
  await ctx.db.update('to_requests', first.ROWID, {
    status: 'PUSHED',
    receipt_rejected_notes: str(notes, 2000),
    receipt_claimed_by: '', receipt_claimed_at: null, receipt_notes: '', receipt_photo_b64: '', receipt_photo_mime: '', receipt_photo_name: '',
  });
  await notify(ctx, {
    userIds: [first.submitter_id], type: 'TO_RECEIPT_REJECTED', reference: first.request_no,
    message: `${ctx.user.name} did not confirm the receipt claim on ${first.request_no}: ${notes || 'no reason given'}.`,
  });
  return service.detail(ctx, first.ROWID);
}

// Updates Zoho's Transfer Order Reason (`description`) right before marking it
// Transferred so Zoho records BOTH Dispatch and Receiving Jev verified results.
// Never blocks markTransferred if Zoho rejects an edit.
async function syncReceivingReasonToZoho(ctx, request, lines) {
  try {
    const photoData = await toPhoto.list(ctx, request.ROWID);
    const jevSummary = formatJevReason(photoData);
    if (!jevSummary) return;
    const s = await ctx.settings();
    const submitter = request.submitter_id ? await ctx.db.get('users_roles', request.submitter_id) : null;
    const payload = ctx.zoho.buildTransferPayload(request, lines, true, {
      sendCustomFields: boolSetting(s, 'to_send_custom_fields'),
      reasonLabel: await reasonLabel(ctx, request.reason_code),
      jevSummary,
      zohoCreatedBy: (submitter && submitter.zoho_staff_name) || '',
    });
    const res = await ctx.zoho.updateTransfer(request.zoho_to_id, payload);
    await service.logPush(ctx, request, 'UPDATE_TRANSFER_REASON', { description: payload.description }, res, 0, 'OK');
  } catch (e) {
    await service.logPush(ctx, request, 'UPDATE_TRANSFER_REASON', { zoho_to_id: request.zoho_to_id }, { message: e.message, body: e.body }, 0, 'FAILED');
  }
}

// Auto-completes an in-transit transfer once Jev receiving photo verification
// confirms every SKU and quantity matches on arrival (or once a Resolver
// manually verifies and resolves the receiving mismatch finding).
async function autoCompleteFromPhoto(ctx, requestId, { viaFindingId = '' } = {}) {
  const first = (await service.load(ctx, requestId)).request;
  if (!['PUSHED', 'RECEIPT_REVIEW'].includes(first.status)) return null;
  let outcome = null;
  const shortFid = viaFindingId ? String(viaFindingId).slice(-6) : '';
  await service.withClaim(ctx, first, async () => {
    const { request: live, lines } = await service.load(ctx, requestId);
    if (!['PUSHED', 'RECEIPT_REVIEW'].includes(live.status)) return;
    await syncReceivingReasonToZoho(ctx, live, lines);
    const actorName = ctx.user ? ctx.user.name : 'Balance Audit';
    const today = time.today();
    const payload = { zoho_to_id: live.zoho_to_id, date: today };
    let res;
    try {
      res = await ctx.zoho.markTransferred(live.zoho_to_id, today);
    } catch (e) {
      await service.logPush(ctx, live, 'MARK_TRANSFERRED', payload, { message: e.message, body: e.body }, 0, 'FAILED');
      outcome = 'failed';
      return;
    }
    await service.logPush(ctx, live, 'MARK_TRANSFERRED', payload, res, 0, 'OK');
    const t = await ctx.zoho.getTransfer(live.zoho_to_id);
    const ok = String(t.status || '').toLowerCase() === 'transferred';
    await ctx.db.update('to_requests', live.ROWID, {
      status: ok ? 'TRANSFERRED' : 'VERIFY_FAILED', zoho_status: t.status || '',
      transferred_at: time.now(), received_by: live.receipt_claimed_by || actorName,
      receipt_approved_by: shortFid ? `${actorName} (via Finding #${shortFid})` : `${actorName} (auto via Jev photo match)`,
      last_error: ok ? '' : `After receipt Zoho status is ${t.status}`,
    });
    outcome = ok ? 'transferred' : 'verify_failed';
    await notify(ctx, {
      userIds: [live.submitter_id], type: 'TO_RECEIVED', reference: live.request_no,
      message: shortFid
        ? `${live.request_no} was marked Transferred by ${actorName} upon resolving Finding #${shortFid}.`
        : `${live.request_no} was automatically marked Transferred — Jev receiving photo check matched SKU and quantity.`,
    });
  });
  return outcome;
}

module.exports = { ...service, preview, confirmReceipt, approveReceipt, rejectReceipt, autoCompleteFromPhoto };
