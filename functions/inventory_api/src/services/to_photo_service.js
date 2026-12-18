'use strict';
// Multi-photo upload + Jev (TypeSafe) SKU & quantity verification for Transfer
// Orders, at both stages:
//   - dispatch:  checked before the TO can be approved
//   - receiving: checked before the TO can be marked as Transferred
//
// Any SKU or quantity mismatch reported by Jev is flagged into the TO module's
// Findings Inbox (and auto-resolved if a later check matches).
const { q, inList } = require('../lib/db');
const time = require('../lib/time');
const { forbidden, conflict, badRequest, notFound } = require('../lib/errors');
const { OPEN_FINDING } = require('../guardrails/common');
const jev = require('../lib/jev');
const findings = require('./findings_service');

const STAGES = ['dispatch', 'receiving'];
const FINDING_TYPE = {
  dispatch: 'TO_PHOTO_DISPATCH_MISMATCH',
  receiving: 'TO_PHOTO_RECEIVING_MISMATCH',
};
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_PHOTOS_PER_STAGE = 12;

const canHandle = (ctx) => ctx.has('REQUESTER') || ctx.has('RESOLVER') || ctx.has('ADMIN');

function dedupKeyFor(stage, requestRowId, sku) {
  return [FINDING_TYPE[stage], 'TO_REQUEST', String(requestRowId), sku, ''].join('|');
}

function parseJson(raw, fallback) {
  if (!raw) return fallback;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

async function loadRequest(ctx, requestId) {
  const request = await ctx.db.get('to_requests', requestId);
  if (!request) throw notFound();
  const lines = await ctx.db.queryAll('to_lines', `request_id = ${q(request.ROWID)}`);
  return { request, lines };
}

function sortAsc(rows, field) {
  return rows.slice().sort((a, b) => String(a[field] || '').localeCompare(String(b[field] || ''))
    || (String(a.ROWID).length - String(b.ROWID).length) || String(a.ROWID).localeCompare(String(b.ROWID)));
}

function formatCheck(row) {
  if (!row) return null;
  return {
    ROWID: row.ROWID,
    stage: row.stage,
    status: row.status,
    photo_count: Number(row.photo_count || 0),
    photo_ids: parseJson(row.photo_ids, []),
    results: parseJson(row.results, []),
    model: row.model || '',
    error_message: row.error_message || '',
    checked_by: row.checked_by || '',
    checked_at: row.checked_at || '',
  };
}

function stageSummary(photos, checks, stageFindings = []) {
  const orderedPhotos = sortAsc(photos, 'uploaded_at');
  const orderedChecks = sortAsc(checks, 'checked_at').map(formatCheck);
  const latest = orderedChecks.length ? orderedChecks[orderedChecks.length - 1] : null;
  const currentIds = orderedPhotos.map((p) => String(p.ROWID));
  // A check is "current" only if it evaluated the exact set of photos currently
  // on this stage (uploading or removing a photo requires a fresh check).
  const isCurrent = !!latest
    && latest.photo_ids.length === currentIds.length
    && latest.photo_ids.every((id, i) => String(id) === currentIds[i]);
  const matched = isCurrent && latest.status === 'MATCH';

  // Option B: if Jev flagged a MISMATCH on the current photos, a Resolver who
  // physically verified the items and resolved every open mismatch finding
  // unlocks the TO for a human Approver (without auto-approving it).
  let resolvedOverride = false;
  let resolvedFindings = [];
  if (isCurrent && latest.status === 'MISMATCH') {
    const mismatched = (latest.results || []).filter((x) => !x.matched);
    if (mismatched.length) {
      const bySku = new Map();
      for (const f of stageFindings) {
        const cur = bySku.get(f.sku);
        if (!cur || String(f.resolved_at || f.last_seen || '') > String(cur.resolved_at || cur.last_seen || '')) {
          bySku.set(f.sku, f);
        }
      }
      const hits = mismatched.map((x) => bySku.get(x.sku)).filter((f) => f
        && ['RESOLVED', 'RESOLVED_VERIFIED'].includes(f.status)
        && String(f.resolved_at || '') >= String(latest.checked_at || ''));
      if (hits.length === mismatched.length) {
        resolvedOverride = true;
        resolvedFindings = hits.map((f) => ({
          ROWID: f.ROWID, sku: f.sku, assigned_to: f.assigned_to || '', resolved_at: f.resolved_at || '',
        }));
      }
    }
  }

  return {
    photos: orderedPhotos,
    latest_check: latest,
    checks: orderedChecks,
    is_current: isCurrent,
    matched,
    resolved_override: resolvedOverride,
    resolved_findings: resolvedFindings,
    cleared: matched || resolvedOverride,
  };
}

async function list(ctx, requestId) {
  const { request } = await loadRequest(ctx, requestId);
  const [photos, checks, allFindings] = await Promise.all([
    ctx.db.queryAll('to_photos', `request_id = ${q(request.ROWID)}`),
    ctx.db.queryAll('to_photo_checks', `request_id = ${q(request.ROWID)}`),
    ctx.db.queryAll('findings', `reference_type = 'TO_REQUEST' AND reference_id = ${q(request.ROWID)}`),
  ]);
  const byStage = (stage) => stageSummary(
    photos.filter((p) => p.stage === stage),
    checks.filter((c) => c.stage === stage),
    allFindings.filter((f) => f.finding_type === FINDING_TYPE[stage]),
  );
  return {
    request_no: request.request_no,
    jev_configured: jev.configured(),
    dispatch: byStage('dispatch'),
    receiving: byStage('receiving'),
  };
}

// Reconcile Jev per-SKU results with the TO Findings Inbox: flag mismatches,
// auto-resolve any earlier mismatch finding whose SKU now matches.
async function syncFindings(ctx, request, stage, results, photoCount) {
  const findingType = FINDING_TYPE[stage];
  const keys = results.map((r) => dedupKeyFor(stage, request.ROWID, r.sku));
  const existing = keys.length ? await ctx.db.queryAll('findings', `dedup_key IN ${inList(keys)}`) : [];
  const byKey = new Map(existing.map((e) => [e.dedup_key, e]));
  const toFlag = [];
  for (const r of results) {
    const open = byKey.get(dedupKeyFor(stage, request.ROWID, r.sku));
    if (!r.matched) {
      const reasons = [];
      if (!r.sku_match) reasons.push(`SKU label did not match (${Math.round(r.sku_prob * 100)}%)`);
      if (!r.qty_match) reasons.push(`visible quantity did not match expected ${r.expected_qty} (${Math.round(r.qty_prob * 100)}%)`);
      toFlag.push({
        dedup_key: dedupKeyFor(stage, request.ROWID, r.sku),
        module: 'TO',
        finding_type: findingType,
        reference_type: 'TO_REQUEST',
        reference_id: String(request.ROWID),
        reference_no: request.request_no,
        sku: r.sku,
        item_id: '',
        warehouse_id: stage === 'dispatch' ? String(request.source_wh || '') : String(request.dest_wh || ''),
        evidence: JSON.stringify({
          stage,
          sku: r.sku,
          item_name: r.item_name,
          expected_qty: r.expected_qty,
          sku_prob: r.sku_prob,
          qty_prob: r.qty_prob,
          sku_match: r.sku_match,
          qty_match: r.qty_match,
          photo_count: photoCount,
          message: `Jev ${stage} photo check mismatch for ${r.sku}: ${reasons.join('; ')}.`,
        }),
        suggested_action: stage === 'dispatch'
          ? 'Re-check the packed items/labels and upload clear dispatch photos matching the TO SKU and quantity before approval.'
          : 'Inspect the arrived items against the transfer order and upload clear receiving photos showing the matching SKU and quantity.',
        blocks_sku: false,
      });
    } else if (open && OPEN_FINDING.includes(open.status)) {
      await ctx.db.update('findings', open.ROWID, { status: 'RESOLVED', resolved_at: time.now() });
      await findings.addAction(ctx, open, 'AUTO_RESOLVED', `Jev ${stage} photo check now matches for ${r.sku} (SKU ${Math.round(r.sku_prob * 100)}%, qty ${Math.round(r.qty_prob * 100)}%).`);
    }
  }
  if (toFlag.length) {
    await findings.ingest(ctx, { run_id: `TO-JEV-${request.ROWID}-${stage}-${Date.now()}`, findings: toFlag });
  }
  return toFlag.length;
}

async function check(ctx, requestId, stage) {
  if (!canHandle(ctx)) throw forbidden();
  if (!STAGES.includes(stage)) throw badRequest('stage must be "dispatch" or "receiving".');
  const { request, lines } = await loadRequest(ctx, requestId);
  const photos = sortAsc(
    (await ctx.db.queryAll('to_photos', `request_id = ${q(request.ROWID)}`)).filter((p) => p.stage === stage),
    'uploaded_at',
  );
  if (!photos.length) throw conflict(`Upload at least one ${stage} photo before running Jev verification.`);

  const photoIds = photos.map((p) => String(p.ROWID));
  const actor = ctx.user ? ctx.user.name : 'system';
  const now = time.now();

  let checkRow;
  let mismatches = 0;
  let autoApproved = null;
  let autoCompleted = null;
  try {
    const out = await jev.verifyPhotos(ctx, { request, lines, stage, photos });
    const status = out.matched ? 'MATCH' : 'MISMATCH';
    checkRow = await ctx.db.insert('to_photo_checks', {
      request_id: String(request.ROWID),
      stage,
      status,
      photo_count: photos.length,
      photo_ids: JSON.stringify(photoIds),
      results: JSON.stringify(out.results),
      model: out.model,
      error_message: '',
      checked_by: actor,
      checked_at: now,
    });
    mismatches = await syncFindings(ctx, request, stage, out.results, photos.length);
    if (stage === 'dispatch' && out.matched) {
      const to = require('./to_service');
      autoApproved = await to.tryAutoApprove(ctx, request.ROWID);
    }
    if (stage === 'receiving' && out.matched) {
      const to = require('./to_service');
      autoCompleted = await to.autoCompleteFromPhoto(ctx, request.ROWID);
    }
  } catch (e) {
    checkRow = await ctx.db.insert('to_photo_checks', {
      request_id: String(request.ROWID),
      stage,
      status: 'ERROR',
      photo_count: photos.length,
      photo_ids: JSON.stringify(photoIds),
      results: '[]',
      model: '',
      error_message: String(e.message || e).slice(0, 2000),
      checked_by: actor,
      checked_at: now,
    });
  }

  return {
    ...(await list(ctx, requestId)),
    check: formatCheck(checkRow),
    mismatches,
    auto_approved: autoApproved,
    auto_completed: autoCompleted,
  };
}

async function upload(ctx, requestId, stage, photos, { runCheck = true } = {}) {
  if (!canHandle(ctx)) throw forbidden();
  if (!STAGES.includes(stage)) throw badRequest('stage must be "dispatch" or "receiving".');
  const { request } = await loadRequest(ctx, requestId);
  if (stage === 'dispatch' && !['DRAFT', 'BLOCKED', 'PENDING_APPROVAL'].includes(request.status)) {
    throw conflict(`Dispatch photos can only be added before approval (this transfer is ${request.status}).`);
  }
  if (stage === 'receiving' && !['PUSHED', 'RECEIPT_REVIEW'].includes(request.status)) {
    throw conflict(`Receiving photos can only be added while the transfer is in transit (this transfer is ${request.status}).`);
  }
  const incoming = Array.isArray(photos) ? photos : (photos ? [photos] : []);
  if (!incoming.length) throw badRequest('At least one photo is required.');

  const existing = (await ctx.db.queryAll('to_photos', `request_id = ${q(request.ROWID)}`)).filter((p) => p.stage === stage);
  if (existing.length + incoming.length > MAX_PHOTOS_PER_STAGE) {
    throw badRequest(`At most ${MAX_PHOTOS_PER_STAGE} photos are allowed per stage.`);
  }

  const now = time.now();
  const inserts = [];
  for (const p of incoming) {
    const rawB64 = String((p && p.data) || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!rawB64) throw badRequest('Photo data is required.');
    if (Buffer.byteLength(rawB64, 'base64') > MAX_PHOTO_BYTES) {
      throw badRequest(`Photo "${(p && p.name) || 'image'}" is larger than 10MB.`);
    }
    const fmt = jev.imageFormat(p && p.mime, p && p.name);
    if (!fmt) throw badRequest(`Photo "${(p && p.name) || 'image'}" must be a JPEG or PNG image.`);
    inserts.push({
      request_id: String(request.ROWID),
      stage,
      photo_b64: rawB64,
      photo_mime: fmt === 'png' ? 'image/png' : 'image/jpeg',
      photo_name: String((p && p.name) || `photo.${fmt}`).slice(0, 255),
      uploaded_by: ctx.user ? ctx.user.name : 'system',
      uploaded_at: now,
    });
  }
  await ctx.db.insertMany('to_photos', inserts);

  if (runCheck) return check(ctx, requestId, stage);
  return list(ctx, requestId);
}

async function removePhoto(ctx, requestId, photoId) {
  if (!canHandle(ctx)) throw forbidden();
  const { request } = await loadRequest(ctx, requestId);
  const photo = await ctx.db.get('to_photos', photoId);
  if (!photo || String(photo.request_id) !== String(request.ROWID)) throw notFound();
  if (photo.stage === 'dispatch' && !['DRAFT', 'BLOCKED', 'PENDING_APPROVAL'].includes(request.status)) {
    throw conflict('Dispatch photos cannot be removed after approval.');
  }
  if (photo.stage === 'receiving' && !['PUSHED', 'RECEIPT_REVIEW'].includes(request.status)) {
    throw conflict('Receiving photos cannot be removed once the transfer is completed.');
  }
  await ctx.db.deleteMany('to_photos', [photo.ROWID]);
  return list(ctx, requestId);
}

async function isStageMatched(ctx, requestId, stage) {
  const data = await list(ctx, requestId);
  return data[stage].matched;
}

module.exports = { STAGES, FINDING_TYPE, list, upload, check, removePhoto, isStageMatched };
