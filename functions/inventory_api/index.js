'use strict';
// Inventory Subsystem — Catalyst Advanced I/O function.
// URL: https://<project-domain>/server/inventory_api/api/...
const express = require('express');
const { Ctx } = require('./src/lib/context');
const { AppError } = require('./src/lib/errors');

const app = express();
app.use(express.json({ limit: '5mb' }));

app.use((req, res, next) => {
  req.ctx = new Ctx(req);
  next();
});

app.get('/health', (req, res) => res.json({ ok: true, service: 'inventory_api' }));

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

app.use((req, res) => res.status(404).json({ error: `No route for ${req.method} ${req.path}` }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err.stack || err);
  // Catalyst SDK errors do not always carry .message.
  let text = err.message;
  if (!text) { try { text = `Unexpected error: ${JSON.stringify(err)}`; } catch (x) { text = 'Unexpected error'; } }
  res.status(status).json({ error: text, details: err.details || (err.body ? err.body : undefined) });
});

module.exports = app;
