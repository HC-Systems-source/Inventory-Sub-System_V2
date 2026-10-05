'use strict';
// Thresholds and module owners live in the `settings` table so they can be
// changed without a rebuild (architecture Section 6). DEFAULTS apply until an
// Admin saves a value. Items tagged OPEN-n match Section 17 of the architecture
// document — the default shown is the document's proposed default, or a
// fail-safe where the document proposes none.

const DEFAULTS = {
  ia1_lookback_days: { value: '3', help: 'IA-1: days of adjustment history checked for a disguised transfer' },
  ia3_qty_threshold: { value: '', help: 'IA-3 (OPEN-1): quantity above which an adjustment needs approval. BLANK = every adjustment needs approval (fail-safe until a number is set)' },
  ia4_pending_outcome: { value: 'BLOCK', help: 'IA-4 (OPEN-2): outcome when a pending adjustment already exists for the same item/warehouse: BLOCK or NEEDS_APPROVAL' },
  ia4_recent_hours: { value: '24', help: 'IA-4: a prior adjustment within this many hours needs approval' },
  ia5_require_equal_qty: { value: 'true', help: 'IA-5: source and target quantity must be equal (one unit repainted = one unit of the target variant)' },
  flag_mode: { value: 'WARN', help: 'OPEN-3: what a FLAG does: WARN (warning only, logged) or APPROVAL (FLAG needs an Approver)' },
  push_auto_retries: { value: '0', help: 'OPEN-4: automatic retries after a failed push before it becomes a manual task' },
  to_create_mode: { value: 'in_transit', help: 'OPEN-5: create Zoho Transfer Orders as in_transit (receipt confirmed in the subsystem) or transferred' },
  to5_roundtrip_days: { value: '30', help: 'TO-5: a transfer back the other way within this many days needs approval' },
  to6_floating_days: { value: '3', help: 'TO-6: transfers still in transit after this many days are listed and notified' },
  draft_bill_qty_basis: { value: 'received', help: 'OPEN-6: draft Bill quantity basis: received or ordered' },
  po5_bill_days: { value: '7', help: 'PO-5 (Balance Audit): received with no Bill, older than N days' },
  po5_receive_days: { value: '14', help: 'PO-5 (Balance Audit): not received, PO older than N days' },
  sr2_days: { value: '7', help: 'SR-2 (OPEN-7, Balance Audit): Sales Return with no Credit Note older than N days' },
  preorder_days: { value: '150', help: 'Balance Audit pre-order overdue window (days)' },
  negative_stock_preorder_aware: { value: 'true', help: 'Balance Audit: a negative stock level is not reported while an open pre-order purchase order covers the shortfall' },
  phantom_outside_subsystem: { value: 'true', help: 'Balance Audit: report a posted Zoho adjustment that did not come from this subsystem (no IA-… reference) as a Phantom Adjustment' },
  phantom_ignore_before: { value: '', help: 'Balance Audit: ignore Zoho adjustments dated before this day (YYYY-MM-DD) — set it to the go-live date. BLANK = the whole scan window' },
  phantom_min_qty: { value: '0', help: 'Balance Audit: smallest adjusted quantity that counts as a Phantom Adjustment. 0 = any quantity' },
  receipt_over_tolerance: { value: '0', help: 'Balance Audit: units received above the ordered quantity before a purchase order line is reported as a duplicate receipt' },
  discrepancy_sum_check: { value: 'true', help: 'Balance Audit: report an item whose warehouse quantities do not add up to its total in Zoho' },
  discrepancy_bin_check: { value: 'false', help: 'Balance Audit: compare each warehouse total with the sum of its bins (needs the wider Zoho scope for bins)' },
  auto_resolve_on_recheck: { value: 'true', help: 'OPEN-14: a finding no longer detected on the next run is marked RESOLVED_VERIFIED automatically' },
  corrective_through_lock: { value: 'true', help: 'OPEN-13: a corrective IA/TO started from a finding may pass that finding\'s SKU lock' },
  corrective_reason_ia: { value: '', help: 'Reason code filled in on a corrective adjustment the system recommends from a finding. BLANK = filled in only when there is a single adjustment reason' },
  corrective_reason_to: { value: '', help: 'Reason code filled in on a corrective transfer the system recommends from a finding. BLANK = filled in only when there is a single transfer reason' },
  zoho_send_bins: { value: 'false', help: 'Send bin data in the Zoho payload. Turn on only after the bin payload is verified on the test org' },
  owner_ia: { value: '', help: 'OPEN-16: email of the IA module owner (receives IA findings)' },
  owner_to: { value: '', help: 'OPEN-16: email of the TO module owner' },
  owner_po: { value: '', help: 'OPEN-16: email of the PO module owner' },
  owner_sr: { value: '', help: 'OPEN-16: email of the SR module owner' },
  mail_from: { value: '', help: 'Sender email verified in Catalyst Mail. Blank = in-app notifications only' },
  app_url: { value: '', help: 'Public URL of the web client, used in email links' },
};

async function loadSettings(db) {
  const rows = await db.queryAll('settings');
  const out = {};
  for (const [k, d] of Object.entries(DEFAULTS)) out[k] = d.value;
  const rowIds = {};
  for (const r of rows) {
    out[r.setting_key] = r.setting_value === null || r.setting_value === undefined ? '' : String(r.setting_value);
    rowIds[r.setting_key] = r.ROWID;
  }
  return { values: out, rowIds };
}

function numSetting(s, key) {
  const v = s[key];
  if (v === '' || v === undefined || v === null) return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

const boolSetting = (s, key) => String(s[key]).toLowerCase() === 'true';

module.exports = { DEFAULTS, loadSettings, numSetting, boolSetting };
