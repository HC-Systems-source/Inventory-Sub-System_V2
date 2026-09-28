/* Findings inboxes (IA / TO / PO / SR), SKU locks and finding detail. */
(function () {
  const { esc, $, $$, pill, dt, has, setView, toast, act, whName, table } = UI;

  const TITLES = { IA: 'IA Findings Inbox', TO: 'TO Findings Inbox', PO: 'Purchase Order Findings', SR: 'Sales Return Findings' };
  const HELP = {
    IA: 'Physical-stock findings from Balance Audit. Findings marked LOCK block adjustments and transfers for that SKU until resolved.',
    TO: 'Transfer-related findings.',
    PO: 'Incomplete Purchase Orders found by Balance Audit: received with no Bill (create a draft Bill), not received, or pre-order overdue.',
    SR: 'Incomplete Sales Returns found by Balance Audit: no Credit Note (create a draft Credit Note) or Credit Note quantity mismatch.',
  };

  async function inbox(module, status) {
    status = status || 'open';
    setView(`<h1>${TITLES[module]}</h1><p class="muted">Loading…</p>`);
    const { rows } = await API.get(`/findings?module=${module}&status=${status}`);
    const tabs = [['open', 'Open'], ['RESOLVED', 'Resolved'], ['RESOLVED_VERIFIED', 'Verified'], ['all', 'All']]
      .map(([k, l]) => `<a href="#/findings/${module}/${k}" class="${k === status ? 'active' : ''}">${l}</a>`).join('');
    const body = rows.map((f) => `<tr class="clickable" data-go="#/finding/${f.ROWID}">
      <td>#${f.ROWID}</td><td><b>${esc(f.finding_type.replace(/_/g, ' '))}</b>${f.blocks_sku === true || f.blocks_sku === 'true' ? ' <span class="pill LOCK">LOCK</span>' : ''}</td>
      <td>${esc(f.sku || '')}${f.reference_no || f.reference_id ? `<div class="small muted">${esc(f.reference_type)} ${esc(f.reference_no || f.reference_id)}</div>` : ''}</td>
      <td>${esc(whName(f.warehouse_id) || (f.warehouse_id ? '' : 'org-wide'))}</td>
      <td>${pill(f.status)}</td><td>${esc(f.suggested_action)}</td><td>${esc(f.assigned_to || '')}</td><td>${dt(f.first_seen)}</td></tr>`);
    setView(`<h1>${TITLES[module]}</h1><p class="muted">${HELP[module]}</p><div class="tabs">${tabs}</div>
      ${table(['#', 'Finding', 'SKU / document', 'Warehouse', 'Status', 'Suggested action', 'Assigned', 'First seen'], body, 'No findings.')}`);
    $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
  }

  async function locks() {
    setView('<h1>Locked SKUs</h1><p class="muted">Loading…</p>');
    const { rows } = await API.get('/findings/locks');
    const body = rows.map((f) => `<tr class="clickable" data-go="#/finding/${f.ROWID}"><td><b>${esc(f.sku || f.item_id)}</b></td>
      <td>${esc(whName(f.warehouse_id) || 'All warehouses')}</td><td>${esc(f.finding_type.replace(/_/g, ' '))}</td><td>${pill(f.status)}</td><td>${dt(f.first_seen)}</td></tr>`);
    setView(`<h1>Locked SKUs</h1><p class="muted">No Inventory Adjustment or Transfer Order can be submitted or pushed for these SKUs until the finding is resolved. A correction started from inside the finding is allowed through.</p>
      ${table(['SKU', 'Warehouse', 'Finding', 'Status', 'Since'], body, 'No SKU is locked.')}`);
    $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
  }

  async function detail(id) {
    setView('<p class="muted">Loading…</p>');
    const d = await API.get(`/findings/${id}`);
    const f = d.finding;
    const open = ['OPEN', 'IN_PROGRESS', 'DRAFT_CREATED', 'REOPENED'].includes(f.status);
    const resolver = has('RESOLVER') || has('ADMIN');
    let evidence = f.evidence;
    try { evidence = JSON.stringify(JSON.parse(f.evidence), null, 2); } catch (e) { /* plain text */ }

    const btns = [];
    if (open && resolver) {
      if (f.status !== 'IN_PROGRESS') btns.push('<button class="btn btn-ghost" data-a="pickup">Pick up</button>');
      if (f.finding_type === 'PO_RECEIVED_NO_BILL' && !f.zoho_draft_id) btns.push('<button class="btn" data-a="draft-bill">Create Draft Bill in Zoho</button>');
      if (f.finding_type === 'SR_NO_CREDIT_NOTE' && !f.zoho_draft_id) btns.push('<button class="btn" data-a="draft-credit-note">Create Draft Credit Note in Zoho</button>');
      if (['IA', 'TO'].includes(f.module) || f.item_id) {
        btns.push(`<a class="btn btn-ghost" href="#/ia/new/f/${f.ROWID}">Start corrective IA</a>`, `<a class="btn btn-ghost" href="#/to/new/f/${f.ROWID}">Start corrective TO</a>`);
      }
      btns.push('<button class="btn btn-ok" data-a="resolve">Resolve…</button>');
    }
    const actions = d.actions.sort((a, b) => Number(a.ROWID) - Number(b.ROWID))
      .map((a) => `<tr><td>${dt(a.action_at)}</td><td>${esc(a.user_name)}</td><td><b>${esc(a.action.replace(/_/g, ' '))}</b></td><td>${esc(a.notes)}</td></tr>`);
    const corr = [...d.corrective.ia.map((r) => ['ia', r]), ...d.corrective.to.map((r) => ['to', r])]
      .map(([m, r]) => `<tr class="clickable" data-go="#/${m}/${r.ROWID}"><td>${esc(r.request_no)}</td><td>${pill(r.status)}</td><td>${esc(r.submitter_name)}</td></tr>`);

    setView(`<h1>Finding #${f.ROWID} ${pill(f.status)} ${f.blocks_sku === true || f.blocks_sku === 'true' ? '<span class="pill LOCK">SKU LOCKED</span>' : ''}</h1>
      <div class="card"><dl class="kv">
        <dt>Type</dt><dd><b>${esc(f.finding_type.replace(/_/g, ' '))}</b> · ${esc(f.module)} inbox</dd>
        <dt>SKU</dt><dd>${esc(f.sku || '—')}</dd>
        <dt>Warehouse</dt><dd>${esc(whName(f.warehouse_id) || 'org-wide')}</dd>
        <dt>Document</dt><dd>${esc(f.reference_type)} ${esc(f.reference_no || f.reference_id || '—')}</dd>
        <dt>Suggested action</dt><dd>${esc(f.suggested_action)}</dd>
        <dt>Assigned to</dt><dd>${esc(f.assigned_to || '—')}</dd>
        <dt>Zoho draft</dt><dd>${esc(f.zoho_draft_id || '—')}</dd>
        <dt>First / last seen</dt><dd>${dt(f.first_seen)} / ${dt(f.last_seen)} (run ${esc(f.run_id)})</dd>
      </dl>
      <h2>Evidence</h2><pre class="evidence">${esc(evidence)}</pre>
      <div class="actions">${btns.join('')}</div></div>
      ${open && resolver ? `<div class="card"><label>Add a note / follow-up</label><textarea id="noteText"></textarea>
        <div class="actions"><button class="btn btn-ghost" data-a="note">Add note</button><button class="btn btn-ghost" data-a="followup">Record follow-up</button></div></div>` : ''}
      <h2>Corrective requests</h2>${table(['Request', 'Status', 'By'], corr, 'None.')}
      <h2>History</h2>${table(['Time', 'Who', 'Action', 'Notes'], actions, 'No actions yet.')}`);

    $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
    $$('[data-a]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
      const a = b.dataset.a;
      if (a === 'note' || a === 'followup') {
        const notes = $('#noteText').value.trim();
        if (!notes) { toast('Write the note first.', true); return; }
        await API.post(`/findings/${id}/${a}`, { notes });
      } else if (a === 'resolve') {
        const notes = prompt('Resolution notes (what was done):');
        if (!notes) return;
        await API.post(`/findings/${id}/resolve`, { notes });
      } else if (a === 'draft-bill' || a === 'draft-credit-note') {
        if (!confirm('This writes a document to Zoho. Continue?')) return;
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
