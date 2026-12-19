'use strict';
// Findings from Balance Audit (Section 10) and the PO / SR correction modules
// (Section 9). Lifecycle: OPEN -> IN_PROGRESS -> DRAFT_CREATED (PO/SR) ->
// RESOLVED -> RESOLVED_VERIFIED, plus REOPENED.
const { q, inList, bool, newestFirst } = require('../lib/db');
const time = require('../lib/time');
const { boolSetting } = require('../lib/settings');
// Catalyst ROWIDs are 18-digit integers, past what a JS number holds exactly.
const newerRow = (a, b) => { try { return BigInt(a) > BigInt(b); } catch (e) { return String(a) > String(b); } };

const { OPEN_FINDING } = require('../guardrails/common');
const { notify, ownerEmail } = require('../lib/notify');
const { badRequest, forbidden, notFound, conflict } = require('../lib/errors');

const MODULES = ['IA', 'TO', 'PO', 'SR', 'SO'];
const str = (v, max = 255) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

const TO_APPROVAL_FINDING_TYPES = [
  'TO_PHOTO_DISPATCH_MISMATCH',
  'TO_PHOTO_RECEIVING_MISMATCH',
  'TO_GUARDRAIL_REVIEW',
];
const TO_REQUEST_FINDING_TYPES = [...TO_APPROVAL_FINDING_TYPES, 'TO_GUARDRAIL_BLOCKED'];
const IA_APPROVAL_FINDING_TYPES = ['IA_GUARDRAIL_REVIEW'];
const IA_REQUEST_FINDING_TYPES = [...IA_APPROVAL_FINDING_TYPES, 'IA_GUARDRAIL_BLOCKED'];

function requireResolver(ctx) {
  if (!ctx.has('RESOLVER') && !ctx.has('ADMIN')) throw forbidden('Only Resolvers can work findings.');
}

function requireCanWorkFinding(ctx, f) {
  if (f && f.reference_type === 'TO_REQUEST' && TO_REQUEST_FINDING_TYPES.includes(f.finding_type)) {
    if (!ctx.has('APPROVER') && !ctx.has('RESOLVER') && !ctx.has('ADMIN')) {
      throw forbidden('Only Approvers or Resolvers can work Transfer Order findings.');
    }
    return;
  }
  if (f && f.reference_type === 'IA_REQUEST' && IA_REQUEST_FINDING_TYPES.includes(f.finding_type)) {
    if (!ctx.has('APPROVER') && !ctx.has('RESOLVER') && !ctx.has('ADMIN')) {
      throw forbidden('Only Approvers or Resolvers can work Inventory Adjustment findings.');
    }
    return;
  }
  requireResolver(ctx);
}

async function list(ctx, { module, status }) {
  const conds = [];
  if (module) conds.push(`module = ${q(module)}`);
  if (status === 'open' || !status) conds.push(`status IN ${inList(OPEN_FINDING)}`);
  else if (status !== 'all') conds.push(`status = ${q(status)}`);
  return newestFirst(await ctx.db.queryAll('findings', conds.join(' AND '), 5), 'last_seen', 'first_seen');
}

async function locks(ctx) {
  return ctx.db.queryAll('findings', `blocks_sku = true AND status IN ${inList(OPEN_FINDING)}`);
}

async function detail(ctx, findingId) {
  const finding = await ctx.db.get('findings', findingId);
  if (!finding) throw notFound('Finding not found.');
  const actions = await ctx.db.queryAll('finding_actions', `finding_id = ${q(finding.ROWID)}`);
  const iaCorrective = await ctx.db.query(`SELECT * FROM ia_requests WHERE finding_id = ${q(finding.ROWID)}`);
  const toCorrective = await ctx.db.query(`SELECT * FROM to_requests WHERE finding_id = ${q(finding.ROWID)}`);
  return { finding, actions, corrective: { ia: iaCorrective, to: toCorrective } };
}

async function addAction(ctx, finding, action, notes) {
  await ctx.db.insert('finding_actions', {
    finding_id: String(finding.ROWID), user_id: ctx.user ? ctx.user.id : 'system', user_name: ctx.user ? ctx.user.name : 'Balance Audit',
    action, notes: str(notes, 5000), action_at: time.now(),
  });
}

async function loadOpen(ctx, findingId) {
  const f = await ctx.db.get('findings', findingId);
  if (!f) throw notFound('Finding not found.');
  if (!OPEN_FINDING.includes(f.status)) throw conflict(`This finding is ${f.status}.`);
  return f;
}

async function pickUp(ctx, findingId) {
  const f = await loadOpen(ctx, findingId);
  requireCanWorkFinding(ctx, f);
  await ctx.db.update('findings', f.ROWID, { status: f.status === 'DRAFT_CREATED' ? f.status : 'IN_PROGRESS', assigned_to: ctx.user.name });
  await addAction(ctx, f, 'PICKED_UP', '');
  return detail(ctx, f.ROWID);
}

// Working on an untouched finding (a note, a follow-up, a corrective request)
// picks it up for that person — nobody has to press "Pick up" first.
async function autoPickUp(ctx, f) {
  if (!['OPEN', 'REOPENED'].includes(f.status)) return;
  await ctx.db.update('findings', f.ROWID, { status: 'IN_PROGRESS', assigned_to: f.assigned_to || ctx.user.name });
}

async function note(ctx, findingId, text, action = 'NOTE') {
  if (!str(text)) throw badRequest('Notes are required.');
  const f = await ctx.db.get('findings', findingId);
  if (!f) throw notFound('Finding not found.');
  requireCanWorkFinding(ctx, f);
  await addAction(ctx, f, action, text);
  await autoPickUp(ctx, f);
  return detail(ctx, f.ROWID);
}

// The same person reviews and resolves — no separate approval (Section 3),
// EXCEPT Transfer Order approval findings (Jev photo mismatches & guardrail
// review flags), where ONLY an Approver (and never the TO submitter or receipt
// claimant) may resolve & approve the Transfer Order.
async function resolve(ctx, findingId, notes) {
  if (!str(notes)) throw badRequest('Resolution notes are required.');
  const f = await loadOpen(ctx, findingId);
  const isToApprovalFinding = f.reference_type === 'TO_REQUEST'
    && f.reference_id
    && TO_APPROVAL_FINDING_TYPES.includes(f.finding_type);
  const isIaApprovalFinding = f.reference_type === 'IA_REQUEST'
    && f.reference_id
    && IA_APPROVAL_FINDING_TYPES.includes(f.finding_type);

  if (isToApprovalFinding) {
    if (!ctx.has('APPROVER')) {
      throw forbidden('Only an Approver can resolve and approve a Transfer Order finding.');
    }
    const toReq = await ctx.db.get('to_requests', f.reference_id);
    const allowSelf = boolSetting(await ctx.settings(), 'allow_self_approval');
    if (toReq && !allowSelf) {
      if (['TO_PHOTO_DISPATCH_MISMATCH', 'TO_GUARDRAIL_REVIEW'].includes(f.finding_type)
        && String(toReq.submitter_id) === String(ctx.user.id)) {
        throw forbidden('You cannot approve a Transfer Order you submitted yourself.');
      }
      if (f.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH'
        && toReq.receipt_claimed_by
        && String(toReq.receipt_claimed_by) === String(ctx.user.name)) {
        throw forbidden('You cannot confirm your own receipt claim.');
      }
    }
  } else if (isIaApprovalFinding) {
    if (!ctx.has('APPROVER')) {
      throw forbidden('Only an Approver can resolve and approve an Inventory Adjustment finding.');
    }
    const iaReq = await ctx.db.get('ia_requests', f.reference_id);
    const allowSelf = boolSetting(await ctx.settings(), 'allow_self_approval');
    if (iaReq && !allowSelf && String(iaReq.submitter_id) === String(ctx.user.id)) {
      throw forbidden('You cannot approve an Inventory Adjustment you submitted yourself.');
    }
  } else {
    requireCanWorkFinding(ctx, f);
  }

  await ctx.db.update('findings', f.ROWID, { status: 'RESOLVED', resolved_at: time.now(), assigned_to: f.assigned_to || ctx.user.name });
  await addAction(ctx, f, 'RESOLVED', notes);

  let toAutoApproved = null;
  let toAutoTransferred = null;
  let iaAutoApproved = null;
  if (isIaApprovalFinding) {
    const label = f.reference_no || `IA #${f.reference_id}`;
    try {
      const ia = require('./ia_service');
      iaAutoApproved = await ia.tryAutoApprove(ctx, f.reference_id, {
        findingId: f.ROWID,
        approverId: ctx.user.id,
        approverName: ctx.user.name,
        guardrailResolved: true,
      });
      if (iaAutoApproved === 'verified' || iaAutoApproved === 'pushed') {
        await addAction(ctx, f, 'IA_APPROVED_ON_RESOLVE', `${label} verified — Inventory Adjustment was approved and sent to Zoho (${iaAutoApproved}).`);
      } else if (iaAutoApproved === 'blocked') {
        await addAction(ctx, f, 'IA_BLOCKED_ON_RESOLVE', `${label} was blocked by a guardrail during pre-push re-check.`);
      } else if (iaAutoApproved) {
        await addAction(ctx, f, 'IA_APPROVE_ATTEMPTED', `${label} approval ended with status "${iaAutoApproved}".`);
      }
    } catch (e) {
      await addAction(ctx, f, 'IA_APPROVE_FAILED', `Could not approve ${label}: ${e.message}`);
    }
  }
  if (isToApprovalFinding) {
    const label = f.reference_no || `TO #${f.reference_id}`;
    if (f.finding_type === 'TO_PHOTO_DISPATCH_MISMATCH') {
      try {
        const toPhoto = require('./to_photo_service');
        const to = require('./to_service');
        const photoData = await toPhoto.list(ctx, f.reference_id);
        if (photoData && photoData.dispatch && photoData.dispatch.cleared) {
          toAutoApproved = await to.tryAutoApprove(ctx, f.reference_id, {
            findingId: f.ROWID,
            approverId: ctx.user.id,
            approverName: ctx.user.name,
          });
          if (toAutoApproved === 'pushed' || toAutoApproved === 'transferred') {
            await addAction(ctx, f, 'TO_APPROVED_ON_RESOLVE', `${label} was approved and sent to Zoho (${toAutoApproved}).`);
          } else if (toAutoApproved === 'needs_approval') {
            await addAction(ctx, f, 'TO_UNLOCKED_ON_RESOLVE', `${label} dispatch photo check cleared — still waiting for guardrail finding / Approver verification.`);
          } else if (toAutoApproved === 'blocked') {
            await addAction(ctx, f, 'TO_BLOCKED_ON_RESOLVE', `${label} was blocked by a guardrail during re-check.`);
          } else if (toAutoApproved) {
            await addAction(ctx, f, 'TO_APPROVE_ATTEMPTED', `${label} approval ended with status "${toAutoApproved}".`);
          }
        }
      } catch (e) {
        await addAction(ctx, f, 'TO_APPROVE_FAILED', `Could not approve ${label}: ${e.message}`);
      }
    } else if (f.finding_type === 'TO_GUARDRAIL_REVIEW') {
      try {
        const to = require('./to_service');
        toAutoApproved = await to.tryAutoApprove(ctx, f.reference_id, {
          findingId: f.ROWID,
          approverId: ctx.user.id,
          approverName: ctx.user.name,
          guardrailResolved: true,
        });
        if (toAutoApproved === 'pushed' || toAutoApproved === 'transferred') {
          await addAction(ctx, f, 'TO_APPROVED_ON_RESOLVE', `${label} guardrail verified — Transfer Order was approved and sent to Zoho (${toAutoApproved}).`);
        } else if (toAutoApproved === 'waiting_jev') {
          await addAction(ctx, f, 'TO_GUARDRAIL_VERIFIED_WAITING_JEV', `${label} guardrail verified — still waiting for Jev dispatch photo verification.`);
        } else if (toAutoApproved === 'blocked') {
          await addAction(ctx, f, 'TO_BLOCKED_ON_RESOLVE', `${label} was blocked by a guardrail during re-check.`);
        } else if (toAutoApproved) {
          await addAction(ctx, f, 'TO_APPROVE_ATTEMPTED', `${label} approval ended with status "${toAutoApproved}".`);
        }
      } catch (e) {
        await addAction(ctx, f, 'TO_APPROVE_FAILED', `Could not approve ${label}: ${e.message}`);
      }
    } else if (f.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH') {
      try {
        const toPhoto = require('./to_photo_service');
        const to = require('./to_service');
        const photoData = await toPhoto.list(ctx, f.reference_id);
        if (photoData && photoData.receiving && photoData.receiving.cleared) {
          toAutoTransferred = await to.autoCompleteFromPhoto(ctx, f.reference_id, { viaFindingId: f.ROWID });
          if (toAutoTransferred === 'transferred') {
            await addAction(ctx, f, 'TO_TRANSFERRED_ON_RESOLVE', `${label} was marked Transferred in Zoho.`);
          } else if (toAutoTransferred) {
            await addAction(ctx, f, 'TO_TRANSFER_FAILED', `${label} transfer completion ended with "${toAutoTransferred}".`);
          }
        }
      } catch (e) {
        await addAction(ctx, f, 'TO_TRANSFER_FAILED', `Could not mark ${label} Transferred: ${e.message}`);
      }
    }
  }

  return {
    ...(await detail(ctx, f.ROWID)),
    to_auto_approved: toAutoApproved,
    to_auto_transferred: toAutoTransferred,
    ia_auto_approved: iaAutoApproved,
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "14-Dec-2026", matching the date suffix Zoho itself appends to a Bill made
// from a Purchase Receive.
function billDateLabel(d = new Date()) {
  return `${d.getDate()}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;
}

// Shared by the Resolver-triggered endpoint below and the po_auto_draft_bill
// automation in ingest() -- creates the draft Bill in Zoho and updates the
// finding. Never finalizes/approves it: that stays a separate, human (or
// another system's) step either way.
async function doCreateDraftBill(ctx, f) {
  if (f.zoho_draft_id) throw conflict(`A draft Bill was already created (${f.zoho_draft_id}).`);
  const s = await ctx.settings();
  const po = await ctx.zoho.getPurchaseOrder(f.reference_id);
  const basis = String(s.draft_bill_qty_basis || 'received').toLowerCase();
  // Zoho pre-fills the lines: one per un-billed receive (with its receive IDs)
  // plus one for whatever was ordered but not received yet.
  const unbilled = (po.purchasereceives || []).filter((x) => !(x.bills || []).length).map((x) => x.receive_id);
  const lines = (await ctx.zoho.billLinesFromPurchaseOrder(po.purchaseorder_id, unbilled))
    .filter((li) => basis === 'ordered' || li.receive_id) // "received" bills only what has arrived
    .map((li) => ({
      item_id: li.item_id, purchaseorder_item_id: li.purchaseorder_item_id, quantity: Number(li.quantity || 0), rate: li.rate,
      account_id: li.account_id, description: li.description, location_id: li.location_id || undefined,
      ...(li.receive_id ? { receive_id: li.receive_id, receive_item_id: li.receive_item_id } : {}),
    })).filter((l) => l.quantity > 0);
  if (!lines.length) throw conflict(`Nothing left to bill on ${po.purchaseorder_number} using the "${basis}" quantity.`);
  const auto = !ctx.user;
  // Match Zoho's own naming for a Bill made from a Purchase Receive
  // (confirmed live, e.g. "PR-07162Bill14-Dec-2026") so an auto-created draft
  // looks the same as one made by hand -- PR number(s) + "Bill" + today's date.
  const prNumbers = (po.purchasereceives || []).filter((x) => unbilled.includes(x.receive_id)).map((x) => x.receive_number).filter(Boolean);
  const prLabel = prNumbers.length ? prNumbers.join('+') : po.purchaseorder_number;
  const payload = {
    vendor_id: po.vendor_id,
    purchaseorder_ids: [po.purchaseorder_id],
    bill_number: `${prLabel}Bill${billDateLabel()}`,
    reference_number: prLabel,
    date: time.today(),
    is_draft: true, // verified on the test org: without it Zoho saves the bill as open
    line_items: lines,
    notes: `Draft created by the Inventory Subsystem from finding #${f.ROWID}. Quantity basis: ${basis}.${auto ? ' Auto-created once the purchase order was fully received.' : ''}`,
  };
  const bill = await ctx.zoho.createBill(payload);
  await ctx.db.insert('zoho_push_log', {
    request_type: 'FINDING', request_id: String(f.ROWID), operation: 'CREATE_BILL',
    payload: JSON.stringify(payload).slice(0, 30000), response: JSON.stringify(bill).slice(0, 30000), attempt: 1, status: 'OK', logged_at: time.now(),
  });
  const zStatus = String(bill.status || '').toLowerCase();
  await ctx.db.update('findings', f.ROWID, { status: 'DRAFT_CREATED', zoho_draft_id: String(bill.bill_id), assigned_to: f.assigned_to || (ctx.user ? ctx.user.name : 'Balance Audit') });
  await addAction(ctx, f, auto ? 'AUTO_DRAFT_BILL_CREATED' : 'DRAFT_BILL_CREATED', `Bill ${bill.bill_number || bill.bill_id} created in Zoho with status "${bill.status}".${auto ? ' Created automatically once the purchase order was fully received; another system still needs to review and approve it in Zoho.' : ''}${zStatus && zStatus !== 'draft' ? ' WARNING: not a draft — review it in Zoho.' : ''}`);
  return bill;
}

// ---- PO module: Create Draft Bill (Section 9.1) ----
async function createDraftBill(ctx, findingId) {
  requireResolver(ctx);
  const f = await loadOpen(ctx, findingId);
  if (f.finding_type !== 'PO_RECEIVED_NO_BILL') throw badRequest('Create Draft Bill is only available for "PO received, no Bill" findings.');
  await doCreateDraftBill(ctx, f);
  return detail(ctx, f.ROWID);
}

// A PO is "fully received" when every line has arrived in full -- a partial
// receive still needs a human's judgment call, so automation leaves it alone.
function isFullyReceived(po) {
  const lines = po.line_items || [];
  return lines.length > 0 && lines.every((l) => Number(l.quantity_received || 0) >= Number(l.quantity || 0));
}

// po_auto_draft_bill: automatically create the draft Bill for every open
// PO_RECEIVED_NO_BILL finding touched by this ingest, once the PO is fully
// received. Runs for findings new to this batch and ones already open (a
// finding stays the same row across days until it's resolved, so a PO that
// only finishes receiving after the finding first appeared must still be
// picked up on a later scan, not just at creation time).
async function autoDraftBillPass(ctx, incoming, rowByDedup) {
  const s = await ctx.settings();
  if (!boolSetting(s, 'po_auto_draft_bill')) return;
  for (const f of incoming) {
    if (f.finding_type !== 'PO_RECEIVED_NO_BILL') continue;
    const row = rowByDedup.get(f.dedup_key);
    if (!row) continue;
    const current = await ctx.db.get('findings', row.ROWID);
    if (!current || !OPEN_FINDING.includes(current.status) || current.zoho_draft_id) continue;
    try {
      const po = await ctx.zoho.getPurchaseOrder(current.reference_id);
      if (!isFullyReceived(po)) continue;
      await doCreateDraftBill(ctx, current);
    } catch (e) {
      await addAction(ctx, current, 'AUTO_DRAFT_BILL_FAILED', `Automatic draft bill creation failed: ${e.message}`);
    }
  }
}

// po_auto_issue: once a PO_NOT_ISSUED finding's purchase order is still
// "approved" in Zoho, mark it Issued automatically and resolve the finding.
// Unlike the draft-bill automation, nothing is left for a human to review
// afterward -- "Issued" means it has genuinely been given to the supplier.
async function autoIssuePass(ctx, incoming, rowByDedup) {
  const s = await ctx.settings();
  if (!boolSetting(s, 'po_auto_issue')) return;
  for (const f of incoming) {
    if (f.finding_type !== 'PO_NOT_ISSUED') continue;
    const row = rowByDedup.get(f.dedup_key);
    if (!row) continue;
    const current = await ctx.db.get('findings', row.ROWID);
    if (!current || !OPEN_FINDING.includes(current.status)) continue;
    try {
      const po = await ctx.zoho.getPurchaseOrder(current.reference_id);
      if (String(po.status || '').toLowerCase() !== 'approved') continue; // already moved on in Zoho
      const resp = await ctx.zoho.markPurchaseOrderIssued(po.purchaseorder_id);
      // Zoho can answer 200/code 0 (so the call doesn't throw) while the
      // status change lands a few seconds late -- confirmed live on this org,
      // where a re-read right after the call still said "approved" but the PO
      // was genuinely "issued" within the minute. So re-read with a couple of
      // short retries before concluding anything, and only resolve the
      // finding once the status has genuinely moved; log Zoho's own response
      // either way so a real failure is diagnosable from the Action History.
      let afterStatus = '';
      for (const delayMs of [0, 3000, 6000]) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        const after = await ctx.zoho.getPurchaseOrder(po.purchaseorder_id);
        afterStatus = String(after.status || '').toLowerCase();
        if (afterStatus === 'issued') break;
      }
      if (afterStatus !== 'issued') {
        await addAction(ctx, current, 'AUTO_ISSUE_FAILED', `Zoho accepted the request for ${po.purchaseorder_number} but its status is still "${afterStatus}", not "issued", after a few seconds. Zoho response: ${JSON.stringify(resp).slice(0, 500)}. If this was just a delay on Zoho's side, the next scan will pick it up again and retry.`);
        continue;
      }
      await ctx.db.update('findings', current.ROWID, { status: 'RESOLVED', resolved_at: time.now(), assigned_to: current.assigned_to || 'Balance Audit' });
      await addAction(ctx, current, 'AUTO_ISSUED', `${po.purchaseorder_number} marked Issued in Zoho automatically (given to the supplier).`);
    } catch (e) {
      await addAction(ctx, current, 'AUTO_ISSUE_FAILED', `Automatic issuing failed: ${e.message}`);
    }
  }
}

// ---- SR module: Create Draft Credit Note (Section 9.2) ----
async function createDraftCreditNote(ctx, findingId) {
  requireResolver(ctx);
  const f = await loadOpen(ctx, findingId);
  if (f.finding_type !== 'SR_NO_CREDIT_NOTE') throw badRequest('Create Draft Credit Note is only available for "Sales Return, no Credit Note" findings.');
  if (f.zoho_draft_id) throw conflict(`A draft Credit Note was already created (${f.zoho_draft_id}).`);
  const sr = await ctx.zoho.getSalesReturn(f.reference_id);
  // Zoho pre-fills the credit note from the return and its invoice, with the
  // returned quantities (so SR-1 is satisfied automatically). Without an invoice
  // on the sales order Zoho refuses, and its message is shown as it is.
  const { creditnote: cn, payload } = await ctx.zoho.createDraftCreditNote(sr.salesreturn_id, {
    date: time.today(),
    reference_number: sr.salesreturn_number,
    notes: `Draft created by the Inventory Subsystem from finding #${f.ROWID}.`,
  });
  const status = String(cn.status || '').toLowerCase();
  await ctx.db.insert('zoho_push_log', {
    request_type: 'FINDING', request_id: String(f.ROWID), operation: 'CREATE_CREDIT_NOTE',
    payload: JSON.stringify(payload).slice(0, 30000), response: JSON.stringify(cn).slice(0, 30000), attempt: 1, status: 'OK', logged_at: time.now(),
  });
  await ctx.db.update('findings', f.ROWID, { status: 'DRAFT_CREATED', zoho_draft_id: String(cn.creditnote_id), assigned_to: f.assigned_to || ctx.user.name });
  await addAction(ctx, f, 'DRAFT_CREDIT_NOTE_CREATED', `Credit Note ${cn.creditnote_number || cn.creditnote_id} created with status "${status || cn.status}".${status !== 'draft' ? ' WARNING: not a draft — review it in Zoho.' : ''}`);
  return detail(ctx, f.ROWID);
}

// ---- Ingestion from Balance Audit (Sections 10.4, 10.7) ----
function normalizeIncoming(x, runId) {
  const module = str(x.module).toUpperCase();
  if (!MODULES.includes(module)) throw badRequest(`Finding has invalid module "${x.module}".`);
  if (!str(x.finding_type)) throw badRequest('Finding is missing finding_type.');
  const dedup = str(x.dedup_key) || [x.finding_type, x.reference_type, x.reference_id, x.sku, x.warehouse_id].map((v) => str(v)).join('|');
  const evidence = typeof x.evidence === 'string' ? x.evidence : JSON.stringify(x.evidence || {});
  return {
    dedup_key: dedup,
    finding_type: str(x.finding_type).toUpperCase(),
    module,
    sku: str(x.sku),
    item_id: str(x.item_id),
    warehouse_id: str(x.warehouse_id),
    reference_type: str(x.reference_type),
    reference_id: str(x.reference_id),
    reference_no: str(x.reference_no),
    evidence: evidence.slice(0, 30000),
    suggested_action: str(x.suggested_action),
    blocks_sku: bool(x.blocks_sku),
    run_id: str(runId),
  };
}

async function startRun(ctx, body) {
  const runId = str(body.run_id) || `RUN-${Date.now()}`;
  await ctx.db.insert('balance_audit_runs', {
    run_id: runId, started_at: str(body.started_at) || time.now(), status: 'RUNNING', findings_new: 0, findings_updated: 0, findings_auto_resolved: 0,
  });
  return { run_id: runId };
}

async function ingest(ctx, body) {
  const runId = str(body.run_id);
  if (!runId) throw badRequest('run_id is required.');
  const incoming = (body.findings || []).map((x) => normalizeIncoming(x, runId));
  if (incoming.length > 500) throw badRequest('Send at most 500 findings per call.');
  const existing = incoming.length ? await ctx.db.queryAll('findings', `dedup_key IN ${inList(incoming.map((f) => f.dedup_key))}`) : [];
  const byKey = new Map();
  for (const e of existing) {
    const cur = byKey.get(e.dedup_key);
    // ROWIDs are 18 digits: Number() rounds them and can pick the wrong row.
    if (!cur || newerRow(e.ROWID, cur.ROWID)) byKey.set(e.dedup_key, e);
  }
  const now = time.now();
  const inserts = [];
  const updates = [];
  const reopened = [];
  for (const f of incoming) {
    const e = byKey.get(f.dedup_key);
    // Fields Balance Audit recomputes fresh from Zoho on every scan, so a
    // recheck refreshes them on the existing row (e.g. a warehouse fix in
    // the check logic should correct an already-open finding, not just the
    // next brand-new one). Only overwrite with a non-empty value -- a run
    // that doesn't send one (e.g. an older check script) must not blank out
    // what's already stored.
    const refreshed = {};
    for (const key of ['warehouse_id', 'sku', 'item_id', 'reference_no']) {
      if (f[key]) refreshed[key] = f[key];
    }
    if (!e) {
      inserts.push({ ...f, status: 'OPEN', first_seen: now, last_seen: now });
    } else if (OPEN_FINDING.includes(e.status)) {
      updates.push({ ROWID: e.ROWID, last_seen: now, run_id: runId, evidence: f.evidence, ...refreshed });
    } else {
      // A finding marked resolved that shows up again is reopened and flagged (Section 10.7).
      updates.push({ ROWID: e.ROWID, last_seen: now, run_id: runId, evidence: f.evidence, ...refreshed, status: 'REOPENED', resolved_at: null });
      reopened.push(e);
    }
  }
  const created = await ctx.db.insertMany('findings', inserts);
  await ctx.db.updateMany('findings', updates);
  for (const e of reopened) {
    await ctx.db.insert('finding_actions', { finding_id: String(e.ROWID), user_id: 'system', user_name: 'Balance Audit', action: 'REOPENED', notes: `Detected again by run ${runId}`, action_at: now });
  }

  // New finding that locks a SKU: email + in-app, immediately. Others: in-app + daily digest.
  for (const f of [...created, ...reopened]) {
    const owner = await ownerEmail(ctx, f.module);
    const locksSku = bool(f.blocks_sku);
    await notify(ctx, {
      emails: [owner].filter(Boolean),
      // A lock stops everyone's work, and no module owner is set yet (OPEN-16),
      // so Resolvers and Admins are told as well. With an owner set, ordinary
      // findings go to that person alone.
      roles: locksSku || !owner ? ['RESOLVER', 'ADMIN'] : [],
      type: locksSku ? 'FINDING_LOCKS_SKU' : 'FINDING_NEW', reference: `Finding #${f.ROWID}`, email: locksSku,
      subject: locksSku ? `[SKU locked] ${f.finding_type} — ${f.sku || f.reference_no || f.reference_id}` : undefined,
      message: `${f.status === 'OPEN' || !f.status ? 'New' : 'Reopened'} ${f.module} finding: ${f.finding_type} ${f.sku || ''} ${f.reference_no || f.reference_id || ''}. Suggested action: ${f.suggested_action || '—'}.${locksSku ? ' This SKU is now locked for adjustments and transfers.' : ''}`,
    });
  }

  const rowByDedup = new Map();
  for (const c of created) rowByDedup.set(c.dedup_key, c);
  for (const [k, v] of byKey) if (!rowByDedup.has(k)) rowByDedup.set(k, v);
  await autoDraftBillPass(ctx, incoming, rowByDedup);
  await autoIssuePass(ctx, incoming, rowByDedup);

  return { received: incoming.length, created: inserts.length, updated: updates.length - reopened.length, reopened: reopened.length };
}

// Called at the end of a run. `covered_types` = finding types this run checked,
// so a type that was not scanned never auto-resolves by accident.
async function finishRun(ctx, body) {
  const runId = str(body.run_id);
  const covered = (body.covered_types || []).map((t) => str(t).toUpperCase()).filter(Boolean);
  const run = (await ctx.db.query(`SELECT * FROM balance_audit_runs WHERE run_id = ${q(runId)}`))[0];
  if (!run) throw notFound('Run not found.');
  const s = await ctx.settings();
  let autoResolved = 0;
  if (covered.length && ['SUCCESS', 'PARTIAL'].includes(str(body.status || 'SUCCESS').toUpperCase())) {
    const candidates = await ctx.db.queryAll('findings', `finding_type IN ${inList(covered)} AND status IN ${inList([...OPEN_FINDING, 'RESOLVED'])}`);
    const stale = candidates.filter((f) => f.run_id !== runId && (f.status === 'RESOLVED' || boolSetting(s, 'auto_resolve_on_recheck')));
    await ctx.db.updateMany('findings', stale.map((f) => ({ ROWID: f.ROWID, status: 'RESOLVED_VERIFIED', resolved_at: f.resolved_at || time.now() })));
    for (const f of stale) {
      await ctx.db.insert('finding_actions', { finding_id: String(f.ROWID), user_id: 'system', user_name: 'Balance Audit', action: 'RESOLVED_VERIFIED', notes: `Not detected by run ${runId}`, action_at: time.now() });
    }
    autoResolved = stale.length;
  }
  const counts = await ctx.db.query(`SELECT * FROM findings WHERE run_id = ${q(runId)}`);
  const newCount = counts.filter((f) => String(f.first_seen || '') >= String(run.started_at || '')).length;
  await ctx.db.update('balance_audit_runs', run.ROWID, {
    finished_at: time.now(), status: str(body.status || 'SUCCESS').toUpperCase(),
    findings_new: newCount, findings_updated: counts.length - newCount, findings_auto_resolved: autoResolved, notes: str(body.notes, 5000),
  });
  return { run_id: runId, auto_resolved: autoResolved };
}

module.exports = { list, locks, detail, pickUp, note, resolve, createDraftBill, createDraftCreditNote, startRun, ingest, finishRun, MODULES, addAction };
