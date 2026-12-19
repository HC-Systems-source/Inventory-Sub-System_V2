'use strict';
// Machine-to-machine bridge for the sibling Inventory Count app (Cycle Count &
// End-of-Month Count -> automated Inventory Adjustment requests).
// Every IA created here goes through the real `ia_service` + 12-rule guardrail
// engine and two-person approval workflow before anything ever reaches Zoho.
const { q, bool } = require('../lib/db');
const { badRequest, notFound } = require('../lib/errors');
const time = require('../lib/time');
const ia = require('./ia_service');
const { syncWarehousesWithCooldown } = require('./warehouse_sync');

const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
const str = (v, max = 255) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

// Max lines allowed when `submit: true` (each line runs live Zoho checks in
// IA-8..IA-12, so larger batches stay DRAFT for deliberate submission in the UI
// without risking HTTP timeouts or Zoho API rate limits).
const MAX_AUTO_SUBMIT_LINES = 25;

function makeSystemContext(ctx, createdBy) {
  const label = str(createdBy, 100);
  const sysUser = {
    id: 'SYSTEM_INV_COUNT',
    email: 'inventory-count@system.local',
    name: label ? `Inventory Count (${label})` : 'Inventory Count',
    roles: ['REQUESTER'],
    active: true,
    known: true,
  };
  return {
    req: ctx.req,
    db: ctx.db,
    zoho: ctx.zoho,
    user: sysUser,
    settings: () => ctx.settings(),
    has: (role) => sysUser.roles.includes(role),
  };
}

function pickWarehouseByName(warehouses, wantLower) {
  // Prefer active rows first so a deactivated old-org warehouse with the same name
  // (e.g. HC WH3 BAESA after switching Zoho orgs) never shadows the new org's active row.
  const activeHit = warehouses.find((w) => bool(w.active) && String(w.name || '').trim().toLowerCase() === wantLower);
  if (activeHit) return activeHit;
  return warehouses.find((w) => String(w.name || '').trim().toLowerCase() === wantLower) || null;
}

async function resolveWarehouse(ctx, warehouseName) {
  const want = str(warehouseName);
  if (!want) throw badRequest('warehouse_name is required.');
  const wantLower = want.toLowerCase();

  let warehouses = await ctx.db.queryAll('warehouses');
  let wh = pickWarehouseByName(warehouses, wantLower);

  // On-demand self-healing: if the warehouse isn't found or only an inactive old-org row
  // exists (e.g. HC WH2 SPEAKER right after moving to the new Zoho org), auto-sync from Zoho
  // once (cooldown-guarded) and retry before failing.
  if (!wh || !bool(wh.active)) {
    try {
      const syncRes = await syncWarehousesWithCooldown(ctx);
      if (!syncRes.skipped) {
        warehouses = await ctx.db.queryAll('warehouses');
        wh = pickWarehouseByName(warehouses, wantLower);
      }
    } catch (e) { /* keep original resolution result if Zoho sync fails */ }
  }

  if (!wh) throw notFound(`Warehouse "${want}" not found in Zoho / Inventory Subsystem.`);
  if (!bool(wh.active)) throw badRequest(`Warehouse "${wh.name}" is inactive in Inventory Subsystem.`);
  return {
    id: String(wh.zoho_warehouse_id),
    name: wh.name,
    active: bool(wh.active),
    bin_tracked: bool(wh.bin_tracked),
  };
}

// Exposes live IA dropdown metadata so Inventory Count's adjustment preview
// always stays aligned with IA-FORM and IA-2 rules (reason codes, picklists,
// warehouses and bin_tracked flags).
async function getMeta(ctx) {
  const [warehouses, reasons, s] = await Promise.all([
    ctx.db.queryAll('warehouses'),
    ctx.db.queryAll('reason_codes'),
    ctx.settings(),
  ]);
  const activeNames = new Set(
    warehouses.filter((w) => bool(w.active)).map((w) => String(w.name || '').trim().toLowerCase()),
  );
  // Hide deactivated old-org rows whose name is already represented by an active new-org row.
  const dedupedWarehouses = warehouses.filter(
    (w) => bool(w.active) || !activeNames.has(String(w.name || '').trim().toLowerCase()),
  );
  return {
    warehouses: dedupedWarehouses.map((w) => ({
      id: String(w.zoho_warehouse_id),
      name: w.name,
      active: bool(w.active),
      bin_tracked: bool(w.bin_tracked),
    })),
    reasons: reasons
      .filter((x) => x.module === 'IA' && bool(x.active))
      .map((x) => ({
        code: x.code,
        label: x.label,
        requires_reference: bool(x.requires_reference),
        pair_mode: bool(x.pair_mode),
      })),
    ia_fields: {
      accounts: list(s.ia_account_options),
      branches: list(s.ia_branch_options),
      sub_reasons: list(s.ia_sub_reason_options),
      sub_reason_so_value: str(s.ia_sub_reason_so_value),
      allow_value_adjustment: String(s.ia_allow_value_adjustment).toLowerCase() === 'true',
    },
    max_auto_submit_lines: MAX_AUTO_SUBMIT_LINES,
  };
}

// Reads live Zoho Stock on Hand (plus per-bin balances when bin_tracked) for
// a list of SKUs at one warehouse. Used both when capturing a Count Session's
// baseline snapshot and for the pre-post Live Drift Check.
async function stockSnapshot(ctx, body = {}) {
  const wh = await resolveWarehouse(ctx, body.warehouse_name);
  const rawSkus = Array.isArray(body.skus) ? body.skus : [];
  const skus = [...new Set(rawSkus.map((s) => str(s)).filter(Boolean))];
  if (!skus.length) throw badRequest('skus[] must contain at least one SKU.');

  const capturedAt = new Date().toISOString();
  const warehouseBins = wh.bin_tracked
    ? (await ctx.zoho.listBins(wh.id)).map((b) => ({ storage_id: b.id, bin_name: b.name, zone: b.zone }))
    : [];
  const items = [];
  const missingSkus = [];
  const failedSkus = [];
  const CHUNK = 5;

  for (let i = 0; i < skus.length; i += CHUNK) {
    const chunk = skus.slice(i, i + CHUNK);
    const settled = await Promise.all(chunk.map(async (sku) => {
      try {
        const hit = await ctx.zoho.findItemBySku(sku);
        if (!hit) return { kind: 'missing', sku };
        const [commit, fullItem] = await Promise.all([
          ctx.zoho.itemCommitments(hit.item_id, wh.id),
          ctx.zoho.getItem(hit.item_id).catch(() => null),
        ]);
        let bins = [];
        if (wh.bin_tracked && commit.found) {
          const zBins = await ctx.zoho.listBins(wh.id, hit.item_id);
          bins = zBins.map((b) => ({
            storage_id: b.id,
            bin_name: b.name,
            zone: b.zone,
            qty: Number(b.qty || 0),
          }));
        }
        return {
          kind: 'ok',
          row: {
            sku: hit.sku || sku,
            requested_sku: sku,
            zoho_item_id: hit.item_id,
            item_name: hit.name || (fullItem && fullItem.name) || '',
            warehouse: wh.name,
            warehouse_id: wh.id,
            found_at_warehouse: commit.found,
            stock_on_hand: Number(commit.stock_on_hand || 0),
            available_for_sale: Number(commit.available_for_sale || 0),
            committed_stock: Number(commit.committed || 0),
            bin_enabled: commit.bin_enabled,
            unit_cost: Number((fullItem && fullItem.purchase_rate) || hit.purchase_rate || 0),
            bins,
          },
        };
      } catch (e) {
        return { kind: 'error', sku, error: e.message || String(e) };
      }
    }));
    for (const r of settled) {
      if (r.kind === 'ok') items.push(r.row);
      else if (r.kind === 'missing') missingSkus.push(r.sku);
      else failedSkus.push({ sku: r.sku, error: r.error });
    }
  }

  return {
    captured_at: capturedAt,
    warehouse: wh,
    warehouse_bins: warehouseBins,
    items,
    missing_skus: missingSkus,
    failed_skus: failedSkus,
  };
}

// Creates a native `ia_requests` + `ia_lines` batch from verified Cycle Count
// or End-of-Month Count variances. Strictly idempotent via `idempotency_key`.
async function createIaFromCount(ctx, body = {}) {
  const idempotencyKey = str(body.idempotency_key);
  if (!idempotencyKey) throw badRequest('idempotency_key is required.');

  // Idempotency guard: if this exact count batch already created an IA, return
  // the original request cleanly instead of creating a duplicate adjustment.
  // If an earlier call saved the DRAFT and failed mid-submit (e.g. transient Zoho error),
  // retrying with submit=true completes the submission instead of leaving it stranded in DRAFT.
  const existing = (await ctx.db.query(`SELECT ROWID, request_no, status FROM ia_requests WHERE idempotency_key = ${q(idempotencyKey)}`))[0];
  if (existing) {
    const existingLines = await ctx.db.queryAll('ia_lines', `request_id = ${q(existing.ROWID)}`);
    let finalReq = existing;
    let check = null;
    let submittedNow = false;
    if (existing.status === 'DRAFT' && body.submit === true && existingLines.length > 0 && existingLines.length <= MAX_AUTO_SUBMIT_LINES) {
      const sysCtx = makeSystemContext(ctx, body.created_by);
      const submitted = await ia.submit(sysCtx, String(existing.ROWID));
      finalReq = submitted.request;
      check = submitted.check || null;
      submittedNow = true;
    }
    return {
      ok: true,
      deduplicated: true,
      request_id: String(finalReq.ROWID),
      request_no: finalReq.request_no,
      status: finalReq.status,
      submitted: submittedNow,
      deferred_submit: body.submit === true && !submittedNow && finalReq.status === 'DRAFT',
      line_count: existingLines.length,
      unresolved_lines: [],
      check_summary: check ? check.summary : null,
    };
  }

  const wh = await resolveWarehouse(ctx, body.warehouse_name);
  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  if (!rawLines.length) throw badRequest('lines[] must contain at least one variance line.');
  if (rawLines.length > 100) throw badRequest('A single IA request supports at most 100 lines — split into smaller batches.');

  const reasonCode = str(body.reason_code);
  if (!reasonCode) throw badRequest('reason_code is required.');

  // Preload all bins for this warehouse once (paginated via fixed listBins).
  const binByName = new Map();
  if (wh.bin_tracked) {
    const allBins = await ctx.zoho.listBins(wh.id);
    for (const b of allBins) binByName.set(String(b.name || '').trim().toLowerCase(), b);
  }

  // Resolve SKU -> Zoho item_id and (for bin-tracked warehouses) bin_name -> storage_id.
  // Combine duplicate (item_id, bin_id) rows so IA-FORM never rejects duplicates.
  const skuCache = new Map();
  const unresolved = [];
  const mergedByKey = new Map();

  for (const raw of rawLines) {
    const sku = str(raw.sku);
    const qty = Number(raw.qty);
    if (!sku || !Number.isFinite(qty) || qty === 0) {
      unresolved.push({ sku, bin_name: str(raw.bin_name), reason: 'SKU and non-zero numeric qty are required.' });
      continue;
    }

    let itemId = str(raw.zoho_item_id);
    let itemName = str(raw.item_name);
    if (!itemId) {
      const k = sku.toLowerCase();
      if (!skuCache.has(k)) skuCache.set(k, await ctx.zoho.findItemBySku(sku));
      const hit = skuCache.get(k);
      if (!hit) {
        unresolved.push({ sku, bin_name: str(raw.bin_name), reason: 'SKU not found in Zoho.' });
        continue;
      }
      itemId = hit.item_id;
      if (!itemName) itemName = hit.name;
    }

    let binId = '';
    let binQty = null;
    if (wh.bin_tracked) {
      const wantBin = str(raw.bin_name);
      const explicitId = str(raw.zoho_storage_id);
      if (explicitId) {
        binId = explicitId;
      } else if (wantBin) {
        const hitBin = binByName.get(wantBin.toLowerCase());
        if (!hitBin) {
          unresolved.push({ sku, bin_name: wantBin, reason: `Bin "${wantBin}" not found in Zoho under ${wh.name}.` });
          continue;
        }
        binId = hitBin.id;
      } else {
        unresolved.push({ sku, bin_name: '', reason: `${wh.name} is bin-tracked: bin_name is required.` });
        continue;
      }
      binQty = Math.abs(qty);
    }

    const mergeKey = `${itemId}|${binId}`;
    const prev = mergedByKey.get(mergeKey);
    if (prev) {
      prev.qty += qty;
      if (wh.bin_tracked) prev.bin_qty = Math.abs(prev.qty);
    } else {
      mergedByKey.set(mergeKey, {
        item_id: itemId,
        sku,
        item_name: itemName,
        qty,
        bin_id: binId,
        bin_qty: binQty,
      });
    }
  }

  const resolvedLines = [...mergedByKey.values()].filter((l) => l.qty !== 0);
  if (!resolvedLines.length) {
    throw badRequest('No resolvable lines to create an Inventory Adjustment.', { unresolved_lines: unresolved });
  }

  const sysCtx = makeSystemContext(ctx, body.created_by);
  const wantAutoSubmit = body.submit === true && resolvedLines.length <= MAX_AUTO_SUBMIT_LINES;

  // Save as DRAFT first through the real ia_service, stamp idempotency_key,
  // then optionally submit so all 12 IA guardrails run live.
  const saved = await ia.save(sysCtx, null, {
    warehouse_id: wh.id,
    reason_code: reasonCode,
    sub_reason: str(body.sub_reason),
    so_number: str(body.so_number, 100),
    account_label: str(body.account_label),
    branch: str(body.branch),
    adjustment_type: 'quantity',
    adjustment_date: str(body.adjustment_date) || time.today(),
    reference_no: str(body.reference_no),
    notes: str(body.notes, 5000),
    lines: resolvedLines,
    submit: false,
  });

  const hasDrifted = body.has_drifted_lines === true || rawLines.some((l) => l && l.drifted === true);
  const sourceFlags = hasDrifted ? 'cycle_count,drifted' : 'cycle_count';
  const requestId = String(saved.request.ROWID);
  try {
    await ctx.db.update('ia_requests', requestId, { idempotency_key: idempotencyKey, source_flags: sourceFlags });
  } catch (e) {
    // Concurrent duplicate request race: another caller claimed the same idempotency_key between
    // our initial SELECT and this UPDATE. Clean up our orphan DRAFT and return the winner.
    if (e && (e.code === '23505' || /idempotency_key|duplicate key/i.test(e.message || ''))) {
      await ctx.db.deleteMany('ia_lines', (saved.lines || []).map((l) => l.ROWID)).catch(() => {});
      await ctx.db.deleteMany('ia_requests', [requestId]).catch(() => {});
      const winner = (await ctx.db.query(`SELECT ROWID, request_no, status FROM ia_requests WHERE idempotency_key = ${q(idempotencyKey)}`))[0];
      if (winner) {
        const wLines = await ctx.db.queryAll('ia_lines', `request_id = ${q(winner.ROWID)}`);
        return {
          ok: true,
          deduplicated: true,
          request_id: String(winner.ROWID),
          request_no: winner.request_no,
          status: winner.status,
          line_count: wLines.length,
          unresolved_lines: [],
        };
      }
    }
    throw e;
  }

  let finalDetail = saved;
  let check = null;
  if (wantAutoSubmit) {
    const submitted = await ia.submit(sysCtx, requestId);
    finalDetail = submitted;
    check = submitted.check || null;
  }

  return {
    ok: true,
    deduplicated: false,
    request_id: requestId,
    request_no: finalDetail.request.request_no,
    status: finalDetail.request.status,
    submitted: wantAutoSubmit,
    auto_approved: ['APPROVED', 'PUSHED', 'VERIFIED'].includes(finalDetail.request.status),
    deferred_submit: body.submit === true && !wantAutoSubmit,
    line_count: resolvedLines.length,
    unresolved_lines: unresolved,
    check_summary: check ? check.summary : null,
  };
}

module.exports = { getMeta, stockSnapshot, createIaFromCount, MAX_AUTO_SUBMIT_LINES };
