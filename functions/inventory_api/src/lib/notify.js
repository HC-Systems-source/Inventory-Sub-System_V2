'use strict';
// Notifications (architecture Section 14): an in-app row per recipient, plus
// email through Catalyst Mail when `email` is true and mail_from is set.
const { q, inList, bool } = require('./db');
const time = require('./time');
const { parseRoles } = require('./context');

async function activeUsers(db) {
  return (await db.queryAll('users_roles')).filter((u) => bool(u.active));
}

async function usersWithRole(db, role) {
  return (await activeUsers(db)).filter((u) => parseRoles(u.roles).includes(role));
}

// Recipients may be given as user IDs, emails or roles. Returns [{user_id, email}].
async function resolveRecipients(db, { userIds = [], emails = [], roles = [], exclude = [] }) {
  const users = await activeUsers(db);
  const out = new Map();
  const add = (u) => { if (u && !exclude.includes(String(u.user_id))) out.set(u.email || u.user_id, { user_id: u.user_id ? String(u.user_id) : '', email: u.email || '' }); };
  for (const id of userIds) add(users.find((u) => String(u.user_id) === String(id)));
  for (const e of emails.filter(Boolean)) {
    const u = users.find((x) => String(x.email).toLowerCase() === String(e).toLowerCase());
    add(u || { user_id: '', email: e });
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
    const s = await ctx.settings();
    const to = recipients.map((r) => r.email).filter(Boolean);
    if (s.mail_from && to.length) {
      const link = s.app_url ? `<p><a href="${s.app_url}">Open the Inventory Subsystem</a></p>` : '';
      try {
        await ctx.capp.email().sendMail({
          from_email: s.mail_from,
          to_email: to,
          subject: subject || `[Inventory Subsystem] ${type}`,
          content: `<p>${escapeHtml(message)}</p>${reference ? `<p>Reference: ${escapeHtml(reference)}</p>` : ''}${link}`,
          html_mode: true,
        });
      } catch (e) {
        console.error('Email failed:', e.message);
      }
    }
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
