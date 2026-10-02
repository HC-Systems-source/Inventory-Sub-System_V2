/* Admin screens: users & roles, warehouses, reason codes, settings, health. */
(function () {
  const { esc, $, $$, pill, dt, nice, evidence, setView, toast, formModal, ask, pageHead, req, check, act, table } = UI;
  const ROLES = ['REQUESTER', 'APPROVER', 'RESOLVER', 'ADMIN'];
  const ROLE_LABEL = { REQUESTER: 'Requester', APPROVER: 'Approver', RESOLVER: 'Resolver', ADMIN: 'Admin' };
  const yes = (v) => v === true || v === 'true';
  const roleBoxes = (cls, current) => `<div class="checks">${ROLES.map((r) => check(cls, ROLE_LABEL[r], current.includes(r), r)).join('')}</div>`;

  async function users() {
    const head = pageHead('Users &amp; Roles', {
      sub: 'A person needs two things: (1) be added as a user in the Catalyst console (Authentication → Users) so they can log in, and (2) have at least one role here. One person can hold several roles; an Approver still can never approve their own request.',
      actions: '<button class="btn" id="nu-open" type="button">+ Add user</button>',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const d = await API.get('/admin/users');
    const rows = d.rows.map((u) => `<tr data-email="${esc(u.email)}"><td><b>${esc(u.name || u.email)}</b><div class="small muted">${esc(u.email)}</div></td>
      <td>${roleBoxes('r', String(u.roles || '').split(','))}</td>
      <td>${check('act', 'Active', yes(u.active))}</td>
      <td class="cell-actions"><button class="btn btn-ghost btn-sm save" type="button">Save</button></td></tr>`);
    const pending = d.catalyst_users_without_roles.map((u) => `<tr><td><b>${esc(u.name || u.email)}</b><div class="small muted">${esc(u.email)}</div></td>
      <td class="cell-actions"><button class="btn btn-ghost btn-sm give" type="button" data-email="${esc(u.email)}" data-name="${esc(u.name)}">Give a role…</button></td></tr>`);
    setView(`${head}
      ${table(['User', 'Roles', 'Status', ['', 'cell-actions']], rows, 'No users yet. Use “+ Add user” to give someone a role.', 'Search users')}
      ${pending.length ? `<h2>Catalyst users without a role yet</h2>${table(['User', ['', 'cell-actions']], pending)}` : ''}`);

    function addUser(email, name) {
      const box = formModal({
        title: 'Add user',
        okText: 'Add user',
        body: `<div class="form-grid" style="grid-template-columns:1fr">
          <div><label for="nu-email">Email ${req}</label><input id="nu-email" type="email" value="${esc(email || '')}" placeholder="name@company.com"></div>
          <div><label for="nu-name">Name</label><input id="nu-name" value="${esc(name || '')}"></div>
          <div><label>Roles ${req}</label>${roleBoxes('nr', ['REQUESTER'])}</div></div>`,
        onOk: async (box) => {
          const mail = $('#nu-email', box).value.trim();
          const roles = $$('.nr:checked', box).map((c) => c.value);
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw new Error('Enter a valid email address.');
          if (!roles.length) throw new Error('Tick at least one role.');
          await API.post('/admin/users', { email: mail, name: $('#nu-name', box).value.trim(), roles, active: true });
          toast('User added.');
          users();
        },
      });
      // "juan.dela-cruz@company.com" suggests the name "Juan Dela Cruz" until one is typed.
      const nameEl = $('#nu-name', box);
      $('#nu-email', box).addEventListener('input', (e) => {
        if (nameEl.value && nameEl.dataset.auto !== '1') return;
        nameEl.value = e.target.value.split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
        nameEl.dataset.auto = '1';
      });
      nameEl.addEventListener('input', () => { delete nameEl.dataset.auto; });
    }
    $('#nu-open').addEventListener('click', () => addUser());
    $$('.give').forEach((b) => b.addEventListener('click', () => addUser(b.dataset.email, b.dataset.name)));
    $$('tr[data-email]').forEach((tr) => $('.save', tr).addEventListener('click', (e) => act(e.target, async () => {
      await API.post('/admin/users', { email: tr.dataset.email, roles: $$('.r:checked', tr).map((c) => c.value), active: $('.act', tr).checked, name: undefined });
      toast('Saved.');
    })));
  }

  async function warehouses() {
    const head = pageHead('Warehouses', {
      sub: 'Pulled from Zoho. Tick <b>Bin-tracked</b> for every warehouse where bins must be entered (IA-6, TO-8). Bin locations must be populated in Zoho before launch.',
      actions: '<button class="btn" id="sync" type="button">Sync from Zoho</button>',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const { rows } = await API.get('/admin/warehouses');
    const body = rows.map((w) => `<tr data-id="${w.ROWID}"><td><b>${esc(w.name)}</b><div class="small muted mono">${esc(w.zoho_warehouse_id)}</div></td>
      <td>${yes(w.active) ? '<span class="pill OK">ACTIVE</span>' : '<span class="pill">INACTIVE</span>'}</td>
      <td>${check('bin', 'Bin-tracked', yes(w.bin_tracked))}</td></tr>`);
    setView(`${head}
      ${table(['Warehouse', 'Zoho status', 'Bins'], body, 'No warehouses yet — press “Sync from Zoho”.')}`);
    const sync = (btn) => act(btn, async () => {
      const r = await API.post('/admin/warehouses/sync');
      toast(`Synced: ${r.created} new, ${r.updated} updated, ${r.deactivated} deactivated.`);
      await window.App.reloadMeta();
      warehouses();
    });
    $('#sync').addEventListener('click', (e) => sync(e.target));
    // First visit with an empty list: pull the warehouses without being asked (once per session).
    let tried = false;
    try { tried = sessionStorage.getItem('is.whSync') === '1'; sessionStorage.setItem('is.whSync', '1'); } catch (e) { tried = true; }
    if (!rows.length && !tried) sync($('#sync'));
    $$('tr[data-id] .bin').forEach((c) => c.addEventListener('change', () => act(null, async () => {
      await API.put(`/admin/warehouses/${c.closest('tr').dataset.id}`, { bin_tracked: c.checked });
      await window.App.reloadMeta();
      toast('Saved.');
    })));
  }

  async function reasons() {
    const head = pageHead('Reason Codes', {
      sub: 'The reason dropdowns for IA-2 and TO-3. The list must match “Guardrails &amp; Audit Rules V3”. <b>Ref req.</b> = reference number required. <b>SO req.</b> = Sales Order number required (TO-3, SO Fulfillment). <b>Pair</b> = Repaint/Variant Conversion (exactly two lines, IA-5).',
      actions: '<button class="btn" id="nr-open" type="button">+ Add reason</button>',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const { rows } = await API.get('/admin/reasons');
    const chk = (cls, v, label) => `<input type="checkbox" class="${cls}" aria-label="${label}" ${yes(v) ? 'checked' : ''}>`;
    const body = rows.sort((a, b) => (a.module + a.code).localeCompare(b.module + b.code)).map((r) => `<tr data-m="${esc(r.module)}" data-c="${esc(r.code)}">
      <td>${pill(r.module)}</td><td class="mono">${esc(r.code)}</td><td><input class="lbl" value="${esc(r.label)}" aria-label="Label"></td>
      <td>${chk('ref', r.requires_reference, 'Reference required')}</td><td>${r.module === 'TO' ? chk('so', r.requires_so_number, 'Sales Order required') : '<span class="muted">—</span>'}</td>
      <td>${r.module === 'IA' ? chk('pair', r.pair_mode, 'Pair mode') : '<span class="muted">—</span>'}</td><td>${chk('act', r.active, 'Active')}</td>
      <td class="cell-actions"><button class="btn btn-ghost btn-sm save" type="button">Save</button></td></tr>`);
    setView(`${head}
      ${table(['Module', 'Code', 'Label', 'Ref req.', 'SO req.', 'Pair', 'Active', ['', 'cell-actions']], body, 'No reason codes yet. Use “+ Add reason”.', 'Search reason codes')}`);

    const on = (tr, cls) => { const el = $(`.${cls}`, tr); return el ? el.checked : false; };
    $$('tr[data-m]').forEach((tr) => $('.save', tr).addEventListener('click', (e) => act(e.target, async () => {
      const label = $('.lbl', tr).value.trim();
      if (!label) throw new Error('The label cannot be empty.');
      await API.post('/admin/reasons', {
        module: tr.dataset.m, code: tr.dataset.c, label,
        requires_reference: on(tr, 'ref'), requires_so_number: on(tr, 'so'), pair_mode: on(tr, 'pair'), active: on(tr, 'act'),
      });
      await window.App.reloadMeta();
      toast('Saved.');
    })));
    $('#nr-open').addEventListener('click', () => {
      const box = formModal({
        title: 'Add reason code',
        okText: 'Add reason',
        body: `<div class="form-grid" style="grid-template-columns:1fr">
          <div><label for="nr-m">Module ${req}</label><select id="nr-m"><option value="IA">IA — Inventory Adjustment</option><option value="TO">TO — Transfer Order</option></select></div>
          <div><label for="nr-l">Label ${req}</label><input id="nr-l" placeholder="Damaged / write-off"><p class="hint">What staff see in the dropdown.</p></div>
          <div><label for="nr-c">Code ${req}</label><input id="nr-c" placeholder="DAMAGED_WRITE_OFF"><p class="hint">Filled in from the label. Capital letters, no spaces. Cannot be changed later.</p></div>
          <div class="checks">${check('n-ref', 'Reference number required', false)}<span id="nr-so">${check('n-so', 'Sales Order number required', false)}</span><span id="nr-pair">${check('n-pair', 'Pair (two lines, IA-5)', false)}</span></div></div>`,
        onOk: async () => {
          const module = $('#nr-m').value;
          const code = $('#nr-c').value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
          const label = $('#nr-l').value.trim();
          if (!code) throw new Error('Enter a code.');
          if (!label) throw new Error('Enter a label.');
          if (rows.some((r) => r.module === module && r.code === code)) throw new Error(`${module} already has the code ${code}.`);
          await API.post('/admin/reasons', {
            module, code, label, requires_reference: $('.n-ref').checked,
            requires_so_number: module === 'TO' && $('.n-so').checked, pair_mode: module === 'IA' && $('.n-pair').checked, active: true,
          });
          await window.App.reloadMeta();
          toast('Reason added.');
          reasons();
        },
      });
      // SO number applies to transfers only, pair mode to adjustments only.
      const byModule = () => {
        const m = $('#nr-m', box).value;
        $('#nr-so', box).classList.toggle('hidden', m !== 'TO');
        $('#nr-pair', box).classList.toggle('hidden', m !== 'IA');
      };
      $('#nr-m', box).addEventListener('change', byModule);
      byModule();
      // The code is suggested from the label ("Damaged / write-off" -> DAMAGED_WRITE_OFF) until one is typed.
      const codeEl = $('#nr-c', box);
      $('#nr-l', box).addEventListener('input', (e) => {
        if (codeEl.value && codeEl.dataset.auto !== '1') return;
        codeEl.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
        codeEl.dataset.auto = '1';
      });
      codeEl.addEventListener('input', () => { delete codeEl.dataset.auto; });
    });
  }

  async function settings() {
    const head = pageHead('Settings', {
      sub: 'Thresholds and module owners. Items marked OPEN ITEM are still undecided in the architecture document (Section 17) — the value shown is the proposed default or a safe fallback.',
      actions: '<button class="btn btn-plain" id="discard" type="button">Discard changes</button><button class="btn" id="save" type="button">Save settings</button>',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const d = await API.get('/admin/settings');
    const rows = Object.keys(d.help).map((k) => `<tr><td class="mono nowrap">${esc(k)}</td>
      <td style="width:240px"><input data-k="${esc(k)}" value="${esc(d.values[k])}" placeholder="${esc(d.defaults[k])}" aria-label="${esc(k)}"></td>
      <td class="small">${esc(d.help[k])}${/OPEN-/.test(d.help[k]) ? ' <span class="pill FLAG">OPEN ITEM</span>' : ''}</td></tr>`);
    setView(`${head}
      ${table(['Key', 'Value', 'What it does'], rows, '', 'Search settings')}`);
    let dirty = false;
    $$('[data-k]').forEach((i) => i.addEventListener('input', () => { dirty = true; }));
    $('#discard').addEventListener('click', async () => {
      if (!dirty) { toast('Nothing to discard.'); return; }
      if (await ask({ title: 'Discard changes?', text: 'Every value goes back to what was last saved.', okText: 'Discard', okClass: 'btn-danger' })) settings();
    });
    $('#save').addEventListener('click', (e) => act(e.target, async () => {
      const values = {};
      $$('[data-k]').forEach((i) => { values[i.dataset.k] = i.value; });
      const r = await API.put('/admin/settings', { values });
      dirty = false;
      await window.App.reloadMeta();
      toast(`Saved ${r.saved} settings.`);
    }));
  }

  async function health() {
    const section = (title, help, btn, out) => `<div class="card"><div class="section-head" style="margin-top:0"><div><h2>${title}</h2>${help ? `<p class="page-sub">${help}</p>` : ''}</div>${btn || ''}</div>${out}</div>`;
    setView(`${pageHead('System Health', { sub: 'Checks to run after every deploy and before go-live.' })}
      ${section('1. DataStore tables', 'Checks that every table and column from the setup guide exists.', '<button class="btn" id="schema" type="button">Run schema check</button>', '<div id="schemaOut"></div>')}
      ${section('2. Zoho connection', 'Reads warehouses, searches items and reads Stock on Hand (read-only).', '<button class="btn" id="zoho" type="button">Test Zoho connection</button>', '<div id="zohoOut"></div>')}
      ${section('3. Email', 'Sends one test email to your own address, from the sender set in Settings (mail_from).', '<button class="btn" id="mail" type="button">Send test email</button>', '<div id="mailOut"></div>')}
      ${section('4. Balance Audit runs', '', '', '<div id="runsOut" class="muted">Loading…</div>')}
      ${section('5. Recent Zoho writes', '', '', '<div id="pushOut" class="muted">Loading…</div>')}
      ${section('6. Sample data', 'Fills every module with example records (marked SAMPLE) so the screens can be reviewed before Zoho is connected. Remove them before real use.',
        '<div class="page-actions"><button class="btn btn-plain" id="sampleClear" type="button">Remove sample data</button><button class="btn" id="sampleSeed" type="button">Add sample data</button></div>', '')}`);
    const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    $('#sampleSeed').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.post('/admin/samples/seed');
      await window.App.reloadMeta();
      toast(`Added ${total(r.added)} sample rows.`);
      health();
    }));
    $('#sampleClear').addEventListener('click', (e) => act(e.target, async () => {
      if (!(await ask({ title: 'Remove sample data?', text: 'Deletes every row marked SAMPLE in all modules. Real records are not touched.', okText: 'Remove samples', okClass: 'btn-danger' }))) return;
      const r = await API.post('/admin/samples/clear');
      await window.App.reloadMeta();
      toast(`Removed ${total(r.removed)} sample rows.`);
      health();
    }));
    $('#schema').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.get('/admin/schema-check');
      $('#schemaOut').innerHTML = `<div class="alert ${r.ok ? 'ok' : 'bad'}">${r.ok ? 'All tables OK.' : 'Some tables need fixing:'}</div>${table(['Table', 'Result', 'Missing / wrong columns'],
        r.results.map((x) => `<tr><td class="mono">${esc(x.table)}</td><td>${x.ok ? pill('OK') : pill('FAILED')}</td><td class="mono">${esc((x.missing_or_wrong_columns || []).join(', ') || (x.ok ? '' : x.error))}</td></tr>`))}
        ${(r.short_columns || []).length ? `<div class="alert warn" style="margin-top:16px"><b>${r.short_columns.length} text columns are too short.</b> Catalyst cuts longer text without an error (names, SKUs). In Data Store, set Max Length to 255 on each of these:</div>
        ${table(['Table', 'Column', ['Max length now', 'num']], r.short_columns.map((c) => `<tr><td class="mono">${esc(c.table)}</td><td class="mono">${esc(c.column)}</td><td class="num">${esc(c.max_length)}</td></tr>`))}` : ''}`;
    }));
    $('#zoho').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.get('/admin/zoho-test');
      $('#zohoOut').innerHTML = `<p class="small">Org ID set: <b>${r.org_id_set ? 'yes' : 'NO'}</b> · Mode: <b>${esc(r.location_mode)}</b></p>
        ${r.steps.map((s) => `<div class="alert ${s.ok ? 'ok' : 'bad'}"><b>${esc(s.step)}</b>${s.note ? ` — ${esc(s.note)}` : ''}${(({ step, ok, note, ...more }) => (Object.keys(more).length ? evidence(more) : ''))(s)}</div>`).join('')}`;
    }));
    $('#mail').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.post('/admin/email-test');
      $('#mailOut').innerHTML = `<div class="alert ${r.ok ? 'ok' : 'bad'}">${r.ok ? `Sent from <b>${esc(r.from)}</b> to <b>${esc(r.to)}</b>. Check that inbox (and Spam).` : `<b>Not sent.</b> ${esc(r.message)}`}</div>`;
    }));
    API.get('/admin/runs').then(({ rows }) => {
      $('#runsOut').classList.remove('muted');
      $('#runsOut').innerHTML = table(['Run', 'Started', 'Finished', 'Status', ['New', 'num'], ['Updated', 'num'], ['Auto-resolved', 'num'], 'Notes'],
        rows.slice(0, 30).map((x) => `<tr><td class="mono">${esc(x.run_id)}</td><td class="nowrap">${dt(x.started_at)}</td><td class="nowrap">${dt(x.finished_at)}</td><td>${pill(x.status)}</td>
        <td class="num">${esc(x.findings_new)}</td><td class="num">${esc(x.findings_updated)}</td><td class="num">${esc(x.findings_auto_resolved)}</td><td class="small">${esc(x.notes)}</td></tr>`), 'No runs yet.');
    }).catch((e) => { $('#runsOut').textContent = e.message; });
    API.get('/admin/push-log').then(({ rows }) => {
      $('#pushOut').classList.remove('muted');
      $('#pushOut').innerHTML = table(['Time', 'Type', 'Request', 'Operation', 'Status'],
        rows.slice(0, 50).map((x) => `<tr><td class="nowrap">${dt(x.logged_at)}</td><td>${esc(x.request_type)}</td><td class="mono">#${esc(String(x.request_id).slice(-6))}</td><td>${esc(nice(x.operation))}</td><td>${pill(x.status)}</td></tr>`), 'Nothing written yet.');
    }).catch((e) => { $('#pushOut').textContent = e.message; });
  }

  window.AdminViews = { users, warehouses, reasons, settings, health };
})();
