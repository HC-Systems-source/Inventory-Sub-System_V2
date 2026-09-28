/* Inventory Adjustment (IA) and Transfer Order (TO) screens. */
(function () {
  const { S, esc, $, $$, pill, dt, has, setView, toast, modal, closeModal, act, whName, warehouseOptions, reasonOptions, reason, checkBox, table, attachItemPicker } = UI;

  const NAMES = { ia: 'Inventory Adjustment', to: 'Transfer Order' };

  // ---------- Lists ----------
  async function list(mod, scope) {
    const titles = { mine: `My ${NAMES[mod]}s`, approval: `${NAMES[mod]} — Approval Queue`, all: `All ${NAMES[mod]}s` };
    setView(`<h1>${titles[scope]}</h1><p class="muted">Loading…</p>`);
    const { rows } = await API.get(`/${mod}/requests?scope=${scope}`);
    const body = rows.map((r) => `<tr class="clickable" data-go="#/${mod}/${r.ROWID}">
      <td><b>${esc(r.request_no)}</b></td><td>${pill(r.status)}</td>
      <td>${mod === 'ia' ? esc(whName(r.warehouse_id)) : `${esc(whName(r.source_wh))} → ${esc(whName(r.dest_wh))}`}</td>
      <td>${esc((reason(mod.toUpperCase(), r.reason_code) || {}).label || r.reason_code)}</td>
      <td>${esc(r.submitter_name)}</td><td>${dt(r.submitted_at || r.created_at)}</td></tr>`);
    setView(`<h1>${titles[scope]}</h1>
      ${scope === 'mine' ? `<div class="actions" style="margin:0 0 12px"><a class="btn" href="#/${mod}/new">+ New ${NAMES[mod]}</a></div>` : ''}
      ${scope === 'approval' ? '<p class="muted">Requests waiting for an Approver. Your own submissions never appear here.</p>' : ''}
      ${table(['Request', 'Status', mod === 'ia' ? 'Warehouse' : 'Route', 'Reason', 'Submitted by', 'Submitted'], body, 'No requests.')}`);
    $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
  }

  async function openTransfers() {
    setView('<h1>Open Transfers</h1><p class="muted">Loading…</p>');
    const { all, rows: overdue } = await API.get('/to/open');
    const overdueIds = new Set(overdue.map((r) => String(r.ROWID)));
    const body = all.map((r) => {
      const o = overdue.find((x) => String(x.ROWID) === String(r.ROWID));
      return `<tr class="clickable" data-go="#/to/${r.ROWID}"><td><b>${esc(r.request_no)}</b></td><td>${pill(r.status)}</td>
      <td>${esc(whName(r.source_wh))} → ${esc(whName(r.dest_wh))}</td><td>${esc(r.submitter_name)}</td>
      <td>${dt(r.pushed_at || r.submitted_at)}</td><td>${overdueIds.has(String(r.ROWID)) ? `<span class="pill LOCK">${Math.floor(o.age_days)} days — overdue (TO-6)</span>` : ''}</td></tr>`;
    });
    setView(`<h1>Open Transfers</h1><p class="muted">Transfers still pending or in transit. TO-6 lists anything older than the threshold as an open item.</p>
      ${table(['Transfer', 'Status', 'Route', 'Requester', 'Since', 'Age'], body, 'No open transfers.')}`);
    $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
  }

  // ---------- Form (new / edit / corrective) ----------
  const blankLine = (mod) => (mod === 'ia'
    ? { item_id: '', sku: '', item_name: '', qty: '', bin_id: '', bin_qty: '' }
    : { item_id: '', sku: '', item_name: '', qty: '', source_bin: '', dest_bin: '' });

  async function form(mod, id, findingId) {
    const st = { mod, id: id || null, finding: null, header: {}, lines: [blankLine(mod)], check: null };
    if (id) {
      const d = await API.get(`/${mod}/requests/${id}`);
      if (!['DRAFT', 'BLOCKED'].includes(d.request.status)) { location.hash = `#/${mod}/${id}`; return; }
      st.header = d.request;
      st.lines = d.lines.length ? d.lines : [blankLine(mod)];
      if (d.request.last_check) { try { st.check = JSON.parse(d.request.last_check); } catch (e) { /* ignore */ } }
      if (d.request.finding_id) st.header.finding_id = d.request.finding_id;
    }
    if (findingId) {
      const f = (await API.get(`/findings/${findingId}`)).finding;
      st.finding = f;
      st.header.finding_id = f.ROWID;
      if (mod === 'ia') st.header.warehouse_id = f.warehouse_id;
      else st.header.source_wh = f.warehouse_id;
      if (f.item_id) st.lines = [{ ...blankLine(mod), item_id: f.item_id, sku: f.sku, item_name: f.sku }];
    }
    renderForm(st);
  }

  function pairMode(st) {
    return st.mod === 'ia' && !!(reason('IA', st.header.reason_code) || {}).pair_mode;
  }

  function renderForm(st) {
    const { mod } = st;
    const h = st.header;
    const isPair = pairMode(st);
    if (isPair) {
      while (st.lines.length < 2) st.lines.push(blankLine(mod));
      st.lines = st.lines.slice(0, 2);
    }
    const r = reason(mod.toUpperCase(), h.reason_code) || {};
    const lineHead = mod === 'ia'
      ? `<th>${isPair ? 'Role' : '#'}</th><th style="min-width:260px">Item (search by SKU or name)</th><th>Qty (+ / −)</th><th>Bin</th><th>Bin qty</th><th></th>`
      : '<th>#</th><th style="min-width:260px">Item (search by SKU or name)</th><th>Qty</th><th>Source bin</th><th>Destination bin</th><th></th>';
    const lineRows = st.lines.map((l, i) => `<tr data-i="${i}">
      <td>${isPair ? (i === 0 ? '<b>Source</b> (−)' : '<b>Target</b> (+)') : i + 1}</td>
      <td><div class="item-picker"><input class="f-item" value="${esc(l.item_id ? `${l.sku ? `${l.sku} — ` : ''}${l.item_name || ''}` : '')}" placeholder="Type 2+ letters"></div></td>
      <td><input class="f-qty" type="number" step="any" value="${esc(isPair && l.qty !== '' ? Math.abs(l.qty) : l.qty)}" style="width:90px"></td>
      ${mod === 'ia'
        ? `<td><input class="f-bin" value="${esc(l.bin_id)}" style="width:110px"></td><td><input class="f-binqty" type="number" step="any" value="${esc(l.bin_qty === null ? '' : l.bin_qty)}" style="width:80px"></td>`
        : `<td><input class="f-sbin" value="${esc(l.source_bin)}" style="width:110px"></td><td><input class="f-dbin" value="${esc(l.dest_bin)}" style="width:110px"></td>`}
      <td>${isPair ? '' : '<button class="btn btn-ghost btn-sm f-del" type="button">✕</button>'}</td></tr>`).join('');

    const headerFields = mod === 'ia'
      ? `<div><label>Warehouse *</label><select id="f-wh">${warehouseOptions(h.warehouse_id)}</select></div>`
      : `<div><label>Source warehouse *</label><select id="f-src">${warehouseOptions(h.source_wh)}</select></div>
         <div><label>Destination warehouse *</label><select id="f-dst">${warehouseOptions(h.dest_wh)}</select></div>`;

    setView(`<h1>${st.id ? `Edit ${esc(h.request_no || '')}` : `New ${NAMES[mod]}`}</h1>
      ${st.finding ? `<div class="alert info">Corrective ${mod.toUpperCase()} for finding <a href="#/finding/${st.finding.ROWID}">#${st.finding.ROWID} ${esc(st.finding.finding_type)}</a>. It still goes through every guardrail and approval.</div>` : ''}
      ${h.finding_id && !st.finding ? `<div class="alert info">Corrective request linked to finding <a href="#/finding/${esc(h.finding_id)}">#${esc(h.finding_id)}</a>.</div>` : ''}
      <div id="checkBox">${checkBox(st.check)}</div>
      <div class="card"><div class="form-grid">
        ${headerFields}
        <div><label>Reason *</label><select id="f-reason">${reasonOptions(mod.toUpperCase(), h.reason_code)}</select></div>
        ${mod === 'to' ? `<div id="soWrap" class="${r.requires_so_number ? '' : 'hidden'}"><label>Sales Order number *</label><input id="f-so" value="${esc(h.so_number)}"></div>` : ''}
        <div><label>Reference number${r.requires_reference ? ' *' : ''}</label><input id="f-ref" value="${esc(h.reference_no)}"></div>
      </div>
      <div style="margin-top:12px"><label>Notes</label><textarea id="f-notes">${esc(h.notes)}</textarea></div></div>
      ${isPair ? '<div class="alert info">Repaint / Variant Conversion: exactly two lines — the source SKU going out and the target SKU coming in. Enter both quantities as positive numbers; the source is sent as a minus.</div>' : ''}
      ${mod === 'ia' && !isPair ? '<p class="muted small">Quantity: positive adds stock, negative removes stock (write-down needs approval).</p>' : ''}
      <div class="table-wrap"><table class="lines"><thead><tr>${lineHead}</tr></thead><tbody>${lineRows}</tbody></table></div>
      <div class="actions">
        ${isPair ? '' : '<button class="btn btn-ghost" id="f-add" type="button">+ Add line</button>'}
        <span style="flex:1"></span>
        <button class="btn btn-ghost" id="f-save" type="button">Save draft</button>
        <button class="btn" id="f-submit" type="button">${mod === 'to' ? 'Review &amp; confirm…' : 'Submit'}</button>
      </div>`);

    // Wire inputs back into state.
    const sync = () => collect(st);
    $$('select, input, textarea', $('#view')).forEach((el) => el.addEventListener('change', sync));
    $('#f-reason').addEventListener('change', () => { sync(); renderForm(st); });
    $$('tr[data-i]').forEach((tr) => {
      const i = Number(tr.dataset.i);
      attachItemPicker($('.f-item', tr), (it) => { Object.assign(st.lines[i], { item_id: it.item_id, sku: it.sku, item_name: it.name }); });
      const del = $('.f-del', tr);
      if (del) del.addEventListener('click', () => { sync(); st.lines.splice(i, 1); if (!st.lines.length) st.lines.push(blankLine(mod)); renderForm(st); });
    });
    const add = $('#f-add');
    if (add) add.addEventListener('click', () => { sync(); st.lines.push(blankLine(mod)); renderForm(st); });
    $('#f-save').addEventListener('click', (e) => act(e.target, () => save(st, false)));
    $('#f-submit').addEventListener('click', (e) => act(e.target, () => (mod === 'to' ? confirmTransfer(st) : save(st, true))));
  }

  function collect(st) {
    const h = st.header;
    const v = (sel) => { const el = $(sel); return el ? el.value : undefined; };
    if (st.mod === 'ia') h.warehouse_id = v('#f-wh');
    else { h.source_wh = v('#f-src'); h.dest_wh = v('#f-dst'); h.so_number = v('#f-so'); }
    h.reason_code = v('#f-reason');
    h.reference_no = v('#f-ref');
    h.notes = v('#f-notes');
    const isPair = pairMode(st);
    $$('tr[data-i]').forEach((tr) => {
      const l = st.lines[Number(tr.dataset.i)];
      if (!l) return;
      if (!$('.f-item', tr).value.trim()) Object.assign(l, { item_id: '', sku: '', item_name: '' });
      let qty = $('.f-qty', tr).value;
      if (isPair && qty !== '') qty = Number(tr.dataset.i) === 0 ? -Math.abs(Number(qty)) : Math.abs(Number(qty));
      l.qty = qty === '' ? '' : Number(qty);
      if (st.mod === 'ia') { l.bin_id = $('.f-bin', tr).value; l.bin_qty = $('.f-binqty', tr).value; } else { l.source_bin = $('.f-sbin', tr).value; l.dest_bin = $('.f-dbin', tr).value; }
    });
  }

  function payload(st, submit, extra) {
    return { ...st.header, lines: st.lines, submit, finding_id: st.header.finding_id || undefined, ...(extra || {}) };
  }

  async function save(st, submit, extra) {
    collect(st);
    const body = payload(st, submit, extra);
    const d = st.id ? await API.put(`/${st.mod}/requests/${st.id}`, body) : await API.post(`/${st.mod}/requests`, body);
    st.id = d.request.ROWID;
    st.header = { ...st.header, ...d.request };
    if (!submit) { toast('Draft saved.'); history.replaceState(null, '', `#/${st.mod}/edit/${st.id}`); renderForm(st); return; }
    if (d.request.status === 'BLOCKED') {
      st.check = d.check && d.check.summary;
      history.replaceState(null, '', `#/${st.mod}/edit/${st.id}`);
      renderForm(st);
      if (d.check && d.check.results.some((r) => r.rule_id === 'IA-1' && r.outcome === 'BLOCK')) {
        $('#checkBox').insertAdjacentHTML('beforeend', '<div class="actions"><a class="btn" href="#/to/new">Open the Transfer Order form</a></div>');
      }
      toast('Blocked — see the reasons at the top.', true);
      return;
    }
    const msg = { PENDING_APPROVAL: 'Submitted — waiting for an Approver.', VERIFIED: 'Written to Zoho and verified.', TRANSFERRED: 'Transferred in Zoho and verified.', PUSHED: 'Written to Zoho (in transit).' }[d.request.status];
    toast(msg || `Status: ${d.request.status}`, /FAILED/.test(d.request.status));
    location.hash = `#/${st.mod}/${st.id}`;
  }

  // TO-7: confirmation screen with balances before submit.
  async function confirmTransfer(st) {
    collect(st);
    const p = await API.post('/to/preview', { source_wh: st.header.source_wh, dest_wh: st.header.dest_wh, lines: st.lines });
    const rows = p.balances.map((b) => `<tr><td><b>${esc(b.sku || b.item_id)}</b> ${esc(b.name || '')}</td><td>${b.requested}</td>
      <td>${b.stock_on_hand} → <b>${b.source_after}</b></td><td>${b.dest_stock_on_hand} → <b>${b.dest_after}</b></td>
      <td>${b.enough ? pill('OK') : '<span class="pill BLOCK">NOT ENOUGH</span>'}</td></tr>`).join('');
    const box = modal(`<h2 style="margin-top:0">Confirm transfer (TO-7)</h2>
      <p><b>${esc(whName(st.header.source_wh))}</b> → <b>${esc(whName(st.header.dest_wh))}</b> · Zoho will record it as <b>${p.mode === 'in_transit' ? 'In transit (destination confirms receipt here)' : 'Transferred'}</b></p>
      <div class="table-wrap"><table><thead><tr><th>Item</th><th>Qty</th><th>Source Stock on Hand</th><th>Destination Stock on Hand</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="muted small">Balances read from Zoho at ${esc(p.checked_at)}. These numbers are saved with the request. If approval is needed, stock is re-checked right before the transfer is written.</p>
      <div class="actions"><button class="btn btn-ghost" id="m-cancel">Back</button><span style="flex:1"></span>
      <button class="btn" id="m-ok">I confirm — submit transfer</button></div>`);
    $('#m-cancel', box).addEventListener('click', closeModal);
    $('#m-ok', box).addEventListener('click', (e) => act(e.target, async () => {
      closeModal();
      await save(st, true, { confirmed: true, balances_shown: p.balances });
    }));
  }

  // ---------- Detail ----------
  async function detail(mod, id) {
    setView('<p class="muted">Loading…</p>');
    const d = await API.get(`/${mod}/requests/${id}`);
    const r = d.request;
    const mine = String(r.submitter_id) === String(S.me.id);
    let lastCheck = null;
    try { lastCheck = r.last_check ? JSON.parse(r.last_check) : null; } catch (e) { /* ignore */ }

    const lines = d.lines.map((l, i) => (mod === 'ia'
      ? `<tr><td>${i + 1}</td><td><b>${esc(l.sku)}</b> ${esc(l.item_name)}</td><td>${esc(l.qty)}</td><td>${esc(l.bin_id)}</td><td>${esc(l.bin_qty)}</td></tr>`
      : `<tr><td>${i + 1}</td><td><b>${esc(l.sku)}</b> ${esc(l.item_name)}</td><td>${esc(l.qty)}</td><td>${esc(l.source_bin)}</td><td>${esc(l.dest_bin)}</td></tr>`));
    const audit = d.audit.sort((a, b) => Number(a.ROWID) - Number(b.ROWID)).map((a) => {
      let ev = a.evidence;
      try { const j = JSON.parse(a.evidence); ev = j.message || ''; delete j.message; ev += Object.keys(j).length ? `\n${JSON.stringify(j, null, 1)}` : ''; } catch (e) { /* raw */ }
      return `<tr><td>${dt(a.logged_at)}</td><td>${esc(a.phase)}</td><td><b>${esc(a.rule_id)}</b></td><td>${pill(a.outcome)}</td><td><pre class="evidence">${esc(ev)}</pre></td></tr>`;
    });
    const pushes = d.pushes.sort((a, b) => Number(a.ROWID) - Number(b.ROWID)).map((p) => `<tr><td>${dt(p.logged_at)}</td><td>${esc(p.operation)}</td><td>${pill(p.status)}</td>
      <td><details><summary class="small">payload / response</summary><pre class="evidence">${esc(p.payload)}</pre><pre class="evidence">${esc(p.response)}</pre></details></td></tr>`);

    const btn = [];
    if (mine && ['DRAFT', 'BLOCKED'].includes(r.status)) btn.push(`<a class="btn" href="#/${mod}/edit/${r.ROWID}">Edit &amp; resubmit</a>`);
    if (has('APPROVER') && !mine && r.status === 'PENDING_APPROVAL') btn.push('<button class="btn btn-ok" data-a="approve">Approve</button>', '<button class="btn btn-danger" data-a="reject">Reject…</button>');
    if ((mine || has('ADMIN')) && ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL', 'APPROVED', 'PUSH_FAILED'].includes(r.status)) btn.push('<button class="btn btn-ghost" data-a="cancel">Cancel request</button>');
    if ((mine || has('ADMIN')) && ['PUSH_FAILED', 'VERIFY_FAILED'].includes(r.status)) btn.push(`<button class="btn" data-a="retry">${r.status === 'PUSH_FAILED' ? 'Retry push' : 'Re-verify'}</button>`);
    if (mod === 'to' && r.status === 'PUSHED') btn.push('<button class="btn btn-ok" data-a="receive">Confirm receipt at destination</button>');

    setView(`<h1>${esc(r.request_no)} ${pill(r.status)}</h1>
      ${r.status === 'PENDING_APPROVAL' && mine ? '<div class="alert info">Waiting for an Approver. You cannot approve your own request.</div>' : ''}
      ${r.last_error ? `<div class="alert bad"><b>Last error:</b> ${esc(r.last_error)}</div>` : ''}
      ${r.decision_notes ? `<div class="alert bad"><b>Rejected:</b> ${esc(r.decision_notes)}</div>` : ''}
      ${checkBox(lastCheck)}
      <div class="card"><dl class="kv">
        ${mod === 'ia' ? `<dt>Warehouse</dt><dd>${esc(whName(r.warehouse_id))}</dd>` : `<dt>Route</dt><dd>${esc(whName(r.source_wh))} → ${esc(whName(r.dest_wh))}</dd>`}
        <dt>Reason</dt><dd>${esc((reason(mod.toUpperCase(), r.reason_code) || {}).label || r.reason_code)}</dd>
        ${r.so_number ? `<dt>Sales Order</dt><dd>${esc(r.so_number)}</dd>` : ''}
        <dt>Reference</dt><dd>${esc(r.reference_no)}</dd>
        <dt>Notes</dt><dd>${esc(r.notes)}</dd>
        <dt>Submitted by</dt><dd>${esc(r.submitter_name)} · ${dt(r.submitted_at)}</dd>
        ${r.approver_name ? `<dt>Decided by</dt><dd>${esc(r.approver_name)} · ${dt(r.approved_at)}</dd>` : ''}
        ${r.finding_id ? `<dt>Corrective for</dt><dd><a href="#/finding/${esc(r.finding_id)}">Finding #${esc(r.finding_id)}</a></dd>` : ''}
        <dt>Zoho</dt><dd>${esc(r.zoho_adjustment_id || r.zoho_to_id || '—')} ${r.zoho_status ? `(${esc(r.zoho_status)})` : ''} ${r.verified_at ? `· verified ${dt(r.verified_at)}` : ''}</dd>
        ${r.received_by ? `<dt>Received by</dt><dd>${esc(r.received_by)} · ${dt(r.transferred_at)}</dd>` : ''}
      </dl><div class="actions">${btn.join('')}</div></div>
      <h2>Lines</h2>${table(mod === 'ia' ? ['#', 'Item', 'Qty', 'Bin', 'Bin qty'] : ['#', 'Item', 'Qty', 'Source bin', 'Destination bin'], lines)}
      <h2>Guardrail results (audit log)</h2>${table(['Time', 'Phase', 'Rule', 'Outcome', 'Evidence'], audit, 'Not checked yet.')}
      <h2>Zoho push log</h2>${table(['Time', 'Operation', 'Status', 'Detail'], pushes, 'Nothing written to Zoho yet.')}`);

    $$('[data-a]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
      const a = b.dataset.a;
      if (a === 'reject') {
        const reasonText = prompt('Reason for rejecting:');
        if (!reasonText) return;
        await API.post(`/${mod}/requests/${id}/reject`, { reason: reasonText });
      } else if (a === 'cancel') {
        if (!confirm('Cancel this request? Nothing will be written to Zoho.')) return;
        await API.post(`/${mod}/requests/${id}/cancel`);
      } else {
        await API.post(`/${mod}/requests/${id}/${a}`);
      }
      toast('Done.');
      detail(mod, id);
    })));
  }

  window.RequestViews = { list, form, detail, openTransfers };
})();
