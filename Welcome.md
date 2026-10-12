---
title: Inventory Subsystem — Vault Dashboard
tags:
  - dashboard
  - inventory-system
  - zoho-catalyst
date: 2026-10-07
---

# 📦 Inventory Sub-System — Knowledge Vault

Welcome to the dedicated Obsidian vault for the **Inventory Sub-System** project.

---

## 🚀 Quick Access

### 💳 Infrastructure & Deployment
- [[SUBSCRIPTION_AND_DEPLOYMENT_PLAN]] — **Decided: Catalyst Lite ($10/mo)** + Zoho Inventory Premium prerequisites and production go-live checklist.
- [[STEP_BY_STEP_CATALYST_GUIDE]] — Comprehensive 14-step setup, configuration, scheduled jobs, and testing guide.
- [[README]] — High-level architecture, module directory, and system components.

### 🛡️ Diagnostic Reports & Audit Logs
- [[SYSTEM_DIAGNOSTIC_REPORT]] — Deep audit and analysis of the 11 engine bugs and vulnerabilities.
- [[SYSTEM_RE_AUDIT_REPORT]] — Phase verification and re-audit findings.
- [[HISTORY]] — Detailed changelog, build chronology, and commit milestones.

### 🗄️ Database & Schemas
- [[setup/DATASTORE_TABLES|DataStore Tables & Columns]] — Master checklist of all 14 Catalyst DataStore tables and 134 columns.

---

## 🏗️ Architecture Summary

```mermaid
graph TD
    Staff["Staff Browser Portal (client/)"] -->|Hosted Auth| API["inventory_api (Node.js)"]
    API -->|Guardrails IA-1..7, TO-1..8| Engine["Guardrail Engine"]
    Engine -->|DataStore Reads/Writes| DS[("DataStore (14 Tables)")]
    Engine -->|Verified Writes| Zoho["Zoho Inventory (Live Org)"]
    Cron["Job Scheduling (Nightly)"] -->|Runs| Audit["balance_audit (Python)"]
    Audit -->|Read-only Scan| Zoho
    Audit -->|Ingests Findings & Locks SKUs| API
```

---

> [!TIP] Project Quick Reference
> - **Platform:** Zoho Catalyst (Node.js v24, Python 3.9)
> - **Selected Serverless Tier:** Catalyst Lite (US$ 10 / month)
> - **Zoho Organization:** Home Cartel
> - **Timezone:** Asia/Manila (GMT+8)
