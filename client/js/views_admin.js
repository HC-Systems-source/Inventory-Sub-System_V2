/* Admin screens: users & roles, warehouses, reason codes, settings, health. */
(function () {
  const { esc, $, $$, pill, dt, setView, toast, act, table } = UI;
  const ROLES = ['REQUESTER', 'APPROVER', 'RESOLVER', 'ADMIN'];
  const yes = (v) => v === true || v === 'true';

  async function users() {
    setView('<h1>Users &amp; Roles</h1><p class="muted">Loading…</p>');
    const d = await API.get('/admin/users');
    const roleBoxes = (prefix, current) => ROLES.map((r) => `<label style="display:inline-flex;gap:4px;margin-right:10px;font-weight:400;color:inherit">
      <input type="checkbox" style="width:auto" class="${prefix}" value="${r}" ${current.includes(r) ? 'checked' : ''}>${r}</label>`).join('');
    const rows = d.rows.map((u) => `<tr data-email="${esc(u.email)}"><td>${esc(u.name)}<div class="small muted">${esc(u.email)}</div></td>
      <td>${roleBoxes('r', String(u.roles || '').split(','))}</td>
      <td><label style="display:inline-flex;gap:4px;font-weight:400;color:inherit"><input type="checkbox" style="width:auto" class="act" ${yes(u.active) ? 'checked' : ''}>Active</label></td>
      <td><button class="btn btn-sm save">Save</button></td></tr>`);
    const pending = d.catalyst_users_without_roles.map((u) => `<li>${esc(u.name)} — ${esc(u.email)}</li>`).join('');
    setView(`<h1>Users &amp; Roles</h1>
      <div class="alert info">A person needs two things: (1) be added as a user in the Catalyst console (Authentication → Users) so they can log in, and (2) have at least one role here. One person can hold several roles; an Approver still can never approve their own request.</div>
      ${table(['User', 'Roles', 'Status', ''], rows, 'No users yet.')}
      ${pending ? `<h2>Catalyst users without a role yet</h2><ul>${pending}</ul>` : ''}
      <h2>Add a user</h2><div class="card"><div class="form-grid">
        <div><label>Email *</label><input id="nu-email"></div><div><label>Name</label><input id="nu-name"></div></div>
        <div style="margin-top:10px">${roleBoxes('nr', ['REQUESTER'])}</div>
        <div class="actions"><button class="btn" id="nu-save">Add user</button></div></div>`);
    $$('tr[data-email]').forEach((tr) => $('.save', tr).addEventListener('click', (e) => act(e.target, async () => {
      await API.post('/admin/users', { email: tr.dataset.email, roles: $$('.r:checked', tr).map((c) => c.value), active: $('.act', tr).checked, name: undefined });
      toast('Saved.');
    })));
    $('#nu-save').addEventListener('click', (e) => act(e.target, async () => {
      await API.post('/admin/users', { email: $('#nu-email').value, name: $('#nu-name').value, roles: $$('.nr:checked').map((c) => c.value), active: true });
      toast('User added.');
      users();
    }));
  }

  async function warehouses() {
    setView('<h1>Warehouses</h1><p class="muted">Loading…</p>');
    const { rows } = await API.get('/admin/warehouses');
    const body = rows.map((w) => `<tr data-id="${w.ROWID}"><td>${esc(w.name)}<div class="small muted mono">${esc(w.zoho_warehouse_id)}</div></td>
      <td>${yes(w.active) ? pill('OK') : '<span class="pill">INACTIVE</span>'}</td>
      <td><label style="display:inline-flex;gap:4px;font-weight:400;color:inherit"><input type="checkbox" style="width:auto" class="bin" ${yes(w.bin_tracked) ? 'checked' : ''}>Bin-tracked</label></td></tr>`);
    setView(`<h1>Warehouses</h1>
      <p class="muted">Pulled from Zoho. Tick <b>Bin-tracked</b> for every warehouse where bins must be entered (IA-6, TO-8). Bin locations must be populated in Zoho before launch.</p>
      <div class="actions" style="margin:0 0 12px"><button class="btn" id="sync">Sync from Zoho</button></div>
      ${table(['Warehouse', 'Zoho status', 'Bins'], body, 'No warehouses yet — press Sync from Zoho.')}`);
    $('#sync').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.post('/admin/warehouses/sync');
      toast(`Synced: ${r.created} new, ${r.updated} updated, ${r.deactivated} deactivated.`);
      await window.App.reloadMeta();
      warehouses();
    }));
    $$('tr[data-id] .bin').forEach((c) => c.addEventListener('change', () => act(null, async () => {
      await API.put(`/admin/warehouses/${c.closest('tr').dataset.id}`, { bin_tracked: c.checked });
      await window.App.reloadMeta();
      toast('Saved.');
    })));
  }

  async function reasons() {
    setView('<h1>Reason Codes</h1><p class="muted">Loading…</p>');
    const { rows } = await API.get('/admin/reasons');
    const chk = (cls, v) => `<input type="checkbox" style="width:auto" class="${cls}" ${yes(v) ? 'checked' : ''}>`;
    const body = rows.sort((a, b) => (a.module + a.code).localeCompare(b.module + b.code)).map((r) => `<tr data-m="${esc(r.module)}" data-c="${esc(r.code)}">
      <td>${esc(r.module)}</td><td class="mono">${esc(r.code)}</td><td><input class="lbl" value="${esc(r.label)}"></td>
      <td>${chk('ref', r.requires_reference)}</td><td>${chk('so', r.requires_so_number)}</td><td>${chk('pair', r.pair_mode)}</td><td>${chk('act', r.active)}</td>
      <td><button class="btn btn-sm save">Save</button></td></tr>`);
    setView(`<h1>Reason Codes</h1>
      <p class="muted">The reason dropdowns for IA-2 and TO-3. The list must match "Guardrails &amp; Audit Rules V3". <b>Pair</b> = Repaint/Variant Conversion (exactly two lines, IA-5). <b>SO</b> = Sales Order number required (TO-3, SO Fulfillment).</p>
      ${table(['Module', 'Code', 'Label', 'Ref req.', 'SO req.', 'Pair', 'Active', ''], body, 'No reason codes yet.')}
      <h2>Add a reason</h2><div class="card"><div class="form-grid">
        <div><label>Module</label><select id="nr-m"><option>IA</option><option>TO</option></select></div>
        <div><label>Code</label><input id="nr-c" placeholder="DAMAGED"></div><div><label>Label</label><input id="nr-l" placeholder="Damaged / write-off"></div></div>
        <div class="actions"><button class="btn" id="nr-save">Add</button></div></div>`);
    $$('tr[data-m]').forEach((tr) => $('.save', tr).addEventListener('click', (e) => act(e.target, async () => {
      await API.post('/admin/reasons', {
        module: tr.dataset.m, code: tr.dataset.c, label: $('.lbl', tr).value,
        requires_reference: $('.ref', tr).checked, requires_so_number: $('.so', tr).checked, pair_mode: $('.pair', tr).checked, active: $('.act', tr).checked,
      });
      await window.App.reloadMeta();
      toast('Saved.');
    })));
    $('#nr-save').addEventListener('click', (e) => act(e.target, async () => {
      await API.post('/admin/reasons', { module: $('#nr-m').value, code: $('#nr-c').value, label: $('#nr-l').value });
      await window.App.reloadMeta();
      reasons();
    }));
  }

  async function settings() {
    setView('<h1>Settings</h1><p class="muted">Loading…</p>');
    const d = await API.get('/admin/settings');
    const rows = Object.keys(d.help).map((k) => `<tr><td class="mono">${esc(k)}</td>
      <td><input data-k="${esc(k)}" value="${esc(d.values[k])}" placeholder="${esc(d.defaults[k])}"></td>
      <td class="small">${esc(d.help[k])}${/OPEN-/.test(d.help[k]) ? ' <span class="pill FLAG">OPEN ITEM</span>' : ''}</td></tr>`);
    setView(`<h1>Settings</h1>
      <p class="muted">Thresholds and module owners. Items marked OPEN ITEM are still undecided in the architecture document (Section 17) — the value shown is the proposed default or a safe fallback.</p>
      ${table(['Key', 'Value', 'What it does'], rows)}
      <div class="actions"><button class="btn" id="save">Save settings</button></div>`);
    $('#save').addEventListener('click', (e) => act(e.target, async () => {
      const values = {};
      $$('[data-k]').forEach((i) => { values[i.dataset.k] = i.value; });
      const r = await API.put('/admin/settings', { values });
      toast(`Saved ${r.saved} settings.`);
    }));
  }

  async function health() {
    setView(`<h1>System Health</h1>
      <div class="card"><h2 style="margin-top:0">1. DataStore tables</h2><p class="muted">Checks that every table and column from the setup guide exists.</p>
        <button class="btn" id="schema">Run schema check</button><div id="schemaOut"></div></div>
      <div class="card"><h2 style="margin-top:0">2. Zoho connection</h2><p class="muted">Reads warehouses, searches items and reads Stock on Hand (read-only).</p>
        <button class="btn" id="zoho">Test Zoho connection</button><div id="zohoOut"></div></div>
      <div class="card"><h2 style="margin-top:0">3. Balance Audit runs</h2><div id="runsOut" class="muted">Loading…</div></div>
      <div class="card"><h2 style="margin-top:0">4. Recent Zoho writes</h2><div id="pushOut" class="muted">Loading…</div></div>`);
    $('#schema').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.get('/admin/schema-check');
      $('#schemaOut').innerHTML = `<div class="alert ${r.ok ? 'ok' : 'bad'}">${r.ok ? 'All tables OK.' : 'Some tables need fixing:'}</div>${table(['Table', 'Result', 'Missing / wrong columns'],
        r.results.map((x) => `<tr><td class="mono">${esc(x.table)}</td><td>${x.ok ? pill('OK') : pill('FAILED')}</td><td class="mono">${esc((x.missing_or_wrong_columns || []).join(', ') || (x.ok ? '' : x.error))}</td></tr>`))}`;
    }));
    $('#zoho').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.get('/admin/zoho-test');
      $('#zohoOut').innerHTML = `<p class="small">Org ID set: <b>${r.org_id_set ? 'yes' : 'NO'}</b> · Mode: <b>${esc(r.location_mode)}</b></p>
        ${r.steps.map((s) => `<div class="alert ${s.ok ? 'ok' : 'bad'}"><b>${esc(s.step)}</b>${s.note ? ` — ${esc(s.note)}` : ''}<pre class="evidence">${esc(JSON.stringify(s, null, 2))}</pre></div>`).join('')}`;
    }));
    API.get('/admin/runs').then(({ rows }) => {
      $('#runsOut').innerHTML = table(['Run', 'Started', 'Finished', 'Status', 'New', 'Updated', 'Auto-resolved', 'Notes'],
        rows.slice(0, 30).map((x) => `<tr><td class="mono">${esc(x.run_id)}</td><td>${dt(x.started_at)}</td><td>${dt(x.finished_at)}</td><td>${pill(x.status)}</td>
        <td>${esc(x.findings_new)}</td><td>${esc(x.findings_updated)}</td><td>${esc(x.findings_auto_resolved)}</td><td class="small">${esc(x.notes)}</td></tr>`), 'No runs yet.');
    }).catch((e) => { $('#runsOut').textContent = e.message; });
    API.get('/admin/push-log').then(({ rows }) => {
      $('#pushOut').innerHTML = table(['Time', 'Type', 'Request', 'Operation', 'Status'],
        rows.slice(0, 50).map((x) => `<tr><td>${dt(x.logged_at)}</td><td>${esc(x.request_type)}</td><td class="mono">${esc(x.request_id)}</td><td>${esc(x.operation)}</td><td>${pill(x.status)}</td></tr>`), 'Nothing written yet.');
    }).catch((e) => { $('#pushOut').textContent = e.message; });
  }

  window.AdminViews = { users, warehouses, reasons, settings, health };
})();
