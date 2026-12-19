'use strict';
// Shared request lifecycle for Inventory Adjustments and Transfer Orders:
// save -> submit (guardrails) -> approve/reject -> pre-push re-check -> push -> verify.
// Module-specific parts (fields, rules, Zoho push/verify) come from `def`.
const { q, id, inList, newestFirst } = require('../lib/db');
const time = require('../lib/time');
const { numSetting, boolSetting } = require('../lib/settings');
const { runGuardrails } = require('../guardrails/engine');
const { OPEN_FINDING } = require('../guardrails/common');
const { notify } = require('../lib/notify');
const { isBinId } = require('../lib/zoho');
const { badRequest, forbidden, notFound, conflict } = require('../lib/errors');

// Editing a PENDING_APPROVAL request pulls it out of the approval queue (back
// to DRAFT, same as any other edit) until the submitter resubmits it.
const EDITABLE = ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL'];
const CANCELLABLE = ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL', 'APPROVED', 'PUSH_FAILED'];
// A claim left behind by a crashed function stops counting after this long.
const CLAIM_STALE_MS = 2 * 60 * 1000;

// Internal bookkeeping fields re-set on every save, not something a person
// chose to change -- left out of the Timeline's "what changed" diff.
const HEADER_DIFF_SKIP = new Set(['confirmed_at', 'balances_shown']);

function headerDiff(before, after) {
  const changes = {};
  for (const [k, v] of Object.entries(after)) {
    if (HEADER_DIFF_SKIP.has(k)) continue;
    const was = before[k];
    if (String(was ?? '') !== String(v ?? '')) {
      changes[k] = `${was === undefined || was === null || was === '' ? '(blank)' : was} → ${v === undefined || v === null || v === '' ? '(blank)' : v}`;
    }
  }
  return changes;
}

// Lines have no stable id across an edit (the old rows are deleted and new
// ones inserted), so lines are compared position by position -- good enough
// to show what moved, not a perfect match for a reordered list.
function lineDiff(before, after) {
  const out = [];
  const max = Math.max(before.length, after.length);
  for (let i = 0; i < max; i++) {
    const o = before[i];
    const n = after[i];
    if (o && !n) { out.push(`Line ${i + 1} removed: ${o.sku || o.item_id} qty ${o.qty}`); continue; }
    if (!o && n) { out.push(`Line ${i + 1} added: ${n.sku || n.item_id} qty ${n.qty}`); continue; }
    if (!o || !n) continue;
    const bits = [];
    if (String(o.item_id) !== String(n.item_id)) bits.push(`item ${o.sku || o.item_id} → ${n.sku || n.item_id}`);
    if (Number(o.qty) !== Number(n.qty)) bits.push(`qty ${o.qty} → ${n.qty}`);
    for (const bf of ['bin_id', 'bin_qty', 'source_bin', 'dest_bin']) {
      if ((bf in o || bf in n) && String(o[bf] ?? '') !== String(n[bf] ?? '')) bits.push(`${bf} ${o[bf] || '—'} → ${n[bf] || '—'}`);
    }
    if (bits.length) out.push(`Line ${i + 1}: ${bits.join(', ')}`);
  }
  return out;
}

function makeService(def) {
  const T = def.table;
  const L = def.linesTable;
  // Requests created by the automated Inventory Count bridge carry submitter_id = 'SYSTEM_INV_COUNT'
  // (no human logs in with that ID), so any Requester or Resolver may pick them up to submit a
  // >25-line DRAFT, fix a BLOCKED batch, or cancel/retry them. Two-person approval stays intact:
  // if a human edits the lines, save() transfers submitter_id to that editor so they cannot self-approve.
  const isSystemOwnedFor = (reqRow, ctx) => String(reqRow.submitter_id) === 'SYSTEM_INV_COUNT'
    && (ctx.has('REQUESTER') || ctx.has('RESOLVER'));

  async function load(ctx, requestId) {
    const request = await ctx.db.get(T, requestId);
    if (!request) throw notFound(`${def.type} request not found.`);
    const lines = await ctx.db.queryAll(L, `request_id = ${q(request.ROWID)}`);
    return { request, lines };
  }

  async function detail(ctx, requestId) {
    const { request, lines } = await load(ctx, requestId);
    const rid = q(request.ROWID);
    const audit = await ctx.db.queryAll('guardrail_audit_log', `request_type = ${q(def.type)} AND request_id = ${rid}`);
    const pushes = (await ctx.db.queryAll('zoho_push_log', `request_type = ${q(def.type)} AND request_id = ${rid}`)).filter((p) => p.operation !== 'CLAIM');
    // Lines store a bin as its Zoho ID; send the names along so the page can show them.
    const bins = {};
    if (lines.some((l) => [l.bin_id, l.source_bin, l.dest_bin].some(isBinId))) {
      for (const wh of new Set([request.warehouse_id, request.source_wh, request.dest_wh].filter(Boolean))) {
        try { for (const b of await ctx.zoho.listBins(wh)) bins[b.id] = b.name; } catch (e) { /* names are a nicety */ }
      }
    }
    const extra = def.extraDetail ? await def.extraDetail(ctx, request) : {};
    return { request, lines, audit, pushes, bins, ...extra };
  }

  async function list(ctx, scope) {
    const me = q(ctx.user.id);
    let where;
    if (scope === 'approval') {
      if (!ctx.has('APPROVER')) throw forbidden('Only Approvers can see the approval queue.');
      const allowSelf = boolSetting(await ctx.settings(), 'allow_self_approval');
      where = `status = 'PENDING_APPROVAL'${allowSelf ? '' : ` AND submitter_id != ${me}`}`;
      // A Transfer Order with a receipt claim waiting on an Approver belongs
      // here too — just excluded for whoever made the claim (unless allow_self_approval is on).
      if (def.type === 'TO') where += ` OR (status = 'RECEIPT_REVIEW'${allowSelf ? '' : ` AND receipt_claimed_by != ${q(ctx.user.name)}`})`;
    } else if (scope === 'open' && def.openStatuses) {
      where = `status IN ${inList(def.openStatuses)}`;
    } else if (scope === 'all') {
      if (!ctx.has('APPROVER') && !ctx.has('RESOLVER') && !ctx.has('ADMIN')) throw forbidden();
      where = '';
    } else {
      where = def.type === 'IA' && ctx.has('REQUESTER')
        ? `(submitter_id = ${me} OR submitter_id = 'SYSTEM_INV_COUNT')`
        : `submitter_id = ${me}`;
    }
    // A single ZCQL query stops at 300 rows, so page through and show newest first.
    return newestFirst(await ctx.db.queryAll(T, where, 10), 'submitted_at', 'created_at');
  }

  // Creates or updates a DRAFT/BLOCKED/PENDING_APPROVAL request. Creating a new
  // one needs the Requester (or Resolver) role; editing an existing one is
  // gated further down instead, by submitter/Admin/can_edit_requests, since an
  // Admin with no Requester role of their own may still need to fix someone
  // else's request.
  async function save(ctx, requestId, body) {
    if (!requestId && !ctx.has('REQUESTER') && !ctx.has('RESOLVER')) throw forbidden('You need the Requester role to create requests.');
    const header = def.normalizeHeader(body);
    const lines = (Array.isArray(body.lines) ? body.lines : []).map(def.normalizeLine).filter((l) => l.item_id || l.qty);
    if (lines.length > 100) throw badRequest('A request can have at most 100 lines.');

    if (body.finding_id) {
      if (!ctx.has('RESOLVER')) throw forbidden('Only Resolvers can start a corrective request from a finding.');
      const f = await ctx.db.get('findings', body.finding_id);
      if (!f || !OPEN_FINDING.includes(f.status)) throw badRequest('The linked finding is not open.');
      header.finding_id = String(f.ROWID);
      // Starting a correction picks the finding up for this person.
      if (!requestId && ['OPEN', 'REOPENED'].includes(f.status)) {
        await ctx.db.update('findings', f.ROWID, { status: 'IN_PROGRESS', assigned_to: f.assigned_to || ctx.user.name });
      }
    }

    let row;
    if (requestId) {
      const cur = await load(ctx, requestId);
      const mine = String(cur.request.submitter_id) === String(ctx.user.id);
      const sysOwned = isSystemOwnedFor(cur.request, ctx);
      if (!mine && !sysOwned && !ctx.has('ADMIN') && !ctx.user.can_edit_requests) throw forbidden('Only the submitter can edit this request.');
      if (!EDITABLE.includes(cur.request.status)) throw conflict(`A ${cur.request.status} request cannot be edited.`);
      // DataStore has no transactions: write the new lines first and remove the
      // old ones last, so a failure half-way never leaves the request without lines.
      const added = await ctx.db.insertMany(L, lines.map((l) => ({ ...l, request_id: String(cur.request.ROWID) })));
      // If a human modifies an automated SYSTEM_INV_COUNT request, stamp them as submitter so
      // two-person approval prevents them from approving their own manual edits.
      const ownershipPatch = String(cur.request.submitter_id) === 'SYSTEM_INV_COUNT' && String(ctx.user.id) !== 'SYSTEM_INV_COUNT'
        ? { submitter_id: ctx.user.id, submitter_name: ctx.user.name }
        : {};
      try {
        row = await ctx.db.update(T, cur.request.ROWID, { ...header, ...ownershipPatch, status: 'DRAFT' });
      } catch (e) {
        await ctx.db.deleteMany(L, added.map((l) => l.ROWID)).catch(() => {});
        throw e;
      }
      await ctx.db.deleteMany(L, cur.lines.map((l) => l.ROWID));
      // Who touched it, when, and what actually changed -- for the Timeline,
      // shown to every role, not just Admin.
      const fieldChanges = headerDiff(cur.request, header);
      const lineChanges = lineDiff(cur.lines, lines);
      await ctx.db.insert('guardrail_audit_log', {
        request_type: def.type, request_id: String(cur.request.ROWID), rule_id: 'EDIT', outcome: 'OK', phase: 'EDIT',
        evidence: JSON.stringify({
          editor: ctx.user.name, editor_id: ctx.user.id, was: cur.request.status,
          ...(Object.keys(fieldChanges).length ? { changed: fieldChanges } : {}),
          ...(lineChanges.length ? { lines: lineChanges } : {}),
        }),
        user_id: ctx.user.id, logged_at: time.now(),
      });
      if (body.submit) return submit(ctx, row.ROWID);
      return detail(ctx, row.ROWID);
    } else {
      row = await ctx.db.insert(T, {
        ...header, status: 'DRAFT', submitter_id: ctx.user.id, submitter_name: ctx.user.name, created_at: time.now(),
      });
      const requestNo = `${def.prefix}-${time.today().replace(/-/g, '')}-${String(row.ROWID).slice(-6)}`;
      row = await ctx.db.update(T, row.ROWID, { request_no: requestNo });
      if (header.finding_id) {
        await ctx.db.insert('finding_actions', {
          finding_id: header.finding_id, user_id: ctx.user.id, user_name: ctx.user.name,
          action: `CORRECTIVE_${def.type}_STARTED`, notes: requestNo, action_at: time.now(),
        });
      }
    }
    await ctx.db.insertMany(L, lines.map((l) => ({ ...l, request_id: String(row.ROWID) })));
    if (body.submit) return submit(ctx, row.ROWID);
    return detail(ctx, row.ROWID);
  }

  async function submit(ctx, requestId) {
    let { request, lines } = await load(ctx, requestId);
    // Same people who may edit it may also (re)submit it -- otherwise an
    // Admin's edit would strand the request in DRAFT until the original
    // submitter logs back in just to press Submit.
    if (String(request.submitter_id) !== String(ctx.user.id) && !isSystemOwnedFor(request, ctx) && !ctx.has('ADMIN') && !ctx.user.can_edit_requests) throw forbidden('Only the submitter can submit this request.');
    if (!EDITABLE.includes(request.status)) throw conflict(`A ${request.status} request cannot be submitted.`);
    request = await ctx.db.update(T, request.ROWID, { submitted_at: time.now() });

    const check = await runGuardrails(ctx, { requestType: def.type, request, lines, rules: def.rules, phase: 'SUBMIT', extra: { table: T, linesTable: L } });
    const lastCheck = JSON.stringify(check.summary).slice(0, 30000);
    if (def.onGuardrailsEvaluated) {
      await def.onGuardrailsEvaluated(ctx, request, lines, check, { isResubmit: true });
    }

    if (check.blocked) {
      await ctx.db.update(T, request.ROWID, { status: 'BLOCKED', last_check: lastCheck });
    } else {
      // Every unblocked request still waits for an Approver, flagged by a
      // guardrail or not -- the subsystem is the only path into Zoho, so
      // nothing reaches Zoho without a second person signing off on it --
      // UNLESS to_auto_approve is on and this one passed completely clean
      // (nothing even flagged for approval), in which case Balance Audit
      // stands in for that second person itself.
      await ctx.db.update(T, request.ROWID, { status: 'PENDING_APPROVAL', last_check: lastCheck });
      const s = await ctx.settings();
      const canAutoApproveTo = def.type === 'TO' && boolSetting(s, 'to_auto_approve');
      const canAutoApproveIa = def.type === 'IA'
        && boolSetting(s, 'ia_auto_approve')
        && (!boolSetting(s, 'ia_auto_approve_cycle_only') || String(request.submitter_id) === 'SYSTEM_INV_COUNT');
      const autoApproved = (canAutoApproveTo || canAutoApproveIa)
        && !check.needsApproval
        && !check.summary.flags.length
        && (await autoApprove(ctx, request.ROWID)) === true;
      if (!autoApproved) {
        const reasons = check.summary.approvals.length
          ? check.summary.approvals.join(' | ')
          : (check.summary.flags.length ? check.summary.flags.join(' | ') : 'routine approval before writing to Zoho.');
        await notify(ctx, {
          roles: ['APPROVER'], exclude: [String(request.submitter_id)], type: `${def.type}_NEEDS_APPROVAL`,
          reference: request.request_no, email: true, subject: `[Approval needed] ${request.request_no}`,
          message: `${request.submitter_name} submitted ${request.request_no}, which needs approval: ${reasons}`,
        });
      }
    }
    return { ...(await detail(ctx, request.ROWID)), check };
  }

  // Stands in for a human Approver (to_auto_approve or resolved TO finding):
  // same effect as approve() -- APPROVED, logged, notified, pushed to Zoho.
  async function autoApprove(ctx, requestId, opts = {}) {
    const { request, lines } = await load(ctx, requestId);
    if (request.status !== 'PENDING_APPROVAL') return false;
    const viaFinding = !!opts.findingId;
    const shortFid = viaFinding ? String(opts.findingId).slice(-6) : '';
    const approverId = viaFinding ? String(opts.approverId || (ctx.user && ctx.user.id) || '') : '';
    // Two-person rule: an Approver can never approve their own request via a finding either (unless allow_self_approval is enabled for testing).
    if (viaFinding && approverId && String(approverId) === String(request.submitter_id)) {
      const allowSelf = boolSetting(await ctx.settings(), 'allow_self_approval');
      if (!allowSelf) return false;
    }
    // Never bypass a module's pre-approval verification gate (e.g. TO dispatch
    // Jev photo check): when called via a resolved Finding, cleared overrides
    // are accepted; pure system auto-approve requires a clean Jev MATCH.
    if (def.beforeApprove) {
      try { await def.beforeApprove(ctx, request, lines, { isAuto: !viaFinding, viaFinding }); } catch (e) { return 'waiting_jev'; }
    }
    const approverName = viaFinding
      ? `${opts.approverName || (ctx.user && ctx.user.name) || 'Approver'} (via Finding #${shortFid})`
      : 'Balance Audit';
    await ctx.db.insert('guardrail_audit_log', {
      request_type: def.type, request_id: String(request.ROWID), rule_id: 'APPROVAL',
      outcome: viaFinding ? 'PASS' : 'AUTO_APPROVED', phase: 'APPROVAL',
      evidence: JSON.stringify(viaFinding
        ? { reason: `Approved automatically upon resolving Finding #${shortFid}`, finding_id: String(opts.findingId), approver_id: approverId, approver: approverName }
        : { reason: `${def.type.toLowerCase()}_auto_approve: every guardrail and risk check passed clean` }),
      user_id: viaFinding ? (approverId || 'system') : 'system', logged_at: time.now(),
    });
    await ctx.db.update(T, request.ROWID, { status: 'APPROVED', approver_id: approverId, approver_name: approverName, approved_at: time.now() });
    if (def.onApproved) await def.onApproved(ctx, request, approverName);
    await notify(ctx, {
      userIds: [request.submitter_id], type: `${def.type}_APPROVED`, reference: request.request_no, email: true,
      message: viaFinding
        ? `${request.request_no} was approved by ${approverName}. It is now being written to Zoho.`
        : `${request.request_no} passed every guardrail check and was approved automatically. It is now being written to Zoho.`,
    });
    await push(ctx, request.ROWID);
    return true;
  }

  // Re-evaluates all SUBMIT guardrails for a PENDING_APPROVAL Transfer Order or
  // Inventory Adjustment once its Findings are resolved by an Approver (or once
  // TO dispatch Jev photo check matches), approving and pushing to Zoho cleanly.
  async function tryAutoApprove(ctx, requestId, opts = {}) {
    if (def.type !== 'TO' && def.type !== 'IA') return null;
    const { request, lines } = await load(ctx, requestId);
    if (request.status !== 'PENDING_APPROVAL') return null;

    const check = await runGuardrails(ctx, { requestType: def.type, request, lines, rules: def.rules, phase: 'SUBMIT', extra: { table: T, linesTable: L } });
    const lastCheck = JSON.stringify(check.summary).slice(0, 30000);
    if (def.onGuardrailsEvaluated) {
      await def.onGuardrailsEvaluated(ctx, request, lines, check, { isResubmit: false });
    }
    if (check.blocked) {
      await ctx.db.update(T, request.ROWID, { status: 'BLOCKED', last_check: lastCheck });
      return 'blocked';
    }
    await ctx.db.update(T, request.ROWID, { last_check: lastCheck });

    let approveOpts = opts;
    if (check.needsApproval || check.summary.flags.length) {
      if (!opts.guardrailResolved) {
        const clearedGuardrail = def.getClearedGuardrailFinding
          ? await def.getClearedGuardrailFinding(ctx, request)
          : null;
        if (!clearedGuardrail) return 'needs_approval';
        if (!approveOpts.findingId) approveOpts = clearedGuardrail;
      }
    } else if (!approveOpts.findingId) {
      const s = await ctx.settings();
      const autoFlag = def.type === 'IA'
        ? (boolSetting(s, 'ia_auto_approve') && (!boolSetting(s, 'ia_auto_approve_cycle_only') || String(request.submitter_id) === 'SYSTEM_INV_COUNT'))
        : boolSetting(s, 'to_auto_approve');
      if (!autoFlag) return null;
    }

    const ok = await autoApprove(ctx, request.ROWID, approveOpts);
    if (ok === 'waiting_jev') return 'waiting_jev';
    if (!ok) return null;
    const after = (await load(ctx, request.ROWID)).request;
    return String(after.status || '').toLowerCase();
  }

  async function approve(ctx, requestId) {
    if (!ctx.has('APPROVER')) throw forbidden('Only Approvers can approve.');
    const { request, lines } = await load(ctx, requestId);
    if (request.status !== 'PENDING_APPROVAL') throw conflict(`Only PENDING_APPROVAL requests can be approved (this one is ${request.status}).`);
    // Approver must not be the submitter — checked by user ID on every request (IA-3), unless allow_self_approval is enabled for testing.
    if (String(request.submitter_id) === String(ctx.user.id) && !boolSetting(await ctx.settings(), 'allow_self_approval')) {
      throw forbidden('You cannot approve a request you submitted yourself.');
    }
    if (def.beforeApprove) await def.beforeApprove(ctx, request, lines);
    await ctx.db.insert('guardrail_audit_log', {
      request_type: def.type, request_id: String(request.ROWID), rule_id: 'APPROVAL', outcome: 'PASS', phase: 'APPROVAL',
      evidence: JSON.stringify({ approver_id: ctx.user.id, approver: ctx.user.name, submitter_id: request.submitter_id }),
      user_id: ctx.user.id, logged_at: time.now(),
    });
    await ctx.db.update(T, request.ROWID, { status: 'APPROVED', approver_id: ctx.user.id, approver_name: ctx.user.name, approved_at: time.now() });
    if (def.onApproved) await def.onApproved(ctx, request, ctx.user.name);
    await notify(ctx, {
      userIds: [request.submitter_id], type: `${def.type}_APPROVED`, reference: request.request_no, email: true,
      message: `${request.request_no} was approved by ${ctx.user.name}. It is now being written to Zoho.`,
    });
    await push(ctx, request.ROWID);
    return detail(ctx, request.ROWID);
  }

  async function reject(ctx, requestId, reason) {
    if (!ctx.has('APPROVER')) throw forbidden('Only Approvers can reject.');
    if (!String(reason || '').trim()) throw badRequest('A rejection reason is required.');
    const { request } = await load(ctx, requestId);
    if (request.status !== 'PENDING_APPROVAL') throw conflict(`Only PENDING_APPROVAL requests can be rejected (this one is ${request.status}).`);
    if (String(request.submitter_id) === String(ctx.user.id) && !boolSetting(await ctx.settings(), 'allow_self_approval')) {
      throw forbidden('You cannot decide on your own request.');
    }
    await ctx.db.update(T, request.ROWID, {
      status: 'REJECTED', approver_id: ctx.user.id, approver_name: ctx.user.name, approved_at: time.now(), decision_notes: String(reason).slice(0, 5000),
    });
    if (def.onClosed) await def.onClosed(ctx, request, `${request.request_no} was rejected by ${ctx.user.name}.`);
    await ctx.db.insert('guardrail_audit_log', {
      request_type: def.type, request_id: String(request.ROWID), rule_id: 'APPROVAL', outcome: 'REJECTED', phase: 'APPROVAL',
      evidence: JSON.stringify({ approver_id: ctx.user.id, reason }), user_id: ctx.user.id, logged_at: time.now(),
    });
    await notify(ctx, {
      userIds: [request.submitter_id], type: `${def.type}_REJECTED`, reference: request.request_no, email: true,
      message: `${request.request_no} was rejected by ${ctx.user.name}: ${reason}`,
    });
    return detail(ctx, request.ROWID);
  }

  async function cancel(ctx, requestId) {
    const { request } = await load(ctx, requestId);
    if (String(request.submitter_id) !== String(ctx.user.id) && !isSystemOwnedFor(request, ctx) && !ctx.has('ADMIN')) throw forbidden('Only the submitter can cancel.');
    if (!CANCELLABLE.includes(request.status)) throw conflict(`A ${request.status} request cannot be cancelled.`);
    await ctx.db.update(T, request.ROWID, { status: 'CANCELLED' });
    if (def.onClosed) await def.onClosed(ctx, request, `${request.request_no} was cancelled.`);
    return detail(ctx, request.ROWID);
  }

  // Hard delete: removes the row entirely, not a status change. Only while
  // PENDING_APPROVAL -- once an Approver has decided, or a guardrail has
  // blocked it, or it has gone any further, the row stays as the record of
  // that (Cancel is the right action from there on).
  async function remove(ctx, requestId) {
    if (!ctx.has('ADMIN') && !ctx.user.can_delete_requests) throw forbidden('You do not have permission to delete requests.');
    const { request, lines } = await load(ctx, requestId);
    if (request.status !== 'PENDING_APPROVAL') throw conflict(`A ${request.status} request cannot be deleted — only a request still PENDING_APPROVAL can be.`);
    await ctx.db.deleteMany(L, lines.map((l) => l.ROWID));
    await ctx.db.deleteMany(T, [request.ROWID]);
    if (def.onClosed) await def.onClosed(ctx, request, `${request.request_no} was deleted.`);
    return { ok: true, deleted: request.request_no };
  }

  async function logPush(ctx, request, operation, payload, response, attempt, status) {
    await ctx.db.insert('zoho_push_log', {
      request_type: def.type, request_id: String(request.ROWID), operation,
      payload: JSON.stringify(payload || {}).slice(0, 30000), response: JSON.stringify(response || {}).slice(0, 30000),
      attempt, status, logged_at: time.now(),
    });
  }

  // Only one caller at a time may write a request to Zoho. DataStore has no
  // locks, so every caller logs a CLAIM row and the lowest live ROWID wins; the
  // others step back. Returns false when someone else holds the claim.
  async function withClaim(ctx, request, fn) {
    const mine = await ctx.db.insert('zoho_push_log', {
      request_type: def.type, request_id: String(request.ROWID), operation: 'CLAIM', payload: String(Date.now()), attempt: 0, status: 'ACTIVE', logged_at: time.now(),
    });
    try {
      const claims = await ctx.db.queryAll('zoho_push_log', `request_type = ${q(def.type)} AND request_id = ${q(request.ROWID)} AND operation = 'CLAIM' AND status = 'ACTIVE'`);
      const ahead = claims.some((c) => BigInt(c.ROWID) < BigInt(mine.ROWID) && Date.now() - Number(c.payload) < CLAIM_STALE_MS);
      if (ahead) return false;
      await fn(String(mine.ROWID));
      return true;
    } finally {
      await ctx.db.update('zoho_push_log', mine.ROWID, { status: 'RELEASED' }).catch(() => {});
    }
  }

  async function push(ctx, requestId) {
    const { request } = await load(ctx, requestId);
    if (request.status !== 'APPROVED' && request.status !== 'PUSH_FAILED') return;
    await withClaim(ctx, request, (claimId) => pushClaimed(ctx, requestId, claimId));
  }

  // Pre-push re-check, then write to Zoho (with retries), then verify.
  async function pushClaimed(ctx, requestId, claimId) {
    // Re-read after winning the claim: another caller may have finished already.
    const { request, lines } = await load(ctx, requestId);
    if (request.status !== 'APPROVED' && request.status !== 'PUSH_FAILED') return;

    const pre = await runGuardrails(ctx, { requestType: def.type, request, lines, rules: def.rules, phase: 'PRE_PUSH', extra: { table: T, linesTable: L } });
    if (pre.blocked) {
      await ctx.db.update(T, request.ROWID, { status: 'BLOCKED', last_check: JSON.stringify(pre.summary).slice(0, 30000) });
      await notify(ctx, {
        userIds: [request.submitter_id], type: `${def.type}_BLOCKED_BEFORE_PUSH`, reference: request.request_no, email: true,
        message: `${request.request_no} was blocked by the re-check just before writing to Zoho (data changed while it waited): ${pre.summary.blocks.join(' | ')}`,
      });
      return;
    }

    const s = await ctx.settings();
    const tries = 1 + Math.max(0, Math.min(5, numSetting(s, 'push_auto_retries') || 0));
    // Any earlier row (even a claim from a run that crashed) means Zoho may
    // already hold this request, so the duplicate guard must look first.
    const log = (await ctx.db.queryAll('zoho_push_log', `request_type = ${q(def.type)} AND request_id = ${q(request.ROWID)}`)).filter((p) => String(p.ROWID) !== claimId);
    const prior = log.filter((p) => p.operation !== 'CLAIM');
    let lastError = null;
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        const res = await def.pushToZoho(ctx, request, lines, {
          isRetry: log.length > 0 || attempt > 1,
          log: (op, payload, response, status) => logPush(ctx, request, op, payload, response, prior.length + attempt, status),
        });
        await ctx.db.update(T, request.ROWID, { ...res.fields, status: 'PUSHED', pushed_at: time.now(), last_error: '' });
        await verify(ctx, request.ROWID);
        return;
      } catch (e) {
        lastError = e;
        await logPush(ctx, request, 'ERROR', {}, { message: e.message, body: e.body }, prior.length + attempt, 'FAILED');
      }
    }
    await ctx.db.update(T, request.ROWID, { status: 'PUSH_FAILED', last_error: String(lastError && lastError.message).slice(0, 5000) });
    await notify(ctx, {
      userIds: [request.submitter_id], roles: ['ADMIN'], type: `${def.type}_PUSH_FAILED`, reference: request.request_no, email: true,
      message: `Writing ${request.request_no} to Zoho failed: ${lastError && lastError.message}`,
    });
  }

  async function verify(ctx, requestId) {
    const { request, lines } = await load(ctx, requestId);
    try {
      const v = await def.verifyInZoho(ctx, request, lines);
      await logPush(ctx, request, 'VERIFY', {}, v.evidence, 0, v.ok ? 'OK' : 'MISMATCH');
      if (v.ok) {
        await ctx.db.update(T, request.ROWID, { ...v.fields, status: v.status || 'VERIFIED', verified_at: time.now(), last_error: '' });
        if (request.finding_id) {
          await ctx.db.insert('finding_actions', {
            finding_id: request.finding_id, user_id: 'system', user_name: 'Inventory Subsystem',
            action: `CORRECTIVE_${def.type}_${v.status || 'VERIFIED'}`, notes: request.request_no, action_at: time.now(),
          });
        }
        return;
      }
      await ctx.db.update(T, request.ROWID, { status: 'VERIFY_FAILED', last_error: JSON.stringify(v.evidence).slice(0, 5000) });
    } catch (e) {
      await logPush(ctx, request, 'VERIFY', {}, { message: e.message }, 0, 'FAILED');
      await ctx.db.update(T, request.ROWID, { status: 'VERIFY_FAILED', last_error: String(e.message).slice(0, 5000) });
    }
    await notify(ctx, {
      userIds: [request.submitter_id], roles: ['ADMIN'], type: `${def.type}_VERIFY_FAILED`, reference: request.request_no, email: true,
      message: `${request.request_no} was written to Zoho but the read-back did not match. Check it in Zoho before retrying.`,
    });
  }

  // PUSH_FAILED, or APPROVED left behind by an interrupted push -> push again
  // (duplicate guard applies). VERIFY_FAILED -> re-verify only.
  async function retry(ctx, requestId) {
    const { request } = await load(ctx, requestId);
    if (String(request.submitter_id) !== String(ctx.user.id) && !isSystemOwnedFor(request, ctx) && !ctx.has('ADMIN')) throw forbidden();
    if (request.status === 'PUSH_FAILED' || request.status === 'APPROVED') await push(ctx, request.ROWID);
    else if (request.status === 'VERIFY_FAILED') await verify(ctx, request.ROWID);
    else throw conflict(`Nothing to retry for a ${request.status} request.`);
    return detail(ctx, request.ROWID);
  }

  return { load, detail, list, save, submit, approve, reject, cancel, remove, push, verify, retry, logPush, withClaim, tryAutoApprove };
}

module.exports = { makeService, EDITABLE, id };
