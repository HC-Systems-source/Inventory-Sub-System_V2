-- Postgres schema for the Inventory Sub-System, generated from
-- functions/inventory_api/src/schema.js (the Catalyst DataStore version of
-- this file is setup/DATASTORE_TABLES.md -- this one is for Railway Postgres).
--
-- Every table gets `rowid BIGSERIAL PRIMARY KEY`. Catalyst's CREATEDTIME /
-- MODIFIEDTIME / CREATORID are not recreated here: nothing in the app code
-- reads them. `datetime` columns are plain TEXT -- the app always writes them
-- as 'YYYY-MM-DD HH:mm:ss' strings itself (src/lib/time.js) and never relies
-- on a real timestamp type, so TEXT keeps every existing string comparison
-- working unchanged.
--
-- Run once against a fresh database:
--   psql "$DATABASE_URL" -f setup/schema.sql

CREATE TABLE IF NOT EXISTS users_roles (
  rowid BIGSERIAL PRIMARY KEY,
  name VARCHAR(255),
  email VARCHAR(255),
  roles VARCHAR(255),
  active BOOLEAN,
  password_hash VARCHAR(255),
  can_delete_requests BOOLEAN,
  can_edit_requests BOOLEAN,
  zoho_staff_name VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS warehouses (
  rowid BIGSERIAL PRIMARY KEY,
  zoho_warehouse_id VARCHAR(255),
  name VARCHAR(255),
  active BOOLEAN,
  bin_tracked BOOLEAN,
  is_primary BOOLEAN
);

CREATE TABLE IF NOT EXISTS reason_codes (
  rowid BIGSERIAL PRIMARY KEY,
  module VARCHAR(255),
  code VARCHAR(255),
  label VARCHAR(255),
  requires_reference BOOLEAN,
  requires_so_number BOOLEAN,
  pair_mode BOOLEAN,
  active BOOLEAN
);

CREATE TABLE IF NOT EXISTS settings (
  rowid BIGSERIAL PRIMARY KEY,
  setting_key VARCHAR(255),
  setting_value VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS ia_requests (
  rowid BIGSERIAL PRIMARY KEY,
  request_no VARCHAR(255),
  warehouse_id VARCHAR(255),
  reason_code VARCHAR(255),
  sub_reason VARCHAR(255),
  so_number VARCHAR(255),
  account_label VARCHAR(255),
  branch VARCHAR(255),
  adjustment_type VARCHAR(255),
  adjustment_date VARCHAR(255),
  reference_no VARCHAR(255),
  notes TEXT,
  status VARCHAR(255),
  submitter_id VARCHAR(255),
  submitter_name VARCHAR(255),
  approver_id VARCHAR(255),
  approver_name VARCHAR(255),
  decision_notes TEXT,
  finding_id VARCHAR(255),
  zoho_adjustment_id VARCHAR(255),
  last_check TEXT,
  last_error TEXT,
  created_at TEXT,
  submitted_at TEXT,
  approved_at TEXT,
  pushed_at TEXT,
  verified_at TEXT
);

CREATE TABLE IF NOT EXISTS ia_lines (
  rowid BIGSERIAL PRIMARY KEY,
  request_id VARCHAR(255),
  item_id VARCHAR(255),
  sku VARCHAR(255),
  item_name VARCHAR(255),
  qty DOUBLE PRECISION,
  bin_id VARCHAR(255),
  bin_qty DOUBLE PRECISION,
  system_qty DOUBLE PRECISION,
  committed_stock DOUBLE PRECISION,
  incoming_po DOUBLE PRECISION,
  bin_location TEXT,
  validation_status VARCHAR(255),
  validation_notes TEXT
);

CREATE TABLE IF NOT EXISTS to_requests (
  rowid BIGSERIAL PRIMARY KEY,
  request_no VARCHAR(255),
  source_wh VARCHAR(255),
  dest_wh VARCHAR(255),
  reason_code VARCHAR(255),
  sub_reason VARCHAR(255),
  transfer_date VARCHAR(255),
  so_number VARCHAR(255),
  reference_no VARCHAR(255),
  notes TEXT,
  status VARCHAR(255),
  submitter_id VARCHAR(255),
  submitter_name VARCHAR(255),
  approver_id VARCHAR(255),
  approver_name VARCHAR(255),
  decision_notes TEXT,
  finding_id VARCHAR(255),
  balances_shown TEXT,
  confirmed_at TEXT,
  zoho_to_id VARCHAR(255),
  zoho_status VARCHAR(255),
  received_by VARCHAR(255),
  receipt_claimed_by VARCHAR(255),
  receipt_claimed_at TEXT,
  receipt_notes TEXT,
  receipt_photo_b64 TEXT,
  receipt_photo_mime VARCHAR(255),
  receipt_photo_name VARCHAR(255),
  receipt_approved_by VARCHAR(255),
  receipt_rejected_notes TEXT,
  last_check TEXT,
  last_error TEXT,
  created_at TEXT,
  submitted_at TEXT,
  approved_at TEXT,
  pushed_at TEXT,
  verified_at TEXT,
  transferred_at TEXT
);

CREATE TABLE IF NOT EXISTS to_lines (
  rowid BIGSERIAL PRIMARY KEY,
  request_id VARCHAR(255),
  item_id VARCHAR(255),
  sku VARCHAR(255),
  item_name VARCHAR(255),
  qty DOUBLE PRECISION,
  source_bin VARCHAR(255),
  dest_bin VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS to_qr_labels (
  rowid BIGSERIAL PRIMARY KEY,
  request_id VARCHAR(255),
  line_id VARCHAR(255),
  sku VARCHAR(255),
  item_name VARCHAR(255),
  box_seq INTEGER,
  code VARCHAR(255),
  scanned_sent_at TEXT,
  scanned_sent_by VARCHAR(255),
  scanned_received_at TEXT,
  scanned_received_by VARCHAR(255),
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS to_photos (
  rowid BIGSERIAL PRIMARY KEY,
  request_id VARCHAR(255),
  stage VARCHAR(255),
  photo_b64 TEXT,
  photo_mime VARCHAR(255),
  photo_name VARCHAR(255),
  uploaded_by VARCHAR(255),
  uploaded_at TEXT
);

CREATE TABLE IF NOT EXISTS to_photo_checks (
  rowid BIGSERIAL PRIMARY KEY,
  request_id VARCHAR(255),
  stage VARCHAR(255),
  status VARCHAR(255),
  photo_count INTEGER,
  photo_ids TEXT,
  results TEXT,
  model VARCHAR(255),
  error_message TEXT,
  checked_by VARCHAR(255),
  checked_at TEXT
);

CREATE TABLE IF NOT EXISTS findings (
  rowid BIGSERIAL PRIMARY KEY,
  dedup_key VARCHAR(255),
  finding_type VARCHAR(255),
  module VARCHAR(255),
  sku VARCHAR(255),
  item_id VARCHAR(255),
  warehouse_id VARCHAR(255),
  reference_type VARCHAR(255),
  reference_id VARCHAR(255),
  reference_no VARCHAR(255),
  evidence TEXT,
  suggested_action VARCHAR(255),
  blocks_sku BOOLEAN,
  status VARCHAR(255),
  assigned_to VARCHAR(255),
  zoho_draft_id VARCHAR(255),
  run_id VARCHAR(255),
  first_seen TEXT,
  last_seen TEXT,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS finding_actions (
  rowid BIGSERIAL PRIMARY KEY,
  finding_id VARCHAR(255),
  user_id VARCHAR(255),
  user_name VARCHAR(255),
  action VARCHAR(255),
  notes TEXT,
  action_at TEXT
);

CREATE TABLE IF NOT EXISTS guardrail_audit_log (
  rowid BIGSERIAL PRIMARY KEY,
  request_type VARCHAR(255),
  request_id VARCHAR(255),
  rule_id VARCHAR(255),
  outcome VARCHAR(255),
  phase VARCHAR(255),
  evidence TEXT,
  user_id VARCHAR(255),
  logged_at TEXT
);

CREATE TABLE IF NOT EXISTS zoho_push_log (
  rowid BIGSERIAL PRIMARY KEY,
  request_type VARCHAR(255),
  request_id VARCHAR(255),
  operation VARCHAR(255),
  payload TEXT,
  response TEXT,
  attempt INTEGER,
  status VARCHAR(255),
  logged_at TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  rowid BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(255),
  type VARCHAR(255),
  reference VARCHAR(255),
  message TEXT,
  is_read BOOLEAN,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS balance_audit_runs (
  rowid BIGSERIAL PRIMARY KEY,
  run_id VARCHAR(255),
  started_at TEXT,
  finished_at TEXT,
  status VARCHAR(255),
  findings_new INTEGER,
  findings_updated INTEGER,
  findings_auto_resolved INTEGER,
  notes TEXT
);
