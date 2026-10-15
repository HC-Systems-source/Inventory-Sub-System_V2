# Inventory Subsystem — Step-by-Step Build Guide for Zoho Catalyst

**Built from:** `Inventory_Subsystem_Architecture_V1.pdf` (Version 1)
**Date:** 2026-09-28
**Status:** The code is written and passes an offline end-to-end test. It has **not** been deployed to Catalyst or run against a real Zoho organization yet. Follow the steps below in order.

> **Golden rule (architecture Section 15):** build and test against a separate **Zoho TEST organization** first. Real adjustments, transfers and bills cannot be cleanly undone. Only switch to the live organization at Step 14.

---

## What you are building

```
 Staff (browser)                          Zoho Catalyst project "InventorySubsystem"
 ───────────────                          ───────────────────────────────────────────
 Web Client  ── /app/index.html ────────▶ client/                (Web Client Hosting)
     │
     └── /server/inventory_api/api/* ───▶ inventory_api          (Advanced I/O, Node.js)
                                             • guardrail engine (IA-1…IA-7, TO-1…TO-8, SKU lock)
                                             • IA / TO / PO / SR modules
                                             • the ONLY thing that writes to Zoho
                                             • DataStore (14 tables), Mail, in-app notifications
                                                     │  ▲
                                   reads + writes    │  │ findings (shared secret)
                                                     ▼  │
                                          Zoho Inventory   balance_audit (Job Function, Python)
                                                     ▲        • nightly scan, READ-ONLY
                                                     └────────┘
 Job Scheduling:  Balance Audit (nightly) · TO-6 monitor (daily) · Daily digest (morning)
```

### Files in this folder

| Path | What it is |
|---|---|
| `catalyst.json` | Tells the Catalyst CLI where the functions and the web client are |
| `functions/inventory_api/` | The subsystem API (Node.js). `index.js` is the entry point |
| `functions/inventory_api/src/guardrails/` | Every rule: `ia_rules.js`, `to_rules.js`, SKU lock in `common.js`, engine in `engine.js` |
| `functions/inventory_api/src/lib/zoho.js` | **Every** Zoho Inventory API call, in one file (Phase 0 checks happen here) |
| `functions/inventory_api/src/schema.js` | The DataStore tables — the single source of truth |
| `functions/balance_audit/` | Balance Audit (Python). `completeness_checks.py` = the PO/SR checks, `physical_checks.py` = the six physical-stock checks |
| `client/` | The staff screens (plain HTML/JS, no build step) |
| `setup/DATASTORE_TABLES.md` | Checklist of all 14 tables and 134 columns to create |
| `setup/reason_codes_STARTER.csv` | Placeholder reason codes — replace with the list from Guardrails V3 |
| `tests/smoke_test.js` | Offline end-to-end test (fake Catalyst + fake Zoho) |
| `functions/*/secrets.example.json` | Templates for your secret keys (the real `secrets.json` is git-ignored) |

---

## Step 0 — Before you start (checklist)

- [ ] A **Zoho TEST organization** for Zoho Inventory, with a few items, two or more warehouses/locations, and bin locations if you use bins.
- [ ] A Zoho **Catalyst** account (https://catalyst.zoho.com) — sign in with the same Zoho account that administers Inventory, or one that has access to it.
- [ ] On this PC (already checked on 2026-09-28): **Node.js v24**, **Python 3.14**, **Catalyst CLI 1.27.2**. If you use another PC, install Node.js LTS, then run `npm install -g zcatalyst-cli`.
- [ ] You know who will be the first **Admin** (their login email).

---

## Step 1 — Create the Catalyst project (Catalyst console)

1. Open https://console.catalyst.zoho.com and sign in.
2. Click **Create New Project**. Name: `InventorySubsystem`. Click **Create**.
3. Open the project. Note the **Development** environment is selected at the top — everything below is done in Development first.

> Catalyst menu names change from time to time (the architecture document says the same in Section 4). If a menu below has a slightly different name, look for the closest match; the steps are the same.

---

## Step 2 — Link this folder to the project (PowerShell)

Open PowerShell and run these one at a time:

```powershell
cd "C:\Users\Enduser\Desktop\Inventory Sub-System"
catalyst login
```
A browser window opens — sign in and allow access. Then:

```powershell
catalyst project:use
```
Pick **InventorySubsystem** from the list. This creates a small `.catalystrc` file that links the folder to the project.

> If `project:use` is not recognised in your CLI version, run `catalyst init` instead, choose **InventorySubsystem**, and when it asks to set up Functions/Client or to **overwrite existing files, answer No** — the files are already here.

---

## Step 3 — Create the DataStore tables (Catalyst console)

1. In the console go to **Cloud Scale → Data Store**.
2. Open `setup/DATASTORE_TABLES.md` (in this folder) and create **all 14 tables** with their columns **exactly** as listed — same spelling, lowercase, underscores.
   - Click **Create Table** → type the table name → **Create**.
   - Inside the table click **New Column** (or **Add Column**) → type the column name → choose the data type → leave *Mandatory* and *Unique* OFF → for Boolean columns set default `false` → **Save**.
3. Tick each table's checkbox in `DATASTORE_TABLES.md` as you go.

> Tip: this is the slowest step (134 columns). You do not need to be perfect — Step 9 has a **Schema check** button that lists any missing or misspelled column.

---

## Step 4 — Turn on login (Catalyst console)

1. Go to **Cloud Scale → Authentication**.
2. Enable **Web / Native App Authentication**, and choose **Hosted Authentication** (Catalyst's own login page). Keep public sign-up **OFF** — only invited staff should get in.
3. Under **Users**, click **Add User** and add the first Admin (their email). They receive an invitation email; they must accept it and set a password.
4. Add the other staff the same way now or later (the Admin assigns their roles inside the app in Step 9).

> If you choose **Embedded Authentication** instead, change `LOGIN_URL` at the top of `client/js/api.js` to the page that shows your embedded login form.

> **State on 2026-10-01 — login is temporarily OFF.** `PREVIEW_LOGIN` is `open` in `functions/inventory_api/secrets.json`, so the app opens without a login and everyone is "Preview Admin" with every role. This was done to review the screens. **Before Step 5 (Zoho keys), set `PREVIEW_LOGIN` to `off` and run `catalyst deploy`.** Values: `off` = normal login, `on` = no login but only with the shared secret (`…/app/index.html#key=<SUBSYSTEM_SECRET>`), `open` = no login for anyone.
> App users belong to one Catalyst project. Invite them in **Inventory-Sub-system** (leave **Org ID** empty, Component = Web Client Hosting, path `/app/index.html`).

---

## Step 5 — Get Zoho Inventory API keys (Zoho API Console)

The subsystem needs a **refresh token** so it can call Zoho Inventory on the server. It is never sent to the browser.

> **Done on 2026-10-02 for the TEST org** (Testing Company, 941121209): both `secrets.json` files hold the Self Client ID and Secret; `inventory_api` has the read + write refresh token and `balance_audit` the read-only one. **Test Zoho connection** passes.
> **That test org's premium trial ended about 2026-10-13 and it fell back to the FREE plan**, which gives neither multiple locations nor bins. A replacement org is built with `setup/NEW_TEST_ORG.md`. Steps 1–5 here do **not** have to be repeated for it: a refresh token belongs to the Zoho *account*, not to one organization (the organization is chosen per request by the `X-com-zoho-inventory-organizationid` header), so a new org under the same account keeps the Self Client and both refresh tokens, and only `ZOHO_ORG_ID` changes in the two `secrets.json` files. `node setup/zoho_org_check.js <org id>` reads any organization with those keys, writes nothing, and says whether it is fit for the subsystem.
> **Easier way for steps 4–5 and Step 6:** run `node setup/zoho_keys.js` in a terminal. It asks for the Client ID, Client Secret and the two generated codes, shows the scope to paste for each, and writes the refresh tokens into both `secrets.json` files. Nothing has to be pasted into a command or a chat.
> **Bins need a wider scope.** The bin dropdowns read `GET /storagelocations`, which the scope list below does not allow. The test org now uses `ZohoInventory.FullAccess.all` for `inventory_api`. Find the narrow scope for bins before the live org.
> Before using the **live** org, create a new Self Client (or regenerate the secret): the test secret was shared in a chat.

1. Open https://api-console.zoho.com → **Add Client** → **Self Client** → **Create** → **OK**.
2. Copy the **Client ID** and **Client Secret** (tab *Client Secret*).
3. Tab **Generate Code**:
   - **Scope** (for `inventory_api`, paste as one line):
     ```
     ZohoInventory.items.READ,ZohoInventory.settings.READ,ZohoInventory.inventoryadjustments.CREATE,ZohoInventory.inventoryadjustments.READ,ZohoInventory.transferorders.CREATE,ZohoInventory.transferorders.READ,ZohoInventory.transferorders.UPDATE,ZohoInventory.purchaseorders.READ,ZohoInventory.bills.CREATE,ZohoInventory.bills.READ,ZohoInventory.salesreturns.READ,ZohoInventory.creditnotes.CREATE,ZohoInventory.creditnotes.READ,ZohoInventory.creditnotes.UPDATE
     ```
     If Zoho rejects a scope name, use `ZohoInventory.FullAccess.all` for the test org and narrow it later.
   - **Time duration:** 10 minutes. **Description:** Inventory Subsystem. Click **Create**, choose the **TEST organization**, and copy the code.
4. Within 10 minutes, exchange the code for a refresh token (PowerShell, replace the three values):
   ```powershell
   Invoke-RestMethod -Method Post -Uri "https://accounts.zoho.com/oauth/v2/token?grant_type=authorization_code&code=PASTE_CODE&client_id=PASTE_CLIENT_ID&client_secret=PASTE_CLIENT_SECRET"
   ```
   Copy the `refresh_token` from the answer. (If you get `invalid_code`, the 10 minutes passed — generate a new code.)
5. Repeat step 3–4 once more with **read-only** scopes for Balance Audit (it must never write to Zoho):
   ```
   ZohoInventory.items.READ,ZohoInventory.settings.READ,ZohoInventory.inventoryadjustments.READ,ZohoInventory.transferorders.READ,ZohoInventory.purchaseorders.READ,ZohoInventory.bills.READ,ZohoInventory.salesreturns.READ,ZohoInventory.creditnotes.READ
   ```
6. Find the **Organization ID**: in Zoho Inventory, **Settings → Organization Profile** (the number labelled Organization ID).

> Data center: these URLs are for the `.com` data center. If your Zoho account is on another one (`.eu`, `.in`, `.com.au`…), change `ZOHO_ACCOUNTS_URL` and `ZOHO_INVENTORY_BASE` in both `catalyst-config.json` files.

---

## Step 6 — Put the keys in `secrets.json` (never on GitHub)

1. Make up a long random **shared secret** (at least 16 characters, e.g. 40 random letters/numbers). This lets Balance Audit and the scheduled jobs talk to the API.
2. In `functions/inventory_api/`, copy `secrets.example.json` → **`secrets.json`** and fill in:
   `ZOHO_ORG_ID`, `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` (the read+write one), `SUBSYSTEM_SECRET`, `BOOTSTRAP_ADMIN_EMAIL` (the first Admin's email).
3. In `functions/balance_audit/`, copy `secrets.example.json` → **`secrets.json`** and fill in:
   the same org/client values, the **read-only** refresh token, the same `SUBSYSTEM_SECRET`, and `SUBSYSTEM_URL` (you get the URL in Step 7 — come back and fill it in, then deploy again).
4. Check the `_README` line is still there or delete it — both are fine. `secrets.json` is listed in `.gitignore`, so `git add` skips it.

> Why a file and not Catalyst environment variables? Every deploy overwrites environment variables with what is in `catalyst-config.json`, and that file is on GitHub. `secrets.json` is deployed with the function but never committed.

---

## Step 7 — Deploy (PowerShell)

```powershell
cd "C:\Users\Enduser\Desktop\Inventory Sub-System\functions\inventory_api"
npm install
cd "C:\Users\Enduser\Desktop\Inventory Sub-System"
catalyst deploy
```
When it finishes, the CLI prints URLs like:
- Web client: `https://inventorysubsystem-XXXXXXX.development.catalystserverless.com/app/index.html`
- Function: `https://inventorysubsystem-XXXXXXX.development.catalystserverless.com/server/inventory_api/`

Now:
1. Put `https://…development.catalystserverless.com/server/inventory_api` (no trailing slash) into **`SUBSYSTEM_URL`** in `functions/balance_audit/secrets.json`, and run `catalyst deploy` once more.
2. Quick health check — open in the browser: `…/server/inventory_api/health` → should show `{"ok":true,"service":"inventory_api"}`.

> **Done on 2026-09-29.** This folder is linked to the Catalyst project **Inventory-Sub-system** (id 110540000000024066, org 938178133) and deployed to Development:
> - Web client: https://inventory-sub-system-938178133.development.catalystserverless.com/app/index.html
> - API: https://inventory-sub-system-938178133.development.catalystserverless.com/server/inventory_api/ (health check OK)
>
> Things learned on the way:
> - `balance_audit` runs on Catalyst's `python_3_9` stack, and the CLI needs a real **Python 3.9** on the PC to deploy it. It was installed with `py install 3.9` and linked with `catalyst config:set python3_9.bin=C:/Users/Enduser/AppData/Local/Python/pythoncore-3.9-64/python.exe`.
> - If a project already has a web client, Catalyst only accepts that client's existing name in `client/client-package.json`.
> - Both `secrets.json` files exist, with the shared secret and `SUBSYSTEM_URL` filled in. The Zoho keys (Step 5) and `BOOTSTRAP_ADMIN_EMAIL` are still blank. Fill them in, then `catalyst deploy` again.
> - Schema check without logging in (PowerShell): `Invoke-RestMethod "<API URL>api/system/schema-check" -Headers @{"x-subsystem-secret"="<SUBSYSTEM_SECRET>"}`

---

## Step 8 — Email sender (Catalyst console)

1. **Cloud Scale → Mail** (sometimes called **Email**) → add and **verify** a sender address (e.g. `inventory@yourdomain`). Catalyst sends a verification email to it.
2. You will enter this address as `mail_from` in Step 9. Until it is set, the app still works — it only sends in-app notifications.
3. Check it with **Admin → System Health → Send test email**. It shows Catalyst's exact answer.

> **State on 2026-10-02 — not working yet, on hold.** `hcmerchandisingasst@gmail.com` is added and confirmed, and `mail_from` / `app_url` are set, but the test email is refused: `403 VERIFICATION_NEEDED — You need to verify the email domain :: gmail.com`. A public address such as Gmail needs one of these:
> - **Mail → SMTP Configuration → Add SMTP:** sender and username = the Gmail address, host `smtp.gmail.com`, port `465`, security `SSL`, password = a **Google App Password** (Google Account → Security → 2-Step Verification on → `myaccount.google.com/apppasswords`). Not the normal Gmail password.
> - **Mail → Domain → Add Domain:** the company domain (the website is `homecartel.net`) with the DKIM and SPF records added by whoever manages its DNS, then a sender on that domain.

---

## Step 9 — First login and Admin setup (in the app)

Open the web client URL from Step 7 and log in as the **BOOTSTRAP_ADMIN_EMAIL** user. That user automatically gets the **ADMIN** role on first login.

> **State on 2026-10-01:** `BOOTSTRAP_ADMIN_EMAIL` is `hcmerchandisingasst@gmail.com`. The Development app holds **sample data** in every module (rows marked SAMPLE). Remove it before the first real sync: **Admin → System Health → Remove sample data**.
> **State on 2026-10-02 (evening):** sample data has been removed; the app shows the Zoho test company's records. The only reason codes are `TEST_COUNT` (IA) and `TEST_REBALANCE` (TO) — add the real ones from Guardrails V3 in **Admin → Reason Codes**, and in **Settings → Findings and Balance Audit** choose which reason a system-recommended correction uses. In preview, the top bar has **Switch user** to act as a second person for approvals.
> **State on 2026-10-02:** all Var Char columns are now 255 (schema check shows no short columns). Warehouses are synced from Zoho (Head Office, Warehouse QC); the two sample warehouses are inactive. Login is still open for the preview (`PREVIEW_LOGIN=open`) **while live Zoho keys are in place** — set it to `off` and redeploy before anyone else gets the link.
> To show the screens to someone without Catalyst or Zoho, open `demo/Inventory_Subsystem_Demo.html` (rebuild with `node demo/build.js`).

Go through the **Admin** menu in this order:

1. **System Health → Run schema check.** Every table must show **OK**. If one shows missing/wrong columns, fix them in Data Store (Step 3) and run it again.
2. **System Health → Test Zoho connection.** All steps must be green, and the *Stock on Hand* step must say **Field names OK**. If it says *Warehouse not found in item stock array*, your org uses the older Warehouses model: change `ZOHO_LOCATION_MODE` to `warehouses` in `functions/inventory_api/catalyst-config.json` and deploy again.
3. **Warehouses → Sync from Zoho.** Then tick **Bin-tracked** for every warehouse that uses bins (IA-6 / TO-8).
4. **Reason Codes.** Add the IA and TO reasons from *Guardrails & Audit Rules V3* (`setup/reason_codes_STARTER.csv` has placeholders only). Tick **Ref req.** where a reference number is mandatory, **SO req.** for *SO Fulfillment* (TO-3), and **Pair** for *Repaint / Variant Conversion* (IA-5).
5. **Settings.** Fill in at least: `mail_from`, `app_url` (the web client URL), `owner_ia`, `owner_to`, `owner_po`, `owner_sr` (module owners' emails). Review every row marked **OPEN ITEM** (see the table in Step 13).
6. **Users & Roles.** For each staff member added in Step 4: enter their email, tick their roles (**Requester**, **Approver**, **Resolver**, **Admin**), **Add user**. One person can hold several roles; the app still never lets anyone approve their own request.

---

## Step 10 — Scheduled jobs (Catalyst console → Cloud Scale → Job Scheduling)

All times are **Asia/Manila** (architecture Section 13). Set the project/job time zone to Asia/Manila if the console asks.

| Job | Type / target | Schedule (proposed) |
|---|---|---|
| **Balance Audit** | Job Pool of type **Function** → Job target: function `balance_audit` | Daily 01:00 (open item 15: nightly) |
| **TO-6 floating transfer monitor** | Job Pool of type **Webhook** → URL `…/server/inventory_api/api/system/jobs/to-monitor`, method POST, header `x-subsystem-secret: <your secret>` | Daily 08:00 |
| **Daily digest** | Webhook → `…/server/inventory_api/api/system/jobs/daily-digest`, POST, same header | Daily 07:00 |

Steps (console as of October 2026 — **Job Scheduling** is its own service in the dark left bar, not under Cloud Scale): **Job Pool → Create Job Pool** (one of type Function with 512MB, one of type Webhook with max count 1) → **Cron → Create Cron** → Recursive, Daily, the time, time zone Asia/Manila → **Next** → job name, the pool, then the target function or the POST URL and header. Pool, cron and job names cannot contain spaces or underscores.

> **Done on 2026-10-02 (Development):** pools `FunctionPool` and `WebhookPool`; crons `BalanceAuditNightly` (01:00), `DailyDigestMorning` (07:00) and `ToMonitorDaily` (08:00).
> **Still to do:** the two webhook crons have the header `x-subsystem-secret` with an **empty value**, so the API answers 401. Open each cron → `...` → **Edit** and paste the `SUBSYSTEM_SECRET` from `functions/inventory_api/secrets.json`.
> The TO-6 monitor also reports requests left in APPROVED for more than 15 minutes (a write to Zoho that was interrupted).

> If the webhook screen cannot send a custom header, add `?secret=<your secret>` to the end of the URL instead — the API accepts either.
>
> Balance Audit runs as long as the Job Function time limit allows. It stops at `MAX_API_CALLS` (default 1200, in `functions/balance_audit/catalyst-config.json`) to protect the Zoho daily API quota (open item 18) and reports the run as **PARTIAL**; nothing is auto-resolved for a check that did not finish.

---

## Step 11 — The physical-stock checks (Phase 3)

Balance Audit now runs **thirteen** checks: the six completeness checks (PO received no Bill, PO not received, Pre-order overdue, Sales Return no Credit Note, Credit Note quantity mismatch, Unposted/Draft Adjustment) and the **six physical-stock checks** below, which live in `functions/balance_audit/physical_checks.py`.

> **Written new on 2026-10-05.** The old Stage 0–3 code was never handed over, so each rule was written from the finding names in the architecture document (Section 10.2) and is spelled out in plain words above its check in the file. Read them and change what does not match how the floor actually works — every judgement call is a setting, not a constant.

| Finding | What it looks for | Where it lands |
|---|---|---|
| **Negative Stock** | Stock on Hand below zero in a warehouse. Skipped while an open **pre-order** purchase order covers the shortfall (`negative_stock_preorder_aware`): selling ahead of a pre-order is normal, and *Pre-order overdue* already watches those | IA inbox, no SKU lock |
| **Transfer From Negative Source** | A transfer in the scan window whose **source** warehouse is now negative for the item it sent | IA inbox, locks the SKU |
| **Phantom Adjustment** | A posted Zoho adjustment this subsystem never made (its reference is not an `IA-…` number), or one posted with **no reason**: stock moved with nothing standing behind it | IA inbox, locks the SKU |
| **Duplicate / Early Receipt** | More received on a purchase order line than was ordered (over `receipt_over_tolerance`) — usually the same delivery received twice — or a receipt dated **before** the order itself | IA inbox, locks the SKU |
| **Receiving Warehouse mismatch** | A purchase receipt booked into a different warehouse than the purchase order line asked for | IA inbox, corrective TO |
| **Unexplained discrepancy** | Zoho's own numbers disagree: an item total that is not its warehouses **plus what is in transit**, or (when `discrepancy_bin_check` is on) a warehouse total that is not the sum of its bins. The bin total is sent as the counted quantity, so the finding page opens with the corrective adjustment already filled in | IA inbox, locks the SKU |

Settings → **Physical-stock checks (Balance Audit)** holds the seven values they use: `negative_stock_preorder_aware`, `phantom_outside_subsystem`, `phantom_ignore_before`, `phantom_min_qty`, `receipt_over_tolerance`, `discrepancy_sum_check`, `discrepancy_bin_check`.

**Set `phantom_ignore_before` to the go-live date before the first real run.** Otherwise every adjustment ever made by hand in Zoho (on the test org: four "Stocktaking results" adjustments) comes in as a Phantom Adjustment and locks that SKU.

A check that cannot finish — the API budget, one of the caps in `catalyst-config.json`, or a Zoho scope it is refused — leaves its type out of `covered`, so the subsystem never auto-resolves a finding from an incomplete scan.

1. Test the rules on your PC, with no Zoho and no network:
   ```powershell
   cd "C:\Users\Enduser\Desktop\Inventory Sub-System\functions\balance_audit"
   python test_physical_checks.py   # 26 checks over one of each bad case
   ```
2. Dry run against the test org (reads Zoho, sends nothing):
   ```powershell
   python run_local.py            # prints every finding and the covered types
   python run_local.py --send     # sends them into the subsystem
   ```
3. If pre-order POs are marked with a custom field, set `PREORDER_PO_FIELD` and `PREORDER_PO_VALUE` in `functions/balance_audit/secrets.json`. Without them nothing counts as a pre-order and **every** negative is reported.
4. `catalyst deploy`, then run the job once and check **Admin → System Health → Balance Audit runs**. Either in Job Scheduling (cron `BalanceAuditNightly` → run now), or from here:
   ```powershell
   catalyst functions:execute balance_audit   # uses functions/balance_audit/catalyst-inputs.json
   ```

> **The Balance Audit refresh token needs wider read scopes (open).** On 2026-10-05 its own read-only token was refused (`401 code 57`) on `GET /salesorders` and `GET /purchasereceives`, so *Wrong-Warehouse Sales Order* and *Receiving Warehouse mismatch* could only be run with the API's wider token. Add `ZohoInventory.salesorders.READ` and the purchase-receives scope (or use `ZohoInventory.FullAccess.all` on the test org) when the Self Client for the live org is made. Until then those two checks fail each night and the run is reported PARTIAL — nothing is auto-resolved, which is the fail-safe direction.

> **State on 2026-10-05:** with the wider token the whole scan runs **SUCCESS on the test org in 25 API calls**, all thirteen types covered. The only physical findings are the four adjustments a person made directly in Zoho — correct. The other five types find nothing there because the test org holds no bad case for them: those rules are proved by `test_physical_checks.py`, not yet by a live bad case.

---

## Step 12 — Phase 0 verification on the TEST org (must pass before real use)

The Zoho API field names below are the best-known names but **must be confirmed** on the test org (architecture Section 12 note). They are all in `functions/inventory_api/src/lib/zoho.js` and marked `VERIFY`. For each one, do the action in the app, then open the request's **Zoho push log** (bottom of the request page) and the document in Zoho Inventory.

| # | What to verify | How |
|---|---|---|
| 1 | Adjustment create: `quantity_adjusted`, `location_id` per line, `reference_number` | Submit a small +1 adjustment and approve it with a second user (while `ia3_qty_threshold` is blank every adjustment needs approval). Status should reach **VERIFIED**; the Zoho adjustment shows the IA-… number as reference |
| 2 | Duplicate guard can find an adjustment by reference | In Zoho, search adjustments for an IA-… number from test 1 — it must be found by that reference. (The guard runs before every push; `ADOPT_EXISTING` in a push log means it prevented a double post) |
| 3 | Bin payload (`storages`) | Only after 1 works: set `zoho_send_bins` = true, submit in a bin warehouse, check the bin in Zoho. If Zoho rejects it, the push log shows Zoho's message — adjust `buildAdjustmentPayload` in `zoho.js` |
| 4 | Transfer create: `from_location_id`, `to_location_id`, `quantity_transfer`, `is_intransit_order` | Submit a transfer. It should show **PUSHED** (in transit) — then press **Confirm receipt** → **TRANSFERRED** |
| 5 | Draft Bill really lands as **Draft** | Create one from a PO finding. The finding history says the status Zoho returned and warns if it is not draft |
| 6 | Draft Credit Note and the `salesreturn_id` link | Create one from an SR finding; check it is linked to the Sales Return in Zoho |
| 7 | Balance Audit list/detail field names (`received_status`, `billed_status`, `purchasereceives`, `bills`, `salesreturnreceives`, `creditnotes`) | Make one bad case of each type on the test org, run `python run_local.py`, confirm each is detected |

> **Results on 2026-10-02 (test org):**
>
> | # | Result |
> |---|---|
> | 1 | **Passed.** `IA-20261002-027224` (+1 DVW-1617, Head Office) reached VERIFIED. Zoho creates the reason itself when the label is new, and posts to **Cost of Goods Sold** by default — accounting to confirm the account |
> | 2 | **Passed.** Adjustment found by reference number; transfer found by transfer order number |
> | 3 | **Passed for transfers.** `TO-20261002-034130` moved 1 × DVW-1617 from Warehouse QC / Default Area to Head Office / Package Area. Bins are sent as `from_storages` / `to_storages` with the bin's `storage_id`. The adjustment form (`storages`) is built the same way but not yet tried |
> | 4 | **Passed.** `TO-20261002-026125` went PUSHED (in transit) → TRANSFERRED. Zoho needs `transfer_order_number` (the TO-… number is sent) and a `date` on `markastransferred` |
> | 5 | **Passed.** Draft bill `PO-00003-DRAFT` created from a finding, status draft. Lines come from Zoho's pre-filled bill so they carry the receive IDs; `is_draft: true` is required |
> | 6 | **Passed.** Draft credit note `CN-00003` created from the `RMA-SUBSYS-001` finding and linked to it. The sales order must have an invoice; `salesreturn_id` goes in the query; the body is Zoho's pre-filled credit note plus `is_draft: true` |
> | 7 | **Passed.** Balance Audit detected a PO received with no bill, a PO never received and a sales return with no credit note (sample documents PO-00001…3, RMA-SUBSYS-001) |
> | Bins on adjustments | **Passed.** +1 into a bin (`in_quantity`) and −1 out of a bin (`out_quantity`) both VERIFIED |
>
> The approval step by a second person is still untested: the preview login has a single user, so test 1 used `ia3_qty_threshold = 5` (now blank again). Test it once login is on with two users.
> Test reason codes `TEST_COUNT` (IA) and `TEST_REBALANCE` (TO) were added for these tests; deactivate them before go-live.

---

## Step 13 — Open items from the architecture (Section 17) — how the build handles them

Nothing here was decided silently. Each one is a **Setting** (Admin → Settings) or a clearly marked spot in code, so the decision can be changed without a rebuild.

| # | Decision needed | What the build does now | Where to change |
|---|---|---|---|
| 1 | IA-3 quantity threshold | **Blank = every adjustment needs approval** (safe until a number is set) | Setting `ia3_qty_threshold` |
| 2 | IA-4 when a pending adjustment exists | BLOCK (proposed default) | Setting `ia4_pending_outcome` |
| 3 | What a FLAG does | Warning only, logged (proposed) | Setting `flag_mode` = WARN / APPROVAL |
| 4 | Push retry policy | 0 automatic retries; manual **Retry push** button | Setting `push_auto_retries` |
| 5 | TO in transit or transferred; where receipt is confirmed | In transit; destination confirms receipt **inside the subsystem** | Setting `to_create_mode` |
| 6 | Draft Bill quantity basis | Quantity received (proposed) | Setting `draft_bill_qty_basis` |
| 7 | SR-2 age threshold | 7 days (proposed) | Setting `sr2_days` |
| 8 | Who finalizes drafts; does a draft resolve a finding | Draft moves the finding to DRAFT_CREATED; the resolver still resolves it; next run verifies | Decide, then adjust `findings_service.js` if needed |
| 9 | PO-1…PO-4 enforcement point | Not built — needs a decision (flags via Balance Audit, or a later PO phase) | — |
| 10 | Align Guardrails V3 wording on PO-5 / SR-2 | Documentation only | V3 document |
| 11 | Keep the accounting variance check | Not built (the other six physical checks are) | `physical_checks.py` if kept |
| 12 | Which findings lock a SKU | Existing pipeline's "Blocked" set (proposed) | `functions/balance_audit/routing.py` |
| 13 | Corrective action through the lock | Yes, for that finding only (proposed) | Setting `corrective_through_lock` |
| 14 | Auto-resolve / reopen on re-check | Yes (proposed); reopen is always on | Setting `auto_resolve_on_recheck` |
| 15 | Balance Audit frequency | Nightly (proposed) | Job Scheduling |
| 16 | Module owners | Empty — **must be filled** | Settings `owner_ia/to/po/sr` |
| 17 | How direct Zoho access is removed for staff | Not in the app — Zoho Inventory **Settings → Users & Roles**: remove create/edit on Inventory Adjustments and Transfer Orders for staff roles | Zoho Inventory |
| 18 | Zoho API quota | Balance Audit capped by `MAX_API_CALLS` | `functions/balance_audit/catalyst-config.json` |

Two small assumptions were added that the document does not state — change them if they are wrong:
- **IA-5:** source and target quantity must be equal (setting `ia5_require_equal_qty`).
- **IA-6:** a bin-tracked warehouse needs *both* bin and bin quantity filled on every line.

---

## Step 14 — Test each phase, then go live

A phase is done only when (architecture Section 15): **every rule has passed one case and blocked one case**, each test wrote the right **audit-log** row (visible on the request page under *Guardrail results*), and it ran on the **test org**.

Suggested test cases (use two different users — one Requester, one Approver):

| Rule | Pass case | Block / approval case |
|---|---|---|
| IA-2 | Reason with reference | Reason that needs a reference, left empty → BLOCKED |
| IA-6 | Bin warehouse with bin + qty | Bin warehouse, bin empty → BLOCKED |
| IA-5 | Repaint: −1 source, +1 target | Repaint with one line → BLOCKED; open PO on the SKU → FLAG |
| SKU lock | Item with no open locking finding | Item with a PHANTOM_ADJUSTMENT finding → BLOCKED; same item started from inside the finding → passes the lock |
| IA-1 | +1 in one warehouse | −1 in A, then +1 in B within 3 days → BLOCKED with link to TO form |
| IA-4 | First adjustment of the day | Second while first is pending → BLOCKED; after first is done → NEEDS_APPROVAL |
| IA-3 | Small + adjustment (after threshold is set) | Any write-down → PENDING_APPROVAL; submitter tries to approve own → refused |
| IA-7 | Approved → VERIFIED | — |
| TO-2 | Two different active warehouses | Same warehouse → BLOCKED |
| TO-3 | SO Fulfillment with SO number | SO Fulfillment without SO number → BLOCKED |
| TO-8 | Bins filled | Bin warehouse, bin empty → BLOCKED |
| TO-1 | Qty ≤ Stock on Hand | Qty > Stock on Hand → BLOCKED |
| TO-4 | — | Same items & route while one is in transit → FLAG |
| TO-5 | — | Reverse route within 30 days → PENDING_APPROVAL |
| TO-7 | Confirmed on the confirmation screen | — (the form cannot submit without it) |
| TO-6 | — | Leave a transfer in transit > 3 days (or set `to6_floating_days` = 0 for the test) → listed in Open Transfers + notification |

**Go-live checklist** (architecture Section 16):
- [ ] Bin locations populated for every SKU in Zoho.
- [ ] Opening stock loaded through Zoho's native Opening Stock field.
- [ ] Staff create/edit access to Inventory Adjustments and Transfer Orders **removed in Zoho**.
- [ ] Module owners and Approvers named and set (Settings + Users & Roles).
- [ ] All open items in Step 13 decided.
- [ ] Zoho API quota checked against Balance Audit's scan size.
- [ ] Repeat Step 5 for the **live** organization, update both `secrets.json` files, `catalyst deploy`.
- [ ] In the Catalyst console, **deploy Development → Production** (this also creates the DataStore tables in Production), redo Step 4 users and Step 9 setup in Production, and recreate the Step 10 jobs with the Production URL.

---

## Troubleshooting

| You see | Meaning / fix |
|---|---|
| Login page keeps coming back | Authentication not enabled (Step 4), or the user did not accept the Catalyst invitation |
| "Your account has no role yet" | Admin → Users & Roles → tick at least one role |
| "Warehouse is not in the subsystem warehouse list" | Admin → Warehouses → Sync from Zoho |
| Push failed: `Zoho … failed: …` | Read Zoho's message in the request's Zoho push log. Usually a field name (Step 12) or a missing scope (Step 5) |
| "ZOHO_ORG_ID is not set" | `functions/inventory_api/secrets.json` missing or not deployed — check the file name, then `catalyst deploy` |
| Schema check shows missing columns | Column misspelled or missing in Data Store — compare with `setup/DATASTORE_TABLES.md` |
| Balance Audit run shows PARTIAL | A check failed or `MAX_API_CALLS` was reached — the notes column says which |
| No emails | `mail_from` empty or not verified in Catalyst Mail (Step 8); in-app notifications still work |
| Buttons do nothing on POST, 401/403 in browser console | Catalyst CSRF header — `client/js/api.js` sends `X-ZCSRF-TOKEN` from the `ZD_CSRF_TOKEN` cookie; confirm the cookie name in current Catalyst docs |

---

## For developers — offline test

```powershell
cd "C:\Users\Enduser\Desktop\Inventory Sub-System\functions\inventory_api"
npm install
node ..\..\tests\smoke_test.js
```
Runs the real API against a fake Catalyst DataStore and fake Zoho: IA blocked → fixed → verified, approval rules, IA-1/IA-4/IA-5, TO-1/2/3/5/7, in-transit receive, findings ingest/dedup/lock/corrective/draft bill/auto-resolve/reopen, jobs. Expected last line: `ALL SMOKE TESTS PASSED`.

If you add or rename a DataStore column, edit `functions/inventory_api/src/schema.js`, then run `node setup/gen_schema_doc.js` to refresh the table checklist.
