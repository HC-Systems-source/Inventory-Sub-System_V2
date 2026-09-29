# Project History

A running log of what changed and why. Newest first.

## 2026-09-29
- **Zoho TEST org ready:** Zoho Inventory is turned on for **Testing Company** (Org ID 941121209, `.com` data center, owner lastimosa.arianne08@gmail.com; premium trial ends ~2026-10-13). There are two locations, *Head Office* (Business, primary) and *Warehouse QC* (Warehouse), and bin tracking is available. Three test items: DVW-1617, UBUDBOH-55CM-PENDNT-2415-BLK and 10916P-GLD 1 (bin-tracked). Starting stock was added in Warehouse QC with "Stocktaking results" adjustments, and Head Office stock still needs adding. `ZOHO_ORG_ID` is saved in both `secrets.json` files.
- **Catalyst authentication:** Native Catalyst Authentication with **Hosted Login** is set up (custom user validation off, no authorized domains). The first app user is **hcinvanalyst@gmail.com**, set as `BOOTSTRAP_ADMIN_EMAIL` (gets ADMIN on first login), and the API is redeployed.
- Screenshots dropped in the project folder (`image*.png`) are git-ignored.
- **Moved to the correct Catalyst project:** the 14 DataStore tables were created in the new project **Inventory-Sub-system** (id 110540000000024066), so the folder is now linked there and everything is redeployed. Schema check: all 14 tables OK.
  - Web client: https://inventory-sub-system-938178133.development.catalystserverless.com/app/index.html
  - Web client name set back to `inventory_subsystem` (the new project had no client yet).
  - The earlier deploy to project **Sub-System** is still there (see below). It is no longer used.
- **Schema check without login:** `GET /api/system/schema-check` (shared secret) runs the same check as Admin → System Health and also lists the tables Catalyst really has. The check logic now lives in `schema.js` (`checkSchema`), and Catalyst errors with no `.message` are now shown.
- **First deploy to Catalyst Development:** linked the folder to project **Sub-System** (`.catalystrc`) and deployed `inventory_api`, `balance_audit` and the web client. Health check OK.
  - Web client: https://sub-system-938178133.development.catalystserverless.com/app/index.html
  - Renamed the client to `sampleApp` in `client/client-package.json` (the project already had a client with that name, and Catalyst rejects a different one).
  - Installed Python 3.9 locally (the CLI needs it to deploy the `python_3_9` job) and confirmed Balance Audit compiles and imports on 3.9.
  - Created both git-ignored `secrets.json` files with a generated shared secret and `SUBSYSTEM_URL`. Zoho keys and bootstrap admin email are still blank.
- Guide: fixed the project folder path in the PowerShell commands, and added the deployed URLs under Step 7.

## 2026-09-28
- **Housekeeping:** ignore Python bytecode (`__pycache__/`) and local editor settings (`.vscode/`); added this history file.
- **Linked to GitHub:** merged the GitHub "Initial commit" into local `main`, keeping the project README. Remote: https://github.com/Yhelie08/Inventory-Sub-system
- **Initial build:** Zoho Catalyst implementation of `Inventory_Subsystem_Architecture_V1.pdf`
  - `client/` — staff screens (Web Client Hosting)
  - `functions/inventory_api/` — Node.js Advanced I/O API, guardrail engine (IA-1…IA-7, TO-1…TO-8, SKU lock), approvals, Zoho writes with read-back verification
  - `functions/balance_audit/` — Python Job Function; nightly read-only scan feeding IA / TO / PO / SR inboxes
  - `setup/` — DataStore table spec (14 tables), reason-code starter CSV
  - `STEP_BY_STEP_CATALYST_GUIDE.md` — Steps 0–14 setup guide
  - Passes offline smoke test (`tests/smoke_test.js`)

## Status / next up
- Code complete for Phases 0–5, except existing Balance Audit Stage 0–3 code, which still needs to be plugged into `functions/balance_audit/physical_checks.py` (guide Step 11).
- Deployed to **Inventory-Sub-system** Development (2026-09-29). All 14 DataStore tables pass the schema check, authentication is on, and the bootstrap Admin is set. The Zoho TEST org is ready (Org ID 941121209).
- **Next:** first login as hcinvanalyst@gmail.com and run the schema check in the app. Then create the Zoho Self Client keys (Step 5: Client ID, Client Secret, read+write and read-only refresh tokens) into both `secrets.json` files, redeploy, and run **Test Zoho connection** and **Warehouses → Sync**. After that, Steps 8–14.
