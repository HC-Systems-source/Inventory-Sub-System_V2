# Project History

A running log of what changed and why. Newest first.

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
- **Not yet deployed or tested against a real Zoho organization** — follow guide Steps 12–14 (Phase 0 verification on the TEST org first).
