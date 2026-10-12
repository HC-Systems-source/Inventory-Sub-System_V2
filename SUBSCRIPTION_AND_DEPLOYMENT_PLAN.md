---
title: Inventory Subsystem — Subscription & Production Deployment Strategy
tags:
  - inventory-system
  - zoho-catalyst
  - zoho-inventory
  - devops
  - billing
date: 2026-10-07
status: Decided
selected_catalyst_plan: "Catalyst Lite ($10/month)"
minimum_zoho_inventory_tier: "Premium Plan ($79/month billed annually)"
---

# Inventory Subsystem — Subscription & Deployment Strategy

> [!INFO] Executive Summary
> For the **Inventory Sub-System** (Home Cartel), the decided serverless infrastructure tier is **Zoho Catalyst Lite ($10/month)**. This document outlines why this tier fits the project's technical specifications, what backend requirements exist for **Zoho Inventory**, and the exact step-by-step checklist to deploy from Development into Production.

---

## 1. Plan Decision & Resource Feasibility Analysis

```mermaid
graph TD
    subgraph Client["Staff Web Client (Internal)"]
        UI["client/ (HTML/JS)"]
    end

    subgraph Catalyst["Zoho Catalyst: Lite Plan ($10/mo)"]
        API["inventory_api (Node.js Advanced I/O)"]
        Audit["balance_audit (Python 3.9 Job)"]
        DS[("DataStore: 14 Tables / 134 Columns")]
        Jobs["Job Scheduling: 3 Daily Crons"]
    end

    subgraph Zoho["Zoho Inventory (Premium Tier)"]
        ZI_API["Zoho REST API (10,000 req/day quota)"]
        Bins["Multi-Bin Storage Locations"]
        WH["Warehouses & Stock on Hand"]
    end

    UI -->|Web Client Calls| API
    API -->|Reads / Writes| DS
    API -->|Transactions & Verification| ZI_API
    Audit -->|Nightly Read-only Scan| ZI_API
    Audit -->|Ingests Findings| DS
    Jobs -.->|Triggers| Audit
    Jobs -.->|Webhooks| API
```

### Catalyst Metric Breakdown: Allocated vs. Actual Need

| Component / Metric | Catalyst Lite ($10/mo) Allowance | Subsystem Projected Monthly Usage | Feasibility / Margin |
| :--- | :--- | :--- | :--- |
| **Functions** *(GB-seconds)* | **Up to 0.65625 Mn** (656,250 GB-s) | **~15,000 – 30,000 GB-s**<br>• Node.js API: ~2,500 GB-s<br>• Python Audit: ~10,800 GB-s | 🟢 **>20x Margin** (Consumes <5% of pool) |
| **Webclient Hosting** *(Calls)* | **Up to 26.25 Mn** calls | **~5,000 – 20,000** hits/mo<br>(Internal staff usage only) | 🟢 **Immense Headroom** |
| **Data Store SELECT** *(Rows)* | **Up to 0.175 Mn** (175,000 rows) | **~60,000 – 120,000** rows/mo<br>• Requests & Audit logs<br>• Finding lookups & locks | 🟡 **Sufficient for Launch**<br>*(Monitor via Console; upgrade to Basic $25/mo if audit backlog exceeds 175k)* |
| **Stratus Object Storage** | **Up to 26.25 Mn** ops | Negligible (Assets served statically) | 🟢 Fully Covered |
| **AppSail** | Up to 131.25 GB-s | 0 (Subsystem uses Serverless Functions, not containerized AppSail) | 🟢 Not Utilized |

---

## 2. Zoho Inventory Prerequisite: Premium Tier

> [!WARNING] Critical Platform Dependency
> The subsystem **cannot operate on Zoho Inventory Free or Standard tiers** due to two strict technical blockers:

1. **Bin Locations (`storagelocations`):**
   - **Enforced Rules:** Guardrails `IA-6` and `TO-8` strictly require bin validation (`from_storages`, `to_storages`, `storage_id`).
   - **Requirement:** Zoho Inventory **Premium** (up to 2,000 bins/warehouse) or **Enterprise** (up to 5,000 bins/warehouse). Standard has **zero** bin support.
2. **Nightly Balance Audit API Quota:**
   - **Catalog Size:** ~8,000+ SKUs scanned nightly across warehouses.
   - **Requirement:** Zoho Inventory **Premium / Enterprise** provides **10,000 API calls/day** (vs. Standard's 2,500/day limit).

*(Note: If Home Cartel is subscribed to **Zoho One**, Zoho Inventory Enterprise is automatically included).*

---

## 3. Production Deployment Checklist

### Phase 1: Catalyst Subscription Activation
- [ ] Log in to [Zoho Catalyst Console](https://console.catalyst.zoho.com).
- [ ] Navigate to **Billing & Subscriptions**.
- [ ] Select **Catalyst Lite ($10 / month)** and enter company payment credentials.
- [ ] Verify billing status is active.

### Phase 2: Live Zoho OAuth Credentials Setup
- [ ] Open [Zoho API Console](https://api-console.zoho.com) and create a **Self Client** for the **Live Organization**.
- [ ] Generate OAuth authorization code for `inventory_api` with required scopes:
  ```
  ZohoInventory.items.READ,ZohoInventory.settings.READ,ZohoInventory.inventoryadjustments.CREATE,ZohoInventory.inventoryadjustments.READ,ZohoInventory.transferorders.CREATE,ZohoInventory.transferorders.READ,ZohoInventory.transferorders.UPDATE,ZohoInventory.purchaseorders.READ,ZohoInventory.bills.CREATE,ZohoInventory.bills.READ,ZohoInventory.salesreturns.READ,ZohoInventory.creditnotes.CREATE,ZohoInventory.creditnotes.READ,ZohoInventory.creditnotes.UPDATE
  ```
- [ ] Generate OAuth authorization code with read-only scopes for `balance_audit`.
- [ ] Update `functions/inventory_api/secrets.json` and `functions/balance_audit/secrets.json` with the live refresh tokens and Live Organization ID.
- [ ] Set `PREVIEW_LOGIN: "off"` in `functions/inventory_api/secrets.json`.

### Phase 3: Push to Production
- [ ] From local terminal, execute deployment:
  ```powershell
  catalyst deploy
  ```
- [ ] In Catalyst Console, deploy **Development → Production**.
- [ ] Verify all 14 DataStore tables are provisioned in Production.

### Phase 4: Production Configuration & Schedulers
- [ ] Switch console environment dropdown to **Production**.
- [ ] **Cloud Scale → Authentication:**
  - Turn **Hosted Authentication** ON (Public sign-up OFF).
  - Invite Admin user (`hcmerchandisingasst@gmail.com`) and assign subsystem roles.
- [ ] **Job Scheduling:** Configure the 3 recurring jobs using the Production URL:
  - `BalanceAuditNightly`: Cron at 01:00 AM Manila Time (Function Pool → `balance_audit`).
  - `ToMonitorDaily`: Cron at 08:00 AM Manila Time (Webhook Pool → `/api/system/jobs/to-monitor` with `x-subsystem-secret`).
  - `DailyDigestMorning`: Cron at 07:00 AM Manila Time (Webhook Pool → `/api/system/jobs/daily-digest` with `x-subsystem-secret`).
- [ ] **Mail:** Verify domain DKIM/SPF on `homecartel.net` or configure SMTP Google App Password to avoid `403 VERIFICATION_NEEDED`.
- [ ] **App address (optional, no cost):** the app keeps its free Catalyst Web Client Hosting URL — the Development URL minus `.development`. **AppSail is not an option here:** it is a runtime for containerized apps, not a naming service, and its Lite allowance (131.25 GB-s) cannot carry an always-on instance. For a branded address instead, use **Cloud Scale → Host and Manage → Domain Mappings** in Production: add e.g. `inventory.homecartel.net`, create the two CNAME records at the DNS provider (the second carries Catalyst's ownership hash), free Group SSL, up to 5 domains per app; the default URL stays live. *Blocked until DNS access for `homecartel.net` is available.*

---

## 4. Cost Summary Matrix

| Service | Selected Tier | Cost | Billing Model |
| :--- | :--- | :--- | :--- |
| **Zoho Catalyst** | **Catalyst Lite** | **$10 / month** | Fixed Monthly Recurring |
| **Zoho Inventory** | **Premium Edition** | **$79 / month** | Billed Annually (or included in Zoho One) |
| **Email Relay** | **Company Domain / SMTP** | **$0** | Included in existing Google Workspace / DNS |
| **Total Ongoing Cost** | — | **~$89 / month** | Complete Cloud Stack |

---

## 5. Escalation Trigger: When to Upgrade to Basic ($25/mo)

> [!TIP] Scaling Rule
> You do **not** need to upgrade to Basic immediately. Monitor your monthly consumption under **Catalyst Console → Billing → Usage Reports**:
> - If **Data Store SELECT operations** exceed **140,000 rows/month** (80% of Lite allowance), upgrade to **Basic ($25/month)** to increase database capacity to **500,000 rows/month**.
