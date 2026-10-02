'use strict';
// Scheduled jobs (architecture Section 13), triggered by Catalyst Job
// Scheduling webhooks carrying the shared SUBSYSTEM_SECRET.
const { inList, bool } = require('../lib/db');
const time = require('../lib/time');
const { numSetting } = require('../lib/settings');
const { OPEN_FINDING } = require('../guardrails/common');
const { notify, ownerEmail } = require('../lib/notify');
const { escapeHtml } = require('../lib/notify');

// TO-6: transfers still pending or in transit after N days.
async function floatingTransfers(ctx) {
  const s = await ctx.settings();
  const days = numSetting(s, 'to6_floating_days') ?? 3;
  const rows = await ctx.db.queryAll('to_requests', `status IN ${inList(['PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'PUSH_FAILED'])}`);
  return rows
    .map((r) => ({ ...r, age_days: time.ageDays(r.pushed_at || r.submitted_at || r.created_at) }))
    .filter((r) => r.age_days !== null && r.age_days >= days);
}

// APPROVED should last seconds. A request still APPROVED after 15 minutes had
// its write to Zoho interrupted (timeout, closed browser) and nobody was told.
async function stuckPushes(ctx) {
  const out = [];
  for (const [table, mod] of [['ia_requests', 'IA'], ['to_requests', 'TO']]) {
    const rows = await ctx.db.queryAll(table, "status = 'APPROVED'");
    for (const r of rows) {
      const age = time.ageDays(r.approved_at || r.submitted_at || r.created_at);
      if (age !== null && age * 24 * 60 >= 15) out.push({ ...r, module: mod });
    }
  }
  return out;
}

async function toMonitor(ctx) {
  const stuck = await stuckPushes(ctx);
  for (const r of stuck) {
    await notify(ctx, {
      userIds: [r.submitter_id], roles: ['ADMIN'], type: `${r.module}_PUSH_INTERRUPTED`, reference: r.request_no, email: true,
      subject: `[Not written to Zoho] ${r.request_no}`,
      message: `${r.request_no} was approved but was never written to Zoho. Open it and press "Write to Zoho now".`,
    });
  }
  const overdue = await floatingTransfers(ctx);
  const owner = await ownerEmail(ctx, 'TO');
  for (const r of overdue) {
    await notify(ctx, {
      userIds: [r.submitter_id], emails: [owner], type: 'TO_OVERDUE', reference: r.request_no, email: true,
      subject: `[Transfer overdue] ${r.request_no}`,
      message: `${r.request_no} has been ${r.status} for ${Math.floor(r.age_days)} days. Confirm receipt or follow up.`,
    });
  }
  return { overdue: overdue.length, stuck: stuck.length };
}

// Morning email to each module owner: open findings and overdue items.
async function dailyDigest(ctx) {
  const s = await ctx.settings();
  const open = await ctx.db.queryAll('findings', `status IN ${inList(OPEN_FINDING)}`);
  const overdue = await floatingTransfers(ctx);
  const sent = [];
  for (const module of ['IA', 'TO', 'PO', 'SR']) {
    const owner = s[`owner_${module.toLowerCase()}`];
    if (!owner) continue;
    const mine = open.filter((f) => f.module === module);
    const extra = module === 'TO' ? overdue : [];
    if (!mine.length && !extra.length) continue;
    const rows = mine.slice(0, 100).map((f) => `<li>#${f.ROWID} ${escapeHtml(f.finding_type)} — ${escapeHtml(f.sku || f.reference_no || f.reference_id)} (${escapeHtml(f.status)}, first seen ${escapeHtml(String(f.first_seen || '').slice(0, 10))})${bool(f.blocks_sku) ? ' <b>SKU LOCKED</b>' : ''}</li>`);
    const toRows = extra.map((r) => `<li>${escapeHtml(r.request_no)} — ${escapeHtml(r.status)} for ${Math.floor(r.age_days)} days</li>`);
    const message = `${module} digest: ${mine.length} open finding(s)${extra.length ? `, ${extra.length} overdue transfer(s)` : ''}.`;
    await notify(ctx, { emails: [owner], type: 'DAILY_DIGEST', reference: module, message, email: false });
    if (s.mail_from) {
      try {
        await ctx.capp.email().sendMail({
          from_email: s.mail_from, to_email: [owner], subject: `[Inventory Subsystem] ${module} daily digest — ${time.today()}`, html_mode: true,
          content: `<p>${escapeHtml(message)}</p>${rows.length ? `<h4>Open findings</h4><ul>${rows.join('')}</ul>` : ''}${toRows.length ? `<h4>Overdue transfers (TO-6)</h4><ul>${toRows.join('')}</ul>` : ''}${s.app_url ? `<p><a href="${s.app_url}">Open the Inventory Subsystem</a></p>` : ''}`,
        });
      } catch (e) {
        console.error('Digest email failed:', e.message);
      }
    }
    sent.push(module);
  }
  return { sent };
}

module.exports = { toMonitor, dailyDigest, floatingTransfers };
