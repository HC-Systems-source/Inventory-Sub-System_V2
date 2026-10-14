# Inventory Subsystem (Zoho Catalyst)

Staff create **Inventory Adjustments** and **Transfer Orders** here instead of directly in Zoho Inventory. Every guardrail (IA-1…IA-7, TO-1…TO-8, SKU lock) runs first, approvals are enforced (an approver can never approve their own request), and only then is the document written to Zoho and read back to verify it. **Balance Audit** scans Zoho nightly (read-only) and sends findings into the IA / TO / PO / SR inboxes, where resolvers fix them — including creating draft Bills and draft Credit Notes.

- Design: `Inventory_Subsystem_Architecture_V1.pdf`
- **How to set it up: `STEP_BY_STEP_CATALYST_GUIDE.md`** ← start here
- Tables to create: `setup/DATASTORE_TABLES.md`
- Offline test: `node tests/smoke_test.js` (from `functions/inventory_api` after `npm install`)
- Optional AI text: `setup/QUICKML_QWEN_SETUP.md` (off by default)

| Part | Catalyst component | Folder |
|---|---|---|
| Staff screens | Web Client Hosting | `client/` |
| API, guardrail engine, Zoho writes | Advanced I/O Function (Node.js) | `functions/inventory_api/` |
| Balance Audit | Job Function (Python) | `functions/balance_audit/` |
| Data | DataStore (14 tables) | `functions/inventory_api/src/schema.js` |
| TO-6 monitor, daily digest | Job Scheduling (webhooks) | — |

The adjustment form carries the same fields and the same pre-write checks as the live Zoho Creator form it replaces (`Field_Inv_Adj`, `Deluge_script`): Date, Sub-reason, For SO #, Account, Branch and Type, plus the item/warehouse, stock-vs-committed, purchase order, in-transit transfer and open sales order checks (IA-8…IA-12). The dropdowns and the severity of each check are Settings, not code.

Status (2026-10-05): code complete for Phases 0–5, including the six physical-stock checks in `functions/balance_audit/physical_checks.py` (written new — the old Stage 0–3 code was never handed over). Passes the offline smoke test and `functions/balance_audit/test_physical_checks.py`. Running on the Zoho **test** org; see guide Steps 11–14 for what is still open before the live org.
