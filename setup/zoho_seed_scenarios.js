'use strict';
// Builds, in a test organization, one Zoho case per Balance Audit finding type.
//
//   node setup/zoho_seed_scenarios.js          # says what it would do
//   node setup/zoho_seed_scenarios.js --apply  # does it
//
// Run it after setup/zoho_seed_test_org.js, which makes the locations, items
// and starting stock this leans on. Every case is keyed by its document number
// or reference, so a second run changes nothing.
//
// What Zoho insists on, learned the hard way on org 942942439:
//   - Auto-numbering is OFF for receives, transfer orders, packages,
//     shipments and sales returns: each needs its number passed in. Credit
//     notes are the exception -- they auto-number, and passing one is refused
//     with 4097 "Number entered does not match the auto-generated number".
//   - A purchase order needs location_id at the header as well as on the line,
//     or 27520 "The location in the item table should either match ...".
//   - A sales return only counts as received once a row exists in
//     salesreturnreceives, posted to /salesreturnreceives?salesreturn_id=...
//     with BOTH salesreturn_item_id and line_item_id on the line. Its state is
//     in salesreturn_status and receive_status -- there is no plain "status".
//   - A sales return cannot be made against an unshipped order: the order has
//     to go order -> package -> shipment -> delivered first.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const S = JSON.parse(fs.readFileSync(path.join(ROOT, 'functions', 'inventory_api', 'secrets.json'), 'utf8'));
const BASE = process.env.ZOHO_INVENTORY_BASE || 'https://www.zohoapis.com/inventory/v1';
const ACCOUNTS = process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com';
const APPLY = process.argv.includes('--apply');

let H = null;
async function auth() {
  if (H) return H;
  const u = new URL(ACCOUNTS + '/oauth/v2/token');
  u.searchParams.set('refresh_token', S.ZOHO_REFRESH_TOKEN);
  u.searchParams.set('client_id', S.ZOHO_CLIENT_ID);
  u.searchParams.set('client_secret', S.ZOHO_CLIENT_SECRET);
  u.searchParams.set('grant_type', 'refresh_token');
  const j = await (await fetch(u, { method: 'POST' })).json();
  if (!j.access_token) throw new Error('token refused: ' + JSON.stringify(j));
  H = {
    Authorization: 'Zoho-oauthtoken ' + j.access_token,
    'X-com-zoho-inventory-organizationid': S.ZOHO_ORG_ID,
    'Content-Type': 'application/json',
  };
  return H;
}
async function req(method, p, body) {
  const h = await auth();
  const r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let j;
  try { j = await r.json(); } catch (e) { j = { message: 'HTTP ' + r.status }; }
  return { ok: r.status < 400 && (j.code === 0 || j.code === undefined), j };
}
const get = (p) => req('GET', p);
const post = (p, b) => req('POST', p, b);
const why = (r) => 'code ' + r.j.code + ' ' + String(r.j.message || '').slice(0, 120);
const say = (s) => console.log(s);
const skuOf = (v) => String(v || '').trim();

const C = {};
async function load() {
  const locs = (await get('/locations')).j.locations || [];
  C.ho = locs.find((l) => l.location_name === 'Head Office');
  C.qc = locs.find((l) => l.location_name === 'Warehouse QC');
  if (!C.ho || !C.qc) throw new Error('Head Office and Warehouse QC must both exist (run zoho_seed_test_org.js first).');
  const items = (await get('/items?per_page=50')).j.items || [];
  C.dvw = items.find((i) => skuOf(i.sku) === 'DVW-1617');
  C.miyata = items.find((i) => skuOf(i.sku) === '10916P-GLD');
  C.ubud = items.find((i) => skuOf(i.sku) === 'UBUDBOH-55CM-PENDNT-2415-BLK');
  if (!C.dvw || !C.miyata || !C.ubud) throw new Error('the three test items must exist (run zoho_seed_test_org.js first).');
  C.pos = (await get('/purchaseorders?per_page=100')).j.purchaseorders || [];
  C.sos = (await get('/salesorders?per_page=100')).j.salesorders || [];
  C.srs = (await get('/salesreturns?per_page=100')).j.salesreturns || [];
  C.tos = (await get('/transferorders?per_page=100')).j.transfer_orders || [];
  C.adjs = (await get('/inventoryadjustments?per_page=100')).j.inventory_adjustments || [];
}

async function contact(name, type) {
  const have = (await get('/contacts?contact_type=' + type)).j.contacts || [];
  const f = have.find((c) => c.contact_name === name);
  if (f) return f;
  if (!APPLY) { say('would create ' + type + ' ' + name); return null; }
  const r = await post('/contacts', { contact_name: name, contact_type: type });
  if (!r.ok) throw new Error('create ' + type + ': ' + why(r));
  say('created ' + type + ' ' + name);
  return r.j.contact;
}

async function purchaseOrder(ref, item, qty, loc, date) {
  let po = C.pos.find((p) => p.reference_number === ref);
  if (!po) {
    if (!APPLY) { say('   would create PO ' + ref); return null; }
    const r = await post('/purchaseorders', {
      vendor_id: C.vendor.contact_id, reference_number: ref, date, delivery_date: date,
      location_id: loc.location_id,
      line_items: [{ item_id: item.item_id, name: item.name, quantity: qty,
        rate: item.purchase_rate || 1000, location_id: loc.location_id }],
    });
    if (!r.ok) throw new Error('create PO: ' + why(r));
    po = r.j.purchaseorder;
    say('   created ' + po.purchaseorder_number);
  }
  const d = (await get('/purchaseorders/' + po.purchaseorder_id)).j.purchaseorder;
  if (d.status === 'draft') {
    const s = await post('/purchaseorders/' + po.purchaseorder_id + '/status/issued');
    say('   issued: ' + (s.ok ? 'yes' : why(s)));
  }
  return (await get('/purchaseorders/' + po.purchaseorder_id)).j.purchaseorder;
}

// order -> package -> shipment -> delivered, which a sales return needs.
async function shipSalesOrder(so, number, date) {
  let d = (await get('/salesorders/' + so.salesorder_id)).j.salesorder;
  if (d.shipped_status === 'fulfilled' || d.shipped_status === 'shipped') return d;
  const pk = await post('/packages?salesorder_id=' + so.salesorder_id, {
    package_number: 'PKG-' + number, date,
    line_items: [{ so_line_item_id: d.line_items[0].line_item_id, quantity: d.line_items[0].quantity }],
  });
  if (!pk.ok) { say('   package: ' + why(pk)); return d; }
  const sh = await post('/shipmentorders?salesorder_id=' + so.salesorder_id + '&package_ids=' + pk.j.package.package_id, {
    shipment_number: 'SHP-' + number, date, delivery_method: 'Test courier',
  });
  if (!sh.ok) { say('   shipment: ' + why(sh)); return d; }
  await post('/shipmentorders/' + sh.j.shipmentorder.shipment_id + '/status/delivered');
  say('   shipped and delivered');
  return (await get('/salesorders/' + so.salesorder_id)).j.salesorder;
}

async function receiveReturn(sr, number, date) {
  const d = (await get('/salesreturns/' + sr.salesreturn_id)).j.salesreturn;
  if ((d.salesreturnreceives || []).length) { say('   return already received'); return; }
  const li = d.line_items[0];
  const r = await post('/salesreturnreceives?salesreturn_id=' + sr.salesreturn_id, {
    receive_number: number, date,
    // Both ids: the line is rejected as empty with only one of them.
    line_items: [{ salesreturn_item_id: li.line_item_id, line_item_id: li.line_item_id, quantity: li.quantity }],
  });
  say('   receive return: ' + (r.ok ? 'received' : why(r)));
}

const CASES = [];
const kase = (type, name, fn) => CASES.push({ type, name, fn });

kase('PO_RECEIVED_NO_BILL', 'PO received, never billed', async () => {
  const po = await purchaseOrder('SCEN-PO-NOBILL', C.dvw, 5, C.qc, '2026-10-01');
  if (!po) return;
  const d = (await get('/purchaseorders/' + po.purchaseorder_id)).j.purchaseorder;
  if (d.received_status === 'received') { say('   already received'); return; }
  const r = await post('/purchasereceives?purchaseorder_id=' + po.purchaseorder_id, {
    receive_number: 'PR-NOBILL-1', date: '2026-10-02',
    line_items: [{ line_item_id: d.line_items[0].line_item_id, quantity: 5 }],
  });
  say('   receive: ' + (r.ok ? 'done' : why(r)));
});

kase('PO_NOT_RECEIVED', 'PO issued long ago, never received', async () => {
  await purchaseOrder('SCEN-PO-LATE', C.miyata, 10, C.qc, '2026-09-25');
});

kase('UNPOSTED_ADJUSTMENT', 'adjustment left as a draft', async () => {
  if (C.adjs.some((a) => a.reference_number === 'SCEN-ADJ-DRAFT')) { say('   already there'); return; }
  if (!APPLY) { say('   would create a draft adjustment'); return; }
  const r = await post('/inventoryadjustments', {
    date: '2026-10-08', reason: 'Stocktaking results', adjustment_type: 'quantity',
    reference_number: 'SCEN-ADJ-DRAFT', description: 'Left as a draft on purpose',
    location_id: C.ho.location_id, status: 'draft',
    line_items: [{ item_id: C.dvw.item_id, quantity_adjusted: 3, location_id: C.ho.location_id }],
  });
  say('   ' + (r.ok ? 'created' : why(r)));
});

kase('NEGATIVE_STOCK', 'adjustment driving a location below zero', async () => {
  if (C.adjs.some((a) => a.reference_number === 'SCEN-NEGATIVE')) { say('   already there'); return; }
  if (!APPLY) { say('   would drive Head Office negative'); return; }
  const r = await post('/inventoryadjustments', {
    date: '2026-10-12', reason: 'Stocktaking results', adjustment_type: 'quantity',
    reference_number: 'SCEN-NEGATIVE', description: 'Drives Head Office negative on purpose',
    location_id: C.ho.location_id,
    line_items: [{ item_id: C.miyata.item_id, quantity_adjusted: -4, location_id: C.ho.location_id }],
  });
  say('   ' + (r.ok ? 'created' : why(r)));
});

kase('PHANTOM_ADJUSTMENT', 'adjustment posted straight into Zoho', async () => {
  if (C.adjs.some((a) => a.reference_number === 'ADJ-WH-2026')) { say('   already there'); return; }
  if (!APPLY) { say('   would post a hand-made adjustment'); return; }
  const r = await post('/inventoryadjustments', {
    date: '2026-10-11', reason: 'Damaged goods', adjustment_type: 'quantity',
    reference_number: 'ADJ-WH-2026', description: 'Posted straight into Zoho by a person',
    location_id: C.qc.location_id,
    line_items: [{ item_id: C.ubud.item_id, quantity_adjusted: -1, location_id: C.qc.location_id }],
  });
  say('   ' + (r.ok ? 'created' : why(r)));
});

kase('TRANSFER_FROM_NEGATIVE_SOURCE', 'transfer leaving the negative location', async () => {
  if (C.tos.some((t) => t.transfer_order_number === 'TO-SCEN-NEG')) { say('   already there'); return; }
  if (!APPLY) { say('   would transfer out of Head Office'); return; }
  const r = await post('/transferorders', {
    transfer_order_number: 'TO-SCEN-NEG', date: '2026-10-14',
    from_location_id: C.ho.location_id, to_location_id: C.qc.location_id, is_intransit_order: true,
    line_items: [{ item_id: C.miyata.item_id, name: C.miyata.name, quantity_transfer: 1 }],
  });
  say('   ' + (r.ok ? 'created' : why(r)));
});

kase('WRONG_WAREHOUSE_SO', 'sales order out of a location with no stock', async () => {
  if (C.sos.some((s) => s.reference_number === 'SCEN-SO-WRONGWH')) { say('   already there'); return; }
  if (!APPLY) { say('   would create the sales order'); return; }
  const r = await post('/salesorders', {
    customer_id: C.customer.contact_id, reference_number: 'SCEN-SO-WRONGWH',
    date: '2026-10-10', location_id: C.ho.location_id,
    line_items: [{ item_id: C.dvw.item_id, name: C.dvw.name, quantity: 2, rate: 40000, location_id: C.ho.location_id }],
  });
  if (!r.ok) { say('   ' + why(r)); return; }
  say('   created ' + r.j.salesorder.salesorder_number);
  const c = await post('/salesorders/' + r.j.salesorder.salesorder_id + '/status/confirmed');
  say('   confirmed: ' + (c.ok ? 'yes' : why(c)));
});

kase('SR_NO_CREDIT_NOTE', 'return received, no credit note', async () => {
  let so = C.sos.find((s) => s.reference_number === 'SCEN-SO-RETURN');
  if (!so) {
    if (!APPLY) { say('   would create the sales order and the return'); return; }
    const r = await post('/salesorders', {
      customer_id: C.customer.contact_id, reference_number: 'SCEN-SO-RETURN',
      date: '2026-10-03', location_id: C.qc.location_id,
      line_items: [{ item_id: C.miyata.item_id, name: C.miyata.name, quantity: 3, rate: 50000, location_id: C.qc.location_id }],
    });
    if (!r.ok) throw new Error('create SO: ' + why(r));
    so = r.j.salesorder;
    say('   created ' + so.salesorder_number);
    await post('/salesorders/' + so.salesorder_id + '/status/confirmed');
  }
  if (!APPLY) return;
  const d = await shipSalesOrder(so, 'RET-1', '2026-10-04');
  let sr = C.srs.find((s) => s.salesreturn_number === 'SR-SCEN-1');
  if (!sr) {
    const r = await post('/salesreturns?salesorder_id=' + so.salesorder_id, {
      salesreturn_number: 'SR-SCEN-1', date: '2026-10-05',
      line_items: [{ salesorder_item_id: d.line_items[0].line_item_id, item_id: d.line_items[0].item_id, quantity: 2 }],
    });
    if (!r.ok) { say('   sales return: ' + why(r)); return; }
    sr = r.j.salesreturn;
    say('   created SR-SCEN-1');
  }
  await receiveReturn(sr, 'SRR-1', '2026-10-05');
});

(async () => {
  await load();
  say('organization ' + S.ZOHO_ORG_ID + (APPLY ? '' : '   (nothing is written: add --apply)'));
  say('');
  C.vendor = await contact('Test Vendor Co', 'vendor');
  C.customer = await contact('Test Customer Co', 'customer');
  if (APPLY && (!C.vendor || !C.customer)) throw new Error('a vendor and a customer are needed');
  say('');
  const done = [];
  for (const k of CASES) {
    say('[' + k.type + '] ' + k.name);
    try { await k.fn(); done.push([k.type, 'ok']); }
    catch (e) { say('   FAILED: ' + e.message); done.push([k.type, 'FAILED']); }
    say('');
  }
  say('--- summary ---');
  for (const [t, r] of done) say('  ' + t.padEnd(32) + r);
  say('');
  say('Five finding types are not built here, each for a reason:');
  say('  PREORDER_OVERDUE             needs the pre-order custom field on the PO');
  say('                               (PREORDER_PO_FIELD / PREORDER_PO_VALUE in secrets.json)');
  say('  DUPLICATE_EARLY_RECEIPT      Zoho refuses receiving more than ordered,');
  say('                               36012, across several receipts too');
  say('  CN_QTY_MISMATCH              a credit note cannot be linked to a sales return');
  say('                               through the API; it is created unlinked');
  say('  RECEIVING_WAREHOUSE_MISMATCH needs a receipt into another location than the PO');
  say('  UNEXPLAINED_DISCREPANCY      needs bin tracking on, and discrepancy_bin_check true');
  say('');
  say(APPLY ? 'Check with: cd functions/balance_audit && python run_local.py'
            : 'nothing was written. Run again with --apply to do it.');
})().catch((e) => { console.error('FAILED: ' + e.message); process.exit(1); });
