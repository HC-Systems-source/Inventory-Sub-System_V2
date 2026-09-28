'use strict';
// Guardrail engine shared by all modules (architecture Section 6).
//
// Each rule: { id, name, stage, phases: ['SUBMIT'|'PRE_PUSH'], run(rctx) }
//   run() returns { outcome, message, evidence } (or an array of them).
//   outcome: PASS | BLOCK | NEEDS_APPROVAL | FLAG
//
// Order: FORM checks -> SKU LOCK -> DATA checks -> approval ROUTING.
// Checks inside a stage all run (so the user sees every form problem at once);
// the engine stops after a stage that produced a BLOCK.
// Every check writes one append-only row to guardrail_audit_log.
// A check that crashes counts as BLOCK — nothing reaches Zoho on an error.
const time = require('../lib/time');

const STAGES = ['FORM', 'LOCK', 'DATA', 'ROUTING'];

async function runGuardrails(ctx, { requestType, request, lines, rules, phase, extra = {} }) {
  const s = await ctx.settings();
  const rctx = { ctx, s, request, lines, phase, requestType, cache: {}, ...extra };
  const results = [];

  for (const stage of STAGES) {
    for (const rule of rules.filter((r) => r.stage === stage && r.phases.includes(phase))) {
      let out;
      try {
        out = await rule.run(rctx);
      } catch (e) {
        out = { outcome: 'BLOCK', message: `${rule.id} could not be checked: ${e.message}`, evidence: { error: e.message } };
      }
      for (const r of [].concat(out || { outcome: 'PASS' })) {
        results.push({
          rule_id: rule.id,
          rule_name: rule.name,
          outcome: r.outcome || 'PASS',
          message: r.message || '',
          evidence: r.evidence || {},
        });
      }
    }
    if (results.some((r) => r.outcome === 'BLOCK')) break;
  }

  const logged = time.now();
  await ctx.db.insertMany('guardrail_audit_log', results.map((r) => ({
    request_type: requestType,
    request_id: String(request.ROWID),
    rule_id: r.rule_id,
    outcome: r.outcome,
    phase,
    evidence: JSON.stringify({ message: r.message, ...r.evidence }).slice(0, 30000),
    user_id: ctx.user ? ctx.user.id : 'system',
    logged_at: logged,
  })));

  const flagNeedsApproval = String(s.flag_mode).toUpperCase() === 'APPROVAL';
  const blocked = results.filter((r) => r.outcome === 'BLOCK');
  const approvals = results.filter((r) => r.outcome === 'NEEDS_APPROVAL' || (flagNeedsApproval && r.outcome === 'FLAG'));
  const flags = results.filter((r) => r.outcome === 'FLAG');
  return {
    phase,
    checked_at: logged,
    blocked: blocked.length > 0,
    needsApproval: approvals.length > 0,
    results,
    summary: {
      blocks: blocked.map((r) => `${r.rule_id}: ${r.message}`),
      approvals: approvals.map((r) => `${r.rule_id}: ${r.message}`),
      flags: flags.map((r) => `${r.rule_id}: ${r.message}`),
    },
  };
}

const pass = (message, evidence) => ({ outcome: 'PASS', message: message || 'OK', evidence });
const block = (message, evidence) => ({ outcome: 'BLOCK', message, evidence });
const needsApproval = (message, evidence) => ({ outcome: 'NEEDS_APPROVAL', message, evidence });
const flag = (message, evidence) => ({ outcome: 'FLAG', message, evidence });

module.exports = { runGuardrails, pass, block, needsApproval, flag, STAGES };
