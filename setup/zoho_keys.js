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
    scope: 'ZohoInventory.items.READ,ZohoInventory.settings.READ,ZohoInventory.inventoryadjustments.CREATE,ZohoInventory.inventoryadjustments.READ,ZohoInventory.transferorders.CREATE,ZohoInventory.transferorders.READ,ZohoInventory.transferorders.UPDATE,ZohoInventory.purchaseorders.READ,ZohoInventory.bills.CREATE,ZohoInventory.bills.READ,ZohoInventory.salesreturns.READ,ZohoInventory.creditnotes.CREATE,ZohoInventory.creditnotes.READ,ZohoInventory.creditnotes.UPDATE',
  },
  {
    name: 'balance_audit (read only)',
    file: path.join(ROOT, 'functions', 'balance_audit', 'secrets.json'),
    config: path.join(ROOT, 'functions', 'balance_audit', 'catalyst-config.json'),
    scope: 'ZohoInventory.items.READ,ZohoInventory.settings.READ,ZohoInventory.inventoryadjustments.READ,ZohoInventory.transferorders.READ,ZohoInventory.purchaseorders.READ,ZohoInventory.bills.READ,ZohoInventory.salesreturns.READ,ZohoInventory.creditnotes.READ',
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

  for (const t of TARGETS) {
    console.log(`\n--- ${t.name} ---`);
    console.log('In the tab "Generate Code", paste this as the Scope (one line), 10 minutes, choose the TEST organization:\n');
    console.log(t.scope);
    const code = await ask('\nPaste the generated code (Enter skips this one): ');
    if (!code) { console.log('Skipped.'); continue; }
    try {
      const token = await exchange(t, clientId, clientSecret, code);
      const json = readJson(t.file);
      Object.assign(json, { ZOHO_CLIENT_ID: clientId, ZOHO_CLIENT_SECRET: clientSecret, ZOHO_REFRESH_TOKEN: token });
      fs.writeFileSync(t.file, `${JSON.stringify(json, null, 2)}\n`);
      console.log(`Saved the refresh token (${token.length} characters) to ${path.relative(ROOT, t.file)}.`);
    } catch (e) {
      console.log(`NOT saved: ${e.message}`);
    }
  }
  console.log('\nDone. Next: catalyst deploy, then Admin → System Health → Test Zoho connection.\n');
  rl.close();
})().catch((e) => {
  console.error(`\nStopped: ${e.message}`);
  rl.close();
  process.exit(1);
});
