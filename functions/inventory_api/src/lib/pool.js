'use strict';
// One pg.Pool for the whole process, reused across requests instead of
// opening a new connection per request. Railway's Postgres plugin injects
// DATABASE_URL; config.get() falls back to secrets.json locally.
const { Pool } = require('pg');
const config = require('./config');

let pool = null;

function getPool() {
  if (!pool) {
    const url = config.get('DATABASE_URL');
    if (!url) throw new Error('DATABASE_URL is not set.');
    pool = new Pool({
      connectionString: url,
      ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    });
  }
  return pool;
}

module.exports = { getPool };
