'use strict';
// Builds the sample data a test organization needs, using inventory_api's keys.
//
//   node setup/zoho_seed_test_org.js          # says what it would do
//   node setup/zoho_seed_test_org.js --apply  # does it
//
// A test org's premium trial runs about 14 days, so the org gets replaced and
// this has to be done again (setup/NEW_TEST_ORG.md). Everything here is
// existence-checked by name or SKU, so running it twice changes nothing.
//
// What it cannot do: turn Locations and Bin/Storage Locations on. Those are
// organization preferences and Zoho exposes no API for them -- GET
// /settings/preferences does not return them, and PUT is refused with 405.
// Turn both on in Zoho first, or creating a location answers:
//   400004 This feature has not been enabled for your organization.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const S = JSON.parse(fs.readFileSync(path.join(ROOT, 'functions', 'inventory_api', 'secrets.json'), 'utf8'));
const BASE = process.env.ZOHO_INVENTORY_BASE || 'https://www.zohoapis.com/inventory/v1';
const ACCOUNTS = process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com';
const APPLY = process.argv.includes('--apply');

// The second location, as the first test org had it: line-item-only, under Head Office.
const SECOND_LOCATION = {
  location_name: 'Warehouse QC',
  type: 'line_item_only',
  address: { street_address1: 'Banawe', city: 'Quezon City', state: 'National Capital Region (Manila)', country: 'Philippines' },
};
const BINS = ['Default Area', 'Receiving Area', 'Package Area'];
// can_be_sold / can_be_purchased must be set, or Zoho files the item as
// purchase-only: it then drops both rates and refuses is_returnable.
const ITEMS = [
  { sku: 'DVW-1617', name: 'Arandale | Alabaster Wall Light', rate: 40000, purchase_rate: 15000 },
  { sku: '10916P-GLD', name: 'Miyata | Chandelier - Gold Metal + White Acrylic', rate: 50000, purchase_rate: 25000 },
  { sku: 'UBUDBOH-55CM-PENDNT-2415-BLK', name: 'Ubud | Pendant Light - Black / D55cm', rate: 35000, purchase_rate: 20000 },
];
// Starting stock per location, as the first test org held it.
const STOCK = {
  'DVW-1617': { 'Head Office': 0, 'Warehouse QC': 2 },
  '10916P-GLD': { 'Head Office': 0, 'Warehouse QC': 25 },
  'UBUDBOH-55CM-PENDNT-2415-BLK': { 'Head Office': 18, 'Warehouse QC': 2 },
};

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
  if (r.status >= 400) throw new Error('code ' + j.code + ' ' + (j.message || 'HTTP ' + r.status) + ' (' + method + ' ' + p + ')');
  return j;
}
const get = (p) => req('GET', p);
const skuOf = (v) => String(v || '').trim();
const say = (s) => console.log(s);

(async () => {
  say('organization ' + S.ZOHO_ORG_ID + (APPLY ? '' : '   (nothing is written: add --apply)'));

  // ---- locations ---------------------------------------------------------
  let locs = (await get('/locations')).locations || [];
  if (!locs.some((l) => l.location_name === SECOND_LOCATION.location_name)) {
    if (!APPLY) {
      say('would create location ' + SECOND_LOCATION.location_name);
    } else {
      try {
        const j = await req('POST', '/locations', Object.assign({}, SECOND_LOCATION, { is_storage_location_enabled: true }));
        say('created location ' + j.location.location_name + ' (' + j.location.location_id + ')');
      } catch (e) {
        if (e.message.indexOf('400004') >= 0) {
          say('STOPPED: Locations is off for this organization. Turn Locations and Bin Locations on');
          say('         in Zoho (Settings -> Preferences), then run this again.');
          say('         ' + e.message);
          return;
        }
        throw e;
      }
      locs = (await get('/locations')).locations || [];
    }
  } else {
    say('location ' + SECOND_LOCATION.location_name + ' is already there');
  }

  // ---- bins --------------------------------------------------------------
  let bins = [];
  try {
    bins = (await get('/storagelocations')).storage_locations || [];
  } catch (e) {
    say('bins could not be read: ' + e.message);
  }
  for (const l of locs) {
    if (!l.is_storage_location_enabled) {
      say('bins are off on ' + l.location_name + ' - turn them on in Zoho');
      continue;
    }
    for (const name of BINS) {
      const there = bins.some((b) => String(b.location_id) === String(l.location_id) && (b.storage_name || b.name) === name);
      if (there) continue;
      if (!APPLY) { say('would create bin ' + name + ' at ' + l.location_name); continue; }
      try {
        await req('POST', '/storagelocations', { storage_name: name, location_id: l.location_id });
        say('created bin ' + name + ' at ' + l.location_name);
      } catch (e) {
        say('bin ' + name + ' at ' + l.location_name + ' not created: ' + e.message);
      }
    }
  }

  // ---- items -------------------------------------------------------------
  let items = (await get('/items?per_page=200')).items || [];
  for (const it of ITEMS) {
    let found = items.find((e) => skuOf(e.sku) === it.sku);
    if (!found) {
      if (!APPLY) { say('would create item ' + it.sku); continue; }
      const j = await req('POST', '/items', {
        name: it.name, sku: it.sku, unit: 'cm',
        item_type: 'inventory', product_type: 'goods', track_inventory: true,
      });
      found = j.item;
      say('created item ' + it.sku + ' (' + found.item_id + ')');
    }
    if (!APPLY) continue;
    // A second call on purpose: Zoho refuses is_returnable while the item is
    // still purchase-only, which is how it files a newly created one.
    const u = await req('PUT', '/items/' + found.item_id, {
      can_be_sold: true, can_be_purchased: true,
      rate: it.rate, purchase_rate: it.purchase_rate,
      is_returnable: true, track_inventory: true,
      // Bin tracking is per ITEM as well as per location, and an item is
      // created with it off. Without it the subsystem blocks a submission with
      // IA-8-ITEM ("bin tracking is switched off in Zoho") and Zoho refuses a
      // transfer carrying bins with 76014. Unlike the location flag, this one
      // the API can set.
      is_storage_location_enabled: true,
    });
    say('item ' + it.sku + ': sell ' + u.item.rate + ', cost ' + u.item.purchase_rate
      + ', returnable ' + u.item.is_returnable + ', bins ' + u.item.is_storage_location_enabled);
  }
  items = (await get('/items?per_page=200')).items || [];

  // ---- starting stock ----------------------------------------------------
  // One adjustment per location, reason "Stocktaking results", the way a person
  // would post it in Zoho. Balance Audit's Phantom Adjustment rule is meant to
  // notice exactly these, so set phantom_ignore_before to today afterwards.
  const today = new Date().toISOString().slice(0, 10);
  for (const l of locs) {
    const lines = [];
    for (const it of ITEMS) {
      const want = (STOCK[it.sku] || {})[l.location_name];
      if (!want) continue;
      const found = items.find((e) => skuOf(e.sku) === it.sku);
      if (!found) continue;
      const d = (await get('/items/' + found.item_id)).item || {};
      const at = (d.locations || []).find((x) => String(x.location_id) === String(l.location_id));
      const have = at ? Number(at.location_stock_on_hand) : Number(d.stock_on_hand || 0);
      if (have >= want) { say('stock ' + it.sku + ' at ' + l.location_name + ' is already ' + have); continue; }
      lines.push({ item_id: found.item_id, quantity_adjusted: want - have, location_id: l.location_id });
    }
    if (!lines.length) continue;
    if (!APPLY) { say('would adjust ' + lines.length + ' line(s) at ' + l.location_name); continue; }
    const j = await req('POST', '/inventoryadjustments', {
      date: today,
      reason: 'Stocktaking results',
      adjustment_type: 'quantity',
      description: 'Starting stock for the test organization',
      location_id: l.location_id,
      line_items: lines,
    });
    say('adjustment at ' + l.location_name + ': ' + (j.inventory_adjustment || {}).inventory_adjustment_number
      + ' (' + lines.length + ' line(s))');
  }

  say('');
  say(APPLY
    ? 'done. Check it with: node setup/zoho_org_check.js ' + S.ZOHO_ORG_ID
    : 'nothing was written. Run again with --apply to do it.');
})().catch((e) => { console.error('FAILED: ' + e.message); process.exit(1); });
