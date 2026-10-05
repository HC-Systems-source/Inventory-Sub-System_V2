# Inventory Sub-System — System Diagnostic & Bug Audit Report

**Date:** October 5, 2026  
**Auditor:** Antigravity AI Engine  
**Project Workspace:** `C:\Users\Enduser\Desktop\Inventory Sub-System`  
**Status:** **DIAGNOSTIC ONLY — NO FIXES APPLIED YET (Awaiting Authorization)**  

---

## 1. Executive Summary

A comprehensive diagnostic audit was conducted across the entire **Inventory Sub-System** codebase, including the Node.js API services (`functions/inventory_api`), Python Balance Audit crons (`functions/balance_audit`), guardrail evaluation engines, and frontend client components (`client/`).

### Test Suite Execution vs. Static Architecture Analysis
- **Offline Smoke Tests:** `node tests/smoke_test.js` passed (128 audit rows, 2 adjustments, 2 transfers, 6 notifications generated in mock environment).
- **Physical Checks Smoke Tests:** `python test_physical_checks.py` passed (26 test cases, 0 failed).
- **Demo Build:** `node demo/build.js` built `Inventory_Subsystem_Demo.html` cleanly.

However, deep static and cross-subsystem code analysis revealed **11 bugs and architectural vulnerabilities** that cause silent operational failures, incorrect investigation conclusions, false auto-resolutions, unhandled runtime crashes, and scalability bottlenecks under production conditions.

### Severity Breakdown
| Severity | Count | Primary Impact |
| :--- | :---: | :--- |
| 🔴 **Critical** | 1 | False auto-resolution of physical discrepancies without correction |
| 🟠 **High** | 2 | Uncaught runtime `TypeError` crashing API & 100% silent loss of in-app notifications |
| 🟡 **Medium** | 5 | 64-bit ID precision loss, incorrect action recommendation, ghost SKU locks, query limit blowout, unhandled `ValueError` |
| 🟢 **Low** | 3 | Multi-line PO warehouse map overwrites, Admin role lockout on corrective requests, missing audit trail records |

---

## 2. Issue Catalog & Technical Analysis

---

### 🔴 BUG-01 [CRITICAL]: Investigation Engine False Auto-Resolution on PO Discrepancies

- **Affected File:** [functions/inventory_api/src/services/investigation.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/investigation.js#L144-L166)
- **Lines:** 144–166, 202–204
- **Subsystem:** Root Cause Analysis & Automated Resolution Service (`investigation.js`)

#### Root Cause
Findings of types `DUPLICATE_EARLY_RECEIPT` and `RECEIVING_WAREHOUSE_MISMATCH` carry `reference_type: 'PO'` and `reference_id: po_id`.  
When the user clicks **Investigate**, `investigate()` routes by `reference_type`:
```javascript
// investigation.js:203
if (f.reference_type === 'PO' && f.reference_id) r = await investigatePo(ctx, f, facts);
```
Inside `investigatePo()`, the function only contains explicit logic for `PO_RECEIVED_NO_BILL`. For every other PO finding, it falls through to:
```javascript
// investigation.js:162-163
// PO_NOT_RECEIVED / PREORDER_OVERDUE
if (receives.length) return { 
  conclusion: `${po.purchaseorder_number} has now been received (${receives.map((r) => r.receive_number).join(', ')}). Nothing is left to do.`, 
  action: { kind: 'RESOLVE', label: 'Resolve the finding', note: `Received in Zoho: ${receives.map((r) => r.receive_number).join(', ')}.` } 
};
```
#### Impact
By definition, `DUPLICATE_EARLY_RECEIPT` (over-receipt) and `RECEIVING_WAREHOUSE_MISMATCH` (wrong warehouse) already have `receives.length > 0`.  
The engine concludes: *"Nothing is left to do"* and suggests **RESOLVE**. If the resolver clicks "Resolve the finding", the discrepancy is closed in Catalyst DB without any corrective inventory adjustment or transfer ever taking place, creating permanent phantom stock in Zoho Inventory.

#### Proposed Remediation
Add explicit branches in `investigatePo` for `DUPLICATE_EARLY_RECEIPT` and `RECEIVING_WAREHOUSE_MISMATCH` that recommend `CORRECTIVE_IA` (for over-receipt write-off) and `CORRECTIVE_TO` (for warehouse-to-warehouse rebalancing).

---

### 🟠 BUG-02 [HIGH]: Uncaught `TypeError` in Credit Note Self-Healing Error Loop

- **Affected File:** [functions/inventory_api/src/lib/zoho.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/lib/zoho.js#L359-L372)
- **Lines:** 359–372
- **Subsystem:** Zoho Integration Client (`creditNoteFromSalesReturn`)

#### Root Cause
When creating a draft credit note from a sales return, Zoho might return a validation error matching `/Invalid (?:value passed for|Element) (\w+)/`. The code attempts to strip the offending field and retry:
```javascript
// zoho.js:364-370
const m = /Invalid (?:value passed for|Element) (\w+)/.exec(e.message);
const key = m && m[1];
const inLines = key && body.line_items.some((l) => key in l);
if (attempt >= 5 || !key || (!(key in body) && !inLines)) throw e;
delete body[key];
body.line_items.forEach((l) => { delete l[key]; });
```
If Zoho rejects `line_items` itself (e.g. `Invalid Element line_items`), `key` is `'line_items'`.
`delete body['line_items']` deletes `body.line_items`.  
Immediately on line 369, `body.line_items.forEach(...)` is called on `undefined`, throwing:
```
TypeError: Cannot read properties of undefined (reading 'forEach')
```

#### Impact
Instead of returning a clean error message or failing gracefully, the Node.js API process throws an unhandled `TypeError`, crashing the request handler and returning a generic 500 error to the client UI.

#### Proposed Remediation
Verify `body.line_items` exists before iterating, and prevent deleting `line_items` as a top-level key:
```javascript
if (key !== 'line_items') delete body[key];
if (Array.isArray(body.line_items)) {
  body.line_items.forEach((l) => { delete l[key]; });
}
```

---

### 🟠 BUG-03 [HIGH]: Complete Failure of In-App Notifications for Findings & SKU Locks

- **Affected Files:**
  - [functions/inventory_api/src/services/findings_service.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/findings_service.js#L221-L229) (Lines 221–229)
  - [functions/inventory_api/src/lib/notify.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/lib/notify.js#L17-L35) (Lines 17–35)
- **Subsystem:** In-App & Email Notification Dispatcher

#### Root Cause
In `findings_service.js`, newly ingested findings and SKU locks dispatch notifications:
```javascript
// findings_service.js:222-228
const owner = await ownerEmail(ctx, f.module);
const locksSku = bool(f.blocks_sku);
await notify(ctx, {
  emails: [owner], type: locksSku ? 'FINDING_LOCKS_SKU' : 'FINDING_NEW', reference: `Finding #${f.ROWID}`, email: locksSku,
  subject: locksSku ? `[SKU locked] ${f.finding_type} — ${f.sku || f.reference_no || f.reference_id}` : undefined,
  message: `...`,
});
```
However, in `notify.js`:
```javascript
// notify.js:32-35
const rows = recipients.filter((r) => r.user_id).map((r) => ({
  user_id: r.user_id, type, reference: reference || '', message, is_read: false, created_at: time.now(),
}));
if (rows.length) await ctx.db.insertMany('notifications', rows);
```
1. `ownerEmail` defaults to empty string `""` unless manually populated in `settings`.
2. Even if set to an email, if that email does not have an exact matching row in `users_roles`, `resolveRecipients` returns `{ user_id: '', email: ... }`.
3. `notify.js` filters out all recipients where `user_id` is empty before writing to `notifications`.
4. Most crucially: `roles: ['RESOLVER', 'ADMIN']` is **never passed**.

#### Impact
**Zero in-app notifications are created for new findings or locked SKUs.** Warehouse operators, inventory resolvers, and admins receive no in-app alert that an audit detected a discrepancy or that a SKU has been locked from stock movements.

#### Proposed Remediation
Include relevant roles in the notification call so all active Resolvers and Admins receive in-app notifications:
```javascript
await notify(ctx, {
  emails: [owner].filter(Boolean),
  roles: ['RESOLVER', 'ADMIN'],
  type: locksSku ? 'FINDING_LOCKS_SKU' : 'FINDING_NEW',
  ...
});
```

---

### 🟡 BUG-04 [MEDIUM]: 64-Bit Integer Precision Truncation on Catalyst ROWIDs

- **Affected File:** [functions/inventory_api/src/services/findings_service.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/findings_service.js#L194-L197)
- **Line:** 196
- **Subsystem:** Findings Deduplication & Ingestion

#### Root Cause
Zoho Catalyst ROWIDs are 64-bit integers (typically 18–19 digits, e.g. `187490000001234567`). In JavaScript, `Number.MAX_SAFE_INTEGER` is `9,007,199,254,740,991` (16 digits).
In `findings_service.js`:
```javascript
for (const e of existing) {
  const cur = byKey.get(e.dedup_key);
  if (!cur || Number(e.ROWID) > Number(cur.ROWID)) byKey.set(e.dedup_key, e);
}
```
Using `Number(e.ROWID)` truncates the least significant digits.  
In contrast, [functions/inventory_api/src/services/requests.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/requests.js#L206) correctly uses:
```javascript
BigInt(e.ROWID) > BigInt(cur.ROWID)
```

#### Impact
When multiple finding rows exist with the same deduplication key, the deduplication map can pick an older or incorrect row due to floating-point truncation, causing findings to update the wrong record or fail to reopen properly.

#### Proposed Remediation
Replace `Number(e.ROWID) > Number(cur.ROWID)` with `BigInt(e.ROWID) > BigInt(cur.ROWID)`.

---

### 🟡 BUG-05 [MEDIUM]: Wrong Action Suggested for Wrong-Warehouse Sales Orders

- **Affected File:** [functions/inventory_api/src/services/investigation.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/investigation.js#L136-L141)
- **Lines:** 136–141
- **Subsystem:** Sales Order Investigation Workflow

#### Root Cause
When an audit raises `WRONG_WAREHOUSE_SO` (Sales Order fulfilled/shipped from Warehouse B instead of Warehouse A), `investigate()` routes to `investigateItem()`.  
`investigateItem()` checks for items in transit or pending requests. If none exist, it falls through to branch 4:
```javascript
// investigation.js:137-140
return {
  conclusion: 'The system found nothing in transit, waiting or recently adjusted that explains this finding, and the finding carries no counted quantity to compare with Zoho. Count the item, then start a corrective adjustment for the difference.',
  action: { kind: 'CORRECTIVE_IA', label: 'Start corrective adjustment', prefill: await iaPrefill('') },
};
```
#### Impact
The system tells the user to do a stock write-off/adjustment (`CORRECTIVE_IA`). However, per Specification Section 10.5 and `routing.py`, a wrong-warehouse shipment means stock physically left the wrong warehouse; the corrective action is a Transfer Order (`CORRECTIVE_TO`) between the two warehouses to rebalance physical vs. recorded inventory, not an inventory write-off.

#### Proposed Remediation
Add a condition in `investigate` or `investigateItem` for `f.finding_type === 'WRONG_WAREHOUSE_SO'` proposing a `CORRECTIVE_TO` pre-filled with the source and destination warehouses from the finding's evidence.

---

### 🟡 BUG-06 [MEDIUM]: Ghost SKU Locks Caused by Early-Receipt Finding Schema Omission

- **Affected File:** [functions/balance_audit/physical_checks.py](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/balance_audit/physical_checks.py#L540-L556)
- **Lines:** 540–556
- **Subsystem:** Physical Checks Audit Cron (`physical_checks.py`)

#### Root Cause
In `physical_checks.py`, the `DUPLICATE_EARLY_RECEIPT` check raises findings when stock was booked in before the PO date:
```python
findings.append(_raise(zoho, {
    "finding_type": "DUPLICATE_EARLY_RECEIPT",
    "reference_type": "PO", "reference_id": po_id, "reference_no": number,
    "dedup_key": "DUPLICATE_EARLY_RECEIPT|RECEIVE|%s" % receive.get("receive_id"),
    "evidence": { ... },
}))
```
`item_id`, `sku`, and `warehouse_id` are omitted.  
In `routing.py`, `DUPLICATE_EARLY_RECEIPT` sets `blocks_sku: True`.  
In [functions/inventory_api/src/guardrails/common.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/guardrails/common.js#L40):
```javascript
SELECT * FROM findings WHERE blocks_sku = true AND status IN (...) AND (item_id IN (...) OR sku IN (...))
```
#### Impact
1. Because `item_id` and `sku` are `NULL` or empty, the ZCQL guardrail query never matches any submitted request. The rule fails to block adjustments or transfers for the affected item.
2. In the UI (`#/locks`), the SKU Locks table queries `WHERE blocks_sku = true`. It displays a lock row with an empty SKU, creating a "ghost lock" that confuses warehouse staff and cannot be resolved by fixing an item.

#### Proposed Remediation
Populate `item_id` and `sku` from the receive line items or PO line items when emitting the `DUPLICATE_EARLY_RECEIPT` finding in Python.

---

### 🟡 BUG-07 [MEDIUM]: Unbounded ZCQL `IN` Clause Scalability Bottleneck in Guardrails

- **Affected File:** [functions/inventory_api/src/guardrails/common.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/guardrails/common.js#L60-L70)
- **Lines:** 60–70
- **Subsystem:** Guardrails Engine (`relatedRequests`)

#### Root Cause
```javascript
async function relatedRequests(rctx, { table, linesTable, itemIds, statuses, since }) {
  const db = rctx.ctx.db;
  const lines = await db.queryAll(linesTable, `item_id IN ${inList(itemIds)}`);
  const reqIds = [...new Set(lines.map((l) => String(l.request_id)))].filter((id) => id !== String(rctx.request.ROWID));
  if (!reqIds.length) return [];
  const conds = [`ROWID IN ${idList(reqIds)}`];
  if (statuses) conds.push(`status IN ${inList(statuses)}`);
  if (since) conds.push(`submitted_at >= ${q(since)}`);
  const reqs = await db.queryAll(table, conds.join(' AND '));
  return reqs.map((r) => ({ ...r, lines: lines.filter((l) => String(l.request_id) === String(r.ROWID)) }));
}
```
1. `linesTable` (`ia_lines` or `to_lines`) is queried without any date or status filter. For high-volume items, this fetches thousands of historical line items across years of activity.
2. `reqIds` compiles all historical request IDs and constructs `ROWID IN (${idList(reqIds)})`.
3. Zoho Catalyst Data Store enforces a query length limit and limits the number of expressions in `IN` clauses.

#### Impact
As inventory request history grows, submitting or approving any adjustment for frequently adjusted items will crash with a ZCQL query length/syntax error.

#### Proposed Remediation
If `since` is provided, query the parent `table` (`ia_requests` or `to_requests`) filtered by `submitted_at >= since` and status first, then query lines matching those specific recent requests and items.

---

### 🟡 BUG-08 [MEDIUM]: Unhandled `ValueError` on Empty Setting Values in Audit Cron

- **Affected File:** [functions/balance_audit/completeness_checks.py](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/balance_audit/completeness_checks.py#L44-L46)
- **Lines:** 44–46, 107
- **Subsystem:** Completeness Checks Audit Cron (`completeness_checks.py`)

#### Root Cause
```python
bill_days = int(settings.get("po5_bill_days", 7))
receive_days = int(settings.get("po5_receive_days", 14))
preorder_days = int(settings.get("preorder_days", 150))
...
sr_days = int(settings.get("sr2_days", 7))
```
In Python, `dict.get(key, default)` returns the dictionary's value if `key in dict`. If an administrator cleared the input field in the settings table, the value stored in the database is the empty string `""`.
`settings.get("po5_bill_days", 7)` evaluates to `""`, and `int("")` immediately raises:
```
ValueError: invalid literal for int() with base 10: ''
```

#### Impact
The scheduled Balance Audit cron crashes immediately at startup, preventing any PO or Sales Return audit checks from executing.

#### Proposed Remediation
Use a safe integer parser:
```python
def safe_int(val, default):
    try:
        return int(val) if val not in (None, "") else default
    except (ValueError, TypeError):
        return default
```

---

### 🟢 BUG-09 [LOW]: Multi-Line PO Warehouse Overwrite in Audit Checks

- **Affected File:** [functions/balance_audit/physical_checks.py](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/balance_audit/physical_checks.py#L559-L561)
- **Lines:** 559–561
- **Subsystem:** Physical Checks Audit Cron (`physical_checks.py`)

#### Root Cause
```python
wanted = {}
for line in lines:
    wanted[str(line.get("item_id") or "")] = str(line.get("location_id") or line.get("warehouse_id") or header_wh)
```
If a single Purchase Order contains multiple lines for the same item destined for different warehouses (e.g., 50 units of SKU-A to Main Warehouse, 50 units of SKU-A to Secondary Warehouse), the dictionary key `str(item_id)` is overwritten by the last line.

#### Impact
Receipts for the earlier warehouse lines are flagged with false positive `RECEIVING_WAREHOUSE_MISMATCH` findings.

#### Proposed Remediation
Key `wanted` by a composite key `(item_id, line_id)` or track a set/list of valid destination warehouses per item.

---

### 🟢 BUG-10 [LOW]: Admin Role Forbidden on Starting Corrective Requests

- **Affected Files:**
  - [functions/inventory_api/src/services/requests.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/requests.js#L70-L72) (Line 71)
  - [client/js/views_findings.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/client/js/views_findings.js#L56) (Line 56)
- **Subsystem:** Request Service Permissions

#### Root Cause
In `client/js/views_findings.js`:
```javascript
const canResolve = app.hasRole('RESOLVER') || app.hasRole('ADMIN');
```
The client UI allows both `RESOLVER` and `ADMIN` users to click "Start corrective adjustment" or "Start corrective transfer".
However, in `requests.js`:
```javascript
if (body.finding_id) {
  if (!ctx.has('RESOLVER')) throw forbidden('Only Resolvers can start a corrective request from a finding.');
```
An administrator who does not have the explicit `RESOLVER` role string assigned in `users_roles` will be rejected by the backend with `403 Forbidden`.

#### Proposed Remediation
Update the backend check to match the client permissions:
```javascript
if (!ctx.has('RESOLVER') && !ctx.has('ADMIN')) throw forbidden('Only Resolvers and Admins can start a corrective request from a finding.');
```

---

### 🟢 BUG-11 [LOW]: Missing Audit Action on Transfer Receipt Confirmation

- **Affected File:** [functions/inventory_api/src/services/to_service.js](file:///C:/Users/Enduser/Desktop/Inventory%20Sub-System/functions/inventory_api/src/services/to_service.js#L101-L131)
- **Lines:** 101–131
- **Subsystem:** Transfer Order Receiving & Finding Resolution Link

#### Root Cause
When destination warehouse personnel confirm receipt of a transfer via `to_service.receive()`, the request status is updated to `TRANSFERRED`. However, if the transfer order was initiated from a corrective finding (`request.finding_id`), no action entry is logged in `finding_actions`.

#### Impact
The finding timeline in the UI does not show when the corrective transfer was physically received at the destination warehouse.

#### Proposed Remediation
If `request.finding_id` is present, record a `finding_actions` row with action `CORRECTIVE_TO_RECEIVED` when the transfer receipt is confirmed.

---

## 3. Risk & Impact Matrix

| Bug ID | Component | Severity | Probability | Operational Risk |
| :--- | :--- | :---: | :---: | :--- |
| **BUG-01** | `investigation.js` | 🔴 Critical | High | Users auto-resolve real stock mismatches; stock errors remain in Zoho. |
| **BUG-02** | `zoho.js` | 🟠 High | Medium | Uncaught exception crashes sales return credit note creation API. |
| **BUG-03** | `findings_service.js`, `notify.js` | 🟠 High | High | Resolvers & Admins get zero in-app alerts when findings/locks occur. |
| **BUG-04** | `findings_service.js` | 🟡 Medium | High | BigInt precision loss causes wrong deduplication & status update. |
| **BUG-05** | `investigation.js` | 🟡 Medium | Medium | Wrong-warehouse shipments advised as write-offs instead of transfers. |
| **BUG-06** | `physical_checks.py` | 🟡 Medium | Medium | Ghost SKU locks in UI that don't block actual item adjustments. |
| **BUG-07** | `guardrails/common.js` | 🟡 Medium | High (over time) | Large request history breaks guardrail ZCQL query limit. |
| **BUG-08** | `completeness_checks.py` | 🟡 Medium | Low | Empty settings string crashes Python audit cron. |
| **BUG-09** | `physical_checks.py` | 🟢 Low | Low | False positive warehouse mismatch on split-warehouse POs. |
| **BUG-10** | `requests.js` | 🟢 Low | Medium | Admin gets 403 Forbidden when initiating correction from finding. |
| **BUG-11** | `to_service.js` | 🟢 Low | Low | Incomplete audit timeline for corrective transfer receipt. |

---

## 4. Recommended Remediation Roadmap

When approved to proceed with fixes, the following phased approach is recommended:

```
Phase 1: Critical & High Priority (Operational Blockers & Data Integrity)
├── Fix BUG-01 (investigation.js PO discrepancy routing)
├── Fix BUG-02 (zoho.js line_items deletion check)
└── Fix BUG-03 (notify.js / findings_service.js in-app recipient resolution)

Phase 2: Medium Priority (Robustness, Guardrails & Audit Accuracy)
├── Fix BUG-04 (findings_service.js BigInt ROWID comparison)
├── Fix BUG-05 (investigation.js WRONG_WAREHOUSE_SO recommendation)
├── Fix BUG-06 (physical_checks.py SKU lock metadata population)
├── Fix BUG-07 (guardrails/common.js relatedRequests query optimization)
└── Fix BUG-08 (completeness_checks.py safe integer parsing)

Phase 3: Low Priority (Edge Cases, Roles & Audit Completeness)
├── Fix BUG-09 (physical_checks.py composite wanted map)
├── Fix BUG-10 (requests.js Admin role permission alignment)
└── Fix BUG-11 (to_service.js corrective transfer timeline logging)
```

---

## 5. Verification Protocol (Post-Fix)

Once fixes are authorized and applied, run the following verification steps:
1. **Unit & Smoke Tests:**
   ```powershell
   node tests/smoke_test.js
   python test_physical_checks.py
   ```
2. **Demo UI & Build Verification:**
   ```powershell
   node demo/build.js
   ```
3. **Integration Verification:**
   - Test PO early-receipt and warehouse-mismatch findings in investigation API to confirm they propose corrective actions rather than auto-resolving.
   - Verify in-app notifications appear for user roles on new findings.
