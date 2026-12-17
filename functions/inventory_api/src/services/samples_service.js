'use strict';
// Sample data for looking at the screens before Zoho is connected.
// Every sample row carries the word SAMPLE in a key column, so clear() can
// remove exactly these rows and nothing else. Nothing here talks to Zoho.
const time = require('../lib/time');

const WH_HO = 'SAMPLE-HO';
const WH_QC = 'SAMPLE-QC';
const ITEMS = {
  vase: ['SAMPLE-I1', 'DVW-1617', 'Display Vase White'],
  pendant: ['SAMPLE-I2', 'UBUDBOH-55CM-PENDNT-2415-BLK', 'Ubud Boho Pendant 55cm Black'],
  lamp: ['SAMPLE-I4', 'LMP-2201-BRS', 'Table Lamp Brass'],
  rug: ['SAMPLE-I5', 'RUG-180-JUTE', 'Jute Rug 180cm'],
  chair: ['SAMPLE-I6', 'CHR-OAK-014', 'Oak Dining Chair'],
  chairWhite: ['SAMPLE-I7', 'CHR-OAK-014-WHT', 'Oak Dining Chair, White'],
  mirror: ['SAMPLE-I8', 'MIR-RND-80', 'Round Mirror 80cm'],
};
const OTHER = { id: 'sample-rey', name: 'Rey (sample)' };
const APPROVER = { id: 'sample-abby', name: 'Abby (sample)' };

const ago = (h) => time.hoursAgo(h);
const check = (blocks, approvals, flags) => JSON.stringify({ blocks: blocks || [], approvals: approvals || [], flags: flags || [] });
const line = (key, qty, extra) => ({ item_id: ITEMS[key][0], sku: ITEMS[key][1], item_name: ITEMS[key][2], qty, ...(extra || {}) });
const audit = (rule, outcome, message, hours, phase) => ({ rule_id: rule, outcome, phase: phase || 'SUBMIT', evidence: JSON.stringify({ message }), logged_at: ago(hours) });
const pushRow = (operation, status, hours, payload, response) => ({ operation, status, attempt: 1, payload: JSON.stringify(payload), response: JSON.stringify(response), logged_at: ago(hours) });

// `me` owns the "mine" samples so My Requests is not empty for whoever seeds.
function requests(me) {
  const mine = { submitter_id: me.id, submitter_name: me.name };
  const other = { submitter_id: OTHER.id, submitter_name: OTHER.name };
  const decided = (h) => ({ approver_id: APPROVER.id, approver_name: APPROVER.name, approved_at: ago(h) });
  const ia = [
    { r: { request_no: 'IA-SAMPLE-01', warehouse_id: WH_HO, reason_code: 'SAMPLE_STOCKTAKE', notes: 'Waiting for the count sheet', status: 'DRAFT', ...mine, created_at: ago(2) }, lines: [line('mirror', 1)] },
    { r: { request_no: 'IA-SAMPLE-02', warehouse_id: WH_QC, reason_code: 'SAMPLE_DAMAGED', status: 'BLOCKED', ...mine, created_at: ago(3), submitted_at: ago(3), last_check: check(['IA-2: this reason needs a reference number.', 'IA-6: this warehouse is bin-tracked — enter the bin and bin quantity.']) },
      lines: [line('pendant', -1)], audit: [audit('IA-2', 'BLOCK', 'Reference number missing for reason Damaged.', 3), audit('IA-6', 'BLOCK', 'Bin fields empty in a bin-tracked warehouse.', 3)] },
    { r: { request_no: 'IA-SAMPLE-03', warehouse_id: WH_HO, reason_code: 'SAMPLE_DAMAGED', reference_no: 'DMG-104', notes: 'Cracked on display', status: 'PENDING_APPROVAL', ...mine, created_at: ago(5), submitted_at: ago(5), last_check: check([], ['IA-3: write-down of 2 units needs an Approver.']) },
      lines: [line('vase', -2)], audit: [audit('IA-2', 'PASS', 'Reason and reference present.', 5), audit('IA-3', 'NEEDS_APPROVAL', 'Write-down (−2). Approver must not be the submitter.', 5)] },
    { r: { request_no: 'IA-SAMPLE-04', warehouse_id: WH_QC, reason_code: 'SAMPLE_DAMAGED', reference_no: 'DMG-105', status: 'PENDING_APPROVAL', ...other, created_at: ago(4), submitted_at: ago(4), last_check: check([], ['IA-3: write-down of 1 unit needs an Approver.']) },
      lines: [line('lamp', -1, { bin_id: 'F-02', bin_qty: 1 })], audit: [audit('IA-2', 'PASS', 'Reason and reference present.', 4), audit('IA-6', 'PASS', 'Bin fields filled.', 4), audit('IA-3', 'NEEDS_APPROVAL', 'Write-down (−1).', 4)] },
    { r: { request_no: 'IA-SAMPLE-05', warehouse_id: WH_HO, reason_code: 'SAMPLE_DAMAGED', reference_no: 'DMG-099', notes: 'Scratched frame', status: 'REJECTED', ...mine, created_at: ago(120), submitted_at: ago(120), ...decided(118), decision_notes: 'Photo of the damage is missing. Attach it to the reference and submit again.' },
      lines: [line('mirror', -1)], audit: [audit('IA-3', 'NEEDS_APPROVAL', 'Write-down (−1).', 120), audit('APPROVAL', 'REJECTED', 'Rejected by the Approver.', 118, 'APPROVAL')] },
    { r: { request_no: 'IA-SAMPLE-06', warehouse_id: WH_QC, reason_code: 'SAMPLE_STOCKTAKE', reference_no: 'ST-0915', notes: 'Wrong warehouse chosen', status: 'CANCELLED', ...other, created_at: ago(150), submitted_at: ago(150) },
      lines: [line('lamp', 2, { bin_id: 'F-02', bin_qty: 2 })], audit: [audit('IA-2', 'PASS', 'Reason present.', 150)] },
    { r: { request_no: 'IA-SAMPLE-07', warehouse_id: WH_QC, reason_code: 'SAMPLE_STOCKTAKE', reference_no: 'ST-0925', notes: 'Count on 25 Sep', status: 'VERIFIED', ...mine, created_at: ago(50), submitted_at: ago(50), pushed_at: ago(49.9), verified_at: ago(49.9), zoho_adjustment_id: 'SAMPLE-5550007' },
      lines: [line('vase', 3, { bin_id: 'A-01', bin_qty: 3 })],
      audit: [audit('IA-2', 'PASS', 'Reason and reference present.', 50), audit('IA-6', 'PASS', 'Bin and bin quantity filled.', 50), audit('IA-7', 'PASS', 'Zoho adjustment read back and matches.', 49.9, 'VERIFY')],
      pushes: [pushRow('CREATE_ADJUSTMENT', 'OK', 49.9, { reference_number: 'IA-SAMPLE-07' }, { inventory_adjustment_id: 'SAMPLE-5550007' })] },
    { r: { request_no: 'IA-SAMPLE-08', warehouse_id: WH_QC, reason_code: 'SAMPLE_REPAINT', reference_no: 'JOB-0042', notes: 'Two chairs repainted white', status: 'VERIFIED', ...mine, created_at: ago(30), submitted_at: ago(30), pushed_at: ago(29.9), verified_at: ago(29.9), zoho_adjustment_id: 'SAMPLE-5550008' },
      lines: [line('chair', -2, { bin_id: 'E-03', bin_qty: 2 }), line('chairWhite', 2, { bin_id: 'E-04', bin_qty: 2 })],
      audit: [audit('IA-5', 'PASS', 'Exactly two lines; source −2 equals target +2.', 30), audit('IA-5', 'FLAG', 'An open Purchase Order exists for the target SKU.', 30), audit('IA-7', 'PASS', 'Zoho adjustment read back and matches.', 29.9, 'VERIFY')],
      pushes: [pushRow('CREATE_ADJUSTMENT', 'OK', 29.9, { reference_number: 'IA-SAMPLE-08' }, { inventory_adjustment_id: 'SAMPLE-5550008' })] },
    { r: { request_no: 'IA-SAMPLE-09', warehouse_id: WH_HO, reason_code: 'SAMPLE_STOCKTAKE', reference_no: 'ST-0920', status: 'PUSH_FAILED', ...other, created_at: ago(70), submitted_at: ago(70), last_error: 'Zoho returned 429 (too many requests).' },
      lines: [line('vase', 1)], audit: [audit('IA-2', 'PASS', 'Reason present.', 70)], pushes: [pushRow('CREATE_ADJUSTMENT', 'FAILED', 69.9, { reference_number: 'IA-SAMPLE-09' }, { code: 429 })] },
    { r: { request_no: 'IA-SAMPLE-10', warehouse_id: WH_HO, reason_code: 'SAMPLE_STOCKTAKE', reference_no: 'ST-0930', status: 'VERIFY_FAILED', ...mine, created_at: ago(20), submitted_at: ago(20), pushed_at: ago(19.9), zoho_adjustment_id: 'SAMPLE-5550010', last_error: 'Zoho shows quantity 3 for LMP-2201-BRS but the request says 2.' },
      lines: [line('lamp', 2)], audit: [audit('IA-7', 'BLOCK', 'Read-back mismatch: quantity 3 in Zoho, 2 requested.', 19.9, 'VERIFY')],
      pushes: [pushRow('CREATE_ADJUSTMENT', 'OK', 19.9, { reference_number: 'IA-SAMPLE-10' }, { inventory_adjustment_id: 'SAMPLE-5550010' }), pushRow('VERIFY', 'MISMATCH', 19.9, { id: 'SAMPLE-5550010' }, { quantity_adjusted: 3 })] },
  ];
  const to = [
    { r: { request_no: 'TO-SAMPLE-01', source_wh: WH_QC, dest_wh: WH_HO, reason_code: 'SAMPLE_REPLENISH', notes: 'Not finished yet', status: 'DRAFT', ...mine, created_at: ago(1) }, lines: [line('lamp', 4)] },
    { r: { request_no: 'TO-SAMPLE-02', source_wh: WH_HO, dest_wh: WH_QC, reason_code: 'SAMPLE_REPLENISH', status: 'BLOCKED', ...mine, created_at: ago(4), submitted_at: ago(4), last_check: check(['TO-1: RUG-180-JUTE — source Stock on Hand 1, requested 5.', 'TO-8: the destination is bin-tracked — enter the destination bin.']) },
      lines: [line('rug', 5)], audit: [audit('TO-2', 'PASS', 'Different, active warehouses.', 4), audit('TO-8', 'BLOCK', 'Destination bin empty for a bin-tracked warehouse.', 4), audit('TO-1', 'BLOCK', 'Source Stock on Hand 1 < 5.', 4)] },
    { r: { request_no: 'TO-SAMPLE-03', source_wh: WH_HO, dest_wh: WH_QC, reason_code: 'SAMPLE_REPLENISH', notes: 'Return unsold display', status: 'PENDING_APPROVAL', ...other, created_at: ago(6), submitted_at: ago(6), confirmed_at: ago(6), last_check: check([], ['TO-5: round trip within 30 days (TO-SAMPLE-07 went the other way).'], ['TO-4: another transfer for this item is still in transit.']) },
      lines: [line('vase', 2, { dest_bin: 'A-01' })], audit: [audit('TO-1', 'PASS', 'Source Stock on Hand 4 ≥ 2.', 6), audit('TO-4', 'FLAG', 'TO-SAMPLE-07 is in transit for the same item.', 6), audit('TO-5', 'NEEDS_APPROVAL', 'Reverse of TO-SAMPLE-07 within 30 days.', 6)] },
    { r: { request_no: 'TO-SAMPLE-04', source_wh: WH_HO, dest_wh: WH_QC, reason_code: 'SAMPLE_REPLENISH', notes: 'Send back the mirrors', status: 'REJECTED', ...mine, created_at: ago(260), submitted_at: ago(260), ...decided(255), decision_notes: 'These mirrors are reserved for the showroom launch. Keep them at Head Office.' },
      lines: [line('mirror', 3, { dest_bin: 'D-01' })], audit: [audit('TO-5', 'NEEDS_APPROVAL', 'Round trip within 30 days.', 260), audit('APPROVAL', 'REJECTED', 'Rejected by the Approver.', 255, 'APPROVAL')] },
    { r: { request_no: 'TO-SAMPLE-05', source_wh: WH_QC, dest_wh: WH_HO, reason_code: 'SAMPLE_REPLENISH', notes: 'Entered twice by mistake', status: 'CANCELLED', ...other, created_at: ago(300), submitted_at: ago(300) },
      lines: [line('chair', 2, { source_bin: 'E-03' })] },
    { r: { request_no: 'TO-SAMPLE-06', source_wh: WH_QC, dest_wh: WH_HO, reason_code: 'SAMPLE_REPLENISH', notes: 'Left this morning', status: 'PUSHED', ...other, created_at: ago(7), submitted_at: ago(7), confirmed_at: ago(7), pushed_at: ago(7), zoho_to_id: 'SAMPLE-7770006', zoho_status: 'in_transit' },
      lines: [line('lamp', 6, { source_bin: 'F-02' })], audit: [audit('TO-1', 'PASS', 'Source Stock on Hand 18 ≥ 6.', 7), audit('TO-7', 'PASS', 'Confirmed by the requester; balances logged.', 7)],
      pushes: [pushRow('CREATE_TRANSFER', 'OK', 7, { reference_number: 'TO-SAMPLE-06' }, { transfer_order_id: 'SAMPLE-7770006' })] },
    { r: { request_no: 'TO-SAMPLE-07', source_wh: WH_QC, dest_wh: WH_HO, reason_code: 'SAMPLE_REPLENISH', notes: 'Showroom restock', status: 'PUSHED', ...mine, created_at: ago(100), submitted_at: ago(100), confirmed_at: ago(100), pushed_at: ago(100), zoho_to_id: 'SAMPLE-7770007', zoho_status: 'in_transit' },
      lines: [line('vase', 5, { source_bin: 'A-01' })], audit: [audit('TO-2', 'PASS', 'Different, active warehouses.', 100), audit('TO-1', 'PASS', 'Source Stock on Hand 30 ≥ 5.', 100), audit('TO-7', 'PASS', 'Confirmed by the requester; balances logged.', 100)],
      pushes: [pushRow('CREATE_TRANSFER', 'OK', 100, { reference_number: 'TO-SAMPLE-07' }, { transfer_order_id: 'SAMPLE-7770007' })] },
    { r: { request_no: 'TO-SAMPLE-08', source_wh: WH_QC, dest_wh: WH_HO, reason_code: 'SAMPLE_SO_FULFILL', so_number: 'SO-00255', status: 'PUSH_FAILED', ...mine, created_at: ago(8), submitted_at: ago(8), confirmed_at: ago(8), last_error: 'Zoho did not answer in time (timeout). Nothing was created.' },
      lines: [line('chair', 4, { source_bin: 'E-03' })], audit: [audit('TO-3', 'PASS', 'Reason and Sales Order number present.', 8), audit('TO-1', 'PASS', 'Source Stock on Hand 24 ≥ 4.', 8)],
      pushes: [pushRow('CREATE_TRANSFER', 'FAILED', 8, { reference_number: 'TO-SAMPLE-08' }, { error: 'timeout' })] },
    { r: { request_no: 'TO-SAMPLE-09', source_wh: WH_QC, dest_wh: WH_HO, reason_code: 'SAMPLE_SO_FULFILL', so_number: 'SO-00231', status: 'TRANSFERRED', ...mine, created_at: ago(200), submitted_at: ago(200), confirmed_at: ago(200), pushed_at: ago(200), transferred_at: ago(190), verified_at: ago(190), received_by: APPROVER.name, zoho_to_id: 'SAMPLE-7770009', zoho_status: 'transferred' },
      lines: [line('pendant', 1, { source_bin: 'C-02' })], audit: [audit('TO-3', 'PASS', 'Reason and Sales Order number present.', 200), audit('TO-1', 'PASS', 'Source Stock on Hand 13 ≥ 1.', 200)],
      pushes: [pushRow('CREATE_TRANSFER', 'OK', 200, { reference_number: 'TO-SAMPLE-09' }, { transfer_order_id: 'SAMPLE-7770009' })] },
  ];
  return { ia, to };
}

// One of every finding type in the routing table (architecture 10.5).
function findings() {
  const f = (module, type, key, o) => ({
    dedup_key: `SAMPLE:${type}:${key}`, finding_type: type, module, blocks_sku: false, status: 'OPEN', run_id: 'SAMPLE-BA-0003',
    first_seen: ago(14), last_seen: ago(14), ...o, evidence: JSON.stringify(o.evidence),
  });
  const sku = (key, wh) => ({ sku: ITEMS[key][1], item_id: ITEMS[key][0], warehouse_id: wh });
  const act = (action, notes, hours, who) => ({ action, notes: notes || '', action_at: ago(hours), user_id: who ? 'system' : APPROVER.id, user_name: who || APPROVER.name });
  return [
    { f: f('IA', 'PHANTOM_ADJUSTMENT', 'pendant', { ...sku('pendant', WH_QC), blocks_sku: true, reference_type: 'ADJ', reference_no: 'IA-ZOHO-8841', suggested_action: 'Investigate', evidence: { message: 'Adjustment of +6 with no matching receipt or count.', stock_on_hand: 12 } }) },
    { f: f('IA', 'TRANSFER_FROM_NEGATIVE_SOURCE', 'rug', { ...sku('rug', WH_QC), blocks_sku: true, reference_type: 'TO', reference_no: 'TO-ZOHO-3310', suggested_action: 'Investigate', evidence: { message: 'A transfer of 3 left the warehouse while its Stock on Hand was already −2.', stock_on_hand: -2 } }) },
    { f: f('IA', 'UNEXPLAINED_DISCREPANCY', 'mirror', { ...sku('mirror', WH_QC), blocks_sku: true, status: 'IN_PROGRESS', assigned_to: APPROVER.name, suggested_action: 'Investigate', evidence: { message: 'Stock on Hand is 9 but receipts minus sales and transfers give 11.', expected: 11, actual: 9 } }),
      actions: [act('PICKED_UP', '', 10), act('NOTE', 'Recount booked for tomorrow morning.', 9)] },
    { f: f('IA', 'DUPLICATE_EARLY_RECEIPT', 'vase', { ...sku('vase', WH_QC), blocks_sku: true, status: 'RESOLVED', resolved_at: ago(40), reference_type: 'PR', reference_no: 'PR-00377', suggested_action: 'Corrective IA (−qty), linked to finding', evidence: { message: 'Receipt recorded twice.' } }),
      actions: [act('PICKED_UP', '', 44), act('RESOLVED', 'Second receipt reversed with a corrective adjustment.', 40)] },
    { f: f('IA', 'NEGATIVE_STOCK', 'vase-ho', { ...sku('vase', WH_HO), suggested_action: 'Review; corrective IA if confirmed', evidence: { message: 'Stock on Hand is −1 and the item is not on pre-order.' } }) },
    { f: f('IA', 'NEGATIVE_STOCK', 'rug-qc', { ...sku('rug', WH_QC), status: 'REOPENED', first_seen: ago(120), suggested_action: 'Review; corrective IA if confirmed', evidence: { message: 'Marked resolved on an earlier run, but Stock on Hand is −2 again.' } }),
      actions: [act('RESOLVED', 'Corrected with a stocktake adjustment.', 96), act('REOPENED', 'Detected again by run SAMPLE-BA-0003', 14, 'Balance Audit')] },
    { f: f('IA', 'WRONG_WAREHOUSE_SALES_ORDER', 'so240', { ...sku('lamp', WH_HO), reference_type: 'SO', reference_no: 'SO-00240', suggested_action: 'Corrective TO, linked to finding', evidence: { message: 'Sales Order shipped from Head Office but the stock is held in Warehouse QC.' } }) },
    { f: f('IA', 'RECEIVING_WAREHOUSE_MISMATCH', 'pr401', { ...sku('lamp', WH_HO), reference_type: 'PR', reference_no: 'PR-00401', suggested_action: 'Corrective TO, linked to finding', evidence: { message: 'Purchase Order names Warehouse QC but the goods were received into Head Office.', quantity: 6 } }) },
    { f: f('IA', 'UNPOSTED_DRAFT_ADJUSTMENT', 'adj8902', { ...sku('chair', WH_QC), reference_type: 'ADJ', reference_no: 'IA-ZOHO-8902', suggested_action: 'Re-post', evidence: { message: 'Adjustment has been in Draft in Zoho for 5 days and never posted.' } }) },
    { f: f('IA', 'PHANTOM_ADJUSTMENT', 'chair-white', { ...sku('chairWhite', WH_QC), blocks_sku: true, status: 'RESOLVED_VERIFIED', first_seen: ago(200), last_seen: ago(62), resolved_at: ago(170), reference_type: 'ADJ', reference_no: 'IA-ZOHO-8790', suggested_action: 'Investigate', evidence: { message: 'Adjustment of +4 with no matching receipt.' } }),
      actions: [act('RESOLVED', 'Matched to a repaint job; paperwork attached.', 170), act('RESOLVED_VERIFIED', 'Not detected by run SAMPLE-BA-0002', 38, 'Balance Audit')] },
    { f: f('TO', 'FLOATING_TRANSFER', 'to7', { ...sku('vase', WH_HO), reference_type: 'TO', reference_no: 'TO-SAMPLE-07', suggested_action: 'Confirm receipt at the destination, or investigate', evidence: { message: 'In transit for 4 days; the limit is 3 (TO-6).', age_days: 4 } }) },
    { f: f('PO', 'PO_RECEIVED_NO_BILL', 'po412', { reference_type: 'PO', reference_no: 'PO-00412', suggested_action: 'Create Draft Bill', evidence: { message: 'Purchase Receive PR-00390 is 9 days old and has no linked Bill.', quantity_received: 40 } }) },
    { f: f('PO', 'PO_RECEIVED_NO_BILL', 'po405', { status: 'DRAFT_CREATED', assigned_to: APPROVER.name, zoho_draft_id: 'SAMPLE-BILL-2291', first_seen: ago(62), reference_type: 'PO', reference_no: 'PO-00405', suggested_action: 'Create Draft Bill', evidence: { message: 'Purchase Receive PR-00381 had no linked Bill.', quantity_received: 12 } }),
      actions: [act('PICKED_UP', '', 40), act('DRAFT_BILL_CREATED', 'Zoho draft Bill for the quantity received (12).', 39)] },
    { f: f('PO', 'PO_NOT_RECEIVED', 'po398', { status: 'IN_PROGRESS', assigned_to: APPROVER.name, reference_type: 'PO', reference_no: 'PO-00398', suggested_action: 'Follow up', evidence: { message: 'PO is 21 days old with no Purchase Receive.' } }),
      actions: [act('PICKED_UP', '', 12), act('FOLLOW_UP', 'Supplier confirmed delivery for Friday.', 11)] },
    { f: f('PO', 'PREORDER_OVERDUE', 'po301', { sku: ITEMS.chairWhite[1], reference_type: 'PO', reference_no: 'PO-00301', suggested_action: 'Follow up / receive PO', evidence: { message: 'Pre-order is past the 150-day window and was never received or billed.', age_days: 163 } }) },
    { f: f('SR', 'SR_NO_CREDIT_NOTE', 'rma77', { reference_type: 'SR', reference_no: 'RMA-00077', suggested_action: 'Create Draft Credit Note', evidence: { message: 'Sales Return received 8 days ago, no linked Credit Note (SR-2).' } }) },
    { f: f('SR', 'SR_NO_CREDIT_NOTE', 'rma70', { status: 'DRAFT_CREATED', assigned_to: APPROVER.name, zoho_draft_id: 'SAMPLE-CN-0412', first_seen: ago(86), reference_type: 'SR', reference_no: 'RMA-00070', suggested_action: 'Create Draft Credit Note', evidence: { message: 'Sales Return had no Credit Note.' } }),
      actions: [act('DRAFT_CREDIT_NOTE_CREATED', 'Zoho draft Credit Note for the returned quantity.', 60)] },
    { f: f('SR', 'SR_CREDIT_NOTE_QTY_MISMATCH', 'rma81', { sku: ITEMS.lamp[1], reference_type: 'SR', reference_no: 'RMA-00081', suggested_action: 'Correct manually', evidence: { message: 'Sales Return shows 2 returned but the Credit Note credits 3 (SR-1).', returned: 2, credited: 3 } }) },
  ];
}

const isSample = {
  warehouses: (r) => String(r.zoho_warehouse_id).startsWith('SAMPLE-'),
  reason_codes: (r) => String(r.code).startsWith('SAMPLE_'),
  ia_requests: (r) => String(r.request_no).startsWith('IA-SAMPLE-'),
  to_requests: (r) => String(r.request_no).startsWith('TO-SAMPLE-'),
  findings: (r) => String(r.dedup_key).startsWith('SAMPLE:'),
  notifications: (r) => String(r.type).startsWith('SAMPLE_'),
  balance_audit_runs: (r) => String(r.run_id).startsWith('SAMPLE-'),
};

async function clear(ctx) {
  const { db } = ctx;
  const removed = {};
  const drop = async (table, keep) => {
    const rows = (await db.queryAll(table)).filter(keep);
    await db.deleteMany(table, rows.map((r) => r.ROWID));
    removed[table] = rows.length;
    return new Set(rows.map((r) => String(r.ROWID)));
  };
  const iaIds = await drop('ia_requests', isSample.ia_requests);
  const toIds = await drop('to_requests', isSample.to_requests);
  const findingIds = await drop('findings', isSample.findings);
  await drop('ia_lines', (r) => iaIds.has(String(r.request_id)));
  await drop('to_lines', (r) => toIds.has(String(r.request_id)));
  await drop('to_qr_labels', (r) => toIds.has(String(r.request_id)));
  await drop('to_photos', (r) => toIds.has(String(r.request_id)));
  await drop('to_photo_checks', (r) => toIds.has(String(r.request_id)));
  const ofRequest = (r) => (r.request_type === 'IA' ? iaIds : r.request_type === 'TO' ? toIds : new Set()).has(String(r.request_id));
  await drop('guardrail_audit_log', ofRequest);
  await drop('zoho_push_log', ofRequest);
  await drop('finding_actions', (r) => findingIds.has(String(r.finding_id)));
  for (const table of ['notifications', 'balance_audit_runs', 'reason_codes', 'warehouses']) await drop(table, isSample[table]);
  return removed;
}

async function seed(ctx, me) {
  const { db } = ctx;
  await clear(ctx); // seeding twice must not double the samples
  const added = {};
  const many = async (table, rows) => { await db.insertMany(table, rows); added[table] = (added[table] || 0) + rows.length; };

  await many('warehouses', [
    { zoho_warehouse_id: WH_HO, name: 'Head Office sample', active: true, bin_tracked: false },
    { zoho_warehouse_id: WH_QC, name: 'Warehouse QC sample', active: true, bin_tracked: true },
  ]);
  const reason = (module, code, label, o) => ({ module, code: `SAMPLE_${code}`, label: `${label} (sample)`, requires_reference: false, requires_so_number: false, pair_mode: false, active: true, ...(o || {}) });
  await many('reason_codes', [
    reason('IA', 'DAMAGED', 'Damaged / write-off', { requires_reference: true }), reason('IA', 'STOCKTAKE', 'Stocktaking result'),
    reason('IA', 'REPAINT', 'Repaint / Variant Conversion', { pair_mode: true }),
    reason('TO', 'REPLENISH', 'Showroom replenishment'), reason('TO', 'SO_FULFILL', 'SO Fulfillment', { requires_so_number: true }),
  ]);

  const sets = requests(me);
  for (const [type, table, linesTable] of [['IA', 'ia_requests', 'ia_lines'], ['TO', 'to_requests', 'to_lines']]) {
    for (const s of sets[type.toLowerCase()]) {
      const row = await db.insert(table, s.r);
      const id = String(row.ROWID);
      added[table] = (added[table] || 0) + 1;
      await many(linesTable, s.lines.map((l) => ({ request_id: id, ...l })));
      if (s.audit) await many('guardrail_audit_log', s.audit.map((a) => ({ request_type: type, request_id: id, user_id: s.r.submitter_id, ...a })));
      if (s.pushes) await many('zoho_push_log', s.pushes.map((p) => ({ request_type: type, request_id: id, ...p })));
    }
  }
  for (const s of findings()) {
    const row = await db.insert('findings', s.f);
    added.findings = (added.findings || 0) + 1;
    if (s.actions) await many('finding_actions', s.actions.map((a) => ({ finding_id: String(row.ROWID), ...a })));
  }

  const note = (type, reference, message, hours, read) => ({ user_id: me.id, type: `SAMPLE_${type}`, reference, message, is_read: !!read, created_at: ago(hours) });
  await many('notifications', [
    note('APPROVAL_NEEDED', 'IA-SAMPLE-04', `IA-SAMPLE-04 from ${OTHER.name} needs your approval.`, 4),
    note('APPROVAL_NEEDED', 'TO-SAMPLE-03', `TO-SAMPLE-03 from ${OTHER.name} needs your approval.`, 6),
    note('PUSH_FAILED', 'TO-SAMPLE-08', 'TO-SAMPLE-08 could not be written to Zoho. Open it to retry.', 8),
    note('TRANSFER_OVERDUE', 'TO-SAMPLE-07', 'TO-SAMPLE-07 has been in transit for 4 days (TO-6).', 12),
    note('FINDING_LOCK', 'UBUDBOH-55CM-PENDNT-2415-BLK', 'New finding locks this SKU (Phantom Adjustment).', 14),
    note('VERIFY_FAILED', 'IA-SAMPLE-10', 'IA-SAMPLE-10 was written to Zoho but the read-back did not match.', 19.9, true),
    note('REJECTED', 'IA-SAMPLE-05', 'IA-SAMPLE-05 was rejected by the Approver.', 118, true),
    note('VERIFIED', 'IA-SAMPLE-07', 'IA-SAMPLE-07 was written to Zoho and verified.', 49.9, true),
  ]);
  await many('balance_audit_runs', [
    { run_id: 'SAMPLE-BA-0001', started_at: ago(62), finished_at: ago(61.9), status: 'FAILED', findings_new: 0, findings_updated: 0, findings_auto_resolved: 0, notes: 'Sample: Zoho API daily limit reached; scan stopped.' },
    { run_id: 'SAMPLE-BA-0002', started_at: ago(38), finished_at: ago(37.8), status: 'SUCCESS', findings_new: 2, findings_updated: 6, findings_auto_resolved: 1, notes: 'Sample nightly run' },
    { run_id: 'SAMPLE-BA-0003', started_at: ago(14), finished_at: ago(13.8), status: 'SUCCESS', findings_new: 12, findings_updated: 1, findings_auto_resolved: 0, notes: 'Sample nightly run' },
  ]);
  return added;
}

module.exports = { seed, clear };
