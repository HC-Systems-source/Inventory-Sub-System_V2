'use strict';
// Per-request context: admin-scoped Catalyst app for DataStore/Mail, the
// logged-in user (from the user-scoped app), Zoho client and lazy settings.
const crypto = require('crypto');
const catalyst = require('zcatalyst-sdk-node');
const { Db, q, bool } = require('./db');
const { Zoho } = require('./zoho');
const { loadSettings } = require('./settings');
const config = require('./config');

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

function initAdminApp(req) {
  try {
    return catalyst.initialize(req, { scope: 'admin' });
  } catch (e) {
    return catalyst.initialize(req);
  }
}

class Ctx {
  constructor(req) {
    this.req = req;
    this.capp = initAdminApp(req);
    this.db = new Db(this.capp);
    this.zoho = new Zoho(this.capp);
    this._settings = null;
    this.user = null;
  }

  async settings() {
    if (!this._settings) this._settings = (await loadSettings(this.db)).values;
    return this._settings;
  }

  // Loads the logged-in Catalyst user and their subsystem roles. The first
  // login of BOOTSTRAP_ADMIN_EMAIL creates their users_roles row with ADMIN.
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
    let cu;
    try {
      cu = await catalyst.initialize(this.req).userManagement().getCurrentUser();
    } catch (e) {
      return null;
    }
    if (!cu || !cu.user_id) return null;
    const id = String(cu.user_id);
    const email = String(cu.email_id || '').toLowerCase();
    const name = [cu.first_name, cu.last_name].filter(Boolean).join(' ') || email;
    let row = (await this.db.query(`SELECT * FROM users_roles WHERE user_id = ${q(id)}`))[0];
    if (!row && email) {
      // Admin may have pre-registered this person by email before first login.
      row = (await this.db.query(`SELECT * FROM users_roles WHERE email = ${q(email)}`))[0];
      if (row && !row.user_id) row = await this.db.update('users_roles', row.ROWID, { user_id: id, name });
    }
    if (!row && email && email === config.bootstrapAdminEmail()) {
      row = await this.db.insert('users_roles', { user_id: id, name, email, roles: 'ADMIN', active: true });
    }
    const active = !!row && bool(row.active);
    this.user = { id, email, name, roles: active ? parseRoles(row.roles) : [], active, known: !!row };
    return this.user;
  }

  has(role) {
    return !!this.user && this.user.roles.includes(role);
  }
}

module.exports = { Ctx, ROLES, parseRoles };
