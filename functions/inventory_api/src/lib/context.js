'use strict';
// Per-request context: admin-scoped Catalyst app for DataStore/Mail, the
// logged-in user (from the user-scoped app), Zoho client and lazy settings.
const catalyst = require('zcatalyst-sdk-node');
const { Db, q, bool } = require('./db');
const { Zoho } = require('./zoho');
const { loadSettings } = require('./settings');
const config = require('./config');

const ROLES = ['REQUESTER', 'APPROVER', 'RESOLVER', 'ADMIN'];

function parseRoles(s) {
  return String(s || '').split(',').map((r) => r.trim().toUpperCase()).filter((r) => ROLES.includes(r));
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
