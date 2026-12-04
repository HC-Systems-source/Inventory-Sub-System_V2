'use strict';
// Per-request context: Postgres-backed Db, the logged-in user (from the
// session cookie), Zoho client and lazy settings.
const crypto = require('crypto');
const { Db, bool } = require('./db');
const { getPool } = require('./pool');
const { Zoho } = require('./zoho');
const { loadSettings } = require('./settings');
const config = require('./config');
const auth = require('./auth');

const ROLES = ['REQUESTER', 'APPROVER', 'RESOLVER', 'ADMIN'];

function parseRoles(s) {
  return String(s || '').split(',').map((r) => r.trim().toUpperCase()).filter((r) => ROLES.includes(r));
}

function previewAllowed(req) {
  // 'open' = no login at all (anyone with the URL is Admin); 'on' = needs the key.
  if (config.get('PREVIEW_LOGIN') === 'open') return true;
  if (config.get('PREVIEW_LOGIN') !== 'on') return false;
  const secret = Buffer.from(config.subsystemSecret());
  const given = Buffer.from(String(req.get('x-preview-key') || ''));
  return secret.length >= 16 && given.length === secret.length && crypto.timingSafeEqual(given, secret);
}

class Ctx {
  constructor(req) {
    this.req = req;
    this.db = new Db(getPool());
    this.zoho = new Zoho();
    this._settings = null;
    this.user = null;
  }

  async settings() {
    if (!this._settings) this._settings = (await loadSettings(this.db)).values;
    return this._settings;
  }

  // Loads the logged-in user from the session cookie and their subsystem
  // roles. The account itself (email + password) is created by an Admin
  // through Admin -> Users & roles, or the very first one by
  // setup/create_admin.js -- there is no "first login creates the row" event
  // any more now that login is not Catalyst's.
  async loadUser() {
    if (previewAllowed(this.req)) {
      // TEMPORARY preview login (PREVIEW_LOGIN=on in secrets.json): the shared
      // secret opens the app with every role. Turn off before real use.
      // A second preview person ("Switch user" in the top bar) lets approvals be
      // tried out: nobody may approve their own request, not even in preview.
      const second = String(this.req.get('x-preview-as') || '') === '2';
      this.user = second
        ? { id: 'preview-2', email: 'preview.approver@local', name: 'Preview Approver', roles: ROLES.slice(), active: true, known: true, preview: true }
        : { id: 'preview', email: config.bootstrapAdminEmail() || 'preview@local', name: 'Preview Admin', roles: ROLES.slice(), active: true, known: true, preview: true };
      return this.user;
    }
    const rowId = auth.sessionUserId(this.req);
    if (!rowId) return null;
    const row = await this.db.get('users_roles', rowId);
    if (!row) return null;
    const active = bool(row.active);
    this.user = {
      id: row.ROWID,
      email: String(row.email || '').toLowerCase(),
      name: row.name || row.email,
      roles: active ? parseRoles(row.roles) : [],
      active,
      known: true,
      can_delete_requests: active && bool(row.can_delete_requests),
      can_edit_requests: active && bool(row.can_edit_requests),
    };
    return this.user;
  }

  has(role) {
    return !!this.user && this.user.roles.includes(role);
  }
}

module.exports = { Ctx, ROLES, parseRoles };
