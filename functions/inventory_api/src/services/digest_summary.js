'use strict';
// The paragraph at the top of the morning digest.
//
// The figures are counted here, in code. The model is handed those figures and
// asked to write them as a sentence or two for someone reading on a phone; if
// it is off, slow, broken or absent, `text` falls back to the plain-English
// line this file builds itself, so the digest never depends on it.
//
// Nothing here reads or writes a finding, a guardrail outcome or Zoho.
const { inList } = require('../lib/db');
const time = require('../lib/time');
const { numSetting, boolSetting } = require('../lib/settings');
const { OPEN_FINDING } = require('../guardrails/common');
const llm = require('../lib/llm');

const MODULES = ['IA', 'TO', 'PO', 'SR'];

// SKUs typed into Zoho sometimes carry a stray tab or double space (the same
// cleaning services/investigation.js does). A raw tab must never reach an email.
const clean = (v) => String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();

// A run's `notes` is diagnostic text — Zoho API counts, and the full body of any
// error, document ids and JSON included. None of that belongs in a module
// owner's morning email, and none of it is a figure to hand a model. What the
// owner needs is whether the run was complete, so the failures are counted and
// the detail is left in the Admin → System Health runs table.
function notesSummary(notes) {
  const failed = (String(notes || '').match(/\bfailed:/g) || []).length;
  if (!failed) return '';
  return ` ${failed} of its checks could not run, so the run is not a complete picture.`;
}

// Everything the paragraph is allowed to talk about, counted from the Data
// Store in one pass. Deterministic: the same data gives the same facts.
async function runFacts(ctx, openFindings) {
  const s = await ctx.settings();
  const want = Math.max(1, numSetting(s, 'llm_digest_runs') ?? 1);
  const runs = (await ctx.db.queryAll('balance_audit_runs', '', 3))
    .slice()
    .sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')))
    .slice(0, want);
  const open = openFindings || (await ctx.db.queryAll('findings', `status IN ${inList(OPEN_FINDING)}`));

  const byModule = {};
  for (const m of MODULES) byModule[m] = open.filter((f) => f.module === m).length;
  const byType = {};
  for (const f of open) {
    const t = String(f.finding_type || 'UNKNOWN');
    byType[t] = (byType[t] || 0) + 1;
  }
  const locked = open.filter((f) => f.blocks_sku === true || String(f.blocks_sku) === 'true');
  const lockedSkus = [...new Set(locked.map((f) => clean(f.sku)).filter(Boolean))];

  return {
    as_of: time.now(),
    runs: runs.map((r) => ({
      run_id: r.run_id,
      status: r.status,
      started_at: r.started_at,
      finished_at: r.finished_at,
      findings_new: Number(r.findings_new || 0),
      findings_updated: Number(r.findings_updated || 0),
      findings_auto_resolved: Number(r.findings_auto_resolved || 0),
      notes: String(r.notes || '').slice(0, 400),
    })),
    open_total: open.length,
    open_by_module: byModule,
    open_by_type: byType,
    skus_locked: lockedSkus.length,
    locked_skus: lockedSkus.slice(0, 10),
    oldest_open_days: open.reduce((max, f) => {
      const age = time.ageDays(f.first_seen);
      return age !== null && age > max ? Math.floor(age) : max;
    }, 0),
  };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The deterministic sentence. This is what the digest shows when the model is
// off or unavailable, and it is also the only thing the model is given.
function factsText(f) {
  const bits = [];
  const last = f.runs[0];
  if (last) {
    const when = String(last.started_at || '').slice(0, 16) || 'unknown time';
    bits.push(`Balance Audit run ${last.run_id} (${when}) finished ${last.status}: ${last.findings_new} new, ${last.findings_updated} updated, ${last.findings_auto_resolved} auto-resolved.${notesSummary(last.notes)}`);
  } else {
    bits.push('No Balance Audit run has been recorded yet.');
  }
  bits.push(`${plural(f.open_total, 'finding', 'findings')} open in all (IA ${f.open_by_module.IA}, TO ${f.open_by_module.TO}, PO ${f.open_by_module.PO}, SR ${f.open_by_module.SR}).`);
  const types = Object.entries(f.open_by_type).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (types.length) bits.push(`By type: ${types.map(([t, n]) => `${t} ${n}`).join(', ')}.`);
  if (f.skus_locked) bits.push(`${plural(f.skus_locked, 'SKU is', 'SKUs are')} locked${f.locked_skus.length ? ` (${f.locked_skus.join(', ')})` : ''} — no adjustment or transfer can be submitted for those except from inside the finding.`);
  if (f.oldest_open_days > 0) bits.push(`The oldest open finding was first seen ${plural(f.oldest_open_days, 'day', 'days')} ago.`);
  return bits.join(' ');
}

// Deliberately tight. The model is told what it is reading, told the figures
// are already correct, and told not to add anything of its own — the whole
// value here is phrasing, and an invented number in a stock email is worse
// than no email.
function prompt(facts, words) {
  return [
    'You are writing the opening line of a warehouse team\'s morning email.',
    `Write at most ${words} words, in plain British English, as one short paragraph.`,
    '',
    'Rules you must follow:',
    '- Use ONLY the figures given below. Do not add, estimate, infer or round any number.',
    '- Do not invent causes, blame anyone, or suggest what went wrong.',
    '- Do not recommend actions; the email lists those underneath you.',
    '- If a locked SKU is mentioned, say plainly that it is locked.',
    '- No greeting, no sign-off, no headings, no bullet points, no emoji.',
    '',
    'The figures:',
    factsText(facts),
  ].join('\n');
}

// { text, generated, facts } — `generated` says whether a model wrote `text`,
// which is what the email and the Health screen label it with. A caller never
// has to handle a failure: `text` is always usable.
async function build(ctx, openFindings) {
  const s = await ctx.settings();
  const facts = await runFacts(ctx, openFindings);
  const plain = factsText(facts);
  if (!boolSetting(s, 'llm_enabled') || !boolSetting(s, 'llm_digest_summary')) {
    return { text: plain, generated: false, facts, plain };
  }
  const words = numSetting(s, 'llm_max_words') ?? 90;
  const written = await llm.complete(ctx, prompt(facts, words), { maxWords: words });
  return { text: written || plain, generated: !!written, facts, plain };
}

module.exports = { build, runFacts, factsText, prompt };
