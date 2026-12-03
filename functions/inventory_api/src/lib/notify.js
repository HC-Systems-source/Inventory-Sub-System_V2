'use strict';
// Notifications (architecture Section 14): an in-app row per recipient.
// Email sending is deferred for the Railway migration (core pass).
const { q, inList, bool } = require('./db');
const time = require('./time');
const { parseRoles } = require('./context');

async function activeUsers(db) {
  return (await db.queryAll('users_roles')).filter((u) => bool(u.active));
}

async function usersWithRole(db, role) {
  return (await activeUsers(db)).filter((u) => parseRoles(u.roles).includes(role));
}

// Recipients may be given as user IDs (users_roles.ROWID), emails or roles.
// Returns [{user_id, email}] -- user_id here is the ROWID string, matching
// what notifications.user_id stores.
async function resolveRecipients(db, { userIds = [], emails = [], roles = [], exclude = [] }) {
  const users = await activeUsers(db);
  const out = new Map();
  const add = (u) => { if (u && !exclude.includes(String(u.ROWID))) out.set(u.email || u.ROWID, { user_id: u.ROWID ? String(u.ROWID) : '', email: u.email || '' }); };
  for (const id of userIds) add(users.find((u) => String(u.ROWID) === String(id)));
  for (const e of emails.filter(Boolean)) {
    const u = users.find((x) => String(x.email).toLowerCase() === String(e).toLowerCase());
    add(u || { ROWID: '', email: e });
  }
  for (const r of roles) users.filter((u) => parseRoles(u.roles).includes(r)).forEach(add);
  return [...out.values()];
}

async function notify(ctx, { userIds, emails, roles, exclude, type, reference, message, email = false, subject }) {
  const recipients = await resolveRecipients(ctx.db, { userIds, emails, roles, exclude });
  const rows = recipients.filter((r) => r.user_id).map((r) => ({
    user_id: r.user_id, type, reference: reference || '', message, is_read: false, created_at: time.now(),
  }));
  if (rows.length) await ctx.db.insertMany('notifications', rows);

  if (email) {
    // Email sending is deferred for the Railway migration (core pass) --
    // in-app notifications (above) are unaffected. See admin.js /email-test.
    console.log(`Email skipped (not wired up yet): ${type} to ${recipients.map((r) => r.email).filter(Boolean).join(', ')}`);
  }
  return recipients.length;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function ownerEmail(ctx, module) {
  const s = await ctx.settings();
  return s[`owner_${String(module).toLowerCase()}`] || '';
}

module.exports = { notify, usersWithRole, resolveRecipients, ownerEmail, escapeHtml, q, inList };
