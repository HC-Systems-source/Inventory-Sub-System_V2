'use strict';
// Clears the rows left behind by a Zoho organization the subsystem no longer
// points at. A test org's premium trial runs about 14 days, so the org gets
// replaced from time to time (setup/NEW_TEST_ORG.md), and a new org issues
// brand new location and item ids. Every stored request, finding and audit row
// then refers to ids Zoho has never heard of: the findings cannot be resolved
// against Zoho any more, and their SKU locks still block the SKUs they named.
//
// Four tables are never touched, because they survive an org change:
//   users_roles, settings, reason_codes, warehouses
// warehouses is re-pointed by Admin -> Warehouses -> Sync, which inserts the
// new locations and deactivates the old org's rows by itself.

// Order matters only for reading clearly in the answer; every row goes.
const TABLES = [
  'ia_requests', 'ia_lines', 'to_requests', 'to_lines', 'to_qr_labels', 'to_photos', 'to_photo_checks',
  'findings', 'finding_actions',
  'guardrail_audit_log', 'zoho_push_log',
  'notifications', 'balance_audit_runs',
];

const KEPT = ['users_roles', 'settings', 'reason_codes', 'warehouses'];

async function reset(ctx, { apply = false } = {}) {
  const { db } = ctx;
  const out = { applied: !!apply, kept: KEPT, tables: {}, rows: 0 };

  for (const table of TABLES) {
    const rows = await db.queryAll(table);
    out.tables[table] = rows.length;
    out.rows += rows.length;
    if (apply && rows.length) await db.deleteMany(table, rows.map((r) => r.ROWID));
  }

  // Warehouses are kept, but a row whose Zoho id is gone is worth naming: it is
  // what Admin -> Warehouses -> Sync is there to deactivate.
  try {
    const live = new Set((await ctx.zoho.listWarehouses()).map((w) => String(w.zoho_warehouse_id)));
    out.warehouses_not_in_zoho = (await db.queryAll('warehouses'))
      .filter((w) => !live.has(String(w.zoho_warehouse_id)))
      .map((w) => ({ name: w.name, zoho_warehouse_id: w.zoho_warehouse_id, active: w.active }));
    out.note = out.warehouses_not_in_zoho.length
      ? 'Run Admin -> Warehouses -> Sync: the warehouse rows listed here are not in this Zoho organization.'
      : 'Every warehouse row matches this Zoho organization.';
  } catch (e) {
    out.note = 'Warehouse rows were not checked against Zoho: ' + e.message;
  }

  if (!apply) out.note = 'Nothing was deleted — this is the count only. Add apply=yes to delete. ' + (out.note || '');
  return out;
}

module.exports = { reset, TABLES, KEPT };
