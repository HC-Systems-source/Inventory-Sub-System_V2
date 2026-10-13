# DataStore Tables — create these in the Catalyst console

> Generated from `functions/inventory_api/src/schema.js`. Do not edit by hand — run `node setup/gen_schema_doc.js`.

For every table: **Catalyst console → your project → Cloud Scale → Data Store → Create Table**, type the table name exactly, then add each column with **New Column**.
Use exactly these names (lowercase, underscores). ROWID, CREATORID, CREATEDTIME and MODIFIEDTIME are added by Catalyst automatically — do not add them.

Column settings: leave **Mandatory** and **Unique** OFF for every column. For Boolean columns set **Default value = false**. Var Char max length: 255.

Total: 14 tables, 148 columns.

## 1. `users_roles`

_Who can log in and which roles they hold (Section 5)_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `user_id` | Var Char | Catalyst user ID (filled on first login) |
| 2 | `name` | Var Char | Display name |
| 3 | `email` | Var Char | Login email |
| 4 | `roles` | Var Char | Comma list: REQUESTER,APPROVER,RESOLVER,ADMIN |
| 5 | `active` | Boolean | Only active users can use the app |

- [ ] Table created and all columns added

## 2. `warehouses`

_Zoho warehouses/locations mirrored for TO-2, IA-6, TO-8_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `zoho_warehouse_id` | Var Char | Zoho location/warehouse ID |
| 2 | `name` | Var Char | Name |
| 3 | `active` | Boolean | Active in Zoho |
| 4 | `bin_tracked` | Boolean | Bins required (IA-6 / TO-8) |

- [ ] Table created and all columns added

## 3. `reason_codes`

_Reason dropdowns for IA-2 and TO-3_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `module` | Var Char | IA or TO |
| 2 | `code` | Var Char | Short code, e.g. DAMAGED |
| 3 | `label` | Var Char | Shown to staff; sent to Zoho as the adjustment reason |
| 4 | `requires_reference` | Boolean | Reference number mandatory |
| 5 | `requires_so_number` | Boolean | SO number mandatory (TO-3) |
| 6 | `pair_mode` | Boolean | Repaint/Variant Conversion: exactly 2 lines (IA-5) |
| 7 | `active` | Boolean | Shown in the dropdown |

- [ ] Table created and all columns added

## 4. `settings`

_Thresholds and module owners — changeable without a rebuild_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `setting_key` | Var Char | Setting name (see Admin > Settings) |
| 2 | `setting_value` | Var Char | Value |

- [ ] Table created and all columns added

## 5. `ia_requests`

_Inventory Adjustment requests (Section 7)_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `request_no` | Var Char | IA-YYYYMMDD-xxxxxx — also the Zoho reference number |
| 2 | `warehouse_id` | Var Char | Zoho warehouse/location ID |
| 3 | `reason_code` | Var Char | reason_codes.code |
| 4 | `sub_reason` | Var Char | Sub-reason (Zoho custom field cf_sub_reason) |
| 5 | `so_number` | Var Char | Sales Order number when the sub-reason is For SO# (cf_for_so) |
| 6 | `account_label` | Var Char | Account chosen on the form (cf_account) |
| 7 | `branch` | Var Char | Branch chosen on the form (cf_branch) |
| 8 | `adjustment_type` | Var Char | quantity or value |
| 9 | `adjustment_date` | Var Char | Adjustment date (YYYY-MM-DD) — the date sent to Zoho |
| 10 | `reference_no` | Var Char | Reference number |
| 11 | `notes` | Text | Notes |
| 12 | `status` | Var Char | DRAFT, BLOCKED, PENDING_APPROVAL, APPROVED, REJECTED, CANCELLED, PUSHED, VERIFIED, PUSH_FAILED, VERIFY_FAILED |
| 13 | `submitter_id` | Var Char | Catalyst user ID |
| 14 | `submitter_name` | Var Char | Name |
| 15 | `approver_id` | Var Char | Catalyst user ID |
| 16 | `approver_name` | Var Char | Name |
| 17 | `decision_notes` | Text | Rejection reason |
| 18 | `finding_id` | Var Char | Finding ROWID when this is a corrective IA |
| 19 | `zoho_adjustment_id` | Var Char | Zoho inventory_adjustment_id |
| 20 | `last_check` | Text | Last guardrail summary (JSON) |
| 21 | `last_error` | Text | Last push/verify error |
| 22 | `created_at` | DateTime |  |
| 23 | `submitted_at` | DateTime |  |
| 24 | `approved_at` | DateTime |  |
| 25 | `pushed_at` | DateTime |  |
| 26 | `verified_at` | DateTime |  |

- [ ] Table created and all columns added

## 6. `ia_lines`

_Lines of an Inventory Adjustment_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `request_id` | Var Char | ia_requests.ROWID |
| 2 | `item_id` | Var Char | Zoho item ID |
| 3 | `sku` | Var Char | SKU |
| 4 | `item_name` | Var Char | Item name |
| 5 | `qty` | Double | + adds stock, − removes stock |
| 6 | `bin_id` | Var Char | Bin |
| 7 | `bin_qty` | Double | Bin quantity |
| 8 | `system_qty` | Double | IA-9 snapshot: stock Zoho showed when the checks ran |
| 9 | `committed_stock` | Double | IA-9 snapshot: quantity committed to open sales orders |
| 10 | `incoming_po` | Double | IA-9 snapshot: quantity still to arrive on open purchase orders |
| 11 | `bin_location` | Text | IA-9 snapshot: the bins holding this item and how many each holds |
| 12 | `validation_status` | Var Char | Pass or Blocked at the last check |
| 13 | `validation_notes` | Text | What the checks found for this line |

- [ ] Table created and all columns added

## 7. `to_requests`

_Transfer Order requests (Section 8)_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `request_no` | Var Char | TO-YYYYMMDD-xxxxxx |
| 2 | `source_wh` | Var Char | Source warehouse ID |
| 3 | `dest_wh` | Var Char | Destination warehouse ID |
| 4 | `reason_code` | Var Char | reason_codes.code |
| 5 | `sub_reason` | Var Char | Sub-reason chosen on the form |
| 6 | `transfer_date` | Var Char | Transfer date (YYYY-MM-DD) - the date sent to Zoho |
| 7 | `so_number` | Var Char | Sales Order number (SO Fulfillment reason) |
| 8 | `reference_no` | Var Char | Reference number |
| 9 | `notes` | Text | Notes |
| 10 | `status` | Var Char | DRAFT, BLOCKED, PENDING_APPROVAL, APPROVED, REJECTED, CANCELLED, PUSHED, TRANSFERRED, PUSH_FAILED, VERIFY_FAILED |
| 11 | `submitter_id` | Var Char |  |
| 12 | `submitter_name` | Var Char |  |
| 13 | `approver_id` | Var Char |  |
| 14 | `approver_name` | Var Char |  |
| 15 | `decision_notes` | Text |  |
| 16 | `finding_id` | Var Char | Finding ROWID when corrective |
| 17 | `balances_shown` | Text | TO-7: balances shown on the confirmation screen (JSON) |
| 18 | `confirmed_at` | DateTime | TO-7 confirmation time |
| 19 | `zoho_to_id` | Var Char | Zoho transfer_order_id |
| 20 | `zoho_status` | Var Char | in_transit / transferred |
| 21 | `received_by` | Var Char | Who confirmed receipt |
| 22 | `last_check` | Text |  |
| 23 | `last_error` | Text |  |
| 24 | `created_at` | DateTime |  |
| 25 | `submitted_at` | DateTime |  |
| 26 | `approved_at` | DateTime |  |
| 27 | `pushed_at` | DateTime |  |
| 28 | `verified_at` | DateTime |  |
| 29 | `transferred_at` | DateTime |  |

- [ ] Table created and all columns added

## 8. `to_lines`

_Lines of a Transfer Order_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `request_id` | Var Char | to_requests.ROWID |
| 2 | `item_id` | Var Char |  |
| 3 | `sku` | Var Char |  |
| 4 | `item_name` | Var Char |  |
| 5 | `qty` | Double |  |
| 6 | `source_bin` | Var Char |  |
| 7 | `dest_bin` | Var Char |  |

- [ ] Table created and all columns added

## 9. `findings`

_Findings sent in by Balance Audit (Section 10)_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `dedup_key` | Var Char | finding type + document, or SKU + warehouse |
| 2 | `finding_type` | Var Char | e.g. PHANTOM_ADJUSTMENT, PO_RECEIVED_NO_BILL |
| 3 | `module` | Var Char | IA, TO, PO or SR inbox |
| 4 | `sku` | Var Char |  |
| 5 | `item_id` | Var Char |  |
| 6 | `warehouse_id` | Var Char | Blank = org-wide |
| 7 | `reference_type` | Var Char | PO, SR, IA, TO, SO, ... |
| 8 | `reference_id` | Var Char | Zoho document ID |
| 9 | `reference_no` | Var Char | Zoho document number |
| 10 | `evidence` | Text | Plain-language detail + numbers |
| 11 | `suggested_action` | Var Char |  |
| 12 | `blocks_sku` | Boolean | Locks the SKU (Section 10.6) |
| 13 | `status` | Var Char | OPEN, IN_PROGRESS, DRAFT_CREATED, RESOLVED, RESOLVED_VERIFIED, REOPENED |
| 14 | `assigned_to` | Var Char |  |
| 15 | `zoho_draft_id` | Var Char | Draft Bill / Credit Note ID |
| 16 | `run_id` | Var Char | Last Balance Audit run that saw it |
| 17 | `first_seen` | DateTime |  |
| 18 | `last_seen` | DateTime |  |
| 19 | `resolved_at` | DateTime |  |

- [ ] Table created and all columns added

## 10. `finding_actions`

_Full history of what was done on each finding_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `finding_id` | Var Char | findings.ROWID |
| 2 | `user_id` | Var Char |  |
| 3 | `user_name` | Var Char |  |
| 4 | `action` | Var Char |  |
| 5 | `notes` | Text |  |
| 6 | `action_at` | DateTime |  |

- [ ] Table created and all columns added

## 11. `guardrail_audit_log`

_One row per rule check — append-only, never edited_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `request_type` | Var Char | IA or TO |
| 2 | `request_id` | Var Char | Request ROWID |
| 3 | `rule_id` | Var Char | e.g. IA-3 |
| 4 | `outcome` | Var Char | PASS, BLOCK, NEEDS_APPROVAL, FLAG, REJECTED |
| 5 | `phase` | Var Char | SUBMIT, PRE_PUSH, APPROVAL |
| 6 | `evidence` | Text | JSON evidence |
| 7 | `user_id` | Var Char |  |
| 8 | `logged_at` | DateTime |  |

- [ ] Table created and all columns added

## 12. `zoho_push_log`

_Every write/read-back against Zoho_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `request_type` | Var Char | IA, TO or FINDING |
| 2 | `request_id` | Var Char |  |
| 3 | `operation` | Var Char | CREATE_ADJUSTMENT, VERIFY, ... |
| 4 | `payload` | Text | JSON sent |
| 5 | `response` | Text | JSON received |
| 6 | `attempt` | Int |  |
| 7 | `status` | Var Char | OK, FAILED, MISMATCH |
| 8 | `logged_at` | DateTime |  |

- [ ] Table created and all columns added

## 13. `notifications`

_In-app notifications_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `user_id` | Var Char |  |
| 2 | `type` | Var Char |  |
| 3 | `reference` | Var Char |  |
| 4 | `message` | Text |  |
| 5 | `is_read` | Boolean |  |
| 6 | `created_at` | DateTime |  |

- [ ] Table created and all columns added

## 14. `balance_audit_runs`

_One row per Balance Audit run_

| # | Column name | Data type | Notes |
|---|---|---|---|
| 1 | `run_id` | Var Char |  |
| 2 | `started_at` | DateTime |  |
| 3 | `finished_at` | DateTime |  |
| 4 | `status` | Var Char | RUNNING, SUCCESS, FAILED |
| 5 | `findings_new` | Int |  |
| 6 | `findings_updated` | Int |  |
| 7 | `findings_auto_resolved` | Int |  |
| 8 | `notes` | Text |  |

- [ ] Table created and all columns added
