# Inventory Subsystem (Railway + Zoho Inventory)

Staff create **Inventory Adjustments** and **Transfer Orders** here instead of directly in Zoho Inventory. Every guardrail (IA-1…IA-7, TO-1…TO-8, SKU lock) runs first, approvals are enforced (an approver can never approve their own request), and only then is the document written to Zoho and read back to verify it. **Balance Audit** scans Zoho nightly (read-only) and sends findings into the IA / TO / PO / SR inboxes, where resolvers fix them — including creating draft Bills and draft Credit Notes.

- Design: `Inventory_Subsystem_Architecture_V1.pdf`
- **How to deploy on Railway: `setup/RAILWAY_SETUP.md`** ← start here
- Postgres schema: `setup/schema.sql` (generated from `functions/inventory_api/src/schema.js`)
- Offline test: `node tests/smoke_test.js` (from `functions/inventory_api` after `npm install`)
- Optional AI text: `setup/QUICKML_QWEN_SETUP.md` (off by default; the QuickML endpoint it hosted on was Catalyst-specific — see "Status" below)
- Older Catalyst build: `STEP_BY_STEP_CATALYST_GUIDE.md`, `setup/DATASTORE_TABLES.md` (kept for reference; no longer the deploy path)

| Part | Where it runs | Folder |
|---|---|---|
| Staff screens | Served statically by the API's Express app | `client/` |
| API, guardrail engine, login, Zoho writes | Node.js (Railway service) | `functions/inventory_api/` |
| Balance Audit | Python, plain HTTP to the API — not yet deployed anywhere | `functions/balance_audit/` |
| Data | PostgreSQL (14 tables) | `functions/inventory_api/src/schema.js` / `setup/schema.sql` |
| TO-6 monitor, daily digest | Not yet scheduled (deferred) | `functions/inventory_api/src/routes/system.js` |

The adjustment form carries the same fields and the same pre-write checks as the live Zoho Creator form it replaces (`Field_Inv_Adj`, `Deluge_script`): Date, Sub-reason, For SO #, Account, Branch and Type, plus the item/warehouse, stock-vs-committed, purchase order, in-transit transfer and open sales order checks (IA-8…IA-12). The dropdowns and the severity of each check are Settings, not code.

Status (2026-12-03): moved off Zoho Catalyst onto Railway, and **the service is live** (project `inventory-subsystem`: `Postgres` + `inventory-api`) — schema applied, first Admin bootstrapped, login verified end to end. Postgres replaces DataStore, and login is now email + password (`setup/create_admin.js` / `POST /api/system/bootstrap` create the first Admin) instead of Catalyst Authentication. This pass covers the API, the database and the static client; **Balance Audit's cron, email delivery, the Qwen/QuickML integration and the Zoho API credentials are deferred/not yet set** (see `setup/RAILWAY_SETUP.md`). Passes the offline smoke test and `functions/balance_audit/test_physical_checks.py`.
