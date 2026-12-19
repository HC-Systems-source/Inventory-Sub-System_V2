/* Findings inboxes (IA / TO / PO / SR), SKU locks and finding detail. */
(function () {
  const { esc, $, $$, pill, dt, nice, shortId, evidence, has, setView, toast, ask, pageHead, act, whName, table } = UI;

  const TITLES = { IA: 'IA Findings Inbox', TO: 'TO Findings Inbox', PO: 'Purchase Order Findings', SR: 'Sales Return Findings', SO: 'Sales Order Findings' };
  const HELP = {
    IA: 'Physical-stock findings from Balance Audit and Inventory Adjustments flagged or blocked for manual verification. Findings marked LOCK block adjustments and transfers for that SKU until resolved.',
    TO: 'Transfer-related findings.',
    PO: 'Incomplete Purchase Orders found by Balance Audit: received with no Bill (create a draft Bill), not received, or pre-order overdue.',
    SR: 'Incomplete Sales Returns found by Balance Audit: no Credit Note (create a draft Credit Note) or Credit Note quantity mismatch.',
    SO: 'Open Sales Orders found by Balance Audit on a warehouse other than Zoho’s Primary Warehouse.',
  };
  const locked = (f) => f.blocks_sku === true || f.blocks_sku === 'true';
  // The draft (Bill or Credit Note) already exists once a finding is
  // DRAFT_CREATED -- "Create Draft Bill"/"Create Draft Credit Note" no longer
  // describes what's left to do, so show the actual next step instead.
  const suggestedActionText = (f) => {
    if (f.status === 'DRAFT_CREATED') return 'Waiting to be approved';
    if (/^investigate$/i.test(f.suggested_action || '')) return 'Open to see what the system recommends';
    return f.suggested_action;
  };
  const goRows = () => $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
  const FACT_COLLAPSE = 6;
  const FACT_NUM_COLS = new Set(['Ordered', 'Received', 'Billed', 'Qty']);
  const factBody = (x) => {
    if (x.table && x.table.columns && x.table.rows) {
      const cols = x.table.columns;
      const headers = cols.map((c) => (FACT_NUM_COLS.has(c) ? [c, 'num'] : c));
      const rows = x.table.rows.map((r) => `<tr>${r.map((c, i) => `<td class="${FACT_NUM_COLS.has(cols[i]) ? 'num' : ''}">${esc(c)}</td>`).join('')}</tr>`);
      const body = table(headers, rows, 'No lines.');
      return x.table.rows.length > FACT_COLLAPSE ? `<details class="fact-more"><summary>${x.table.rows.length} items</summary>${body}</details>` : body;
    }
    if (!Array.isArray(x.list) || !x.list.length) return esc(x.value);
    const ul = `<ul class="fact-list">${x.list.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
    return x.list.length > FACT_COLLAPSE ? `<details class="fact-more"><summary>${x.list.length} items</summary>${ul}</details>` : ul;
  };

  async function inbox(module, status) {
    status = status || 'open';
    const tabs = [['open', 'Open'], ['RESOLVED', 'Resolved'], ['RESOLVED_VERIFIED', 'Verified'], ['all', 'All']]
      .map(([k, l]) => `<a href="#/findings/${module}/${k}" class="${k === status ? 'active' : ''}">${l}</a>`).join('');
    const head = `${pageHead(TITLES[module], { sub: HELP[module], actions: module === 'IA' ? '<a class="btn btn-ghost" href="#/locks">Locked SKUs</a>' : '' })}<div class="tabs">${tabs}</div>`;
    setView(`${head}<p class="muted">Loading…</p>`);
    const showSku = module === 'IA' || module === 'TO';
    const { rows } = await API.get(`/findings?module=${module}&status=${status}`);
    const body = rows.map((f) => `<tr class="clickable" data-go="#/finding/${f.ROWID}">
      <td class="nowrap">${shortId(f.ROWID)}</td><td><b>${esc(nice(f.finding_type))}</b>${locked(f) ? ' <span class="pill LOCK">LOCK</span>' : ''}</td>
      ${showSku ? `<td class="nowrap">${f.sku ? `<b>${esc(f.sku)}</b>` : '<span class="muted">—</span>'}</td>` : ''}
      <td class="nowrap">${f.reference_no ? esc(f.reference_no) : f.reference_id ? `${esc(f.reference_type)} ${esc(f.reference_id)}` : '<span class="muted">—</span>'}</td>
      <td class="nowrap">${esc(whName(f.warehouse_id) || (f.warehouse_id ? '' : 'org-wide'))}</td>
      <td>${pill(f.status)}</td><td>${esc(suggestedActionText(f))}</td><td>${esc(f.assigned_to || '—')}</td><td class="nowrap" title="${dt(f.first_seen)}">${dt(f.first_seen).slice(0, 10)}</td></tr>`);
    setView(`${head}
      ${table(['#', 'Finding', ...(showSku ? ['SKU'] : []), 'Document', 'Warehouse', 'Status', 'Suggested action', 'Assigned', 'First seen'], body, status === 'open' ? 'No open findings — nothing to fix here.' : 'No findings.', showSku ? 'Search by SKU, document, type, warehouse…' : 'Search by document, type, warehouse…')}`);
    goRows();
  }

  async function locks() {
    const head = pageHead('Locked SKUs', { sub: 'No Inventory Adjustment or Transfer Order can be submitted or pushed for these SKUs until the finding is resolved. A correction started from inside the finding is allowed through.' });
    setView(`${head}<p class="muted">Loading…</p>`);
    const { rows } = await API.get('/findings/locks');
    const body = rows.map((f) => `<tr class="clickable" data-go="#/finding/${f.ROWID}"><td><b>${esc(f.sku || f.item_id)}</b></td>
      <td>${esc(whName(f.warehouse_id) || 'All warehouses')}</td><td>${esc(nice(f.finding_type))}</td><td>${pill(f.status)}</td><td class="nowrap">${dt(f.first_seen)}</td></tr>`);
    setView(`${head}
      ${table(['SKU', 'Warehouse', 'Finding', 'Status', 'Since'], body, 'No SKU is locked.', 'Search locked SKUs')}`);
    goRows();
  }

  async function detail(id) {
    setView('<p class="muted">Loading…</p>');
    const d = await API.get(`/findings/${id}`);
    const f = d.finding;
    const open = ['OPEN', 'IN_PROGRESS', 'DRAFT_CREATED', 'REOPENED'].includes(f.status);
    const toApprovalTypes = ['TO_PHOTO_DISPATCH_MISMATCH', 'TO_PHOTO_RECEIVING_MISMATCH', 'TO_GUARDRAIL_REVIEW'];
    const isToApproval = f.reference_type === 'TO_REQUEST' && toApprovalTypes.includes(f.finding_type);
    const isToReq = f.reference_type === 'TO_REQUEST' && [...toApprovalTypes, 'TO_GUARDRAIL_BLOCKED'].includes(f.finding_type);
    const isIaApproval = f.reference_type === 'IA_REQUEST' && f.finding_type === 'IA_GUARDRAIL_REVIEW';
    const isIaReq = f.reference_type === 'IA_REQUEST' && ['IA_GUARDRAIL_REVIEW', 'IA_GUARDRAIL_BLOCKED'].includes(f.finding_type);
    const resolver = has('RESOLVER') || has('ADMIN');
    const canWork = (isToReq || isIaReq) ? (has('APPROVER') || resolver) : resolver;
    const canResolve = (isToApproval || isIaApproval) ? has('APPROVER') : canWork;

    // Least destructive on the left, the main action on the right.
    const btns = [];
    if (f.reference_type === 'TO_REQUEST' && f.reference_id) {
      btns.push(`<a class="btn btn-ghost" href="#/to/${esc(f.reference_id)}">Open Transfer Order</a>`);
    }
    if (f.reference_type === 'IA_REQUEST' && f.reference_id) {
      btns.push(`<a class="btn btn-ghost" href="#/ia/${esc(f.reference_id)}">Open Inventory Adjustment</a>`);
    }
    if (open && canWork) {
      // Only a Resolver can start a corrective request (it still runs every guardrail).
      if (has('RESOLVER') && !isToReq && !isIaReq && f.module !== 'SO' && (['IA', 'TO'].includes(f.module) || f.item_id)) {
        btns.push(`<a class="btn btn-ghost" href="#/ia/new/f/${f.ROWID}">Start corrective IA</a>`, `<a class="btn btn-ghost" href="#/to/new/f/${f.ROWID}">Start corrective TO</a>`);
      }
      if (f.finding_type === 'PO_RECEIVED_NO_BILL' && !f.zoho_draft_id) btns.push('<button class="btn" data-a="draft-bill">Create Draft Bill</button>');
      if (f.finding_type === 'SR_NO_CREDIT_NOTE' && !f.zoho_draft_id) btns.push('<button class="btn" data-a="draft-credit-note">Create Draft Credit Note</button>');
      if (canResolve) {
        const resolveBtnLabel = f.finding_type === 'TO_PHOTO_DISPATCH_MISMATCH' || f.finding_type === 'TO_GUARDRAIL_REVIEW'
          ? 'Resolve & approve TO…'
          : (f.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH'
            ? 'Resolve & mark Transferred…'
            : (isIaApproval ? 'Resolve & approve IA…' : 'Resolve…'));
        btns.push(`<button class="btn btn-ok" data-a="resolve">${resolveBtnLabel}</button>`);
      } else if (isToApproval) {
        btns.push('<span class="muted" style="align-self:center;font-size:12px">Only an Approver can resolve &amp; approve this TO</span>');
      } else if (isIaApproval) {
        btns.push('<span class="muted" style="align-self:center;font-size:12px">Only an Approver can resolve &amp; approve this IA</span>');
      }
    }
    const actions = d.actions.sort((a, b) => String(b.action_at || '').localeCompare(String(a.action_at || ''))) // newest first
      .map((a) => `<tr><td class="top nowrap">${dt(a.action_at)}</td><td class="top">${esc(a.user_name)}</td><td class="top nowrap"><b>${esc(nice(a.action))}</b></td><td>${esc(a.notes)}</td></tr>`);
    const corr = [...d.corrective.ia.map((r) => ['ia', r]), ...d.corrective.to.map((r) => ['to', r])]
      .map(([m, r]) => `<tr class="clickable" data-go="#/${m}/${r.ROWID}"><td><b>${esc(r.request_no)}</b></td><td>${pill(r.status)}</td><td>${esc(r.submitter_name)}</td></tr>`);

    setView(`${pageHead(`Finding ${shortId(f.ROWID)} ${pill(f.status)} ${locked(f) ? '<span class="pill LOCK">SKU LOCKED</span>' : ''}`, { back: [`#/findings/${f.module}/open`, TITLES[f.module] || 'Findings'], actions: btns.join('') })}
      ${open ? '<div class="card inv" id="investigation"><h2>What to do</h2><p class="muted">The system is checking Zoho and the requests for this item…</p></div>' : ''}
      <div class="card"><dl class="kv">
        <dt>Type</dt><dd><b>${esc(nice(f.finding_type))}</b> · ${esc(f.module)} inbox</dd>
        ${f.module === 'PO' ? '' : `<dt>SKU</dt><dd>${esc(f.sku || '—')}</dd>`}
        <dt>Warehouse</dt><dd>${esc(whName(f.warehouse_id) || 'org-wide')}</dd>
        <dt>Document</dt><dd>${f.reference_type === 'TO_REQUEST' && f.reference_id ? `<a href="#/to/${esc(f.reference_id)}"><b>${esc(f.reference_no || `TO #${f.reference_id}`)}</b></a>` : (f.reference_type === 'IA_REQUEST' && f.reference_id ? `<a href="#/ia/${esc(f.reference_id)}"><b>${esc(f.reference_no || `IA #${f.reference_id}`)}</b></a>` : (f.reference_no ? esc(f.reference_no) : f.reference_id ? `${esc(f.reference_type)} ${esc(f.reference_id)}` : '—'))}</dd>
        <dt>Assigned to</dt><dd>${esc(f.assigned_to || '—')}</dd>
        <dt>Zoho draft</dt><dd>${esc(f.zoho_draft_id || '—')}</dd>
        <dt>First seen</dt><dd>${dt(f.first_seen)}</dd>
        <dt>Last seen</dt><dd>${dt(f.last_seen)} <span class="muted">· audit run ${esc(f.run_id)}</span></dd>
      </dl>
      <h2>What was found</h2><div class="ev-box">${evidence(f.evidence, 'No details were recorded.')}</div></div>
      ${open && canWork ? `<div class="card"><label for="noteText">Add a note / follow-up</label><textarea id="noteText" placeholder="What was checked or done"></textarea>
        <div class="actions end"><button class="btn btn-plain" data-a="clear" type="button">Clear</button><button class="btn btn-ghost" data-a="followup">Record follow-up</button><button class="btn" data-a="note">Add note</button></div></div>` : ''}
      <h2>Corrective requests</h2>${table(['Request', 'Status', 'By'], corr, 'None.')}
      <h2>History</h2>${table(['Time', 'Who', 'Action', 'Notes'], actions, 'No actions yet.')}`);

    goRows();
    // The system investigates by itself (reads Zoho and its own requests) and says what to do.
    if (open) {
      API.get(`/findings/${id}/investigation`).then((inv) => {
        const box = $('#investigation');
        if (!box || !location.hash.endsWith(String(id))) return;
        const a = inv.action;
        // Only a Resolver may start a corrective request (the API refuses it for
        // anyone else), so an Admin is not offered a button that would 403 on
        // submit. Resolving, following up and opening a request stay available.
        const corrective = a && ['CORRECTIVE_IA', 'CORRECTIVE_TO'].includes(a.kind);
        const isOpenLink = a && a.link;
        const can = a && !inv.failed && (isOpenLink || (canWork && (!corrective || has('RESOLVER')) && (a.kind !== 'RESOLVE' || canResolve)));
        box.innerHTML = `<div class="inv-head"><h2>What to do</h2><span class="muted">Checked by the system at ${dt(inv.checked_at)}</span></div>
          <p class="inv-say ${inv.failed ? 'bad' : ''}">${esc(inv.conclusion_plain || inv.conclusion)}</p>
          ${can ? `<div class="actions"><button class="btn" id="invDo" type="button">${esc(a.label)}</button></div>` : ''}
          ${inv.facts.length ? `<details open><summary>What the system looked at</summary><dl class="tech inv-facts">${inv.facts.map((x) => `<dt>${esc(x.label)}</dt><dd class="${esc(x.tone || '')}">${factBody(x)}</dd>`).join('')}</dl></details>` : ''}`;
        const go = $('#invDo');
        if (!go) return;
        go.addEventListener('click', () => {
          if (a.kind === 'CORRECTIVE_IA' || a.kind === 'CORRECTIVE_TO') {
            // The corrective form opens with what the system worked out already filled in.
            try { sessionStorage.setItem('is.prefill', JSON.stringify({ finding: String(f.ROWID), ...a.prefill })); } catch (e) { /* storage off: the form opens without the numbers */ }
            location.hash = `#/${a.prefill.mod}/new/f/${f.ROWID}`;
          } else if (a.kind === 'DRAFT_BILL') { $('[data-a="draft-bill"]').click();
          } else if (a.kind === 'DRAFT_CREDIT_NOTE') { $('[data-a="draft-credit-note"]').click();
          } else if (a.link) { location.hash = a.link;
          } else if (a.kind === 'RESOLVE') {
            $('[data-a="resolve"]').click();
            setTimeout(() => { const t = $('.m-input'); if (t && a.note) t.value = a.note; }, 50);
          } else if (a.kind === 'FOLLOW_UP') {
            const t = $('#noteText');
            t.value = a.note || '';
            t.scrollIntoView({ block: 'center' });
            t.focus();
          }
        });
      }).catch((e) => { const box = $('#investigation'); if (box) box.innerHTML = `<h2>What to do</h2><p class="inv-say bad">The system could not investigate this finding: ${esc(e.message)}</p>`; });
    }
    $$('[data-a]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
      const a = b.dataset.a;
      if (a === 'clear') { $('#noteText').value = ''; return; }
      if (a === 'note' || a === 'followup') {
        const notes = $('#noteText').value.trim();
        if (!notes) { toast('Write the note first.', true); $('#noteText').focus(); return; }
        await API.post(`/findings/${id}/${a}`, { notes });
      } else if (a === 'resolve') {
        const resolveText = f.finding_type === 'TO_PHOTO_DISPATCH_MISMATCH'
          ? 'Resolving this finding (Approver only) clears the Jev dispatch mismatch and approves/sends the Transfer Order to Zoho once all guardrails are also cleared.'
          : (f.finding_type === 'TO_GUARDRAIL_REVIEW'
            ? 'Resolving this finding (Approver only) verifies the guardrail flag and approves/sends the Transfer Order to Zoho once the Jev dispatch photo check is also cleared.'
            : (f.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH'
              ? 'Resolving this finding (Approver only) confirms receipt and marks the Transfer Order as Transferred in Zoho.'
              : (isIaApproval
                ? 'Resolving this finding (Approver only) confirms the manual check and immediately approves and writes the Inventory Adjustment to Zoho (after pre-push guardrails).'
                : (locked(f) ? 'Resolving lifts the SKU lock. The next Balance Audit run confirms it.' : 'The next Balance Audit run confirms it.'))));
        const okLabel = (f.finding_type === 'TO_PHOTO_DISPATCH_MISMATCH' || f.finding_type === 'TO_GUARDRAIL_REVIEW')
          ? 'Resolve & approve TO'
          : (f.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH'
            ? 'Resolve & mark Transferred'
            : (isIaApproval ? 'Resolve & approve IA' : 'Resolve'));
        const notes = await ask({ title: `Resolve finding #${String(f.ROWID).slice(-6)}`, text: resolveText, input: 'Resolution notes (what was done)', required: true, okText: okLabel, okClass: 'btn-ok' });
        if (!notes) return;
        const res = await API.post(`/findings/${id}/resolve`, { notes });
        if (res.ia_auto_approved === 'verified' || res.ia_auto_approved === 'pushed') {
          toast('Finding resolved — Inventory Adjustment approved and written to Zoho!');
        } else if (res.ia_auto_approved === 'blocked') {
          toast('Finding resolved — Inventory Adjustment was blocked by a pre-push guardrail.', true);
        } else if (res.ia_auto_approved === 'needs_approval') {
          toast('Finding resolved — another guardrail still requires Approver review on the Inventory Adjustment.', true);
        } else if (res.ia_auto_approved) {
          toast('Finding resolved — Inventory Adjustment approved, check its page for Zoho push/verification status.', true);
        } else if (res.to_auto_approved === 'pushed' || res.to_auto_approved === 'transferred') {
          toast('Finding resolved — Transfer Order approved and sent to Zoho!');
        } else if (res.to_auto_approved === 'waiting_jev') {
          toast('Guardrail verified & resolved — Transfer Order is still waiting for Jev dispatch photo verification.');
        } else if (res.to_auto_approved === 'needs_approval') {
          toast('Finding resolved — TO dispatch cleared, still waiting for guardrail finding / Approver verification.');
        } else if (res.to_auto_approved === 'blocked') {
          toast('Finding resolved — Transfer Order was blocked by a guardrail.', true);
        } else if (res.to_auto_approved) {
          toast('Finding resolved — Transfer Order approved, but Zoho push/verification failed. Check the Transfer Order page.', true);
        } else if (res.to_auto_transferred === 'transferred') {
          toast('Finding resolved — Transfer Order marked as Transferred in Zoho!');
        } else if (res.to_auto_transferred) {
          toast('Finding resolved — could not finish Zoho transfer, check the Transfer Order page.', true);
        } else {
          toast('Done.');
        }
        detail(id);
        return;
      } else if (a === 'draft-bill' || a === 'draft-credit-note') {
        const doc = a === 'draft-bill' ? 'Bill' : 'Credit Note';
        if (!(await ask({ title: `Create draft ${doc} in Zoho?`, text: `This writes a draft ${doc} to Zoho, linked to ${f.reference_type} ${f.reference_no || f.reference_id || ''}. It still has to be finalized there.`, okText: `Create draft ${doc}` }))) return;
        await API.post(`/findings/${id}/${a}`);
      } else {
        await API.post(`/findings/${id}/${a}`);
      }
      toast('Done.');
      detail(id);
    })));
  }

  window.FindingViews = { inbox, locks, detail };
})();
