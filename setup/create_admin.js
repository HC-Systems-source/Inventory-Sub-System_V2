'use strict';
// One-off bootstrap: creates (or updates) the first ADMIN user, since there is
// no "first login creates the row" event any more now that login is not
// Catalyst's. Run once against the Railway database (from the repo root, or
// anywhere -- paths below are absolute):
//
//   node setup/create_admin.js <email> <password> ["Full Name"]
//
// Reads DATABASE_URL from the environment (or functions/inventory_api/secrets.json
// locally, same as the app does). Requires functions/inventory_api/node_modules
// to exist (npm install there first).
const path = require('path');
const APP_DIR = path.join(__dirname, '..', 'functions', 'inventory_api');
const { Pool } = require(path.join(APP_DIR, 'node_modules', 'pg'));
const bcrypt = require(path.join(APP_DIR, 'node_modules', 'bcryptjs'));
const config = require(path.join(APP_DIR, 'src', 'lib', 'config'));

async function main() {
  const [email, password, name] = process.argv.slice(2);
  if (!email || !password) {
    console.error('Usage: node setup/create_admin.js <email> <password> ["Full Name"]');
    process.exit(1);
  }
  const url = config.get('DATABASE_URL');
  if (!url) {
    console.error('DATABASE_URL is not set (env, or functions/inventory_api/secrets.json).');
    process.exit(1);
  }
  const pool = new Pool({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } });
  const normalized = String(email).trim().toLowerCase();
  const hash = await bcrypt.hash(String(password), 10);
  const { rows: existing } = await pool.query('SELECT rowid FROM users_roles WHERE email = $1', [normalized]);
  if (existing.length) {
    await pool.query('UPDATE users_roles SET password_hash = $1, roles = $2, active = true, name = COALESCE($3, name) WHERE rowid = $4', [hash, 'ADMIN', name || null, existing[0].rowid]);
    console.log(`Updated existing user ${normalized} to ADMIN with a new password.`);
  } else {
    await pool.query('INSERT INTO users_roles (email, name, roles, active, password_hash) VALUES ($1, $2, $3, true, $4)', [normalized, name || normalized, 'ADMIN', hash]);
    console.log(`Created ADMIN user ${normalized}.`);
  }
  await pool.end();
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
