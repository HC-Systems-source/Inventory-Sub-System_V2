'use strict';
// Scheduled jobs (architecture Section 13), triggered by scheduled webhooks
// carrying the shared SUBSYSTEM_SECRET.
const { inList, q } = require('../lib/db');
const time = require('../lib/time');
const { numSetting } = require('../lib/settings');
const { OPEN_FINDING } = require('../guardrails/common');
const { notify, ownerEmail } = require('../lib/notify');
const digestSummary = require('./digest_summary');

// TO-6: transfers still pending or in transit after N days.
async function floatingTransfers(ctx) {
  const s = await ctx.settings();
  const days = numSetting(s, 'to6_floating_days') ?? 3;
  const rows = await ctx.db.queryAll('to_requests', `status IN ${inList(['PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'RECEIPT_REVIEW', 'PUSH_FAILED'])}`);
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

// A PO_BILL_DRAFT_STUCK finding left untouched (still OPEN, no note/resolve)
// past po_bill_followup_hours after it first appeared gets an explicit
// follow-up notification -- the daily digest alone would only mention it
// once a day, buried among every other open finding. Sent at most once per
// finding (recorded as a finding_actions row, checked before sending again).
async function billDraftFollowUps(ctx) {
  const s = await ctx.settings();
  const hours = numSetting(s, 'po_bill_followup_hours') ?? 24;
  const rows = await ctx.db.queryAll('findings', "finding_type = 'PO_BILL_DRAFT_STUCK' AND status = 'OPEN'");
  const owner = await ownerEmail(ctx, 'PO');
  const notified = [];
  for (const f of rows) {
    const age = time.ageDays(f.first_seen);
    if (age === null || age * 24 < hours) continue;
    const already = await ctx.db.queryAll('finding_actions', `finding_id = ${q(f.ROWID)} AND action = ${q('BILL_DRAFT_FOLLOWUP')}`);
    if (already.length) continue;
    await notify(ctx, {
      emails: [owner].filter(Boolean), roles: owner ? [] : ['RESOLVER', 'ADMIN'], type: 'BILL_DRAFT_FOLLOWUP', reference: `Finding #${f.ROWID}`, email: true,
      subject: `[Follow up] Draft bill still unfinalized — ${f.reference_no}`,
      message: `${f.reference_no}: the draft Bill flagged on this purchase order is still open with no action, ${Math.floor(age * 24)} hours after it was first found. Follow up in Zoho.`,
    });
    await ctx.db.insert('finding_actions', { finding_id: String(f.ROWID), user_id: 'system', user_name: 'Balance Audit', action: 'BILL_DRAFT_FOLLOWUP', notes: `No action after ${Math.floor(age * 24)} hours; notified for follow-up.`, action_at: time.now() });
    notified.push(f.ROWID);
  }
  return notified;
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
  const billFollowUps = await billDraftFollowUps(ctx);
  return { overdue: overdue.length, stuck: stuck.length, bill_followups: billFollowUps.length };
}

// Morning digest to each module owner: open findings and overdue items.
// Email delivery is deferred (core Railway pass) -- this records an in-app
// notification per module; the full HTML digest returns once mail is wired up.
async function dailyDigest(ctx) {
  const s = await ctx.settings();
  const open = await ctx.db.queryAll('findings', `status IN ${inList(OPEN_FINDING)}`);
  const overdue = await floatingTransfers(ctx);
  // The opening paragraph: counted here, phrased by Qwen only when that is
  // switched on. Built once for all four modules — it is about the audit run,
  // not about one inbox — and it can never stop the digest going out.
  let summary = { text: '', generated: false };
  try {
    summary = await digestSummary.build(ctx, open);
  } catch (e) {
    console.error('Digest summary failed, sending the digest without it:', e.message);
  }
  const sent = [];
  for (const module of ['IA', 'TO', 'PO', 'SR', 'SO']) {
    const owner = s[`owner_${module.toLowerCase()}`];
    if (!owner) continue;
    const mine = open.filter((f) => f.module === module);
    const extra = module === 'TO' ? overdue : [];
    if (!mine.length && !extra.length) continue;
    const message = `${module} digest: ${mine.length} open finding(s)${extra.length ? `, ${extra.length} overdue transfer(s)` : ''}.`;
    await notify(ctx, { emails: [owner], type: 'DAILY_DIGEST', reference: module, message, email: false });
    // Email sending is deferred for the Railway migration (core pass); the
    // in-app notification above still records the digest for this module.
    sent.push(module);
  }
  return { sent, summary_generated: !!summary.generated };
}

module.exports = { toMonitor, dailyDigest, floatingTransfers, billDraftFollowUps };
