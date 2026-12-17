'use strict';
// Tables (architecture Section 11). This is the single source of truth: the
// Admin "Schema check" page tests every column listed here, and
// setup/schema.sql is the Postgres DDL built from it by hand (keep both in
// sync). setup/DATASTORE_TABLES.md is the older Catalyst DataStore version.
//
// Types map to Postgres column types:
//   varchar = VARCHAR(255), text = TEXT, double = DOUBLE PRECISION,
//   int = INTEGER, boolean = BOOLEAN, datetime = TEXT (the app always writes
//   these itself as 'YYYY-MM-DD HH:mm:ss' strings -- see src/lib/time.js).
// Every table also has `rowid BIGSERIAL PRIMARY KEY`, returned to the app as
// a string `ROWID` (src/lib/db.js) -- Catalyst's CREATORID / CREATEDTIME /
// MODIFIEDTIME are not recreated, since nothing in the app reads them.

const SCHEMA = {
  users_roles: {
    purpose: 'Who can log in and which roles they hold (Section 5)',
    columns: {
      name: ['varchar', 'Display name'],
      email: ['varchar', 'Login email'],
      roles: ['varchar', 'Comma list: REQUESTER,APPROVER,RESOLVER,ADMIN'],
      active: ['boolean', 'Only active users can use the app'],
      password_hash: ['varchar', 'bcrypt hash, set by Admin -> Users & roles or setup/create_admin.js'],
      can_delete_requests: ['boolean', 'Besides Admin, may delete a request while it is still PENDING_APPROVAL'],
      can_edit_requests: ['boolean', "Besides Admin, may edit someone else's request while it is still editable"],
      zoho_staff_name: ['varchar', "This person's name in Zoho's Transfer Order \"Created by\" dropdown (a fixed list of real staff names, unrelated to their login email) — sent as cf_create_by when they submit a TO. BLANK = not sent"],
    },
  },
  warehouses: {
    purpose: 'Zoho warehouses/locations mirrored for TO-2, IA-6, TO-8',
    columns: {
      zoho_warehouse_id: ['varchar', 'Zoho location/warehouse ID'],
      name: ['varchar', 'Name'],
      active: ['boolean', 'Active in Zoho'],
      bin_tracked: ['boolean', 'Bins required (IA-6 / TO-8)'],
      is_primary: ['boolean', 'Primary Warehouse in Zoho Inventory Settings (SO_NOT_PRIMARY_WAREHOUSE)'],
    },
  },
  reason_codes: {
    purpose: 'Reason dropdowns for IA-2 and TO-3',
    columns: {
      module: ['varchar', 'IA or TO'],
      code: ['varchar', 'Short code, e.g. DAMAGED'],
      label: ['varchar', 'Shown to staff; sent to Zoho as the adjustment reason'],
      requires_reference: ['boolean', 'Reference number mandatory'],
      requires_so_number: ['boolean', 'SO number mandatory (TO-3)'],
      pair_mode: ['boolean', 'Repaint/Variant Conversion: exactly 2 lines (IA-5)'],
      active: ['boolean', 'Shown in the dropdown'],
    },
  },
  settings: {
    purpose: 'Thresholds and module owners — changeable without a rebuild',
    columns: {
      setting_key: ['varchar', 'Setting name (see Admin > Settings)'],
      setting_value: ['varchar', 'Value'],
    },
  },
  ia_requests: {
    purpose: 'Inventory Adjustment requests (Section 7)',
    columns: {
      request_no: ['varchar', 'IA-YYYYMMDD-xxxxxx — also the Zoho reference number'],
      warehouse_id: ['varchar', 'Zoho warehouse/location ID'],
      reason_code: ['varchar', 'reason_codes.code'],
      sub_reason: ['varchar', 'Sub-reason (Zoho custom field cf_sub_reason)'],
      so_number: ['varchar', 'Sales Order number, looked up and sent as the cf_for_so lookup field'],
      account_label: ['varchar', 'Account chosen on the form — shown/stored locally only, not sent to Zoho (no such custom field there; see ia_adjustment_account_id)'],
      branch: ['varchar', 'Branch chosen on the form — shown/stored locally only, not sent to Zoho (no such custom field there)'],
      adjustment_type: ['varchar', 'quantity or value'],
      adjustment_date: ['varchar', 'Adjustment date (YYYY-MM-DD) — the date sent to Zoho'],
      reference_no: ['varchar', 'Reference number'],
      notes: ['text', 'Notes'],
      status: ['varchar', 'DRAFT, BLOCKED, PENDING_APPROVAL, APPROVED, REJECTED, CANCELLED, PUSHED, VERIFIED, PUSH_FAILED, VERIFY_FAILED'],
      submitter_id: ['varchar', 'Catalyst user ID'],
      submitter_name: ['varchar', 'Name'],
      approver_id: ['varchar', 'Catalyst user ID'],
      approver_name: ['varchar', 'Name'],
      decision_notes: ['text', 'Rejection reason'],
      finding_id: ['varchar', 'Finding ROWID when this is a corrective IA'],
      zoho_adjustment_id: ['varchar', 'Zoho inventory_adjustment_id'],
      last_check: ['text', 'Last guardrail summary (JSON)'],
      last_error: ['text', 'Last push/verify error'],
      created_at: ['datetime', ''],
      submitted_at: ['datetime', ''],
      approved_at: ['datetime', ''],
      pushed_at: ['datetime', ''],
      verified_at: ['datetime', ''],
    },
  },
  ia_lines: {
    purpose: 'Lines of an Inventory Adjustment',
    columns: {
      request_id: ['varchar', 'ia_requests.ROWID'],
      item_id: ['varchar', 'Zoho item ID'],
      sku: ['varchar', 'SKU'],
      item_name: ['varchar', 'Item name'],
      qty: ['double', '+ adds stock, − removes stock'],
      bin_id: ['varchar', 'Bin'],
      bin_qty: ['double', 'Bin quantity'],
      system_qty: ['double', 'IA-9 snapshot: stock Zoho showed when the checks ran'],
      committed_stock: ['double', 'IA-9 snapshot: quantity committed to open sales orders'],
      incoming_po: ['double', 'IA-9 snapshot: quantity still to arrive on open purchase orders'],
      bin_location: ['text', 'IA-9 snapshot: the bins holding this item and how many each holds'],
      validation_status: ['varchar', 'Pass or Blocked at the last check'],
      validation_notes: ['text', 'What the checks found for this line'],
    },
  },
  to_requests: {
    purpose: 'Transfer Order requests (Section 8)',
    columns: {
      request_no: ['varchar', 'TO-YYYYMMDD-xxxxxx'],
      source_wh: ['varchar', 'Source warehouse ID'],
      dest_wh: ['varchar', 'Destination warehouse ID'],
      reason_code: ['varchar', 'reason_codes.code'],
      sub_reason: ['varchar', 'Sub-reason chosen on the form'],
      transfer_date: ['varchar', 'Transfer date (YYYY-MM-DD) - the date sent to Zoho'],
      so_number: ['varchar', 'Sales Order number (SO Fulfillment reason)'],
      reference_no: ['varchar', 'Reference number'],
      notes: ['text', 'Notes'],
      status: ['varchar', 'DRAFT, BLOCKED, PENDING_APPROVAL, APPROVED, REJECTED, CANCELLED, PUSHED, RECEIPT_REVIEW, TRANSFERRED, PUSH_FAILED, VERIFY_FAILED'],
      submitter_id: ['varchar', ''],
      submitter_name: ['varchar', ''],
      approver_id: ['varchar', ''],
      approver_name: ['varchar', ''],
      decision_notes: ['text', ''],
      finding_id: ['varchar', 'Finding ROWID when corrective'],
      balances_shown: ['text', 'TO-7: balances shown on the confirmation screen (JSON)'],
      confirmed_at: ['datetime', 'TO-7 confirmation time'],
      zoho_to_id: ['varchar', 'Zoho transfer_order_id'],
      zoho_status: ['varchar', 'in_transit / transferred'],
      received_by: ['varchar', 'Who confirmed receipt'],
      // Receipt now goes through its own claim -> Approver review step, so
      // Zoho is only told markastransferred once an Approver has confirmed it
      // (not the moment whoever is at the destination says so).
      receipt_claimed_by: ['varchar', 'Who said they received it, while it waits for an Approver'],
      receipt_claimed_at: ['datetime', ''],
      receipt_notes: ['text', 'Notes from whoever claimed receipt'],
      receipt_photo_b64: ['text', 'Proof-of-receipt photo, base64 — also pushed to Zoho as an attachment once approved'],
      receipt_photo_mime: ['varchar', ''],
      receipt_photo_name: ['varchar', ''],
      receipt_approved_by: ['varchar', 'The Approver who confirmed the receipt claim'],
      receipt_rejected_notes: ['text', 'Why an Approver sent a receipt claim back'],
      last_check: ['text', ''],
      last_error: ['text', ''],
      created_at: ['datetime', ''],
      submitted_at: ['datetime', ''],
      approved_at: ['datetime', ''],
      pushed_at: ['datetime', ''],
      verified_at: ['datetime', ''],
      transferred_at: ['datetime', ''],
    },
  },
  to_lines: {
    purpose: 'Lines of a Transfer Order',
    columns: {
      request_id: ['varchar', 'to_requests.ROWID'],
      item_id: ['varchar', ''],
      sku: ['varchar', ''],
      item_name: ['varchar', ''],
      qty: ['double', ''],
      source_bin: ['varchar', ''],
      dest_bin: ['varchar', ''],
    },
  },
  to_qr_labels: {
    purpose: 'One QR label per physical box of a Transfer Order line, scanned at pack and at receipt to count boxes instead of counting loose units in a photo',
    columns: {
      request_id: ['varchar', 'to_requests.ROWID'],
      line_id: ['varchar', 'to_lines.ROWID'],
      sku: ['varchar', ''],
      item_name: ['varchar', ''],
      box_seq: ['int', 'Box number within this line, 1-based'],
      code: ['varchar', 'Unique opaque token encoded in the QR image'],
      scanned_sent_at: ['datetime', 'Scanned while packing at the source'],
      scanned_sent_by: ['varchar', ''],
      scanned_received_at: ['datetime', 'Scanned on arrival at the destination'],
      scanned_received_by: ['varchar', ''],
      created_at: ['datetime', ''],
    },
  },
  to_photos: {
    purpose: 'Dispatch and receiving photos uploaded for a Transfer Order (multiple photos per stage), verified against TO SKUs and quantities by Jev (TypeSafe)',
    columns: {
      request_id: ['varchar', 'to_requests.ROWID'],
      stage: ['varchar', 'dispatch or receiving'],
      photo_b64: ['text', 'Base64 image bytes (JPEG or PNG)'],
      photo_mime: ['varchar', 'image/jpeg or image/png'],
      photo_name: ['varchar', 'Original filename'],
      uploaded_by: ['varchar', ''],
      uploaded_at: ['datetime', ''],
    },
  },
  to_photo_checks: {
    purpose: 'Jev (TypeSafe) photo verification runs for a Transfer Order stage (dispatch or receiving)',
    columns: {
      request_id: ['varchar', 'to_requests.ROWID'],
      stage: ['varchar', 'dispatch or receiving'],
      status: ['varchar', 'MATCH, MISMATCH or ERROR'],
      photo_count: ['int', 'Number of photos evaluated in this run'],
      photo_ids: ['text', 'JSON array of to_photos.ROWID values checked'],
      results: ['text', 'JSON array of per-SKU Jev results (sku_prob, qty_prob, matched)'],
      model: ['varchar', 'TypeSafe model that answered'],
      error_message: ['text', 'Error detail when status is ERROR'],
      checked_by: ['varchar', ''],
      checked_at: ['datetime', ''],
    },
  },
  findings: {
    purpose: 'Findings sent in by Balance Audit (Section 10)',
    columns: {
      dedup_key: ['varchar', 'finding type + document, or SKU + warehouse'],
      finding_type: ['varchar', 'e.g. PHANTOM_ADJUSTMENT, PO_RECEIVED_NO_BILL'],
      module: ['varchar', 'IA, TO, PO, SR or SO inbox'],
      sku: ['varchar', ''],
      item_id: ['varchar', ''],
      warehouse_id: ['varchar', 'Blank = org-wide'],
      reference_type: ['varchar', 'PO, SR, IA, TO, SO, ...'],
      reference_id: ['varchar', 'Zoho document ID'],
      reference_no: ['varchar', 'Zoho document number'],
      evidence: ['text', 'Plain-language detail + numbers'],
      suggested_action: ['varchar', ''],
      blocks_sku: ['boolean', 'Locks the SKU (Section 10.6)'],
      status: ['varchar', 'OPEN, IN_PROGRESS, DRAFT_CREATED, RESOLVED, RESOLVED_VERIFIED, REOPENED'],
      assigned_to: ['varchar', ''],
      zoho_draft_id: ['varchar', 'Draft Bill / Credit Note ID'],
      run_id: ['varchar', 'Last Balance Audit run that saw it'],
      first_seen: ['datetime', ''],
      last_seen: ['datetime', ''],
      resolved_at: ['datetime', ''],
    },
  },
  finding_actions: {
    purpose: 'Full history of what was done on each finding',
    columns: {
      finding_id: ['varchar', 'findings.ROWID'],
      user_id: ['varchar', ''],
      user_name: ['varchar', ''],
      action: ['varchar', ''],
      notes: ['text', ''],
      action_at: ['datetime', ''],
    },
  },
  guardrail_audit_log: {
    purpose: 'One row per rule check — append-only, never edited',
    columns: {
      request_type: ['varchar', 'IA or TO'],
      request_id: ['varchar', 'Request ROWID'],
      rule_id: ['varchar', 'e.g. IA-3'],
      outcome: ['varchar', 'PASS, BLOCK, NEEDS_APPROVAL, FLAG, REJECTED'],
      phase: ['varchar', 'SUBMIT, PRE_PUSH, APPROVAL'],
      evidence: ['text', 'JSON evidence'],
      user_id: ['varchar', ''],
      logged_at: ['datetime', ''],
    },
  },
  zoho_push_log: {
    purpose: 'Every write/read-back against Zoho',
    columns: {
      request_type: ['varchar', 'IA, TO or FINDING'],
      request_id: ['varchar', ''],
      operation: ['varchar', 'CREATE_ADJUSTMENT, VERIFY, ...'],
      payload: ['text', 'JSON sent'],
      response: ['text', 'JSON received'],
      attempt: ['int', ''],
      status: ['varchar', 'OK, FAILED, MISMATCH'],
      logged_at: ['datetime', ''],
    },
  },
  notifications: {
    purpose: 'In-app notifications',
    columns: {
      user_id: ['varchar', ''],
      type: ['varchar', ''],
      reference: ['varchar', ''],
      message: ['text', ''],
      is_read: ['boolean', ''],
      created_at: ['datetime', ''],
    },
  },
  balance_audit_runs: {
    purpose: 'One row per Balance Audit run',
    columns: {
      run_id: ['varchar', ''],
      started_at: ['datetime', ''],
      finished_at: ['datetime', ''],
      status: ['varchar', 'RUNNING, SUCCESS, FAILED'],
      findings_new: ['int', ''],
      findings_updated: ['int', ''],
      findings_auto_resolved: ['int', ''],
      notes: ['text', ''],
    },
  },
};

const PG_TYPES = { varchar: 'VARCHAR(255)', text: 'TEXT', double: 'DOUBLE PRECISION', int: 'INTEGER', boolean: 'BOOLEAN', datetime: 'TEXT' };

// Same DDL as setup/schema.sql, generated from this file instead of hand-kept
// in sync -- used by POST /api/system/bootstrap (and POST /api/admin/schema-apply)
// to apply the schema without needing a direct database connection. The ADD
// COLUMN IF NOT EXISTS lines make this safe to re-run after a column is added
// here later: a brand-new table gets it from CREATE TABLE already, and an
// existing table picks it up without losing any data.
function buildDDL() {
  return Object.entries(SCHEMA).map(([table, def]) => {
    const cols = Object.entries(def.columns).map(([name, [type]]) => `  ${name} ${PG_TYPES[type]}`);
    const create = `CREATE TABLE IF NOT EXISTS ${table} (\n  rowid BIGSERIAL PRIMARY KEY,\n${cols.join(',\n')}\n);`;
    const alters = Object.entries(def.columns).map(([name, [type]]) => `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${name} ${PG_TYPES[type]};`);
    return [create, ...alters].join('\n');
  }).join('\n\n');
}

// Errors do not always carry .message.
function errorText(e) {
  if (e && e.message) return e.message;
  try { return JSON.stringify(e); } catch (x) { return String(e); }
}

// Tries every column of every table so a typo in the console shows up.
async function checkSchema(db) {
  const results = [];
  for (const [table, def] of Object.entries(SCHEMA)) {
    const cols = Object.keys(def.columns);
    try {
      await db.query(`SELECT ${cols.join(', ')} FROM ${table} WHERE ROWID = 0`);
      results.push({ table, ok: true });
    } catch (e) {
      // Narrow down which column is wrong.
      const bad = [];
      for (const c of cols) {
        try { await db.query(`SELECT ${c} FROM ${table} WHERE ROWID = 0`); } catch (e2) { bad.push(c); }
      }
      results.push({ table, ok: false, error: errorText(e), missing_or_wrong_columns: bad });
    }
  }
  // What the database really contains, to spot misnamed tables/columns.
  let tables_found;
  // Varchar columns created shorter than 255: text would be cut silently,
  // so names, SKUs and dedup keys could end up wrong.
  const short_columns = [];
  try {
    const cols = await db.query(
      "SELECT table_name, column_name, character_maximum_length FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position",
    );
    const byTable = {};
    for (const c of cols) {
      (byTable[c.table_name] = byTable[c.table_name] || []).push(c.column_name);
      const def = SCHEMA[c.table_name];
      const want = def && def.columns[c.column_name];
      const len = Number(c.character_maximum_length);
      if (want && want[0] === 'varchar' && len > 0 && len < 255) short_columns.push({ table: c.table_name, column: c.column_name, max_length: len });
    }
    tables_found = Object.entries(byTable).map(([name, columns]) => ({ name, columns }));
  } catch (e) {
    tables_found = errorText(e);
  }
  short_columns.sort((a, b) => (a.table + a.column).localeCompare(b.table + b.column));
  return { ok: results.every((x) => x.ok), results, short_columns, tables_found };
}

module.exports = { SCHEMA, checkSchema, errorText, buildDDL };
