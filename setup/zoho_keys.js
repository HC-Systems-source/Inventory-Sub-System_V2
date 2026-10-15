'use strict';
// Guide Step 5–6 helper: turns the Zoho Self Client codes into refresh tokens
// and writes them straight into the two secrets.json files, so no key is ever
// pasted into a chat, a command line or GitHub.
//
//   cd "Inventory Sub-System"
//   node setup/zoho_keys.js
//
// It asks for the Client ID and Client Secret (once), then one "Generate Code"
// value per function. A code is valid for 10 minutes and works only once.
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const TARGETS = [
  {
    name: 'inventory_api (read + write)',
    file: path.join(ROOT, 'functions', 'inventory_api', 'secrets.json'),
    config: path.join(ROOT, 'functions', 'inventory_api', 'catalyst-config.json'),
    // The bin pick-lists read GET /storagelocations, which the narrow list
    // below does not allow: on the test org it answered "not authorized".
    // Full access is what the test org uses. The narrow scope for bins is
    // still unfound, so narrow this before the live org.
    scope: 'ZohoInventory.FullAccess.all',
    narrowScope: 'ZohoInventory.items.READ,ZohoInventory.settings.READ,ZohoInventory.inventoryadjustments.CREATE,ZohoInventory.inventoryadjustments.READ,ZohoInventory.transferorders.CREATE,ZohoInventory.transferorders.READ,ZohoInventory.transferorders.UPDATE,ZohoInventory.purchaseorders.READ,ZohoInventory.bills.CREATE,ZohoInventory.bills.READ,ZohoInventory.salesreturns.READ,ZohoInventory.creditnotes.CREATE,ZohoInventory.creditnotes.READ,ZohoInventory.creditnotes.UPDATE',
  },
  {
    name: 'balance_audit (read only)',
    file: path.join(ROOT, 'functions', 'balance_audit', 'secrets.json'),
    config: path.join(ROOT, 'functions', 'balance_audit', 'catalyst-config.json'),
    // Read only, on purpose: Balance Audit must never write to Zoho, so full
    // access is not offered here. salesorders and purchasereceives are in the
    // list because the six physical-stock checks need them.
    scope: 'ZohoInventory.items.READ,ZohoInventory.settings.READ,ZohoInventory.inventoryadjustments.READ,ZohoInventory.transferorders.READ,ZohoInventory.purchaseorders.READ,ZohoInventory.purchasereceives.READ,ZohoInventory.bills.READ,ZohoInventory.salesorders.READ,ZohoInventory.salesreturns.READ,ZohoInventory.creditnotes.READ',
  },
];

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, (a) => res(a.trim())));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

function accountsUrl(target) {
  try {
    return readJson(target.config).deployment.env_variables.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com';
  } catch (e) {
    return 'https://accounts.zoho.com';
  }
}

async function exchange(target, clientId, clientSecret, code) {
  const params = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret });
  const res = await fetch(`${accountsUrl(target)}/oauth/v2/token?${params}`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  if (!body.refresh_token) {
    const why = body.error === 'invalid_code' ? 'invalid_code — the code is older than 10 minutes or was already used. Generate a new one.' : (body.error || `HTTP ${res.status}`);
    throw new Error(why);
  }
  return body.refresh_token;
}

(async () => {
  for (const t of TARGETS) {
    if (!fs.existsSync(t.file)) throw new Error(`${t.file} is missing (guide Step 6).`);
  }
  const first = readJson(TARGETS[0].file);
  console.log('\nZoho API Console: https://api-console.zoho.com  →  Self Client\n');
  const clientId = (await ask(`Client ID${first.ZOHO_CLIENT_ID ? ' (Enter keeps the saved one)' : ''}: `)) || first.ZOHO_CLIENT_ID;
  const clientSecret = (await ask(`Client Secret${first.ZOHO_CLIENT_SECRET ? ' (Enter keeps the saved one)' : ''}: `)) || first.ZOHO_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('Client ID and Client Secret are both needed.');
  // Zoho Inventory: Settings -> Organization Profile. A refresh token belongs
  // to the account, not to one organization, so this id is what points the
  // subsystem at a particular org (setup/NEW_TEST_ORG.md).
  const orgId = (await ask(`Organization ID${first.ZOHO_ORG_ID ? ` (Enter keeps ${first.ZOHO_ORG_ID})` : ''}: `)) || first.ZOHO_ORG_ID;
  if (!orgId) throw new Error('The Organization ID is needed (Zoho Inventory -> Settings -> Organization Profile).');

  for (const t of TARGETS) {
    console.log(`\n--- ${t.name} ---`);
    let scope = t.scope;
    if (t.narrowScope) {
      console.log('Scope: [1] full access - the bin pick-lists need it on a test org');
      console.log('       [2] the narrow list - no bin pick-lists');
      if ((await ask('Which? (Enter = 1): ')) === '2') scope = t.narrowScope;
    }
    console.log('\nIn the tab "Generate Code", paste this as the Scope (one line), 10 minutes, choose the organization you just built:\n');
    console.log(scope);
    const code = await ask('\nPaste the generated code (Enter skips this one): ');
    if (!code) { console.log('Skipped.'); continue; }
    try {
      const token = await exchange(t, clientId, clientSecret, code);
      const json = readJson(t.file);
      // All four together: a refresh token only works with the Self Client
      // that issued it, so a half-written file would leave the function with
      // keys that cannot be used.
      Object.assign(json, { ZOHO_ORG_ID: orgId, ZOHO_CLIENT_ID: clientId, ZOHO_CLIENT_SECRET: clientSecret, ZOHO_REFRESH_TOKEN: token });
      fs.writeFileSync(t.file, `${JSON.stringify(json, null, 2)}\n`);
      console.log(`Saved org ${orgId} and the refresh token (${token.length} characters) to ${path.relative(ROOT, t.file)}.`);
    } catch (e) {
      console.log(`NOT saved: ${e.message}`);
    }
  }
  console.log(`\nDone. Next: node setup/zoho_org_check.js ${orgId} to read the org from here,`);
  console.log('then catalyst deploy, Admin -> System Health -> Test Zoho connection, Admin -> Warehouses -> Sync.\n');
  rl.close();
})().catch((e) => {
  console.error(`\nStopped: ${e.message}`);
  rl.close();
  process.exit(1);
});
