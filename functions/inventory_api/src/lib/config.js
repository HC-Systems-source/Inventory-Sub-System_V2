'use strict';
// Reads configuration from Catalyst environment variables first, then from
// secrets.json (git-ignored, deployed alongside the function). Secrets never
// go into catalyst-config.json because that file is committed to GitHub.
const fs = require('fs');
const path = require('path');

let fileSecrets = {};
try {
  const p = path.join(__dirname, '..', '..', 'secrets.json');
  if (fs.existsSync(p)) fileSecrets = JSON.parse(fs.readFileSync(p, 'utf8'));
} catch (e) {
  console.error('secrets.json could not be read:', e.message);
}

// Local .env fallback (never overrides real process.env or secrets.json; .env is git-ignored).
const dotenvValues = {};
for (const envPath of [path.join(__dirname, '..', '..', '.env'), path.join(__dirname, '..', '..', '..', '..', '.env')]) {
  try {
    if (!fs.existsSync(envPath)) continue;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m || dotenvValues[m[1]] !== undefined) continue;
      dotenvValues[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
    }
  } catch (e) { /* ignore unreadable .env */ }
}

function get(name, fallback = '') {
  const v = process.env[name];
  if (v !== undefined && v !== '') return v;
  if (fileSecrets[name] !== undefined && fileSecrets[name] !== '') return fileSecrets[name];
  if (dotenvValues[name] !== undefined && dotenvValues[name] !== '') return dotenvValues[name];
  return fallback;
}

module.exports = {
  get,
  zohoAccountsUrl: () => get('ZOHO_ACCOUNTS_URL', 'https://accounts.zoho.com'),
  zohoBase: () => get('ZOHO_INVENTORY_BASE', 'https://www.zohoapis.com/inventory/v1'),
  zohoOrgId: () => get('ZOHO_ORG_ID'),
  zohoClientId: () => get('ZOHO_CLIENT_ID'),
  zohoClientSecret: () => get('ZOHO_CLIENT_SECRET'),
  zohoRefreshToken: () => get('ZOHO_REFRESH_TOKEN'),
  // 'locations' (current Zoho Inventory) or 'warehouses' (older orgs)
  locationMode: () => get('ZOHO_LOCATION_MODE', 'locations'),
  subsystemSecret: () => get('SUBSYSTEM_SECRET'),
  bootstrapAdminEmail: () => get('BOOTSTRAP_ADMIN_EMAIL').toLowerCase(),
  timezone: () => get('APP_TIMEZONE', 'Asia/Manila'),
};
