'use strict';
// Checks a Zoho organization from this PC, read-only, before anything is deployed.
//
//   node setup/zoho_org_check.js            # checks the org in secrets.json
//   node setup/zoho_org_check.js 123456789  # checks that org id instead
//
// It refreshes both refresh tokens (inventory_api's read+write one and
// balance_audit's read-only one), lists the organizations the account can see,
// and then reads the locations, bins, items and per-location stock of the org
// being checked. Nothing is ever written to Zoho.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'functions');
const ACCOUNTS = process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com';
const BASE = process.env.ZOHO_INVENTORY_BASE || 'https://www.zohoapis.com/inventory/v1';

function secrets(fn) {
  const p = path.join(ROOT, fn, 'secrets.json');
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

async function accessToken(s) {
  const u = new URL(ACCOUNTS + '/oauth/v2/token');
  u.searchParams.set('refresh_token', s.ZOHO_REFRESH_TOKEN || '');
  u.searchParams.set('client_id', s.ZOHO_CLIENT_ID || '');
  u.searchParams.set('client_secret', s.ZOHO_CLIENT_SECRET || '');
  u.searchParams.set('grant_type', 'refresh_token');
  const j = await (await fetch(u, { method: 'POST' })).json();
  if (!j.access_token) throw new Error('token refused: ' + JSON.stringify(j));
  return j.access_token;
}

function reader(token, org) {
  return async (p) => {
    const r = await fetch(BASE + p, {
      headers: { Authorization: 'Zoho-oauthtoken ' + token, 'X-com-zoho-inventory-organizationid': String(org) },
    });
    let j;
    try { j = await r.json(); } catch { j = { message: await r.text() }; }
    if (r.status >= 400) throw new Error('HTTP ' + r.status + ' ' + (j.message || '') + ' (' + p + ')');
    return j;
  };
}

(async () => {
  const api = secrets('inventory_api');
  const audit = secrets('balance_audit');
  if (!api) throw new Error('functions/inventory_api/secrets.json is missing');
  const org = process.argv[2] || api.ZOHO_ORG_ID;
  if (!org) throw new Error('no organization id: pass one, or set ZOHO_ORG_ID in secrets.json');

  // The two key sets need not belong to the same Zoho account any more: when
  // an organization is replaced, the new Self Client often sits under a new
  // account, and one function can be moved over before the other. So use
  // whichever key set can actually see the organization being asked about.
  const candidates = [{ name: 'inventory_api', s: api }, { name: 'balance_audit', s: audit }].filter((c) => c.s);
  let chosen = null;
  for (const c of candidates) {
    try {
      c.token = await accessToken(c.s);
      c.orgs = (await reader(c.token, org)('/organizations')).organizations || [];
      console.log(c.name + ' token: ok, sees ' + c.orgs.length + ' organization(s)');
      if (!chosen && c.orgs.some((o) => String(o.organization_id) === String(org))) chosen = c;
    } catch (e) {
      console.log(c.name + ' token: ' + e.message);
    }
  }
  if (!chosen) chosen = candidates.find((c) => c.orgs && c.orgs.length);
  if (!chosen) { console.log(''); console.log('No key set in secrets.json could reach Zoho.'); return; }
  console.log('');
  console.log('reading org ' + org + ' with the ' + chosen.name + ' keys');
  const get = reader(chosen.token, org);
  const orgs = chosen.orgs;
  console.log('\norganizations this account can see:');
  for (const o of orgs) {
    console.log('  ' + (String(o.organization_id) === String(org) ? '->' : '  '),
      o.organization_id, '|', o.name, '| plan ' + (o.plan_name || '?'),
      '|', o.currency_code, '|', o.time_zone);
  }
  if (!orgs.some((o) => String(o.organization_id) === String(org))) {
    console.log('\n  WARNING: ' + org + ' is not in that list — wrong id, or a different account owns it.');
  }

  console.log('\nchecking org ' + org);
  const locs = (await get('/locations')).locations || [];
  console.log('  locations: ' + locs.length);
  for (const l of locs) {
    console.log('    - ' + l.location_name + ' (' + l.location_id + ') type=' + l.type
      + ' primary=' + l.is_primary_location + ' bins=' + l.is_storage_location_enabled);
  }
  if (locs.length < 2) console.log('    WARNING: the subsystem expects at least two locations.');
  if (!locs.some((l) => l.is_storage_location_enabled)) console.log('    WARNING: no location has bins turned on.');

  try {
    const bins = (await get('/storagelocations')).storage_locations || [];
    console.log('  bins: ' + bins.length);
    for (const b of bins) {
      const l = locs.find((x) => String(x.location_id) === String(b.location_id));
      console.log('    - ' + (b.storage_name || b.name) + ' @ ' + (l ? l.location_name : b.location_id));
    }
  } catch (e) {
    console.log('  bins: ' + e.message);
    console.log('    (GET /storagelocations needs a wide scope — the test org uses ZohoInventory.FullAccess.all)');
  }

  const items = (await get('/items?per_page=50')).items || [];
  console.log('  items: ' + items.length);
  for (const it of items) {
    const d = (await get('/items/' + it.item_id)).item || {};
    const per = (d.locations || []).map((ls) => {
      const l = locs.find((x) => String(x.location_id) === String(ls.location_id));
      return (l ? l.location_name : ls.location_id) + ' ' + ls.location_stock_on_hand;
    }).join(', ');
    console.log('    - ' + JSON.stringify(d.sku) + ' | ' + d.name + ' | on hand ' + d.stock_on_hand
      + (per ? ' (' + per + ')' : ''));
    if (/\s/.test(String(d.sku || '').trim()) || String(d.sku) !== String(d.sku).trim()) {
      console.log('      WARNING: this SKU holds a tab or space — it travels into references and digests.');
    }
  }
  if (!items.length) console.log('    WARNING: no items yet.');

  console.log('\nstock-on-hand field names (what ZOHO_LOCATION_MODE=locations expects):');
  if (items[0] && locs[0]) {
    const d = (await get('/items/' + items[0].item_id)).item || {};
    const row = (d.locations || [])[0] || {};
    for (const f of ['location_id', 'location_stock_on_hand', 'location_available_stock',
                     'location_actual_committed_stock', 'location_actual_available_for_sale_stock']) {
      console.log('  ' + f + ': ' + (f in row ? 'present' : 'MISSING'));
    }
  } else {
    console.log('  skipped (needs at least one item and one location)');
  }
  console.log('\ndone — nothing was written.');
})().catch((e) => { console.error('\nFAILED: ' + e.message); process.exit(1); });
