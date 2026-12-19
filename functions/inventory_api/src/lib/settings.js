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
  ia5_require_equal_qty: { value: 'true', help: 'IA-5: total source quantity and total target quantity must add up equal (one or more SKUs repainted into one or more target variants, net zero)' },
  ia5_max_lines: { value: '6', help: 'IA-5: a Repaint/Variant Conversion with more lines than this is still allowed but FLAGged for a manual look before approval' },
  // ---- Creator parity (the Zoho Creator "Inventory Adjustment" form and its Deluge checks) ----
  ia8_item_warehouse_check: { value: 'true', help: 'IA-8: block an item that is not enabled at the chosen warehouse in Zoho' },
  ia8_item_bin_tracking: { value: 'true', help: 'IA-8: block an item whose bin (storage location) tracking is switched off in Zoho. Only blocks when Zoho actually reports it off' },
  ia9_stock_outcome: { value: 'BLOCK', help: 'IA-9: outcome when a decrease would leave stock negative, or committed sales orders are not covered by incoming purchase orders: BLOCK, NEEDS_APPROVAL, FLAG or OFF' },
  ia10_open_po_outcome: { value: 'BLOCK', help: 'IA-10: outcome when an open purchase order on the item does not cover the adjustment: BLOCK, NEEDS_APPROVAL, FLAG or OFF' },
  ia11_intransit_outcome: { value: 'BLOCK', help: 'IA-11: outcome when the item sits on a transfer order still in transit (decreases only): BLOCK, NEEDS_APPROVAL, FLAG or OFF' },
  ia12_open_so_outcome: { value: 'BLOCK', help: 'IA-12: outcome when the item sits on an open sales order or an unshipped package (decreases only): BLOCK, NEEDS_APPROVAL, FLAG or OFF' },
  ia12_check_packages: { value: 'true', help: 'IA-12: also check packages of the sales order customer that are not shipped or delivered yet' },
  ia12_max_sales_orders: { value: '20', help: 'IA-12: most sales orders read in full per item (each one costs a Zoho call)' },
  // ---- Automated IA approval & IA Findings Inbox routing (IA-13-RISK) ----
  ia_auto_approve: { value: 'true', help: 'Automatically approve and push an Inventory Adjustment when every guardrail and risk check passes clean (0 blocks, 0 approvals, 0 flags). Any flagged or anomaly IA routes to IA Findings Inbox for manual review' },
  ia_auto_approve_cycle_only: { value: 'true', help: 'Only auto-approve Inventory Adjustments coming from dual-counted Cycle Counts (Counter + Verifier verified). Manual single-person IAs always wait for a human Approver' },
  ia_allow_bin_relocation_auto: { value: 'true', help: 'Treat same-warehouse bin relocations (same SKU -N in Bin A and +N in Bin B, net qty 0) as low-risk so they pass IA-3 without needing manual approval' },
  ia_auto_max_qty: { value: '3', help: 'IA-3 / IA-13: maximum absolute net quantity variance per SKU allowed for auto-approval on Cycle Counts (higher quantities route to IA Findings)' },
  ia_auto_max_value: { value: '5000', help: 'IA-13: maximum peso value (|net qty| x purchase rate) per SKU allowed for auto-approval — higher values route to IA Findings for manual check' },
  ia_auto_max_batch_value: { value: '15000', help: 'IA-13: maximum combined peso value across an entire IA batch allowed for auto-approval — higher batches route to IA Findings' },
  ia_auto_max_pct: { value: '20', help: 'IA-13: maximum variance percentage vs current Zoho Stock on Hand allowed for auto-approval (0 = disabled)' },
  ia_wipeout_min_soh: { value: '5', help: 'IA-13: sudden-zero / wipeout alert — if Zoho SOH is at least this many units and the adjustment brings stock to 0 or below, route to IA Findings (0 = disabled)' },
  ia_repeat_window_days: { value: '30', help: 'IA-13: look-back window (days) for detecting repeat adjustments on the same SKU and warehouse' },
  ia_repeat_max_count: { value: '3', help: 'IA-13: route to IA Findings once a SKU/warehouse reaches this many live adjustments within the repeat window (0 = disabled)' },
  ia_require_cost_on_add: { value: 'true', help: 'IA-13: route positive stock additions (+qty) to IA Findings when Zoho purchase_rate is 0 so unit cost can be set first' },
  ia_flag_drifted_count: { value: 'true', help: 'IA-13: route Cycle Count adjustments to IA Findings whenever stock moved in Zoho during the count (drifted override)' },
  ia_route_to_findings: { value: 'true', help: 'Automatically open and track IA_GUARDRAIL_BLOCKED and IA_GUARDRAIL_REVIEW items in the IA Findings Inbox whenever an IA is blocked or flagged for manual review' },
  ia_adjustment_account_id: { value: '', help: 'Zoho account ID the adjustment posts to (adjustment_account_id — e.g. Inventory Adjustment Expense). BLANK = not sent, Zoho uses its own default' },
  ia_account_options: { value: '', help: 'Account dropdown on the adjustment form, comma separated. Shown and stored locally only — Zoho has no "Account" custom field, the actual posting account is ia_adjustment_account_id. BLANK = the field is not shown' },
  ia_branch_options: { value: '', help: 'Branch dropdown on the adjustment form, comma separated. Shown and stored locally only — Zoho has no "Branch" custom field on Inventory Adjustment. BLANK = the field is not shown' },
  ia_sub_reason_options: { value: '', help: 'Sub-reason dropdown on the adjustment form, comma separated (sent as cf_sub_reason). BLANK = the field is not shown' },
  ia_sub_reason_so_value: { value: 'For SO#', help: 'The sub-reason that makes "For SO #" required. The sales order is looked up and sent as the cf_for_so custom field' },
  ia_send_custom_fields: { value: 'true', help: 'Send sub-reason and For SO # to Zoho as custom fields (cf_sub_reason, cf_for_so) — confirmed live as the only two that exist on Inventory Adjustment. Account and Branch are never sent (no such custom fields in Zoho; Account posts through the native adjustment_account_id instead). Turn off if this Zoho org does not have the two either' },
  ia_allow_value_adjustment: { value: 'false', help: 'Offer "Value Adjustment" next to "Quantity Adjustment" on the form. Quantity is what the live process uses' },
  flag_mode: { value: 'WARN', help: 'OPEN-3: what a FLAG does: WARN (warning only, logged) or APPROVAL (FLAG needs an Approver)' },
  allow_self_approval: { value: 'false', help: 'Testing override: allow an Approver to approve or reject their own requests, resolve their own TO findings, and confirm their own receipt claims. Keep false in production' },
  push_auto_retries: { value: '0', help: 'OPEN-4: automatic retries after a failed push before it becomes a manual task' },
  to_create_mode: { value: 'in_transit', help: 'OPEN-5: create Zoho Transfer Orders as in_transit (receipt confirmed in the subsystem) or transferred' },
  to_sub_reason_options: { value: '', help: 'Sub-reason dropdown on the transfer form, comma separated. BLANK = the field is not shown' },
  to_sub_reason_so_value: { value: 'For SO#', help: 'The transfer sub-reason that makes "For SO #" required' },
  to_send_custom_fields: { value: 'true', help: 'Send Sub-Reason, For SO # and Created by to Zoho as custom fields — confirmed live as cf_reason, cf_for_order and cf_create_by (different api_names than Inventory Adjustment\'s, and NOT cf_sub_reason/cf_for_so). Sub-Reason is fed from the request\'s own Reason label (a fixed Zoho dropdown); Created by only sends when the submitter has a zoho_staff_name mapped in Users & Roles' },
  to5_roundtrip_days: { value: '30', help: 'TO-5: a transfer back the other way within this many days needs approval' },
  to6_floating_days: { value: '3', help: 'TO-6: transfers still in transit after this many days are listed and notified' },
  to_auto_approve: { value: 'true', help: 'Automatically approve a Transfer Order the moment its dispatch photo matches with Jev and it passes every guardrail check clean (no block, nothing flagged for approval either), pushing it straight to Zoho without waiting for a human Approver. A TO that is blocked or has anything flagged still waits for one as usual' },
  to_require_dispatch_check: { value: 'true', help: 'Require a matching Jev (TypeSafe) dispatch photo check (SKU & quantity) before a Transfer Order can be approved' },
  to_require_receiving_check: { value: 'true', help: 'Require a matching Jev (TypeSafe) receiving photo check (SKU & quantity) before a Transfer Order can be marked as Transferred' },
  jev_match_threshold: { value: '0.7', help: 'Minimum Jev (TypeSafe) confidence score (0 to 1) required for both SKU and quantity photo checks to count as a match' },
  jev_model: { value: 'jev-latest', help: 'TypeSafe Jev model ID used for Transfer Order dispatch and receiving photo verification' },
  draft_bill_qty_basis: { value: 'received', help: 'OPEN-6: draft Bill quantity basis: received or ordered' },
  po5_bill_days: { value: '7', help: 'PO-5 (Balance Audit): received with no Bill, older than N days' },
  po5_receive_days: { value: '14', help: 'PO-5 (Balance Audit): not received, PO older than N days' },
  po_issue_hours: { value: '24', help: 'Balance Audit: PO approved but not yet marked Issued in Zoho (not yet given to the supplier), older than N hours' },
  po_bill_draft_hours: { value: '24', help: 'Balance Audit: a Bill created from a PO is still a draft in Zoho, older than N hours' },
  po_bill_followup_hours: { value: '24', help: 'A draft-Bill finding still open (no action) this many hours after it first appeared triggers a follow-up notification' },
  po_auto_draft_bill: { value: 'false', help: 'Automatically create the draft Bill for a "PO received, no Bill" finding once the PO is fully received (another system still verifies and approves the draft)' },
  po_auto_issue: { value: 'false', help: 'Automatically mark a "PO not issued" finding\'s purchase order as Issued in Zoho (given to the supplier) once it has been approved past po_issue_hours' },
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
  // ---- AI summaries (Qwen on Catalyst QuickML). Off by default: a model may
  // phrase figures the subsystem has already worked out, and nothing else. No
  // guardrail, finding, severity or Zoho write passes through it. ----
  llm_enabled: { value: 'false', help: 'Master switch for AI text. OFF means no QuickML call is ever made, whatever the settings below say' },
  llm_digest_summary: { value: 'false', help: 'Let Qwen write the opening paragraph of the morning digest from the Balance Audit figures. A failure or a timeout falls back to the plain sentence, so the digest always goes out' },
  llm_max_words: { value: '90', help: 'Longest answer asked for, in words' },
  llm_timeout_ms: { value: '8000', help: 'How long a QuickML call may take before it is abandoned and the plain text is used (milliseconds)' },
  llm_digest_runs: { value: '1', help: 'How many of the most recent Balance Audit runs the paragraph may talk about' },
  llm_explain_blocks: { value: 'true', help: 'Let the model put a guardrail refusal into plain words on the request page. The rules still decide; this only rewords what the screen already shows, and falls back to it' },
  llm_explain_findings: { value: 'true', help: 'Let the model put the What to do conclusion on a finding into plain words. The recommended action and the pre-filled form are unchanged' },
  llm_payload_style: { value: 'prompt', help: 'Request body the QuickML endpoint expects: prompt (the QuickML LLM call takes one prompt string), data-prompt, messages (chat) or input. Confirm against the sample call in the QuickML console' },
  llm_response_path: { value: '', help: 'Dot path to the answer in the endpoint\'s reply, e.g. data.output. BLANK = the usual fields are tried (choices.0.message.content, output, response, …)' },
  owner_ia: { value: '', help: 'OPEN-16: email of the IA module owner (receives IA findings)' },
  owner_to: { value: '', help: 'OPEN-16: email of the TO module owner' },
  owner_po: { value: '', help: 'OPEN-16: email of the PO module owner' },
  owner_sr: { value: '', help: 'OPEN-16: email of the SR module owner' },
  owner_so: { value: '', help: 'OPEN-16: email of the SO module owner' },
  mail_from: { value: '', help: 'Sender email verified in Catalyst Mail. Blank = in-app notifications only' },
  app_url: { value: '', help: 'Public URL of the web client, used in email links' },
  inventory_count_url: { value: 'https://item-checker-web-production.up.railway.app', help: 'URL of the Inventory Count web app embedded under Admin > Inventory Count' },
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

// A comma separated setting read as a dropdown list ("a, b, c" -> ['a','b','c']).
const listSetting = (s, key) => String(s[key] || '').split(',').map((x) => x.trim()).filter(Boolean);

// A rule whose severity an Admin can change: BLOCK, NEEDS_APPROVAL, FLAG or OFF.
function outcomeSetting(s, key, fallback = 'BLOCK') {
  const v = String(s[key] || fallback).toUpperCase().replace(/[\s-]/g, '_');
  return ['BLOCK', 'NEEDS_APPROVAL', 'FLAG', 'OFF'].includes(v) ? v : fallback;
}

module.exports = { DEFAULTS, loadSettings, numSetting, boolSetting, listSetting, outcomeSetting };
