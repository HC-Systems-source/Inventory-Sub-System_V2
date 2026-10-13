# Add these 12 columns before using the new adjustment form

The Catalyst adjustment form now carries the same fields as the live Zoho Creator form
(`Field_Inv_Adj` / `Deluge_script`). Two existing tables need new columns for them.
Until the columns exist, **saving an adjustment fails** — Admin → Schema check lists what is missing.

Catalyst console → **Inventory-Sub-system** → Cloud Scale → Data Store → pick the table → **New Column**.
Names lowercase, exactly as written. Mandatory **OFF**, Unique **OFF**, Var Char max length **255**.

## Table `ia_requests` — 6 new columns

| # | Column name | Data type | What it holds |
|---|---|---|---|
| 1 | `sub_reason` | Var Char | Sub-reason (goes to Zoho as `cf_sub_reason`) |
| 2 | `so_number` | Var Char | Sales order number when the sub-reason is For SO# (`cf_for_so`) |
| 3 | `account_label` | Var Char | Account chosen on the form (`cf_account`) |
| 4 | `branch` | Var Char | Branch chosen on the form (`cf_branch`) |
| 5 | `adjustment_type` | Var Char | quantity or value |
| 6 | `adjustment_date` | Var Char | Adjustment date YYYY-MM-DD — the date Zoho gets |

- [x] All 6 added — confirmed in the Data Store 2026-10-13

## Table `ia_lines` — 6 new columns

| # | Column name | Data type | What it holds |
|---|---|---|---|
| 1 | `system_qty` | Double | Stock Zoho showed when the checks ran |
| 2 | `committed_stock` | Double | Quantity committed to open sales orders |
| 3 | `incoming_po` | Double | Quantity still to arrive on open purchase orders |
| 4 | `bin_location` | Text | The bins holding this item and how many each holds |
| 5 | `validation_status` | Var Char | Pass or Blocked at the last check |
| 6 | `validation_notes` | Text | What the checks found for this line |

- [x] All 6 added — confirmed in the Data Store 2026-10-13

## Table `to_requests` - 2 new columns (2026-10-13, Zoho transfer screen)

The transfer form was given the same treatment as the adjustment one, after the
Zoho "New Transfer Order" screen. Until these exist, saving a transfer fails.

| # | Column name | Data type | What it holds |
|---|---|---|---|
| 1 | `sub_reason` | Var Char | Sub-reason chosen on the transfer form |
| 2 | `transfer_date` | Var Char | Transfer date YYYY-MM-DD - the date Zoho gets |

- [ ] Both added

Optional, in Settings > Transfer Order rules: `to_sub_reason_options` (comma list;
blank hides the field), `to_sub_reason_so_value` and `to_send_custom_fields`
(left **false** until the `cf_sub_reason` / `cf_for_so` names are confirmed on the
Zoho org - the sub-reason is written into the transfer description either way).

## Then fill in Settings → Adjustment form

App → Admin → Settings → card **Adjustment form (same fields as the Zoho Creator form)**.
A list left blank hides that field and does not require it, so nothing breaks while these are empty.

| Setting | What to type | Creator form value |
|---|---|---|
| `ia_account_options` | comma list | `Inventory Adjustment Expense,Other Expenses` |
| `ia_branch_options` | comma list | `Head Office,Room&Style` |
| `ia_sub_reason_options` | comma list | `Inventory Adjustment (IR),Cycle Count (IR),For SO#` |
| `ia_sub_reason_so_value` | the option that demands a SO number | `For SO#` |
| `ia_adjustment_account_id` | the **live org's** Inventory Adjustment Expense account ID | see below |

The IDs inside `Deluge_script` (org `751117756`, account `2680178000075155002`, storage `2680178000042173183`,
the three HC warehouse IDs) belong to the **live** org. They stay as settings here — never hardcoded —
so copy the account ID into `ia_adjustment_account_id` only when the app is pointed at the live org.

## Card `Adjustment stock checks (live Zoho data)`

Each copied Deluge check has its own severity: `BLOCK`, `NEEDS_APPROVAL`, `FLAG` or `OFF`.

| Setting | Check | Default |
|---|---|---|
| `ia8_item_warehouse_check` | item must exist at the chosen warehouse | true |
| `ia8_item_bin_tracking` | warehouse must have bin tracking on | true |
| `ia9_stock_outcome` | stock vs committed sales orders vs incoming PO cover | BLOCK |
| `ia10_open_po_outcome` | open purchase order not yet received for the quantity | BLOCK |
| `ia11_intransit_outcome` | transfer still in transit | BLOCK |
| `ia12_open_so_outcome` | open sales order or unshipped package | BLOCK |
| `ia12_check_packages` | also read packages, not just sales orders | true |
| `ia12_max_sales_orders` | how many sales orders to read per item (each is a Zoho call) | 20 |
| `ia_allow_value_adjustment` | allow Value Adjustment, not only Quantity | false |
| `ia_send_custom_fields` | send `cf_account` / `cf_branch` / `cf_sub_reason` / `cf_for_so` | true |

Positive adjustments are never stopped by these commercial checks, and a pair reason
(Repaint Goods / Variant Conversion) skips IA-9…IA-12 — the same as the Deluge script.
