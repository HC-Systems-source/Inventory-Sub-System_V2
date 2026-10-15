'use strict';
// Puts a guardrail refusal, or a finding's recommended action, into the words a
// person would use. The model NEVER decides anything here: the rules have
// already run, the outcome is already fixed, and what is handed over is the
// text the screen would have shown anyway. If the model is off, slow or
// refuses, the caller gets that same deterministic text back unchanged.
//
// Nothing from here is stored. It is not written to guardrail_audit_log, to
// zoho_push_log or to a finding's evidence - those are the audit record and
// have to stay replayable (architecture Section 10, and the rules at the top
// of lib/llm.js). It is composed per request and thrown away.
const llm = require('../lib/llm');
const { boolSetting } = require('../lib/settings');

const RULES = [
  'Rules you must follow:',
  '- Use ONLY what is given below. Do not add, estimate, infer or round any number.',
  '- Do not invent a cause and do not blame anyone.',
  '- Do not invent a next step. Only repeat one that is given.',
  '- Plain British English. No greeting, no sign-off, no headings, no bullet points, no emoji.',
];

async function phrase(ctx, { opening, deterministic, lines = [], words = 70, setting }) {
  const text = String(deterministic || '').trim();
  if (!text) return text;
  try {
    const s = await ctx.settings();
    // Each use has its own switch, under the master llm_enabled that
    // llm.complete() checks for itself.
    if (setting && !boolSetting(s, setting)) return text;
    const prompt = [
      opening,
      `Write at most ${words} words as one short paragraph.`,
      '',
      ...RULES,
      '',
      'What the system worked out:',
      text,
      ...(lines.length ? ['', 'The details it used:', ...lines.map((l) => `- ${l}`)] : []),
    ].join('\n');
    const written = await llm.complete(ctx, prompt, { maxWords: words });
    return written || text;
  } catch (e) {
    // Phrasing must never break a page that would otherwise have rendered.
    console.error(`explain.phrase failed: ${e.message}`);
    return text;
  }
}

// Why a request was refused, from the BLOCK rows the guardrails already wrote.
// The rule ids stay on screen beside this: an Approver still needs to see that
// it was TO-1 that stopped it, not just a friendly sentence.
async function blocked(ctx, request, audit) {
  const blocks = (audit || []).filter((a) => String(a.outcome).toUpperCase() === 'BLOCK');
  if (!blocks.length) return '';
  const say = (a) => {
    let ev = {};
    try { ev = JSON.parse(a.evidence || '{}'); } catch (e) { ev = {}; }
    const msg = String(ev.message || '').trim();
    return `${a.rule_id}: ${msg || 'blocked'}`;
  };
  const lines = blocks.map(say);
  const deterministic = blocks.length === 1
    ? lines[0].replace(/^[^:]+:\s*/, '')
    : `This was stopped by ${blocks.length} checks. ${lines.map((l) => l.replace(/^[^:]+:\s*/, '')).join(' ')}`;
  return phrase(ctx, {
    opening: 'You are telling a warehouse person why the system would not accept their request, and what to do about it.',
    deterministic,
    lines,
    words: 70,
    setting: 'llm_explain_blocks',
  });
}

// The "What to do" card's conclusion, in plainer words. The pre-filled
// corrective form is built from the deterministic result, not from this.
async function finding(ctx, investigation) {
  if (!investigation || !investigation.conclusion || investigation.failed) return '';
  const lines = (investigation.facts || [])
    .filter((f) => f && f.label)
    .map((f) => `${f.label}: ${f.value}`);
  const action = investigation.action && investigation.action.label ? [`Recommended next step: ${investigation.action.label}`] : [];
  return phrase(ctx, {
    opening: 'You are telling a warehouse person what the system found about this item and what it recommends doing.',
    deterministic: investigation.conclusion,
    lines: lines.concat(action),
    words: 80,
    setting: 'llm_explain_findings',
  });
}

module.exports = { phrase, blocked, finding };
