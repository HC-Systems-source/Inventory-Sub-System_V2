# Inventory Sub-System — Re-Audit & Post-Remediation Bug Report

**Date:** October 5, 2026  
**Auditor:** Antigravity AI Engine  
**Project Workspace:** `C:\Users\Enduser\Desktop\Inventory Sub-System`  
**Reference Commit:** [`3c9c750`](https://github.com/Yhelie08/Inventory-Sub-system/commit/3c9c7502dbcb99b49d77fcbce7c901c616174c8f) ("*Fix the nine real findings from the diagnostic report*")  
**Status:** **RE-AUDIT COMPLETED — NO FIXES APPLIED YET**  

---

## 1. Executive Summary

Following the implementation and commit of fixes for the original 11 diagnostic items in commit `3c9c750`, a secondary comprehensive re-audit was performed across both the backend services (`functions/inventory_api`), physical audit engines (`functions/balance_audit`), client UI (`client/`), and background crons.

### Current Test Suite Health
All offline test suites pass cleanly:
- **Node.js Smoke Test:** `node tests/smoke_test.js` passed (144 guardrail audit rows, 2 adjustments, 3 transfers, 22 notifications).
- **Python Physical Checks Test:** `python functions/balance_audit/test_physical_checks.py` passed (29 checks run, 0 failures).
- **Client Demo Build:** `node demo/build.js` built `Inventory_Subsystem_Demo.html` (184 KB) cleanly.

### Key Audit Outcome
The primary operational logic flaws (investigation routing fall-through, credit note crash loop, BigInt ROWID comparisons, notifications role resolution, settings parsing fallbacks) were **successfully fixed**.

However, this re-audit identified **5 remaining bugs and edge cases**:
1. **1 High-Severity Secondary Regression:** The early receipt physical check now locks *all* SKUs on a purchase order rather than just the items actually received early.
2. **2 Medium-Severity Logic / Permission Bugs:**
   - Multi-line purchase orders can trigger false auto-resolutions of over-receipt findings.
   - Pure Admins are shown action buttons on the Investigation card that trigger `403 Forbidden` on submit.
3. **1 Performance / Quota Flaw:** An N+1 database query loop in `requestsForItem` rapidly exhausts Catalyst Data Store fetch allowances (directly contributing to the `FREE_USAGE_LIMIT_REACHED` outage).
4. **1 Operational Bug:** Webhook crons fail daily with 401 Unauthorized due to a missing query parameter in Catalyst Job Scheduling.

---

## 2. Status of the Original 11 Diagnostic Items

| Bug ID | Component | Status | Notes |
| :--- | :--- | :---: | :--- |
| **BUG-01** | `investigation.js` | ✅ **Fixed** | Explicit branches for `DUPLICATE_EARLY_RECEIPT` and `RECEIVING_WAREHOUSE_MISMATCH` now recommend corrections (`CORRECTIVE_IA` / `CORRECTIVE_TO`). |
| **BUG-02** | `zoho.js` | ✅ **Fixed** | `line_items` is protected from deletion and `(body.line_items \|\| []).forEach` handles nullish checks safely. |
| **BUG-03** | `findings_service.js`, `notify.js` | ✅ **Fixed** | In-app notifications now target `['RESOLVER', 'ADMIN']` when a finding locks a SKU or when no module owner is set. |
| **BUG-04** | `findings_service.js` | ✅ **Fixed** | `newerRow` now safely compares 18-digit Catalyst ROWIDs using `BigInt`. |
| **BUG-05** | `investigation.js` | ✅ **Fixed** | `WRONG_WAREHOUSE_SO` findings route to a corrective transfer (`CORRECTIVE_TO`) from the donor warehouse holding sufficient stock. |
| **BUG-06** | `physical_checks.py` | ⚠️ **Partial / Regressed** | Populates SKU metadata, but introduced an over-locking regression (see **BUG-A** below). |
| **BUG-07** | `guardrails/common.js` | ✅ **Improved** | Narrows requests before fetching lines in batches of 100, preventing unbounded `IN` clauses. |
| **BUG-08** | `completeness_checks.py` | ✅ **Fixed** | `_setting_int` handles non-numeric inputs with a safe fallback default. |
| **BUG-09** | `physical_checks.py` | ✅ **Fixed** | Multi-warehouse POs store lists in `wanted.setdefault(item_id, []).append(...)`. |
| **BUG-10** | `requests.js` vs `views_findings.js` | ⚠️ **Active Discrepancy** | Header link was protected, but Investigation action card button remains active for Admins and fails on submit (see **BUG-C** below). |
| **BUG-11** | `to_service.js` | ✅ **Fixed** | Receipt of a corrective transfer now logs `CORRECTIVE_TO_RECEIVED` to `finding_actions`. |

---

## 3. Catalog of Remaining & Newly Identified Bugs

---

### 🟠 BUG-A [HIGH]: Early Receipt Check Locks All SKUs on the Purchase Order

- **Affected File:** [functions/balance_audit/physical_checks.py](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/balance_audit/physical_checks.py#L543-L556)
- **Lines:** 543–556
- **Subsystem:** Balance Audit Physical Checks (`check_purchase_receipts`)

#### Root Cause
In `physical_checks.py`:
```python
# physical_checks.py:543-556
for receive in receives:
    received_on = _date(receive.get("date"))
    if not (ordered_on and received_on and received_on < ordered_on):
        continue
    for line in lines or [{}]:
        item_id = str(line.get("item_id") or "")
        warehouse = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
        findings.append(_raise(zoho, {
            "finding_type": "DUPLICATE_EARLY_RECEIPT",
            "sku": str(line.get("sku") or ""), "item_id": item_id, "warehouse_id": warehouse,
            "reference_type": "PO", "reference_id": po_id, "reference_no": number,
            "dedup_key": "DUPLICATE_EARLY_RECEIPT|RECEIVE|%s|%s" % (receive.get("receive_id"), item_id),
            "evidence": { ... },
        }))
```
`lines` is assigned on line 513 as `detail.get("line_items") or []` (the **Purchase Order's line items**), NOT the line items of the `receive`!

#### Impact
If a Purchase Order contains 10 line items (e.g. 10 different lighting fixtures), and a delivery arrives early containing only 1 specific fixture, this loop iterates through every single line item on the entire Purchase Order. It raises 10 separate `DUPLICATE_EARLY_RECEIPT` findings and **locks all 10 SKUs** across the warehouse, freezing stock movements for items that were never delivered early.

Furthermore, if a PO has no line items, `lines or [{}]` produces an empty dictionary, creating a finding with `item_id: ""` and `sku: ""` which regenerates the empty ghost lock in `#/locks`.

#### Proposed Fix
Inspect the line items of the early receipt (or restrict findings to items confirmed in that receive) rather than looping over all PO lines:
```python
# Fetch receipt detail to know which line items were actually received
got = _detail(zoho, "/purchasereceives", receive.get("receive_id"), "receive", "purchasereceive", "purchasereceives")
receive_lines = (got.get("line_items") if got else None) or lines
for line in receive_lines:
    item_id = str(line.get("item_id") or "")
    if not item_id:
        continue
    warehouse = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
    findings.append(_raise(zoho, {
        "finding_type": "DUPLICATE_EARLY_RECEIPT",
        "sku": str(line.get("sku") or ""),
        "item_id": item_id,
        "warehouse_id": warehouse,
        "reference_type": "PO",
        "reference_id": po_id,
        "reference_no": number,
        "dedup_key": "DUPLICATE_EARLY_RECEIPT|RECEIVE|%s|%s" % (receive.get("receive_id"), item_id),
        "evidence": { ... },
    }))
```

---

### 🟡 BUG-B [MEDIUM]: Multi-Line PO Over-Receipt False Auto-Resolution

- **Affected File:** [functions/inventory_api/src/services/investigation.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/investigation.js#L221-L228)
- **Lines:** 221–228
- **Subsystem:** Root Cause Analysis & Automated Resolution Service (`investigatePo`)

#### Root Cause
In `investigation.js`:
```javascript
// investigation.js:221-228
if (f.finding_type === 'DUPLICATE_EARLY_RECEIPT') {
  const poLine = (po.line_items || []).find((l) => String(l.item_id) === String(f.item_id)) || {};
  const over = num(poLine.quantity_received) - num(poLine.quantity);
  if (num(ev.over_by) > 0) {
    if (over <= 0) {
      return {
        conclusion: `${po.purchaseorder_number} is no longer over-received in Zoho (${num(poLine.quantity_received)} of ${num(poLine.quantity)}). The receipt was corrected; nothing is left to do.`,
        action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Zoho now shows ${num(poLine.quantity_received)} received of ${num(poLine.quantity)} ordered on ${po.purchaseorder_number}.` },
      };
    }
```
If a purchase order contains multiple lines for the same item (e.g. split deliveries, shipments, or destination warehouses):
- Line 1: 5 ordered, 5 received (`over = 0`)
- Line 2: 5 ordered, 9 received (`over = +4`, over-received)

`(po.line_items || []).find(...)` always stops at the **first** line matching `item_id` (Line 1). For Line 1, `over = 5 - 5 = 0 <= 0`.

#### Impact
The investigation engine immediately triggers the `over <= 0` condition, declares that the over-receipt was resolved in Zoho, and offers the **Resolve** action. If clicked, the finding closes and the excess 4 units from Line 2 remain permanent phantom inventory in Zoho without a corrective adjustment.

#### Proposed Fix
Aggregate `quantity_received` and `quantity` across all matching lines for that item on the purchase order (or filter by matching warehouse):
```javascript
const matchingLines = (po.line_items || []).filter((l) => String(l.item_id) === String(f.item_id));
const totalReceived = matchingLines.reduce((sum, l) => sum + num(l.quantity_received), 0);
const totalOrdered = matchingLines.reduce((sum, l) => sum + num(l.quantity), 0);
const over = totalReceived - totalOrdered;
```

---

### 🟡 BUG-C [MEDIUM]: Investigation Card Action Button Rejects Pure Admins with 403

- **Affected Files:**
  - Client UI: [client/js/views_findings.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/client/js/views_findings.js#L49) (Lines 49, 93)
  - Backend API: [functions/inventory_api/src/services/requests.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/requests.js#L71) (Line 71)
- **Subsystem:** Permissions & Corrective Request Ingestion

#### Root Cause
In `views_findings.js`:
```javascript
// views_findings.js:49 & 93
const resolver = has('RESOLVER') || has('ADMIN');
...
const can = resolver && a && !inv.failed;
// Renders the button:
${can ? `<div class="actions"><button class="btn" id="invDo" type="button">${esc(a.label)}</button></div>` : ''}
```
When an Admin (who does not have the `RESOLVER` role in `users_roles`) clicks the action button on the **What to do** card (e.g., *"Start corrective transfer"*), the client navigates to the prefilled form. When the Admin reviews and clicks Submit:
```javascript
// requests.js:70-71
if (body.finding_id) {
  if (!ctx.has('RESOLVER')) throw forbidden('Only Resolvers can start a corrective request from a finding.');
```
The API rejects the request with `403 Forbidden`.

#### Impact
Admins are guided by the UI to execute corrective actions, but are blocked by the API from saving or submitting them.

#### Proposed Fix
Align the API authorization check in `requests.js` with the client UI:
```javascript
// requests.js:71
if (!ctx.has('RESOLVER') && !ctx.has('ADMIN')) throw forbidden('Only Resolvers and Admins can start a corrective request from a finding.');
```

---

### 🟡 BUG-D [MEDIUM]: N+1 Datastore Read Loop in Investigation Engine

- **Affected File:** [functions/inventory_api/src/services/investigation.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/investigation.js#L64-L76)
- **Lines:** 64–76
- **Subsystem:** Data Access & Catalyst Quota Management (`requestsForItem`)

#### Root Cause
In `investigation.js`:
```javascript
async function requestsForItem(ctx, itemId) {
  const out = [];
  for (const [type, table, linesTable] of [['IA', 'ia_requests', 'ia_lines'], ['TO', 'to_requests', 'to_lines']]) {
    const lines = await ctx.db.queryAll(linesTable, `item_id = ${q(itemId)}`);
    const seen = new Map();
    for (const l of lines) {
      if (!seen.has(String(l.request_id))) seen.set(String(l.request_id), await ctx.db.get(table, l.request_id));
      const request = seen.get(String(l.request_id));
      if (request) out.push({ type, request, qty: num(l.qty), line: l });
    }
  }
  return out;
}
```
This is a textbook **N+1 query pattern**. For every unique `request_id` referencing the item, `ctx.db.get(table, l.request_id)` issues an individual `SELECT * FROM table WHERE ROWID = ...` query.

#### Impact
Opening the investigation tab for an item with 15 historical adjustments or transfers triggers 15+ separate ZCQL queries. In Zoho Catalyst Free Tier, Data Store fetch operations are strictly metered. This query amplification is a direct factor in exhausting the monthly read quota (`FREE_USAGE_LIMIT_REACHED`), which brought the development app down earlier today.

#### Proposed Fix
Batch all unique `request_id`s into a single `ROWID IN (...)` query:
```javascript
async function requestsForItem(ctx, itemId) {
  const out = [];
  for (const [type, table, linesTable] of [['IA', 'ia_requests', 'ia_lines'], ['TO', 'to_requests', 'to_lines']]) {
    const lines = await ctx.db.queryAll(linesTable, `item_id = ${q(itemId)}`);
    if (!lines.length) continue;
    const reqIds = [...new Set(lines.map((l) => String(l.request_id)).filter(Boolean))];
    const requests = reqIds.length ? await ctx.db.queryAll(table, `ROWID IN ${idList(reqIds)}`) : [];
    const byId = new Map(requests.map((r) => [String(r.ROWID), r]));
    for (const l of lines) {
      const request = byId.get(String(l.request_id));
      if (request) out.push({ type, request, qty: num(l.qty), line: l });
    }
  }
  return out;
}
```

---

### 🟢 BUG-E [LOW / OPERATIONAL]: Webhook Crons Failing Daily with 401 Unauthorized

- **Affected File:** [functions/inventory_api/src/routes/system.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/routes/system.js#L23-L28)
- **Lines:** 23–28
- **Subsystem:** Catalyst Job Scheduling (`ToMonitorDaily` at 08:00 and `DailyDigestMorning` at 07:00)

#### Root Cause
In `HISTORY.md`:
> *"Seen in the same screen, unchanged: `ToMonitorDaily` (08:00) and `DailyDigestMorning` (07:00) fail every day — those are the two webhook crons whose `x-subsystem-secret` header is still empty."*

The webhook cron tasks in Catalyst Job Scheduling invoke:
- `/server/inventory_api/api/system/jobs/to-monitor`
- `/server/inventory_api/api/system/jobs/daily-digest`
Because Catalyst Webhook crons do not send custom HTTP headers by default, `req.get('x-subsystem-secret')` is empty, failing authentication with `401 Invalid secret`.

#### Impact
- `stuckPushes` monitoring never runs (stuck `APPROVED` requests waiting to write to Zoho are never flagged).
- Daily digest emails of open findings and overdue transfers are never dispatched to module owners.

#### Remediation
[`routes/system.js#L24`](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/routes/system.js#L24) already supports query parameter authentication:
```javascript
const given = req.get('x-subsystem-secret') || req.query.secret || '';
```
In **Catalyst Console → Job Scheduling → Crons**, update the target URL for both crons to append the secret:
```
https://<catalyst-domain>/server/inventory_api/api/system/jobs/to-monitor?secret=<YOUR_SUBSYSTEM_SECRET>
https://<catalyst-domain>/server/inventory_api/api/system/jobs/daily-digest?secret=<YOUR_SUBSYSTEM_SECRET>
```

---

## 4. Prioritized Fix Plan

```
Step 1: Fix Early Receipt SKU Locking (BUG-A)
└── In physical_checks.py, restrict finding generation to lines in the receive detail.

Step 2: Aggregate Over-Receipt Quantities (BUG-B)
└── In investigation.js, sum received and ordered quantities across matching PO lines.

Step 3: Harmonize Admin Role for Corrective Requests (BUG-C)
└── In requests.js, permit both RESOLVER and ADMIN roles when body.finding_id is present.

Step 4: Batch Datastore Lookups in requestsForItem (BUG-D)
└── In investigation.js, replace individual ctx.db.get calls with single ROWID IN batch queries.

Step 5: Configure Webhook Cron Secret URLs (BUG-E)
└── Append ?secret= to the webhook endpoints in Catalyst Job Scheduling.
```

---

## 5. Verification Steps Once Addressed

1. **Physical Checks Verification:**
   ```powershell
   python functions/balance_audit/test_physical_checks.py
   ```
2. **Smoke Test Verification:**
   ```powershell
   node tests/smoke_test.js
   ```
3. **Investigation Multi-Line PO Verification:**
   Add a test case in `tests/smoke_test.js` where a PO has two lines for the same item (one normal, one over-received) to verify that `investigate()` correctly recommends `CORRECTIVE_IA` rather than auto-resolving.
