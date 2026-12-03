'use strict';
// Self-rolled session auth, replacing Catalyst Authentication: bcrypt for
// passwords, a signed JWT in an httpOnly cookie for the session. One cookie,
// read/written by hand below -- not worth a dependency on its own.
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('./config');

const COOKIE_NAME = 'subsystem_session';
const SESSION_DAYS = 30;

function secret() {
  const s = config.get('JWT_SECRET');
  if (!s) throw new Error('JWT_SECRET is not set.');
  return s;
}

const hashPassword = (plain) => bcrypt.hash(String(plain), 10);
const verifyPassword = (plain, hash) => bcrypt.compare(String(plain), String(hash || ''));

function signSession(userId) {
  return jwt.sign({ uid: String(userId) }, secret(), { expiresIn: `${SESSION_DAYS}d` });
}

function verifySession(token) {
  try {
    const payload = jwt.verify(token, secret());
    return payload && payload.uid ? String(payload.uid) : null;
  } catch (e) {
    return null;
  }
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

function sessionCookieHeader(token) {
  const maxAge = SESSION_DAYS * 24 * 3600;
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCookieHeader() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function sessionUserId(req) {
  const token = readCookie(req, COOKIE_NAME);
  return token ? verifySession(token) : null;
}

module.exports = { hashPassword, verifyPassword, signSession, sessionCookieHeader, clearCookieHeader, sessionUserId };
