/* Demo-only stand-in for client/js/api.js: same calls, sample data kept in
   memory. Nothing is sent anywhere and everything resets on reload. */
(function () {
  const ROLE_SETS = {
    all: ['REQUESTER', 'APPROVER', 'RESOLVER', 'ADMIN'],
    requester: ['REQUESTER'],
    approver: ['APPROVER'],
    resolver: ['RESOLVER'],
    admin: ['ADMIN'],
  };
  let viewAs = 'all';
  try { viewAs = sessionStorage.getItem('demoRole') || 'all'; } catch (e) { /* default */ }
  if (!ROLE_SETS[viewAs]) viewAs = 'all';
  const ME = { id: 'u1', email: 'you@homecartel.test', name: 'Demo User', roles: ROLE_SETS[viewAs], active: true, known: true };
  const has = (r) => ME.roles.includes(r);

  const now = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19);
  const ago = (hours) => new Date(Date.now() + 8 * 3600e3 - hours * 3600e3).toISOString().slice(0, 19);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const fail = (status, message) => { const e = new Error(message); e.status = status; return e; };
  let seq = 100;
  const nextId = () => String(++seq);

  const db = {
    warehouses: [
      { ROWID: '1', zoho_warehouse_id: 'W-HO', name: 'Head Office', active: true, bin_tracked: false },
      { ROWID: '2', zoho_warehouse_id: 'W-QC', name: 'Warehouse QC', active: true, bin_tracked: true },
      { ROWID: '3', zoho_warehouse_id: 'W-OLD', name: 'Old Showroom', active: false, bin_tracked: false },
    ],
    reasons: [
      { module: 'IA', code: 'DAMAGED', label: 'Damaged / write-off', requires_reference: true, requires_so_number: false, pair_mode: false, active: true },
      { module: 'IA', code: 'STOCKTAKE', label: 'Stocktaking result', requires_reference: false, requires_so_number: false, pair_mode: false, active: true },
      { module: 'IA', code: 'REPAINT', label: 'Repaint / Variant Conversion', requires_reference: false, requires_so_number: false, pair_mode: true, active: true },
      { module: 'TO', code: 'REPLENISH', label: 'Showroom replenishment', requires_reference: false, requires_so_number: false, pair_mode: false, active: true },
      { module: 'TO', code: 'SO_FULFILL', label: 'SO Fulfillment', requires_reference: false, requires_so_number: true, pair_mode: false, active: true },
    ],
    items: [
      { item_id: 'I1', sku: 'DVW-1617', name: 'Display Vase White', stock: { 'W-HO': 4, 'W-QC': 30 } },
      { item_id: 'I2', sku: 'UBUDBOH-55CM-PENDNT-2415-BLK', name: 'Ubud Boho Pendant 55cm Black', stock: { 'W-HO': 0, 'W-QC': 12 } },
      { item_id: 'I3', sku: '10916P-GLD 1', name: 'Pendant Lamp Gold (bin-tracked)', stock: { 'W-HO': 2, 'W-QC': 8 } },
      { item_id: 'I4', sku: 'LMP-2201-BRS', name: 'Table Lamp Brass', stock: { 'W-HO': 6, 'W-QC': 18 } },
      { item_id: 'I5', sku: 'RUG-180-JUTE', name: 'Jute Rug 180cm', stock: { 'W-HO': 1, 'W-QC': -2 } },
      { item_id: 'I6', sku: 'CHR-OAK-014', name: 'Oak Dining Chair', stock: { 'W-HO': 10, 'W-QC': 24 } },
      { item_id: 'I7', sku: 'CHR-OAK-014-WHT', name: 'Oak Dining Chair, White (repainted)', stock: { 'W-HO': 0, 'W-QC': 4 } },
      { item_id: 'I8', sku: 'MIR-RND-80', name: 'Round Mirror 80cm', stock: { 'W-HO': 3, 'W-QC': 9 } },
    ],
    users: [
      { email: 'you@homecartel.test', name: 'Demo User', roles: 'REQUESTER,APPROVER,RESOLVER,ADMIN', active: true },
      { email: 'rey@homecartel.test', name: 'Rey (Warehouse)', roles: 'REQUESTER', active: true },
      { email: 'abby@homecartel.test', name: 'Abby (Supervisor)', roles: 'APPROVER,RESOLVER', active: true },
    ],
    pendingUsers: [{ email: 'newstaff@homecartel.test', name: 'New Staff' }],
    settings: {
      ia1_lookback_days: ['3', 'IA-1: days of adjustment history checked for a disguised transfer'],
      ia3_qty_threshold: ['', 'IA-3 (OPEN-1): quantity above which an adjustment needs approval. BLANK = every adjustment needs approval'],
      ia4_pending_outcome: ['BLOCK', 'IA-4 (OPEN-2): outcome when a pending adjustment already exists for the same item/warehouse'],
      ia4_recent_hours: ['24', 'IA-4: a prior adjustment within this many hours needs approval'],
      flag_mode: ['WARN', 'OPEN-3: what a FLAG does: WARN (warning only, logged) or APPROVAL'],
      to_create_mode: ['in_transit', 'OPEN-5: create Zoho Transfer Orders as in_transit or transferred'],
      to5_roundtrip_days: ['30', 'TO-5: a transfer back the other way within this many days needs approval'],
      to6_floating_days: ['3', 'TO-6: transfers still in transit after this many days are listed and notified'],
      mail_from: ['', 'Verified sender address for email notifications'],
      owner_ia: ['abby@homecartel.test', 'Module owner who receives IA findings'],
      owner_to: ['', 'Module owner who receives TO findings'],
    },
    ia: [], ia_lines: {}, to: [], to_lines: {}, audit: {}, pushes: {},
    findings: [], finding_actions: {},
    notifications: [],
    runs: [{ run_id: 'BA-20261001-0200', started_at: ago(14), finished_at: ago(13.8), status: 'OK', findings_new: 4, findings_updated: 1, findings_auto_resolved: 0, notes: 'Nightly run' }],
  };

  const item = (id) => db.items.find((i) => i.item_id === id) || {};
  const line = (id, qty, extra) => ({ item_id: id, sku: item(id).sku, item_name: item(id).name, qty, ...(extra || {}) });
  const auditRow = (rule, outcome, message, hours, phase) => ({ ROWID: nextId(), logged_at: ago(hours), phase: phase || 'SUBMIT', rule_id: rule, outcome, evidence: JSON.stringify({ message }) });

  function seedRequest(mod, r, lines, audit, pushes) {
    const row = { ROWID: nextId(), ...r, created_at: r.created_at || r.submitted_at };
    db[mod].push(row);
    db[`${mod}_lines`][row.ROWID] = lines;
    db.audit[`${mod}:${row.ROWID}`] = audit || [];
    db.pushes[`${mod}:${row.ROWID}`] = pushes || [];
    return row;
  }

  // ---- Sample Inventory Adjustments ----
  seedRequest('ia', { request_no: 'IA-000012', warehouse_id: 'W-QC', reason_code: 'STOCKTAKE', reference_no: 'ST-0925', notes: 'Count on 25 Sep', status: 'VERIFIED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(50), zoho_adjustment_id: '5550001', verified_at: ago(49.9) },
    [line('I1', 3, { bin_id: 'A-01', bin_qty: 3 })],
    [auditRow('IA-2', 'PASS', 'Reason and reference present.', 50), auditRow('IA-6', 'PASS', 'Bin and bin quantity filled for a bin-tracked warehouse.', 50), auditRow('IA-3', 'PASS', 'Positive quantity; no approval needed.', 50), auditRow('IA-7', 'PASS', 'Zoho adjustment read back and matches.', 49.9, 'VERIFY')],
    [{ ROWID: nextId(), logged_at: ago(49.9), operation: 'CREATE_ADJUSTMENT', status: 'OK', payload: '{"reference_number":"IA-000012"}', response: '{"inventory_adjustment_id":"5550001"}' }]);
  seedRequest('ia', { request_no: 'IA-000013', warehouse_id: 'W-HO', reason_code: 'DAMAGED', reference_no: 'DMG-104', notes: 'Cracked on display', status: 'PENDING_APPROVAL', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(5), last_check: JSON.stringify({ blocks: [], approvals: ['IA-3: write-down of 2 units needs an Approver.'], flags: [] }) },
    [line('I1', -2)],
    [auditRow('IA-2', 'PASS', 'Reason and reference present.', 5), auditRow('IA-3', 'NEEDS_APPROVAL', 'Write-down (−2). Approver must not be the submitter.', 5)]);
  seedRequest('ia', { request_no: 'IA-000014', warehouse_id: 'W-QC', reason_code: 'DAMAGED', reference_no: 'DMG-105', notes: '', status: 'PENDING_APPROVAL', submitter_id: 'u2', submitter_name: 'Rey (Warehouse)', submitted_at: ago(3), last_check: JSON.stringify({ blocks: [], approvals: ['IA-3: write-down of 1 unit needs an Approver.'], flags: [] }) },
    [line('I3', -1, { bin_id: 'B-04', bin_qty: 1 })],
    [auditRow('IA-2', 'PASS', 'Reason and reference present.', 3), auditRow('IA-6', 'PASS', 'Bin fields filled.', 3), auditRow('IA-3', 'NEEDS_APPROVAL', 'Write-down (−1).', 3)]);
  seedRequest('ia', { request_no: 'IA-000015', warehouse_id: 'W-QC', reason_code: 'DAMAGED', reference_no: '', notes: '', status: 'BLOCKED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(2), last_check: JSON.stringify({ blocks: ['IA-2: this reason needs a reference number.', 'IA-6: Warehouse QC is bin-tracked — enter the bin and bin quantity.'], approvals: [], flags: [] }) },
    [line('I2', -1)],
    [auditRow('IA-2', 'BLOCK', 'Reference number missing for reason DAMAGED.', 2), auditRow('IA-6', 'BLOCK', 'Bin fields empty in a bin-tracked warehouse.', 2)]);
  seedRequest('ia', { request_no: 'IA-000011', warehouse_id: 'W-HO', reason_code: 'STOCKTAKE', reference_no: 'ST-0920', notes: '', status: 'PUSH_FAILED', submitter_id: 'u2', submitter_name: 'Rey (Warehouse)', submitted_at: ago(70), last_error: 'Zoho returned 429 (too many requests).' },
    [line('I1', 1)], [auditRow('IA-2', 'PASS', 'Reason present.', 70)],
    [{ ROWID: nextId(), logged_at: ago(69.9), operation: 'CREATE_ADJUSTMENT', status: 'FAILED', payload: '{"reference_number":"IA-000011"}', response: '{"code":429}' }]);

  // ---- Sample Transfer Orders ----
  seedRequest('to', { request_no: 'TO-000007', source_wh: 'W-QC', dest_wh: 'W-HO', reason_code: 'REPLENISH', reference_no: '', notes: 'Showroom restock', status: 'PUSHED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(100), pushed_at: ago(100), zoho_to_id: '7770007', zoho_status: 'in_transit' },
    [line('I1', 5, { source_bin: 'A-01', dest_bin: '' })],
    [auditRow('TO-2', 'PASS', 'Different, active warehouses.', 100), auditRow('TO-1', 'PASS', 'Source Stock on Hand 30 ≥ 5.', 100), auditRow('TO-7', 'PASS', 'Confirmed by the requester; balances logged.', 100)],
    [{ ROWID: nextId(), logged_at: ago(100), operation: 'CREATE_TRANSFER', status: 'OK', payload: '{"reference_number":"TO-000007"}', response: '{"transfer_order_id":"7770007"}' }]);
  seedRequest('to', { request_no: 'TO-000008', source_wh: 'W-HO', dest_wh: 'W-QC', reason_code: 'REPLENISH', reference_no: '', notes: 'Return unsold display', status: 'PENDING_APPROVAL', submitter_id: 'u2', submitter_name: 'Rey (Warehouse)', submitted_at: ago(6), last_check: JSON.stringify({ blocks: [], approvals: ['TO-5: round trip within 30 days (TO-000007 went the other way).'], flags: ['TO-4: another transfer for this item is still in transit.'] }) },
    [line('I1', 2, { source_bin: '', dest_bin: 'A-01' })],
    [auditRow('TO-2', 'PASS', 'Different, active warehouses.', 6), auditRow('TO-1', 'PASS', 'Source Stock on Hand 4 ≥ 2.', 6), auditRow('TO-4', 'FLAG', 'TO-000007 is in transit for the same item.', 6), auditRow('TO-5', 'NEEDS_APPROVAL', 'Reverse of TO-000007 within 30 days.', 6)]);
  seedRequest('to', { request_no: 'TO-000006', source_wh: 'W-QC', dest_wh: 'W-HO', reason_code: 'SO_FULFILL', so_number: 'SO-00231', reference_no: '', notes: '', status: 'TRANSFERRED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(200), pushed_at: ago(200), transferred_at: ago(190), received_by: 'Abby (Supervisor)', zoho_to_id: '7770006', zoho_status: 'transferred', verified_at: ago(190) },
    [line('I2', 1, { source_bin: 'C-02', dest_bin: '' })],
    [auditRow('TO-3', 'PASS', 'Reason and Sales Order number present.', 200), auditRow('TO-1', 'PASS', 'Source Stock on Hand 13 ≥ 1.', 200)],
    [{ ROWID: nextId(), logged_at: ago(200), operation: 'CREATE_TRANSFER', status: 'OK', payload: '{}', response: '{"transfer_order_id":"7770006"}' }]);
  seedRequest('to', { request_no: 'TO-000009', source_wh: 'W-QC', dest_wh: 'W-HO', reason_code: 'REPLENISH', reference_no: '', notes: 'Not finished yet', status: 'DRAFT', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: '', created_at: ago(1) },
    [line('I4', 4, { source_bin: '', dest_bin: '' })]);
  seedRequest('to', { request_no: 'TO-000010', source_wh: 'W-HO', dest_wh: 'W-QC', reason_code: 'REPLENISH', reference_no: '', notes: '', status: 'BLOCKED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(4), last_check: JSON.stringify({ blocks: ['TO-1: RUG-180-JUTE — source Stock on Hand 1, requested 5.', 'TO-8: Warehouse QC is bin-tracked — enter the destination bin.'], approvals: [], flags: [] }) },
    [line('I5', 5, { source_bin: '', dest_bin: '' })],
    [auditRow('TO-2', 'PASS', 'Different, active warehouses.', 4), auditRow('TO-8', 'BLOCK', 'Destination bin empty for a bin-tracked warehouse.', 4), auditRow('TO-1', 'BLOCK', 'Source Stock on Hand 1 < 5.', 4)]);
  seedRequest('to', { request_no: 'TO-000005', source_wh: 'W-HO', dest_wh: 'W-QC', reason_code: 'REPLENISH', reference_no: '', notes: 'Send back the mirrors', status: 'REJECTED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(260), approver_name: 'Abby (Supervisor)', approved_at: ago(255), decision_notes: 'These mirrors are reserved for the showroom launch. Keep them at Head Office.' },
    [line('I8', 3, { source_bin: '', dest_bin: 'D-01' })],
    [auditRow('TO-1', 'PASS', 'Source Stock on Hand 3 ≥ 3.', 260), auditRow('TO-5', 'NEEDS_APPROVAL', 'Round trip within 30 days.', 260), auditRow('APPROVAL', 'BLOCK', 'Rejected by Abby (Supervisor).', 255, 'DECISION')]);
  seedRequest('to', { request_no: 'TO-000004', source_wh: 'W-QC', dest_wh: 'W-HO', reason_code: 'REPLENISH', reference_no: '', notes: 'Entered twice by mistake', status: 'CANCELLED', submitter_id: 'u2', submitter_name: 'Rey (Warehouse)', submitted_at: ago(300) },
    [line('I6', 2, { source_bin: 'E-03', dest_bin: '' })], [auditRow('TO-4', 'FLAG', 'TO-000003 for the same item is still pending.', 300)]);
  seedRequest('to', { request_no: 'TO-000011', source_wh: 'W-QC', dest_wh: 'W-HO', reason_code: 'SO_FULFILL', so_number: 'SO-00255', reference_no: '', notes: '', status: 'PUSH_FAILED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(8), last_error: 'Zoho did not answer in time (timeout). Nothing was created.' },
    [line('I6', 4, { source_bin: 'E-03', dest_bin: '' })],
    [auditRow('TO-3', 'PASS', 'Reason and Sales Order number present.', 8), auditRow('TO-1', 'PASS', 'Source Stock on Hand 24 ≥ 4.', 8), auditRow('TO-7', 'PASS', 'Confirmed by the requester; balances logged.', 8)],
    [{ ROWID: nextId(), logged_at: ago(8), operation: 'CREATE_TRANSFER', status: 'FAILED', payload: '{"reference_number":"TO-000011"}', response: '{"error":"timeout"}' }]);
  seedRequest('to', { request_no: 'TO-000012', source_wh: 'W-QC', dest_wh: 'W-HO', reason_code: 'REPLENISH', reference_no: '', notes: 'Left this morning', status: 'PUSHED', submitter_id: 'u2', submitter_name: 'Rey (Warehouse)', submitted_at: ago(7), pushed_at: ago(7), zoho_to_id: '7770012', zoho_status: 'in_transit' },
    [line('I4', 6, { source_bin: 'F-02', dest_bin: '' })],
    [auditRow('TO-2', 'PASS', 'Different, active warehouses.', 7), auditRow('TO-1', 'PASS', 'Source Stock on Hand 18 ≥ 6.', 7), auditRow('TO-7', 'PASS', 'Confirmed by the requester; balances logged.', 7)],
    [{ ROWID: nextId(), logged_at: ago(7), operation: 'CREATE_TRANSFER', status: 'OK', payload: '{"reference_number":"TO-000012"}', response: '{"transfer_order_id":"7770012"}' }]);

  // ---- More Inventory Adjustments: one for each remaining status ----
  seedRequest('ia', { request_no: 'IA-000016', warehouse_id: 'W-HO', reason_code: 'STOCKTAKE', reference_no: '', notes: 'Waiting for the count sheet', status: 'DRAFT', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: '', created_at: ago(1.5) },
    [line('I8', 1)]);
  seedRequest('ia', { request_no: 'IA-000010', warehouse_id: 'W-HO', reason_code: 'DAMAGED', reference_no: 'DMG-099', notes: 'Scratched frame', status: 'REJECTED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(120), approver_name: 'Abby (Supervisor)', approved_at: ago(118), decision_notes: 'Photo of the damage is missing. Attach it to the reference and submit again.' },
    [line('I8', -1)],
    [auditRow('IA-2', 'PASS', 'Reason and reference present.', 120), auditRow('IA-3', 'NEEDS_APPROVAL', 'Write-down (−1).', 120), auditRow('APPROVAL', 'BLOCK', 'Rejected by Abby (Supervisor).', 118, 'DECISION')]);
  seedRequest('ia', { request_no: 'IA-000009', warehouse_id: 'W-QC', reason_code: 'STOCKTAKE', reference_no: 'ST-0915', notes: 'Wrong warehouse chosen', status: 'CANCELLED', submitter_id: 'u2', submitter_name: 'Rey (Warehouse)', submitted_at: ago(150) },
    [line('I4', 2, { bin_id: 'F-02', bin_qty: 2 })], [auditRow('IA-2', 'PASS', 'Reason present.', 150)]);
  seedRequest('ia', { request_no: 'IA-000017', warehouse_id: 'W-QC', reason_code: 'REPAINT', reference_no: 'JOB-0042', notes: 'Two chairs repainted white', status: 'VERIFIED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(30), zoho_adjustment_id: '5550017', verified_at: ago(29.9) },
    [line('I6', -2, { bin_id: 'E-03', bin_qty: 2 }), line('I7', 2, { bin_id: 'E-04', bin_qty: 2 })],
    [auditRow('IA-2', 'PASS', 'Reason and reference present.', 30), auditRow('IA-6', 'PASS', 'Bin fields filled on both lines.', 30), auditRow('IA-5', 'PASS', 'Exactly two lines; source −2 equals target +2.', 30), auditRow('IA-5', 'FLAG', 'Open Purchase Order PO-00420 exists for CHR-OAK-014-WHT.', 30), auditRow('IA-7', 'PASS', 'Zoho adjustment read back and matches.', 29.9, 'VERIFY')],
    [{ ROWID: nextId(), logged_at: ago(29.9), operation: 'CREATE_ADJUSTMENT', status: 'OK', payload: '{"reference_number":"IA-000017"}', response: '{"inventory_adjustment_id":"5550017"}' }]);
  seedRequest('ia', { request_no: 'IA-000018', warehouse_id: 'W-HO', reason_code: 'STOCKTAKE', reference_no: 'ST-0930', notes: '', status: 'VERIFY_FAILED', submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(20), zoho_adjustment_id: '5550018', last_error: 'Zoho shows quantity 3 for LMP-2201-BRS but the request says 2.' },
    [line('I4', 2)],
    [auditRow('IA-2', 'PASS', 'Reason present.', 20), auditRow('IA-7', 'BLOCK', 'Read-back mismatch: quantity 3 in Zoho, 2 requested.', 19.9, 'VERIFY')],
    [{ ROWID: nextId(), logged_at: ago(19.9), operation: 'CREATE_ADJUSTMENT', status: 'OK', payload: '{"reference_number":"IA-000018"}', response: '{"inventory_adjustment_id":"5550018"}' }, { ROWID: nextId(), logged_at: ago(19.9), operation: 'READ_ADJUSTMENT', status: 'MISMATCH', payload: '{"id":"5550018"}', response: '{"quantity_adjusted":3}' }]);

  // ---- Sample findings ----
  const finding = (f) => { const row = { ROWID: nextId(), run_id: 'BA-20261001-0200', first_seen: ago(14), last_seen: ago(14), assigned_to: '', zoho_draft_id: '', status: 'OPEN', ...f }; db.findings.push(row); db.finding_actions[row.ROWID] = []; return row; };
  finding({ module: 'IA', finding_type: 'PHANTOM_ADJUSTMENT', blocks_sku: true, sku: 'UBUDBOH-55CM-PENDNT-2415-BLK', item_id: 'I2', warehouse_id: 'W-QC', reference_type: 'ADJ', reference_no: 'IA-ZOHO-8841', suggested_action: 'Investigate', evidence: JSON.stringify({ message: 'Adjustment of +6 with no matching receipt or count.', stock_on_hand: 12 }) });
  finding({ module: 'IA', finding_type: 'NEGATIVE_STOCK', blocks_sku: false, sku: 'DVW-1617', item_id: 'I1', warehouse_id: 'W-HO', reference_type: '', reference_no: '', suggested_action: 'Review; corrective IA if confirmed', evidence: JSON.stringify({ message: 'Stock on Hand is −1 and the item is not on pre-order.' }) });
  finding({ module: 'PO', finding_type: 'PO_RECEIVED_NO_BILL', blocks_sku: false, sku: '', item_id: '', warehouse_id: '', reference_type: 'PO', reference_no: 'PO-00412', suggested_action: 'Create Draft Bill', evidence: JSON.stringify({ message: 'Purchase Receive PR-00390 is 9 days old and has no linked Bill.', quantity_received: 40 }) });
  finding({ module: 'PO', finding_type: 'PO_NOT_RECEIVED', blocks_sku: false, sku: '', item_id: '', warehouse_id: '', reference_type: 'PO', reference_no: 'PO-00398', suggested_action: 'Follow up', status: 'IN_PROGRESS', assigned_to: 'Abby (Supervisor)', evidence: JSON.stringify({ message: 'PO is 21 days old with no Purchase Receive.' }) });
  finding({ module: 'SR', finding_type: 'SR_NO_CREDIT_NOTE', blocks_sku: false, sku: '', item_id: '', warehouse_id: '', reference_type: 'SR', reference_no: 'RMA-00077', suggested_action: 'Create Draft Credit Note', evidence: JSON.stringify({ message: 'Sales Return received 8 days ago, no linked Credit Note.' }) });
  finding({ module: 'TO', finding_type: 'WRONG_WAREHOUSE_SALES_ORDER', blocks_sku: false, sku: '10916P-GLD 1', item_id: 'I3', warehouse_id: 'W-HO', reference_type: 'SO', reference_no: 'SO-00240', suggested_action: 'Corrective TO, linked to finding', evidence: JSON.stringify({ message: 'Sales Order shipped from Head Office but stock is held in Warehouse QC.' }) });
  finding({ module: 'IA', finding_type: 'DUPLICATE_EARLY_RECEIPT', blocks_sku: true, sku: 'DVW-1617', item_id: 'I1', warehouse_id: 'W-QC', reference_type: 'PR', reference_no: 'PR-00377', suggested_action: 'Corrective IA (−qty), linked to finding', status: 'RESOLVED', evidence: JSON.stringify({ message: 'Receipt recorded twice.' }) });

  // Every finding type from the routing table (architecture 10.5), in each stage of its life.
  const act = (f, action, notes, hours, who) => db.finding_actions[f.ROWID].push({ ROWID: nextId(), action_at: ago(hours), user_name: who || 'Abby (Supervisor)', action, notes: notes || '' });
  finding({ module: 'IA', finding_type: 'TRANSFER_FROM_NEGATIVE_SOURCE', blocks_sku: true, sku: 'RUG-180-JUTE', item_id: 'I5', warehouse_id: 'W-QC', reference_type: 'TO', reference_no: 'TO-ZOHO-3310', suggested_action: 'Investigate', evidence: JSON.stringify({ message: 'A transfer of 3 left Warehouse QC while its Stock on Hand was already −2.', stock_on_hand: -2 }) });
  const fUnexp = finding({ module: 'IA', finding_type: 'UNEXPLAINED_DISCREPANCY', blocks_sku: true, sku: 'MIR-RND-80', item_id: 'I8', warehouse_id: 'W-QC', reference_type: '', reference_no: '', suggested_action: 'Investigate', status: 'IN_PROGRESS', assigned_to: 'Abby (Supervisor)', evidence: JSON.stringify({ message: 'Stock on Hand is 9 but receipts minus sales and transfers give 11.', expected: 11, actual: 9 }) });
  act(fUnexp, 'PICKED_UP', '', 10); act(fUnexp, 'NOTE', 'Recount booked for tomorrow morning with Rey.', 9);
  finding({ module: 'IA', finding_type: 'RECEIVING_WAREHOUSE_MISMATCH', blocks_sku: false, sku: 'LMP-2201-BRS', item_id: 'I4', warehouse_id: 'W-HO', reference_type: 'PR', reference_no: 'PR-00401', suggested_action: 'Corrective TO, linked to finding', evidence: JSON.stringify({ message: 'Purchase Order names Warehouse QC but the goods were received into Head Office.', quantity: 6 }) });
  finding({ module: 'IA', finding_type: 'UNPOSTED_DRAFT_ADJUSTMENT', blocks_sku: false, sku: 'CHR-OAK-014', item_id: 'I6', warehouse_id: 'W-QC', reference_type: 'ADJ', reference_no: 'IA-ZOHO-8902', suggested_action: 'Re-post', evidence: JSON.stringify({ message: 'Adjustment has been in Draft in Zoho for 5 days and never posted.' }) });
  const fReopen = finding({ module: 'IA', finding_type: 'NEGATIVE_STOCK', blocks_sku: false, sku: 'RUG-180-JUTE', item_id: 'I5', warehouse_id: 'W-QC', reference_type: '', reference_no: '', suggested_action: 'Review; corrective IA if confirmed', status: 'REOPENED', first_seen: ago(120), evidence: JSON.stringify({ message: 'Marked resolved on an earlier run, but Stock on Hand is −2 again.' }) });
  act(fReopen, 'RESOLVED', 'Corrected with a stocktake adjustment.', 96); act(fReopen, 'REOPENED', 'Balance Audit found the same condition again.', 14, 'Balance Audit');
  const fVer = finding({ module: 'IA', finding_type: 'PHANTOM_ADJUSTMENT', blocks_sku: true, sku: 'CHR-OAK-014-WHT', item_id: 'I7', warehouse_id: 'W-QC', reference_type: 'ADJ', reference_no: 'IA-ZOHO-8790', suggested_action: 'Investigate', status: 'RESOLVED_VERIFIED', first_seen: ago(200), last_seen: ago(62), evidence: JSON.stringify({ message: 'Adjustment of +4 with no matching receipt.' }) });
  act(fVer, 'PICKED_UP', '', 190); act(fVer, 'RESOLVED', 'Matched to repaint job JOB-0039; paperwork attached.', 170); act(fVer, 'VERIFIED', 'Condition no longer detected.', 38, 'Balance Audit');
  finding({ module: 'TO', finding_type: 'FLOATING_TRANSFER', blocks_sku: false, sku: 'DVW-1617', item_id: 'I1', warehouse_id: 'W-HO', reference_type: 'TO', reference_no: 'TO-000007', suggested_action: 'Confirm receipt at the destination, or investigate', evidence: JSON.stringify({ message: 'In transit for 4 days; the limit is 3 (TO-6).', age_days: 4 }) });
  const fTo = finding({ module: 'TO', finding_type: 'RECEIVING_WAREHOUSE_MISMATCH', blocks_sku: false, sku: 'CHR-OAK-014', item_id: 'I6', warehouse_id: 'W-HO', reference_type: 'TO', reference_no: 'TO-ZOHO-3288', suggested_action: 'Corrective TO, linked to finding', status: 'RESOLVED', first_seen: ago(90), evidence: JSON.stringify({ message: 'Transfer was received into a different warehouse than the one on the order.' }) });
  act(fTo, 'PICKED_UP', '', 80); act(fTo, 'RESOLVED', 'Moved back with a corrective transfer.', 60);
  finding({ module: 'PO', finding_type: 'PREORDER_OVERDUE', blocks_sku: false, sku: 'CHR-OAK-014-WHT', item_id: '', warehouse_id: '', reference_type: 'PO', reference_no: 'PO-00301', suggested_action: 'Follow up / receive PO', evidence: JSON.stringify({ message: 'Pre-order is past the 150-day window and was never received or billed.', age_days: 163 }) });
  const fBill = finding({ module: 'PO', finding_type: 'PO_RECEIVED_NO_BILL', blocks_sku: false, sku: '', item_id: '', warehouse_id: '', reference_type: 'PO', reference_no: 'PO-00405', suggested_action: 'Create Draft Bill', status: 'DRAFT_CREATED', assigned_to: 'Abby (Supervisor)', zoho_draft_id: 'BILL-DRAFT-2291', first_seen: ago(62), evidence: JSON.stringify({ message: 'Purchase Receive PR-00381 had no linked Bill.', quantity_received: 12 }) });
  act(fBill, 'PICKED_UP', '', 40); act(fBill, 'DRAFT_BILL_CREATED', 'Zoho draft BILL-DRAFT-2291 for the quantity received (12).', 39);
  const fPoDone = finding({ module: 'PO', finding_type: 'PO_NOT_RECEIVED', blocks_sku: false, sku: '', item_id: '', warehouse_id: '', reference_type: 'PO', reference_no: 'PO-00377', suggested_action: 'Follow up', status: 'RESOLVED_VERIFIED', first_seen: ago(240), last_seen: ago(86), evidence: JSON.stringify({ message: 'PO was 19 days old with no Purchase Receive.' }) });
  act(fPoDone, 'FOLLOW_UP', 'Supplier confirmed delivery for Friday.', 200); act(fPoDone, 'RESOLVED', 'Goods arrived and were received in Zoho.', 110); act(fPoDone, 'VERIFIED', 'Condition no longer detected.', 62, 'Balance Audit');
  finding({ module: 'SR', finding_type: 'SR_CREDIT_NOTE_QTY_MISMATCH', blocks_sku: false, sku: 'LMP-2201-BRS', item_id: '', warehouse_id: '', reference_type: 'SR', reference_no: 'RMA-00081', suggested_action: 'Correct manually', evidence: JSON.stringify({ message: 'Sales Return shows 2 returned but the Credit Note credits 3 (SR-1).', returned: 2, credited: 3 }) });
  const fCn = finding({ module: 'SR', finding_type: 'SR_NO_CREDIT_NOTE', blocks_sku: false, sku: '', item_id: '', warehouse_id: '', reference_type: 'SR', reference_no: 'RMA-00070', suggested_action: 'Create Draft Credit Note', status: 'DRAFT_CREATED', assigned_to: 'Abby (Supervisor)', zoho_draft_id: 'CN-DRAFT-0412', first_seen: ago(86), evidence: JSON.stringify({ message: 'Sales Return received 9 days earlier with no Credit Note (SR-2).' }) });
  act(fCn, 'DRAFT_CREDIT_NOTE_CREATED', 'Zoho draft CN-DRAFT-0412 for the returned quantity.', 60);
  const fSrDone = finding({ module: 'SR', finding_type: 'SR_NO_CREDIT_NOTE', blocks_sku: false, sku: '', item_id: '', warehouse_id: '', reference_type: 'SR', reference_no: 'RMA-00064', suggested_action: 'Create Draft Credit Note', status: 'RESOLVED', first_seen: ago(160), evidence: JSON.stringify({ message: 'Sales Return had no Credit Note.' }) });
  act(fSrDone, 'RESOLVED', 'Credit Note CN-00398 finalized by accounting.', 130);

  // A corrective adjustment started from inside a finding (allowed through that finding's SKU lock).
  const fDup = db.findings.find((f) => f.finding_type === 'DUPLICATE_EARLY_RECEIPT');
  act(fDup, 'PICKED_UP', '', 44, 'Demo User'); act(fDup, 'RESOLVED', 'Second receipt reversed with IA-000019.', 40, 'Demo User');
  seedRequest('ia', { request_no: 'IA-000019', warehouse_id: 'W-QC', reason_code: 'STOCKTAKE', reference_no: 'PR-00377', notes: 'Reverses the receipt that was recorded twice', status: 'VERIFIED', finding_id: fDup.ROWID, submitter_id: 'u1', submitter_name: 'Demo User', submitted_at: ago(42), approver_name: 'Abby (Supervisor)', approved_at: ago(41), zoho_adjustment_id: '5550019', verified_at: ago(41) },
    [line('I1', -3, { bin_id: 'A-01', bin_qty: 3 })],
    [auditRow('SKU-LOCK', 'PASS', 'SKU is locked, but this request was started from the locking finding.', 42), auditRow('IA-3', 'NEEDS_APPROVAL', 'Write-down (−3).', 42), auditRow('IA-7', 'PASS', 'Zoho adjustment read back and matches.', 41, 'VERIFY')],
    [{ ROWID: nextId(), logged_at: ago(41), operation: 'CREATE_ADJUSTMENT', status: 'OK', payload: '{"reference_number":"IA-000019"}', response: '{"inventory_adjustment_id":"5550019"}' }]);

  db.runs.unshift({ run_id: 'BA-20261002-0200', started_at: ago(0.5), finished_at: '', status: 'RUNNING', findings_new: 0, findings_updated: 0, findings_auto_resolved: 0, notes: 'In progress' });
  db.runs.push(
    { run_id: 'BA-20260930-0200', started_at: ago(38), finished_at: ago(37.8), status: 'OK', findings_new: 2, findings_updated: 6, findings_auto_resolved: 1, notes: 'Nightly run' },
    { run_id: 'BA-20260929-0200', started_at: ago(62), finished_at: ago(61.9), status: 'FAILED', findings_new: 0, findings_updated: 0, findings_auto_resolved: 0, notes: 'Zoho API daily limit reached; scan stopped.' },
  );

  db.notifications.push(
    { ROWID: nextId(), user_id: 'u1', type: 'APPROVAL_NEEDED', reference: 'IA-000014', message: 'IA-000014 from Rey (Warehouse) needs your approval.', is_read: false, created_at: ago(3) },
    { ROWID: nextId(), user_id: 'u1', type: 'PUSH_FAILED', reference: 'TO-000011', message: 'TO-000011 could not be written to Zoho. Open it to retry.', is_read: false, created_at: ago(8) },
    { ROWID: nextId(), user_id: 'u1', type: 'TRANSFER_OVERDUE', reference: 'TO-000007', message: 'TO-000007 has been in transit for 4 days (TO-6).', is_read: false, created_at: ago(12) },
    { ROWID: nextId(), user_id: 'u1', type: 'VERIFY_FAILED', reference: 'IA-000018', message: 'IA-000018 was written to Zoho but the read-back did not match.', is_read: true, created_at: ago(19.9) },
    { ROWID: nextId(), user_id: 'u1', type: 'REJECTED', reference: 'IA-000010', message: 'IA-000010 was rejected by Abby (Supervisor).', is_read: true, created_at: ago(118) },
    { ROWID: nextId(), user_id: 'u1', type: 'APPROVED', reference: 'IA-000019', message: 'IA-000019 was approved by Abby (Supervisor).', is_read: true, created_at: ago(41) },
    { ROWID: nextId(), user_id: 'u1', type: 'NEW_FINDING', reference: 'Finding', message: 'Daily digest: 16 open findings across the IA, TO, PO and SR inboxes.', is_read: true, created_at: ago(13) },
    { ROWID: nextId(), user_id: 'u1', type: 'APPROVAL_NEEDED', reference: 'TO-000008', message: 'TO-000008 from Rey (Warehouse) needs your approval.', is_read: false, created_at: ago(6) },
    { ROWID: nextId(), user_id: 'u1', type: 'FINDING_LOCK', reference: 'Finding', message: 'New finding locks SKU UBUDBOH-55CM-PENDNT-2415-BLK (Phantom Adjustment).', is_read: false, created_at: ago(14) },
    { ROWID: nextId(), user_id: 'u1', type: 'VERIFIED', reference: 'IA-000012', message: 'IA-000012 was written to Zoho and verified.', is_read: true, created_at: ago(49.9) },
  );

  const openFinding = (f) => ['OPEN', 'IN_PROGRESS', 'DRAFT_CREATED', 'REOPENED'].includes(f.status);
  const whTracked = (id) => (db.warehouses.find((w) => w.zoho_warehouse_id === id) || {}).bin_tracked;
  const reasonOf = (mod, code) => db.reasons.find((r) => r.module === mod.toUpperCase() && r.code === code) || {};

  // A small imitation of the guardrail engine, enough to show each outcome.
  function runChecks(mod, r, lines) {
    const res = [];
    const add = (rule, outcome, message) => res.push({ rule_id: rule, outcome, message });
    const reason = reasonOf(mod, r.reason_code);
    const real = lines.filter((l) => l.item_id);
    if (!real.length || real.some((l) => !Number(l.qty))) add(mod === 'ia' ? 'IA-2' : 'TO-3', 'BLOCK', 'Every line needs an item and a quantity.');
    if (mod === 'ia') {
      if (!r.warehouse_id) add('IA-2', 'BLOCK', 'Choose a warehouse.');
      if (!r.reason_code) add('IA-2', 'BLOCK', 'Choose a reason.');
      else if (reason.requires_reference && !r.reference_no) add('IA-2', 'BLOCK', 'This reason needs a reference number.');
      else add('IA-2', 'PASS', 'Reason and reference present.');
      if (whTracked(r.warehouse_id) && real.some((l) => !l.bin_id || l.bin_qty === '' || l.bin_qty === null || l.bin_qty === undefined)) add('IA-6', 'BLOCK', 'This warehouse is bin-tracked — enter the bin and bin quantity on every line.');
      if (reason.pair_mode && (real.length !== 2 || Math.abs(Number(real[0].qty)) !== Math.abs(Number(real[1].qty)))) add('IA-5', 'BLOCK', 'Repaint / Variant Conversion needs exactly two lines with equal quantities.');
      if (!reason.pair_mode && real.some((l) => Number(l.qty) < 0)) add('IA-3', 'NEEDS_APPROVAL', 'Write-down needs an Approver (who is not the submitter).');
    } else {
      if (!r.source_wh || !r.dest_wh) add('TO-2', 'BLOCK', 'Choose the source and destination warehouses.');
      else if (r.source_wh === r.dest_wh) add('TO-2', 'BLOCK', 'Source and destination are the same warehouse.');
      else add('TO-2', 'PASS', 'Different, active warehouses.');
      if (!r.reason_code) add('TO-3', 'BLOCK', 'Choose a reason.');
      else if (reason.requires_so_number && !r.so_number) add('TO-3', 'BLOCK', 'SO Fulfillment needs the Sales Order number.');
      if (real.some((l) => (whTracked(r.source_wh) && !l.source_bin) || (whTracked(r.dest_wh) && !l.dest_bin))) add('TO-8', 'BLOCK', 'Enter the bin for every bin-tracked warehouse.');
      real.forEach((l) => {
        const soh = (item(l.item_id).stock || {})[r.source_wh] || 0;
        add('TO-1', soh >= Number(l.qty) ? 'PASS' : 'BLOCK', `${l.sku}: source Stock on Hand ${soh}, requested ${l.qty}.`);
      });
    }
    real.forEach((l) => {
      if (!r.finding_id && db.findings.some((f) => openFinding(f) && f.blocks_sku && f.item_id === l.item_id)) add('SKU-LOCK', 'BLOCK', `${l.sku} is locked by an open finding.`);
    });
    const pick = (o) => res.filter((x) => x.outcome === o).map((x) => `${x.rule_id}: ${x.message}`);
    return { results: res, summary: { blocks: pick('BLOCK'), approvals: pick('NEEDS_APPROVAL'), flags: pick('FLAG') } };
  }

  function push(mod, r) {
    const key = `${mod}:${r.ROWID}`;
    const idNo = String(5550000 + Number(r.ROWID));
    db.pushes[key].push({ ROWID: nextId(), logged_at: now(), operation: mod === 'ia' ? 'CREATE_ADJUSTMENT' : 'CREATE_TRANSFER', status: 'OK', payload: JSON.stringify({ reference_number: r.request_no }), response: JSON.stringify({ id: idNo }) });
    r.pushed_at = now();
    if (mod === 'ia') { r.zoho_adjustment_id = idNo; r.status = 'VERIFIED'; r.verified_at = now(); } else { r.zoho_to_id = idNo; r.zoho_status = 'in_transit'; r.status = 'PUSHED'; }
    r.last_error = '';
  }

  function saveRequest(mod, id, b) {
    if (!has('REQUESTER') && !has('RESOLVER')) throw fail(403, 'You need the Requester role to create requests.');
    let r = id ? db[mod].find((x) => x.ROWID === id) : null;
    if (!r) {
      r = { ROWID: nextId(), request_no: `${mod.toUpperCase()}-${String(db[mod].length + 20).padStart(6, '0')}`, status: 'DRAFT', submitter_id: ME.id, submitter_name: ME.name, created_at: now() };
      db[mod].push(r);
      db.audit[`${mod}:${r.ROWID}`] = [];
      db.pushes[`${mod}:${r.ROWID}`] = [];
    }
    ['warehouse_id', 'source_wh', 'dest_wh', 'reason_code', 'reference_no', 'notes', 'so_number', 'finding_id'].forEach((k) => { if (b[k] !== undefined) r[k] = b[k]; });
    const lines = (b.lines || []).filter((l) => l.item_id || l.qty !== '');
    db[`${mod}_lines`][r.ROWID] = clone(lines);
    let check = null;
    if (b.submit) {
      check = runChecks(mod, r, lines);
      r.submitted_at = now();
      r.last_check = JSON.stringify(check.summary);
      check.results.forEach((x) => db.audit[`${mod}:${r.ROWID}`].push({ ROWID: nextId(), logged_at: now(), phase: 'SUBMIT', rule_id: x.rule_id, outcome: x.outcome, evidence: JSON.stringify({ message: x.message }) }));
      if (check.summary.blocks.length) r.status = 'BLOCKED';
      else if (check.summary.approvals.length) r.status = 'PENDING_APPROVAL';
      else push(mod, r);
    }
    return { request: clone(r), check };
  }

  function requestAction(mod, id, action, b) {
    const r = db[mod].find((x) => x.ROWID === id);
    if (!r) throw fail(404, 'Request not found.');
    const mine = r.submitter_id === ME.id;
    if (action === 'approve' || action === 'reject') {
      if (!has('APPROVER')) throw fail(403, `Only Approvers can ${action}.`);
      if (mine) throw fail(403, 'You cannot approve your own request (IA-3).');
      r.approver_id = ME.id; r.approver_name = ME.name; r.approved_at = now();
      if (action === 'reject') { r.status = 'REJECTED'; r.decision_notes = b.reason; } else push(mod, r);
    } else if (action === 'cancel') {
      if (!mine && !has('ADMIN')) throw fail(403, 'Only the submitter can cancel.');
      r.status = 'CANCELLED';
    } else if (action === 'retry') {
      push(mod, r);
    } else if (action === 'receive') {
      r.status = 'TRANSFERRED'; r.zoho_status = 'transferred'; r.received_by = ME.name; r.transferred_at = now(); r.verified_at = now();
    }
    return { request: clone(r) };
  }

  function listRequests(mod, scope) {
    let rows = db[mod];
    if (scope === 'mine') rows = rows.filter((r) => r.submitter_id === ME.id);
    else if (scope === 'approval') {
      if (!has('APPROVER')) throw fail(403, 'Only Approvers can see the approval queue.');
      rows = rows.filter((r) => r.status === 'PENDING_APPROVAL' && r.submitter_id !== ME.id);
    } else if (scope === 'open') rows = rows.filter((r) => ['PENDING_APPROVAL', 'APPROVED', 'PUSHED'].includes(r.status));
    else if (!has('APPROVER') && !has('RESOLVER') && !has('ADMIN')) throw fail(403, 'Not allowed.');
    return clone(rows).sort((a, b) => Number(b.ROWID) - Number(a.ROWID));
  }

  function findingAction(id, action, b) {
    const f = db.findings.find((x) => x.ROWID === id);
    if (!f) throw fail(404, 'Finding not found.');
    if (!has('RESOLVER') && !has('ADMIN')) throw fail(403, 'Only Resolvers can work findings.');
    const log = (a, notes) => db.finding_actions[id].push({ ROWID: nextId(), action_at: now(), user_name: ME.name, action: a, notes: notes || '' });
    if (action === 'pickup') { f.status = 'IN_PROGRESS'; f.assigned_to = ME.name; log('PICKED_UP'); }
    if (action === 'note') log('NOTE', b.notes);
    if (action === 'followup') log('FOLLOW_UP', b.notes);
    if ((action === 'note' || action === 'followup') && ['OPEN', 'REOPENED'].includes(f.status)) { f.status = 'IN_PROGRESS'; f.assigned_to = f.assigned_to || ME.name; }
    if (action === 'resolve') { f.status = 'RESOLVED'; log('RESOLVED', b.notes); }
    if (action === 'draft-bill' || action === 'draft-credit-note') { f.zoho_draft_id = `DRAFT-${id}`; f.status = 'DRAFT_CREATED'; log(action === 'draft-bill' ? 'DRAFT_BILL_CREATED' : 'DRAFT_CREDIT_NOTE_CREATED', `Zoho draft DRAFT-${id}`); }
    return { finding: clone(f) };
  }

  function admin(method, path, b) {
    if (!has('ADMIN')) throw fail(403, 'Admin only.');
    let m;
    if (path === '/users' && method === 'GET') return { rows: clone(db.users), catalyst_users_without_roles: clone(db.pendingUsers) };
    if (path === '/users') {
      const email = String(b.email || '').toLowerCase();
      const roles = (b.roles || []).join(',');
      const u = db.users.find((x) => x.email === email);
      if (u && email === ME.email && !roles.includes('ADMIN')) throw fail(400, 'You cannot remove your own Admin role.');
      if (u) Object.assign(u, { roles, active: b.active !== false }, b.name ? { name: b.name } : {});
      else db.users.push({ email, name: b.name || email, roles, active: true });
      db.pendingUsers = db.pendingUsers.filter((x) => x.email !== email);
      return { ok: true };
    }
    if (path === '/warehouses' && method === 'GET') return { rows: clone(db.warehouses) };
    if (path === '/warehouses/sync') return { created: 0, updated: db.warehouses.length, deactivated: 0 };
    if ((m = path.match(/^\/warehouses\/(\d+)$/))) { db.warehouses.find((w) => w.ROWID === m[1]).bin_tracked = !!b.bin_tracked; return { ok: true }; }
    if (path === '/reasons' && method === 'GET') return { rows: clone(db.reasons) };
    if (path === '/reasons') {
      const r = db.reasons.find((x) => x.module === b.module && x.code === b.code);
      const fields = { module: b.module, code: b.code, label: b.label, requires_reference: !!b.requires_reference, requires_so_number: !!b.requires_so_number, pair_mode: !!b.pair_mode, active: b.active !== false };
      if (r) Object.assign(r, fields); else db.reasons.push(fields);
      return { ok: true };
    }
    if (path === '/settings' && method === 'GET') {
      const pickCol = (i) => Object.fromEntries(Object.entries(db.settings).map(([k, v]) => [k, v[i]]));
      return { values: pickCol(0), help: pickCol(1), defaults: pickCol(0) };
    }
    if (path === '/settings') { Object.entries(b.values || {}).forEach(([k, v]) => { if (db.settings[k]) db.settings[k][0] = v; }); return { saved: Object.keys(b.values || {}).length }; }
    if (path === '/schema-check') return { ok: true, results: ['users_roles', 'warehouses', 'reason_codes', 'settings', 'ia_requests', 'ia_lines', 'to_requests', 'to_lines', 'findings', 'finding_actions', 'guardrail_audit_log', 'zoho_push_log', 'notifications', 'balance_audit_runs'].map((t) => ({ table: t, ok: true })) };
    if (path === '/email-test') return { ok: true, from: 'inventory@example.com', to: 'you@example.com' };
    if (path === '/zoho-test') return { org_id_set: true, location_mode: 'locations', steps: [{ step: 'List warehouses', ok: true, note: '2 active locations' }, { step: 'Search items', ok: true, note: '3 items found' }, { step: 'Stock on Hand', ok: true, note: 'Field names OK' }] };
    if (path === '/samples/seed' || path === '/samples/clear') throw fail(400, 'The demo already runs on sample data.');
    if (path === '/runs') return { rows: clone(db.runs) };
    if (path === '/push-log') {
      const rows = [];
      Object.entries(db.pushes).forEach(([k, list]) => list.forEach((p) => rows.push({ ...p, request_type: k.split(':')[0].toUpperCase(), request_id: k.split(':')[1] })));
      return { rows: rows.sort((a, b2) => String(b2.logged_at).localeCompare(String(a.logged_at))) };
    }
    throw fail(404, `No demo route for ${method} /admin${path}`);
  }

  function handle(method, fullPath, b) {
    const [path, qs] = fullPath.split('?');
    const query = Object.fromEntries(new URLSearchParams(qs || ''));
    let m;
    if (path === '/me') return { user: clone(ME) };
    if (path === '/meta') {
      return {
        warehouses: db.warehouses.map((w) => ({ id: w.zoho_warehouse_id, name: w.name, active: w.active, bin_tracked: w.bin_tracked })),
        reasons: clone(db.reasons.filter((r) => r.active)),
        settings: { to_create_mode: db.settings.to_create_mode[0], flag_mode: db.settings.flag_mode[0], ia3_qty_threshold: db.settings.ia3_qty_threshold[0] },
      };
    }
    if (path === '/dashboard/charts') {
      const tally = (rows, key) => {
        const m = new Map();
        rows.forEach((r) => { const k = String((typeof key === 'function' ? key(r) : r[key]) || '').trim() || '-'; m.set(k, (m.get(k) || 0) + 1); });
        return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
      };
      const open = db.findings.filter(openFinding);
      const days = [];
      for (let i = 13; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000);
        days.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
      }
      const per = (rows) => { const m = new Map(); rows.forEach((r) => { const d = String(r.created_at || '').slice(0, 10); if (d) m.set(d, (m.get(d) || 0) + 1); }); return m; };
      const iaDay = per(db.ia);
      const toDay = per(db.to);
      return {
        ia_status: tally(db.ia, 'status'),
        to_status: tally(db.to, 'status'),
        ia_reason: tally(db.ia, 'reason_code'),
        ia_warehouse: tally(db.ia, 'warehouse_id'),
        findings_module: tally(open, 'module'),
        findings_type: tally(open, 'finding_type'),
        activity: days.map((d) => ({ day: d, ia: iaDay.get(d) || 0, to: toDay.get(d) || 0 })),
        totals: { ia: db.ia.length, to: db.to.length, findings_open: open.length, findings_all: db.findings.length },
      };
    }
    if (path === '/dashboard') {
      const count = (rows, st) => rows.filter((r) => r.submitter_id === ME.id && st.includes(r.status)).length;
      const waiting = (rows) => rows.filter((r) => r.status === 'PENDING_APPROVAL' && r.submitter_id !== ME.id).length;
      const open = db.findings.filter(openFinding);
      return {
        my: {
          ia_pending: count(db.ia, ['PENDING_APPROVAL', 'APPROVED']), ia_blocked: count(db.ia, ['BLOCKED', 'DRAFT']), ia_failed: count(db.ia, ['PUSH_FAILED', 'VERIFY_FAILED']),
          to_pending: count(db.to, ['PENDING_APPROVAL', 'APPROVED', 'PUSHED']), to_blocked: count(db.to, ['BLOCKED', 'DRAFT']), to_failed: count(db.to, ['PUSH_FAILED', 'VERIFY_FAILED']),
        },
        approvals: has('APPROVER') ? { ia: waiting(db.ia), to: waiting(db.to) } : { ia: 0, to: 0 },
        findings: { IA: open.filter((f) => f.module === 'IA').length, TO: open.filter((f) => f.module === 'TO').length, PO: open.filter((f) => f.module === 'PO').length, SR: open.filter((f) => f.module === 'SR').length, locked: open.filter((f) => f.blocks_sku).length },
        unread: db.notifications.filter((n) => !n.is_read).length,
      };
    }
    if (path === '/zoho/items') {
      const t = String(query.search || '').toLowerCase();
      return { items: db.items.filter((i) => `${i.sku} ${i.name}`.toLowerCase().includes(t)).map((i) => ({ item_id: i.item_id, sku: i.sku, name: i.name })) };
    }
    if (path === '/zoho/stock') return { item_id: query.item_id, warehouse_id: query.warehouse_id, stock_on_hand: (item(query.item_id).stock || {})[query.warehouse_id] || 0, found: true };
    if (path === '/lookup') {
      for (const type of ['ia', 'to']) { const hit = db[type].find((x) => x.request_no === query.ref); if (hit) return { type, id: hit.ROWID }; }
      return { type: '', id: '' };
    }
    if ((m = path.match(/^\/notifications\/(\d+)\/read$/))) { const n = db.notifications.find((x) => x.ROWID === m[1]); if (n) n.is_read = true; return { ok: true }; }
    if (path === '/to/preview') {
      return {
        mode: db.settings.to_create_mode[0], checked_at: now(),
        balances: (b.lines || []).filter((l) => l.item_id).map((l) => {
          const st = item(l.item_id).stock || {};
          const soh = st[b.source_wh] || 0; const dst = st[b.dest_wh] || 0; const q = Number(l.qty) || 0;
          return { item_id: l.item_id, sku: l.sku, name: l.item_name, requested: q, stock_on_hand: soh, source_after: soh - q, dest_stock_on_hand: dst, dest_after: dst + q, enough: soh >= q };
        }),
      };
    }
    if (path === '/to/open') {
      const all = listRequests('to', 'open');
      const days = Number(db.settings.to6_floating_days[0]) || 3;
      const age = (r) => (Date.now() + 8 * 3600e3 - new Date(`${r.pushed_at || r.submitted_at}Z`).getTime()) / 86400e3;
      return { all, rows: all.filter((r) => r.status === 'PUSHED' && age(r) > days).map((r) => ({ ...r, age_days: age(r) })) };
    }
    if ((m = path.match(/^\/(ia|to)\/requests$/))) return method === 'GET' ? { rows: listRequests(m[1], query.scope) } : saveRequest(m[1], null, b);
    if ((m = path.match(/^\/(ia|to)\/requests\/(\d+)$/))) {
      if (method === 'PUT') return saveRequest(m[1], m[2], b);
      const r = db[m[1]].find((x) => x.ROWID === m[2]);
      if (!r) throw fail(404, 'Request not found.');
      return clone({ request: r, lines: db[`${m[1]}_lines`][m[2]] || [], audit: db.audit[`${m[1]}:${m[2]}`] || [], pushes: db.pushes[`${m[1]}:${m[2]}`] || [] });
    }
    if ((m = path.match(/^\/(ia|to)\/requests\/(\d+)\/(\w+)$/))) return requestAction(m[1], m[2], m[3], b || {});
    if (path === '/findings') {
      return { rows: clone(db.findings.filter((f) => f.module === query.module && (query.status === 'all' || (query.status === 'open' ? openFinding(f) : f.status === query.status)))) };
    }
    if (path === '/findings/locks') return { rows: clone(db.findings.filter((f) => openFinding(f) && f.blocks_sku)) };
    if ((m = path.match(/^\/findings\/(\d+)$/))) {
      const f = db.findings.find((x) => x.ROWID === m[1]);
      if (!f) throw fail(404, 'Finding not found.');
      const corr = (mod) => db[mod].filter((r) => String(r.finding_id) === m[1]);
      return clone({ finding: f, actions: db.finding_actions[m[1]], corrective: { ia: corr('ia'), to: corr('to') } });
    }
    if ((m = path.match(/^\/findings\/(\d+)\/([\w-]+)$/))) return findingAction(m[1], m[2], b || {});
    if (path === '/notifications') return { rows: clone(db.notifications) };
    if (path === '/notifications/read-all') { db.notifications.forEach((n) => { n.is_read = true; }); return { ok: true }; }
    if (path.startsWith('/admin/')) return admin(method, path.slice(6), b || {});
    throw fail(404, `No demo route for ${method} ${path}`);
  }

  // Same shape as the real helper; a short delay so loading states are visible.
  const call = (method, path, body) => new Promise((resolve, reject) => {
    setTimeout(() => { try { resolve(handle(method, path, body)); } catch (e) { reject(e); } }, 120);
  });

  window.API = {
    LOGIN_URL: '#/',
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b || {}),
    put: (p, b) => call('PUT', p, b || {}),
  };

  // Demo bar: switch role to see what each person can and cannot do.
  document.addEventListener('DOMContentLoaded', () => {
    const sel = document.getElementById('demoRole');
    if (!sel) return;
    sel.value = viewAs;
    sel.addEventListener('change', () => {
      try { sessionStorage.setItem('demoRole', sel.value); } catch (e) { /* ignore */ }
      location.hash = '#/';
      location.reload();
    });
  });
})();
