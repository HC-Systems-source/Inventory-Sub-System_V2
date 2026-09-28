'use strict';
// Checks and lookups shared by the IA and TO rule sets.
const { q, inList, idList, bool } = require('../lib/db');
const { boolSetting } = require('../lib/settings');
const { pass, block } = require('./engine');

const OPEN_FINDING = ['OPEN', 'IN_PROGRESS', 'DRAFT_CREATED', 'REOPENED'];

async function warehouseMap(rctx) {
  if (!rctx.cache.warehouses) {
    const rows = await rctx.ctx.db.queryAll('warehouses');
    rctx.cache.warehouses = new Map(rows.map((w) => [String(w.zoho_warehouse_id), w]));
  }
  return rctx.cache.warehouses;
}

async function reasonRow(rctx, module) {
  const key = `reason_${module}`;
  if (rctx.cache[key] === undefined) {
    const rows = await rctx.ctx.db.query(
      `SELECT * FROM reason_codes WHERE module = ${q(module)} AND code = ${q(rctx.request.reason_code)}`,
    );
    rctx.cache[key] = rows[0] || null;
  }
  return rctx.cache[key];
}

// SKU lock (architecture Section 10.6). pairsFn(rctx) -> [{item_id, sku, warehouse_id}]
function skuLockRule(pairsFn) {
  return {
    id: 'SKU-LOCK',
    name: 'SKU lock (open blocking finding)',
    stage: 'LOCK',
    phases: ['SUBMIT', 'PRE_PUSH'],
    async run(rctx) {
      const pairs = pairsFn(rctx);
      const itemIds = pairs.map((p) => p.item_id);
      const skus = pairs.map((p) => p.sku).filter(Boolean);
      const rows = await rctx.ctx.db.query(
        `SELECT * FROM findings WHERE blocks_sku = true AND status IN ${inList(OPEN_FINDING)} AND (item_id IN ${inList(itemIds)} OR sku IN ${inList(skus)})`,
      );
      const allowThrough = boolSetting(rctx.s, 'corrective_through_lock');
      const hits = rows.filter((f) => {
        const wh = String(f.warehouse_id || '');
        const matches = pairs.some((p) => (String(f.item_id) === String(p.item_id) || (f.sku && f.sku === p.sku))
          && (!wh || wh === String(p.warehouse_id)));
        const ownFix = allowThrough && rctx.request.finding_id && String(rctx.request.finding_id) === String(f.ROWID);
        return matches && !ownFix;
      });
      if (!hits.length) return pass('No open finding locks these SKUs', { checked: pairs });
      return block(
        `SKU locked by open finding(s): ${hits.map((f) => `${f.sku || f.item_id} — ${f.finding_type} (#${f.ROWID})`).join('; ')}. Resolve the finding first, or start the correction from inside the finding.`,
        { findings: hits.map((f) => ({ id: f.ROWID, type: f.finding_type, sku: f.sku, warehouse_id: f.warehouse_id })) },
      );
    },
  };
}

// Loads other requests (same module) that touch any of the given items.
async function relatedRequests(rctx, { table, linesTable, itemIds, statuses, since }) {
  const db = rctx.ctx.db;
  const lines = await db.queryAll(linesTable, `item_id IN ${inList(itemIds)}`);
  const reqIds = [...new Set(lines.map((l) => String(l.request_id)))].filter((id) => id !== String(rctx.request.ROWID));
  if (!reqIds.length) return [];
  const conds = [`ROWID IN ${idList(reqIds)}`];
  if (statuses) conds.push(`status IN ${inList(statuses)}`);
  if (since) conds.push(`submitted_at >= ${q(since)}`);
  const reqs = await db.queryAll(table, conds.join(' AND '));
  return reqs.map((r) => ({ ...r, lines: lines.filter((l) => String(l.request_id) === String(r.ROWID)) }));
}

module.exports = { OPEN_FINDING, warehouseMap, reasonRow, skuLockRule, relatedRequests, bool };
