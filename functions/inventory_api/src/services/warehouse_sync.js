'use strict';
// Shared Zoho warehouse/location sync service.
// Used by:
//   1. Admin -> Warehouses -> Sync (POST /api/admin/warehouses/sync)
//   2. Startup org-change hook (index.js) — automatically syncs whenever ZOHO_ORG_ID changes
//   3. On-demand self-healing in inventory_count_bridge.js — auto-syncs if a requested warehouse
//      (e.g. HC WH2 SPEAKER after cutover) isn't active in the local warehouses table yet.
const { q, bool } = require('../lib/db');
const config = require('../lib/config');

const LAST_ORG_SETTING_KEY = 'last_synced_zoho_org_id';
let inFlightSync = null;
let lastAutoSyncAt = 0;

async function recordSyncedOrg(db, orgId) {
  if (!orgId) return;
  try {
    const existing = (await db.query(`SELECT ROWID FROM settings WHERE setting_key = ${q(LAST_ORG_SETTING_KEY)}`))[0];
    if (existing) {
      await db.update('settings', existing.ROWID, { setting_value: String(orgId) });
    } else {
      await db.insert('settings', { setting_key: LAST_ORG_SETTING_KEY, setting_value: String(orgId) });
    }
  } catch (e) { /* non-fatal bookkeeping */ }
}

async function runSyncOnce(ctx) {
  const zohoList = await ctx.zoho.listWarehouses();
  const rows = await ctx.db.queryAll('warehouses');
  const byId = new Map(rows.map((w) => [String(w.zoho_warehouse_id), w]));
  let created = 0;
  let updated = 0;
  for (const w of zohoList) {
    let hasBins = false;
    try {
      hasBins = (await ctx.zoho.listBins(w.zoho_warehouse_id)).length > 0;
    } catch (e) { /* key cannot read bins: leave as is */ }
    const isPrimary = Boolean(w.raw && (w.raw.is_primary === true || w.raw.is_org_level_primary === true));
    const cur = byId.get(String(w.zoho_warehouse_id));
    if (cur) {
      await ctx.db.update('warehouses', cur.ROWID, {
        name: w.name,
        active: w.active,
        is_primary: isPrimary,
        ...(hasBins ? { bin_tracked: true } : {}),
      });
      updated++;
    } else {
      await ctx.db.insert('warehouses', {
        zoho_warehouse_id: String(w.zoho_warehouse_id),
        name: w.name,
        active: w.active,
        is_primary: isPrimary,
        bin_tracked: hasBins,
      });
      created++;
    }
  }
  const zohoIds = new Set(zohoList.map((w) => String(w.zoho_warehouse_id)));
  let deactivated = 0;
  for (const w of rows) {
    if (!zohoIds.has(String(w.zoho_warehouse_id)) && bool(w.active)) {
      await ctx.db.update('warehouses', w.ROWID, { active: false });
      deactivated++;
    }
  }
  const orgId = String(config.zohoOrgId() || '').trim();
  await recordSyncedOrg(ctx.db, orgId);
  lastAutoSyncAt = Date.now();
  return { created, updated, deactivated, zoho_count: zohoList.length, org_id: orgId };
}

// Deduplicates concurrent sync calls so parallel requests share one Zoho fetch.
function syncWarehouses(ctx) {
  if (!inFlightSync) {
    inFlightSync = runSyncOnce(ctx).finally(() => { inFlightSync = null; });
  }
  return inFlightSync;
}

// Cooldown-guarded sync for on-demand self-healing (prevents typo warehouse names
// from hammering Zoho on every request).
async function syncWarehousesWithCooldown(ctx, cooldownMs = 60000) {
  if (Date.now() - lastAutoSyncAt < cooldownMs && !inFlightSync) {
    return { skipped: true, reason: 'cooldown' };
  }
  return syncWarehouses(ctx);
}

// Called on server boot: automatically syncs warehouses whenever ZOHO_ORG_ID
// changed (e.g. moving from the old Zoho org to the new Zoho 2.0 org) or when
// the warehouses table is empty.
async function syncWarehousesIfOrgChanged(ctx) {
  const orgId = String(config.zohoOrgId() || '').trim();
  if (!orgId) return { skipped: true, reason: 'no_zoho_org_id' };
  const [settingRow, existingWarehouses] = await Promise.all([
    ctx.db.query(`SELECT setting_value FROM settings WHERE setting_key = ${q(LAST_ORG_SETTING_KEY)}`).then((r) => r[0] || null),
    ctx.db.queryAll('warehouses'),
  ]);
  const lastOrg = settingRow ? String(settingRow.setting_value || '').trim() : '';
  if (lastOrg === orgId && existingWarehouses.length > 0) {
    return { skipped: true, reason: 'already_synced_for_org', org_id: orgId };
  }
  return syncWarehouses(ctx);
}

// Exposed for tests only
function _resetStateForTest() {
  inFlightSync = null;
  lastAutoSyncAt = 0;
}

module.exports = {
  syncWarehouses,
  syncWarehousesWithCooldown,
  syncWarehousesIfOrgChanged,
  LAST_ORG_SETTING_KEY,
  _resetStateForTest,
};
