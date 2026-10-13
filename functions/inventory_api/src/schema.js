'use strict';
// DataStore tables (architecture Section 11). This is the single source of
// truth: the Admin "Schema check" page tests every column listed here, and
// setup/DATASTORE_TABLES.md is generated from it (setup/gen_schema_doc.js).
//
// Types map to Catalyst DataStore column types:
//   varchar = "Var Char" (255), text = "Text", double = "Double",
//   int = "Int", boolean = "Boolean", datetime = "DateTime".
// ROWID / CREATORID / CREATEDTIME / MODIFIEDTIME are added by Catalyst itself.

const SCHEMA = {
  users_roles: {
    purpose: 'Who can log in and which roles they hold (Section 5)',
    columns: {
      user_id: ['varchar', 'Catalyst user ID (filled on first login)'],
      name: ['varchar', 'Display name'],
      email: ['varchar', 'Login email'],
      roles: ['varchar', 'Comma list: REQUESTER,APPROVER,RESOLVER,ADMIN'],
      active: ['boolean', 'Only active users can use the app'],
    },
  },
  warehouses: {
    purpose: 'Zoho warehouses/locations mirrored for TO-2, IA-6, TO-8',
    columns: {
      zoho_warehouse_id: ['varchar', 'Zoho location/warehouse ID'],
      name: ['varchar', 'Name'],
      active: ['boolean', 'Active in Zoho'],
      bin_tracked: ['boolean', 'Bins required (IA-6 / TO-8)'],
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
      so_number: ['varchar', 'Sales Order number when the sub-reason is For SO# (cf_for_so)'],
      account_label: ['varchar', 'Account chosen on the form (cf_account)'],
      branch: ['varchar', 'Branch chosen on the form (cf_branch)'],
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
      status: ['varchar', 'DRAFT, BLOCKED, PENDING_APPROVAL, APPROVED, REJECTED, CANCELLED, PUSHED, TRANSFERRED, PUSH_FAILED, VERIFY_FAILED'],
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
  findings: {
    purpose: 'Findings sent in by Balance Audit (Section 10)',
    columns: {
      dedup_key: ['varchar', 'finding type + document, or SKU + warehouse'],
      finding_type: ['varchar', 'e.g. PHANTOM_ADJUSTMENT, PO_RECEIVED_NO_BILL'],
      module: ['varchar', 'IA, TO, PO or SR inbox'],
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

// Catalyst SDK errors do not always carry .message.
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
  // What the DataStore really contains, to spot misnamed tables.
  let tables_found;
  // Var Char columns created shorter than 255: Catalyst cuts longer text
  // without an error, so names, SKUs and dedup keys end up wrong.
  const short_columns = [];
  try {
    tables_found = await Promise.all((await db.ds.getAllTables()).map(async (t) => {
      const d = t.toJSON ? t.toJSON() : t;
      let cols;
      try {
        const meta = (await t.getAllColumns()).map((c) => (c.toJSON ? c.toJSON() : c));
        cols = meta.map((c) => c.column_name);
        const def = SCHEMA[d.table_name];
        meta.forEach((c) => {
          const want = def && def.columns[c.column_name];
          const len = Number(c.max_length);
          if (want && want[0] === 'varchar' && len > 0 && len < 255) short_columns.push({ table: d.table_name, column: c.column_name, max_length: len });
        });
      } catch (x) { cols = errorText(x); }
      return { name: d.table_name, columns: cols };
    }));
  } catch (e) {
    tables_found = errorText(e);
  }
  short_columns.sort((a, b) => (a.table + a.column).localeCompare(b.table + b.column));
  return { ok: results.every((x) => x.ok), results, short_columns, tables_found };
}

module.exports = { SCHEMA, checkSchema, errorText };
