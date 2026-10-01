# Project History

A running log of what changed and why. Newest first.

## 2026-10-01
- **SKU and Item name are always separate columns:** request form (SKU fills in after the item is picked), request detail, transfer confirmation and the item search list. Findings inbox shows SKU and Document in their own columns. Wider pop-up form and page, narrower fixed columns.
- **Short text columns found (81):** the schema check (Admin → System Health, and `/api/system/schema-check`) now lists every Var Char column whose Max Length is under 255. Catalyst cuts longer text silently. Worst cases: `users_roles.roles` (20 — a user with all four roles loses the last two), `users_roles.email` (30), `settings.setting_value` (50 — `app_url` does not fit), `findings.dedup_key` (30), `sku` (20), `notifications.reference` (20). To be raised to 255 in the Data Store console.
- Notifications menu item removed (the top-bar bell opens the page). Sample names shortened so they fit the current columns.
- **Automation / auto-fill pass:** new forms start with the last-used warehouse (and the only reason when there is just one); with two warehouses the destination follows the source; Stock on Hand shows under each line and warns before TO-1 would block; bin quantity follows the line quantity; the repaint target quantity follows the source; picking an item jumps to its quantity and opens the next line; Enter moves down a line; an unsaved new request is kept in the browser and offered back; corrective requests are pre-filled from the finding; **Copy as new / Fix & submit as new** on finished requests; Approvers are taken to the next request in the queue; notifications open the record and mark themselves read; menu counts and the dashboard refresh every minute; reason code is suggested from its label and a user's name from the email; a note, follow-up or corrective request picks the finding up automatically (server). Reasons are never auto-filled from history, because they are audit data.
- **New request is a pop-up:** "New Adjustment" and "New Transfer Order" were removed from the menu. The **+ New** button on My Requests / My Transfer Orders opens the form as a pop-up (old `#/ia/new` and `#/to/new` links open the same pop-up). Editing a draft and corrective requests from a finding still use the full page.
- **Evidence shown in plain words:** finding evidence, guardrail results and the Zoho push log no longer show raw JSON; they show the sentence plus small fact labels (`UI.evidence`). Codes such as `CREATE_TRANSFER` read "Create transfer", and 18-digit row IDs show as the last 6 digits.
- **To check in the Catalyst console:** some Var Char columns were created with a short max length (names are cut at 20 characters, item names at 30). Raise them to 255 before real data: `warehouses.name`, `submitter_name`, `approver_name`, `assigned_to`, `user_name`, `item_name`.
- **Sample data in the live Development app:** Admin → System Health → *Add sample data* / *Remove sample data* (`samples_service.js`). It adds 2 warehouses, 5 reason codes, 10 adjustments, 9 transfers, 18 findings, notifications and audit runs, all marked SAMPLE. Loaded once on 2026-10-01. **Remove them before Zoho is connected** (the sample warehouses and items do not exist in Zoho).
- **Modern redesign of the web client** (deployed): dark sidebar with icons and live count badges, white top bar with a page trail and user chip, icon stat cards on the dashboard, status chips, search box above the list tables, shimmer loading placeholders, empty states, animated dialogs and toasts, Inter font. No change to rules or API.
- **Offline demo:** `demo/Inventory_Subsystem_Demo.html` is the real client in one file with sample data and a "View as" role switch. Rebuild it with `node demo/build.js` after changing the client.
- The old **Sub-System** project was removed from `.catalystrc`; this folder now links only to **Inventory-Sub-system**.
- **UI pass on the web client** (deployed): new stylesheet (aligned controls, tables, buttons); every page has a title row with its main button on the right; IA/TO forms got **Cancel** (asks before discarding), required-field marks, bin columns marked required in bin-tracked warehouses (IA-6/TO-8) and a same-warehouse warning (TO-2); **Add user** and **Add reason** are dialogs with Cancel; browser `prompt`/`confirm` boxes replaced by dialogs (reject, cancel, approve, confirm receipt, resolve, draft Bill/Credit Note); Settings got **Discard changes**. Menu now matches the server's role rules ("All" lists for Approver/Resolver/Admin; corrective IA/TO for Resolvers only). Not yet seen with real data: request detail, finding detail and the TO-7 confirm dialog (need Zoho keys).
- **TEMPORARY — login is OFF on Development.** `PREVIEW_LOGIN` is `open` in `functions/inventory_api/secrets.json`, so anyone with the app URL enters as "Preview Admin" with every role. **Set it to `off` and redeploy before the Zoho keys go in.** (`on` = needs the shared secret via `#key=`.)
- **Bootstrap Admin changed** to **hcmerchandisingasst@gmail.com** (the Catalyst app user HC Process Analyst) in `functions/inventory_api/secrets.json`; `inventory_api` redeployed to **Inventory-Sub-system**.
- The API now shows the real Catalyst error text instead of a bare "Unexpected error" when the SDK error has no `.message`.
- Logging in on the old **Sub-System** project gives "Unexpected error" because that project has no tables. App users belong to one project, so they must be invited in **Inventory-Sub-system**. In the Create User form, leave **Org ID** empty.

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
- Code complete for Phases 0–5, except existing Balance Audit Stage 0–3 code, which still needs to be plugged into `functions/balance_audit/physical_checks.py` (guide Step 11). No phase is tested against Zoho yet.
- Deployed to **Inventory-Sub-system** Development (last deploy 2026-10-01). All 14 DataStore tables exist, but **81 text columns are too short** (see the schema check in Admin → System Health).
- **Temporary, must be undone before Zoho keys go in:** login is off (`PREVIEW_LOGIN=open`), and sample data is loaded.
- **Next:** (1) set Max Length 255 on the short Var Char columns in Data Store — at least `users_roles.roles/email/name`, `settings.setting_value`, `findings.dedup_key`, every `sku`, `item_name`, name and reference column; (2) remove sample data and set `PREVIEW_LOGIN` to `off`; (3) guide Step 5 — Zoho Self Client keys into both `secrets.json` files, deploy, **Test Zoho connection**, **Warehouses → Sync**; (4) Steps 8–14. The Zoho test org's premium trial ends about 2026-10-13.
