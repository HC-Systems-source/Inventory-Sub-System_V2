'use strict';
// Login / logout against users_roles.password_hash. No Catalyst login page
// any more -- client/login.html posts here directly.
const express = require('express');
const { wrap, badRequest, unauthorized } = require('../lib/errors');
const { Db, q } = require('../lib/db');
const { getPool } = require('../lib/pool');
const auth = require('../lib/auth');

const r = express.Router();

r.post('/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) throw badRequest('Email and password are required.');
  const db = new Db(getPool());
  const row = (await db.query(`SELECT * FROM users_roles WHERE email = ${q(String(email).trim().toLowerCase())}`))[0];
  const ok = row && row.password_hash && (await auth.verifyPassword(password, row.password_hash));
  if (!ok) throw unauthorized('Incorrect email or password.');
  const token = auth.signSession(row.ROWID);
  res.set('Set-Cookie', auth.sessionCookieHeader(token));
  res.json({ ok: true });
}));

r.post('/logout', wrap(async (req, res) => {
  res.set('Set-Cookie', auth.clearCookieHeader());
  res.json({ ok: true });
}));

module.exports = r;
