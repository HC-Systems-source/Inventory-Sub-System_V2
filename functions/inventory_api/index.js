'use strict';
// Inventory Subsystem — Express app, deployed on Railway.
// URL: https://<railway-domain>/api/...  (static client served from the same app)
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Ctx } = require('./src/lib/context');
const { AppError } = require('./src/lib/errors');

const app = express();
// 30mb covers multi-photo dispatch/receiving uploads (base64) plus JSON overhead.
app.use(express.json({ limit: '30mb' }));

app.use((req, res, next) => {
  req.ctx = new Ctx(req);
  next();
});

app.get('/health', (req, res) => res.json({ ok: true, service: 'inventory_api' }));

// Login / logout (no session needed yet).
app.use('/api/auth', require('./src/routes/auth'));

// Balance Audit ingestion + scheduled jobs (shared secret, no login).
app.use('/api/system', require('./src/routes/system'));

// Everything else needs a logged-in, active user with at least one role.
app.use('/api', async (req, res, next) => {
  try {
    const user = await req.ctx.loadUser();
    if (!user) return next(new AppError(401, 'Please log in.'));
    if (req.path === '/me') return next(); // lets the UI explain "no role yet"
    if (!user.active || !user.roles.length) return next(new AppError(403, 'Your account has no role yet. Ask the Admin to assign one.'));
    return next();
  } catch (e) {
    return next(e);
  }
});
app.use('/api/admin', require('./src/routes/admin'));
app.use('/api', require('./src/routes/api'));

app.use((req, res, next) => (req.path.startsWith('/api') ? res.status(404).json({ error: `No route for ${req.method} ${req.path}` }) : next()));

// Static client (client/login.html, client/index.html, client/js, client/css).
// Two levels up matches the repo layout (local dev, Catalyst); same-directory
// matches a Railway deploy staged with client/ copied alongside this folder,
// since a Root-Directory-scoped deploy doesn't include sibling folders.
const CLIENT_DIR = [path.join(__dirname, '..', '..', 'client'), path.join(__dirname, 'client')]
  .find((p) => fs.existsSync(p));
if (CLIENT_DIR) app.use(express.static(CLIENT_DIR));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err.stack || err);
  let text = err.message;
  if (!text) { try { text = `Unexpected error: ${JSON.stringify(err)}`; } catch (x) { text = 'Unexpected error'; } }
  res.status(status).json({ error: text, details: err.details || (err.body ? err.body : undefined) });
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  const { getPool } = require('./src/lib/pool');
  const { Db } = require('./src/lib/db');
  const { Zoho } = require('./src/lib/zoho');
  const { buildDDL } = require('./src/schema');
  const { syncWarehousesIfOrgChanged } = require('./src/services/warehouse_sync');
  // Apply idempotent CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS on
  // boot so newly added tables (e.g. to_photos, to_photo_checks) exist right
  // away after a deploy without requiring a manual System Health click.
  Promise.resolve()
    .then(() => getPool().query(buildDDL()))
    .then(() => console.log('Schema verified / applied on startup.'))
    .then(() => syncWarehousesIfOrgChanged({ db: new Db(getPool()), zoho: new Zoho() })
      .then((r) => console.log('Startup warehouse sync:', JSON.stringify(r)))
      .catch((e) => console.error('Startup warehouse sync skipped/failed:', e.message)))
    .catch((e) => console.error('Startup schema apply failed:', e.message))
    .finally(() => app.listen(port, () => console.log(`inventory_api listening on :${port}`)));
}

module.exports = app;
