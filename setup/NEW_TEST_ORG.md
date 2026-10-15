# Rebuilding the Zoho test organization

The first test org, **Testing Company** (`941121209`), was created on 2026-09-29 with a
14-day premium trial. The trial ended about 2026-10-13 and the org dropped to the **FREE**
plan, which does not give multiple locations or bin tracking. A new org starts its own
premium trial, so this file rebuilds the same setup in a new one.

Checked on 2026-10-15 against the old org (reads still work on FREE): the profile,
locations, bins, items and stock below are what it really holds, read from the API.

> **Sign in as the same Zoho account — `lastimosa.arianne08@gmail.com`.**
> The refresh tokens belong to the *account*, not to the organization: the org is chosen
> per request by the `X-com-zoho-inventory-organizationid` header. So a new org under this
> same account keeps the existing Self Client ID/secret and **both refresh tokens working**,
> and only `ZOHO_ORG_ID` changes. Guide Step 5 does **not** have to be done again.
> A new org under a *different* account means a new Self Client and two new refresh tokens.

---

## 1. Create the organization

1. Open https://inventory.zoho.com and sign in as `lastimosa.arianne08@gmail.com`.
2. Open the **Settings** gear (top right) → **Manage Organizations** (older builds say
   *Organizations*) → **+ New Organization**. The gear menu also has an organization
   switcher at the top once there is more than one.
3. Fill the profile with the same values as the old org, so nothing in the subsystem has to
   change (`APP_TIMEZONE` is `Asia/Manila`, amounts are PHP):

   | Field | Value |
   |---|---|
   | Organization Name | `Testing Company 2` (any name — nothing reads it) |
   | Country | Philippines |
   | Currency | PHP |
   | Time Zone | Asia/Manila |
   | Language | English (`en`) |
   | Fiscal year starts | January |

4. Finish the wizard. The new org starts a **premium trial of about 14 days** — created
   today that ends around **2026-10-29**. Note that date; the same expiry will come back.

## 1b. What the API cannot do for you

Three things in this rebuild have to be done by hand in Zoho, because the API
refuses them. They are the reason `setup/zoho_seed_test_org.js` stops where it does:

- **Turning Locations on.** Not in `GET /settings/preferences`, and `PUT` there answers
  `405`. With it off, creating a location answers
  `400004 This feature has not been enabled for your organization`.
- **Turning bin tracking on for a location.** `PUT /locations/<id>` with
  `is_storage_location_enabled: true` returns *"Location has been updated"* but the flag
  stays `false`. A location whose flag is false refuses bin details on documents:
  `76014 Bin details can only be entered for bin tracked items and warehouses`.
  Bins can exist under a location and the location still not be bin-tracked, so check the
  flag, not the bin list.
- **Bin tracking is per ITEM as well as per location**, and a newly created item has it
  **off**. The location flag alone is not enough: with the item flag off the subsystem
  blocks a submission with `IA-8-ITEM` ("bin (storage location) tracking is switched off in
  Zoho"), and Zoho refuses a transfer carrying bins with `76014`. Unlike the location flag,
  **this one the API can set** - `PUT /items/<id>` with `is_storage_location_enabled: true`
  works, and `setup/zoho_seed_test_org.js` now does it.
- **Naming.** A location created in the wizard is `type=general`; the first org's
  *Warehouse QC* was `line_item_only` under Head Office. Nothing in the subsystem reads
  `type`, so either is fine — but the **name** matters, because the history, the sample
  data and the findings all say *Warehouse QC*.

## 2. Turn on locations and bins

Both are premium features and both are needed: the subsystem runs on two locations
(`ZOHO_LOCATION_MODE` is `locations`) and the IA/TO forms have bin pick-lists.

1. **Settings → Preferences → General** — turn on **Multiple Locations** (some builds call
   it *Locations*, under *Settings → Locations*).
2. **Settings → Preferences → Items** (or *Inventory*) — turn on **Bin Locations** /
   **Storage Locations**.

## 3. Create the two locations

Exactly as the old org had them:

| Name | Type | Primary | Parent | Address | Bins |
|---|---|---|---|---|---|
| **Head Office** | general (a full location) | yes | — | National Capital Region (Manila), Philippines | on |
| **Warehouse QC** | line-item only | no | Head Office | Banawe, Quezon City, NCR, Philippines | on |

- *Head Office* is the primary location and the one the first org created with the wizard.
- *Warehouse QC* was added under Head Office as a **line-item-only** location (it appears on
  document lines rather than as a full branch).
- Email on both was `lastimosa.arianne08@gmail.com`.
- Tick **bin/storage locations** on each one — the subsystem reads them per location.

## 4. Create the bins

Three in **each** location, same names (Zoho usually creates *Default Area* itself):

- `Default Area`
- `Receiving Area`
- `Package Area`

Bins are matched by Zoho's own `storage_id`, never by name, so the subsystem picks the new
IDs up by itself after the sync in step 7 — the names only have to be recognisable to staff.

## 5. Create the three items

All three: type **Inventory item**, product type **Goods**, unit **cm**, track inventory on,
returnable on, no description.

> **Through the API this takes two calls, not one.** An item created in a single call is
> filed by Zoho as *purchase-only*: it silently drops `rate` and `purchase_rate` to 0 and
> refuses `is_returnable` with *"Purchase-Only items and Service items are not
> returnable"*. A follow-up `PUT` with `can_be_sold` and `can_be_purchased` set to true,
> carrying the rates again, fixes it. `setup/zoho_seed_test_org.js` does both.

| SKU | Name | Selling rate | Cost rate |
|---|---|---|---|
| `DVW-1617` | Arandale \| Alabaster Wall Light | 40000 | 15000 |
| `10916P-GLD` | Miyata \| Chandelier - Gold Metal + White Acrylic | 50000 | 25000 |
| `UBUDBOH-55CM-PENDNT-2415-BLK` | Ubud \| Pendant Light - Black / D55cm | 35000 | 20000 |

> **Type the Miyata SKU clean as `10916P-GLD`.** In the old org it was entered as
> `10916P-GLD<TAB>1` — a literal tab character and a stray `1` inside the SKU. That tab is
> what the "stray tab" fix in the digest sentence had to work around. Do not repeat it.

## 6. Add the starting stock

Add it the way the old org had it, with **Inventory Adjustments** (reason *Stocktaking
results*) in Zoho itself, per location:

| SKU | Head Office | Warehouse QC |
|---|---|---|
| `DVW-1617` | 0 | 2 |
| `10916P-GLD` | 0 | 25 |
| `UBUDBOH-55CM-PENDNT-2415-BLK` | 18 | 2 |

Put each quantity in the location's **Default Area** bin unless you want to test a specific
bin. (The old org also had **2 Miyata chandeliers in transit** on a transfer waiting for
"Confirm receipt" — that is why its total read 27 against 25 on hand. Leave that out; the
subsystem's own transfer tests create in-transit stock when you need it.)

> Adjustments posted here by hand are exactly what the **Phantom Adjustment** rule looks
> for, so expect Balance Audit to raise findings for them on its first run — that is the
> rule working. Set `phantom_ignore_before` (Admin → Settings) to the day you finish this
> setup and run the audit again to close them.

## 7. Hand the Organization ID over

**Settings → Organization Profile** — copy the number labelled **Organization ID**.

### If you kept the same Self Client

That one number is all the subsystem needs. With it:

1. `ZOHO_ORG_ID` is replaced in `functions/inventory_api/secrets.json` and
   `functions/balance_audit/secrets.json`.
2. `catalyst deploy`.
3. **Admin → Zoho → Test Zoho connection** — expects 2 locations, item search and
   Stock on Hand with "Field names OK".
4. **Admin → Warehouses → Sync** — writes the new location IDs in and deactivates the old
   org's two rows, so the dropdowns follow by themselves.
5. The Data Store rows that point at the old org's location and item IDs are cleared
   (old findings, the three SKU locks in Warehouse QC, finished IA/TO requests) — below.

### If you made a new Self Client

A refresh token only works with the Self Client that issued it, so a new client needs two
new refresh tokens, and the Client ID, Secret and token have to land in a `secrets.json`
**together** — writing the new client in beside the old token leaves the function with keys
that cannot be used. `setup/zoho_keys.js` does exactly that, and nothing has to be pasted
into a command line or a chat:

```powershell
node setup/zoho_keys.js
```

It asks for the Client ID, the Client Secret and the **Organization ID**, then prints the
scope to paste for each function and takes the code you generate for it. For
`inventory_api` choose **[1] full access** — the bin pick-lists read
`GET /storagelocations`, which the narrow list does not allow. `balance_audit` is only ever
offered read-only scopes, because it must never write to Zoho. Each code lasts 10 minutes
and works once, so generate one, paste it, then generate the next.

Afterwards the deploy and the checks are the same as above.

---

## 8. Clear the rows the old organization left behind

The new org issues brand new location and item IDs, so every stored request, finding and
audit row still refers to IDs Zoho has never heard of. The old findings can no longer be
resolved against Zoho, and their **SKU locks still block those SKUs**.

`POST /api/system/reset-test-data` clears them. It takes the shared secret, and `confirm`
has to carry the organization ID that is configured **right now**, so it cannot fire while
the subsystem still points somewhere else. It **deletes nothing** until `apply=yes`.

```powershell
$url    = "https://inventory-sub-system-938178133.development.catalystserverless.com/server/inventory_api"
$secret = (Get-Content "functions\inventory_api\secrets.json" | ConvertFrom-Json).SUBSYSTEM_SECRET
$org    = (Get-Content "functions\inventory_api\secrets.json" | ConvertFrom-Json).ZOHO_ORG_ID

# 1. Count first — this deletes nothing
Invoke-RestMethod -Method Post -Headers @{ "x-subsystem-secret" = $secret } `
  -Uri "$url/api/system/reset-test-data?confirm=$org" | ConvertTo-Json -Depth 5

# 2. Then delete
Invoke-RestMethod -Method Post -Headers @{ "x-subsystem-secret" = $secret } `
  -Uri "$url/api/system/reset-test-data?confirm=$org&apply=yes" | ConvertTo-Json -Depth 5
```

It clears ten tables — `ia_requests`, `ia_lines`, `to_requests`, `to_lines`, `findings`,
`finding_actions`, `guardrail_audit_log`, `zoho_push_log`, `notifications`,
`balance_audit_runs` — and never touches `users_roles`, `settings`, `reason_codes` or
`warehouses`, which all survive an org change.

## 9. A word on Zoho's rate limit

Zoho limits how often a refresh token may be exchanged for an access token, and answers
*"You have made too many requests continuously"* for several minutes once that is hit. Each
separate run of a script mints a new access token, so a burst of small runs trips it. The
scripts here cache the token for its hour; when you do hit it, nothing is wrong — wait a
few minutes and carry on.

## 10. Check it from this PC, before and after

`node setup/zoho_org_check.js <org id>` reads an organization with the keys already in
`secrets.json` and writes nothing. It refreshes both tokens, lists the organizations the
account can see, and prints the locations, bins, items, per-location stock and the
stock-on-hand field names that `ZOHO_LOCATION_MODE=locations` expects — with a warning on
anything the subsystem would trip over (fewer than two locations, no bins, a SKU carrying a
tab or space). Run it on the new org **before** editing `secrets.json`:

```powershell
node setup/zoho_org_check.js 123456789
```
