/* Admin screens: users & roles, warehouses, reason codes, settings, health. */
(function () {
  const { S, has, esc, $, $$, pill, dt, nice, evidence, setView, toast, formModal, ask, pageHead, req, check, act, table } = UI;
  const ROLES = ['REQUESTER', 'APPROVER', 'RESOLVER', 'ADMIN'];
  const ROLE_LABEL = { REQUESTER: 'Requester', APPROVER: 'Approver', RESOLVER: 'Resolver', ADMIN: 'Admin' };
  const yes = (v) => v === true || v === 'true';
  const roleBoxes = (cls, current) => `<div class="checks">${ROLES.map((r) => check(cls, ROLE_LABEL[r], current.includes(r), r)).join('')}</div>`;

  async function users() {
    const head = pageHead('Users &amp; Roles', {
      sub: 'A person needs a role here to use the app. One person can hold several roles; an Approver still can never approve their own request.',
      actions: '<button class="btn" id="nu-open" type="button">+ Add user</button>',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const d = await API.get('/admin/users');
    const rows = d.rows.map((u) => `<tr data-email="${esc(u.email)}"><td><b>${esc(u.name || u.email)}</b><div class="small muted">${esc(u.email)}</div></td>
      <td>${roleBoxes('r', String(u.roles || '').split(','))}</td>
      <td>${check('act', 'Active', yes(u.active))}</td>
      <td>${check('cdr', 'Can delete', yes(u.can_delete_requests))}</td>
      <td>${check('cer', 'Can edit', yes(u.can_edit_requests))}</td>
      <td><input class="zsn" style="width:100px" value="${esc(u.zoho_staff_name || '')}" placeholder="e.g. Edwin" title="Must exactly match one of the names in Zoho's Transfer Order &quot;Created by&quot; dropdown, or it is left out."></td>
      <td class="cell-actions"><button class="btn btn-ghost btn-sm save" type="button">Save</button> <button class="btn btn-ghost btn-sm reset-pw" type="button">Reset password…</button></td></tr>`);
    setView(`${head}
      ${table(['User', 'Roles', 'Status', 'Can delete requests', 'Can edit others’ requests', 'Zoho staff name (TO "Created by")', ['', 'cell-actions']], rows, 'No users yet. Use “+ Add user” to give someone a role.', 'Search users')}`);

    function genPassword() {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
      return Array.from({ length: 14 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    }

    function addUser(email, name) {
      const box = formModal({
        title: 'Add user',
        okText: 'Add user',
        body: `<div class="form-rows">
          <div><label for="nu-email">Email ${req}</label><input id="nu-email" type="email" value="${esc(email || '')}" placeholder="name@company.com"></div>
          <div><label for="nu-name">Name</label><input id="nu-name" value="${esc(name || '')}"></div>
          <div><label for="nu-pass">Password ${req}</label><div>
            <div style="display:flex;gap:8px"><input id="nu-pass" style="flex:1 1 auto;min-width:0" value="${genPassword()}"><button class="btn btn-ghost btn-sm" id="nu-pass-gen" type="button">Generate</button></div>
            <p class="small muted" style="margin:6px 0 0">Share this with the person yourself — there is no invite email. They can't change it themselves yet; come back here to reset it later.</p>
          </div></div>
          <div class="row-top"><label>Roles ${req}</label><div class="checks">${roleBoxes('nr', ['REQUESTER'])}</div></div></div>`,
        onOk: async (box) => {
          const mail = $('#nu-email', box).value.trim();
          const roles = $$('.nr:checked', box).map((c) => c.value);
          const password = $('#nu-pass', box).value;
          if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw new Error('Enter a valid email address.');
          if (!roles.length) throw new Error('Tick at least one role.');
          if (!password || password.length < 8) throw new Error('Password must be at least 8 characters.');
          await API.post('/admin/users', { email: mail, name: $('#nu-name', box).value.trim(), roles, active: true, password });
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
      $('#nu-pass-gen', box).addEventListener('click', () => { $('#nu-pass', box).value = genPassword(); });
    }
    $('#nu-open').addEventListener('click', () => addUser());
    $$('tr[data-email]').forEach((tr) => $('.save', tr).addEventListener('click', (e) => act(e.target, async () => {
      await API.post('/admin/users', { email: tr.dataset.email, roles: $$('.r:checked', tr).map((c) => c.value), active: $('.act', tr).checked, can_delete_requests: $('.cdr', tr).checked, can_edit_requests: $('.cer', tr).checked, zoho_staff_name: $('.zsn', tr).value, name: undefined });
      toast('Saved.');
    })));
    $$('tr[data-email]').forEach((tr) => $('.reset-pw', tr).addEventListener('click', (e) => act(e.target, async () => {
      const password = await ask({ title: `Reset password for ${tr.dataset.email}`, text: 'Share the new password with the person yourself — there is no reset email.', input: 'New password', required: true, okText: 'Reset', value: genPassword() });
      if (!password) return;
      if (password.length < 8) throw new Error('Password must be at least 8 characters.');
      // Roles/active/can-delete/can-edit/zoho-staff-name must come along too, or the server treats their absence as "clear them".
      await API.post('/admin/users', { email: tr.dataset.email, roles: $$('.r:checked', tr).map((c) => c.value), active: $('.act', tr).checked, can_delete_requests: $('.cdr', tr).checked, can_edit_requests: $('.cer', tr).checked, zoho_staff_name: $('.zsn', tr).value, password });
      toast('Password reset.');
    })));
  }

  async function warehouses() {
    const head = pageHead('Warehouses', {
      sub: 'Pulled from Zoho. Tick <b>Bin-tracked</b> for every warehouse where bins must be entered (IA-6, TO-8). Bin locations must be populated in Zoho before launch.',
      actions: '<button class="btn" id="sync" type="button">Sync from Zoho</button>',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const { rows } = await API.get('/admin/warehouses');
    const body = rows.map((w) => `<tr data-id="${w.ROWID}"><td><b>${esc(w.name)}</b>${yes(w.is_primary) ? ' <span class="pill OK">PRIMARY</span>' : ''}<div class="small muted mono">${esc(w.zoho_warehouse_id)}</div></td>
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
        body: `<div class="form-rows">
          <div><label for="nr-m">Module ${req}</label><select id="nr-m"><option value="IA">IA — Inventory Adjustment</option><option value="TO">TO — Transfer Order</option></select></div>
          <div class="row-top"><label for="nr-l">Label ${req}</label><div><input id="nr-l" placeholder="Damaged / write-off"><p class="hint">What staff see in the dropdown.</p></div></div>
          <div class="row-top"><label for="nr-c">Code ${req}</label><div><input id="nr-c" placeholder="DAMAGED_WRITE_OFF"><p class="hint">Filled in from the label. Capital letters, no spaces. Cannot be changed later.</p></div></div>
          <div class="row-top"><label>Applies when</label><div class="checks">${check('n-ref', 'Reference number required', false)}<span id="nr-so">${check('n-so', 'Sales Order number required', false)}</span><span id="nr-pair">${check('n-pair', 'Pair (two lines, IA-5)', false)}</span></div></div></div>`,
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
      sub: 'Limits, owners and email. Items marked "To decide" are still open in the architecture document; the value shown is the proposed or safest choice. An empty box uses the grey default.',
      actions: '<button class="btn btn-plain" id="discard" type="button">Discard changes</button><button class="btn" id="save" type="button">Save settings</button>',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const d = await API.get('/admin/settings');
    // One card per topic; each setting has a plain name, its explanation and the box to change it.
    const GROUPS = [
      ['Inventory Adjustment rules', { ia3_qty_threshold: 'Quantity that needs approval', ia4_pending_outcome: 'When another adjustment is pending', ia4_recent_hours: 'Recent adjustment window (hours)', ia1_lookback_days: 'Disguised transfer look-back (days)', ia5_require_equal_qty: 'Repaint: equal quantities required' }],
      ['Inventory Adjustment automation & findings (IA-13)', { ia_auto_approve: 'Auto-approve clean Inventory Adjustments', ia_auto_approve_cycle_only: 'Restrict auto-approve to Cycle Count requests', ia_allow_bin_relocation_auto: 'Auto-approve same-warehouse bin relocations (net 0)', ia_auto_max_qty: 'Max Cycle Count qty variance per SKU for auto-approve', ia_auto_max_value: 'Max peso value per SKU for auto-approve (PHP)', ia_auto_max_batch_value: 'Max total batch peso value for auto-approve (PHP)', ia_auto_max_pct: 'Max % variance vs Zoho SOH for auto-approve', ia_wipeout_min_soh: 'Sudden-zero / wipeout alert minimum Zoho SOH', ia_repeat_window_days: 'Repeat-adjustment look-back window (days)', ia_repeat_max_count: 'Repeat-adjustment count that triggers manual review', ia_require_cost_on_add: 'Flag stock additions (+qty) with ₱0 purchase rate', ia_flag_drifted_count: 'Flag Cycle Counts submitted with drifted stock', ia_route_to_findings: 'Route blocked/flagged IAs into IA Findings Inbox' }],
      ['Adjustment form (same fields as the Zoho Creator form)', { ia_account_options: 'Account choices', ia_branch_options: 'Branch choices', ia_sub_reason_options: 'Sub-reason choices', ia_sub_reason_so_value: 'Sub-reason that needs a sales order', ia_adjustment_account_id: 'Zoho account the adjustment posts to', ia_send_custom_fields: 'Send account, branch, sub-reason and For SO # to Zoho', ia_allow_value_adjustment: 'Offer value adjustments' }],
      ['Adjustment stock checks (live Zoho data)', { ia8_item_warehouse_check: 'Item must be enabled at the warehouse', ia8_item_bin_tracking: 'Item must be bin tracked', ia9_stock_outcome: 'Negative stock or uncovered committed stock', ia10_open_po_outcome: 'Open purchase order does not cover it', ia11_intransit_outcome: 'Item is on a transfer in transit', ia12_open_so_outcome: 'Item is on an open sales order', ia12_check_packages: 'Also check unshipped packages', ia12_max_sales_orders: 'Sales orders read per item' }],
      ['Transfer Order rules', { to_create_mode: 'How a transfer is created in Zoho', to5_roundtrip_days: 'Round trip window (days)', to6_floating_days: 'Overdue after (days)', to_auto_approve: 'Auto-approve clean Transfer Orders', to_require_dispatch_check: 'Require Jev dispatch photo check before approval', to_require_receiving_check: 'Require Jev receiving photo check before Transferred', jev_match_threshold: 'Jev photo match threshold (0–1)', jev_model: 'Jev (TypeSafe) model' }],
      ['Approvals and writing to Zoho', { flag_mode: 'What a warning (FLAG) does', allow_self_approval: 'Allow Approvers to approve their own requests (testing)', push_auto_retries: 'Automatic retries after a failed write', zoho_send_bins: 'Send bins to Zoho', corrective_through_lock: 'Corrections may pass the SKU lock' }],
      ['Findings and Balance Audit', { po5_bill_days: 'Received PO with no bill (days)', po5_receive_days: 'PO not received (days)', po_issue_hours: 'Approved PO not issued (hours)', po_bill_draft_hours: 'Draft bill not finalized (hours)', po_bill_followup_hours: 'Draft bill follow-up notice (hours)', preorder_days: 'Pre-order overdue (days)', sr2_days: 'Sales return with no credit note (days)', draft_bill_qty_basis: 'Draft bill quantity', po_auto_draft_bill: 'Auto-create draft bill when fully received', po_auto_issue: 'Auto-mark approved PO as Issued', auto_resolve_on_recheck: 'Close findings no longer detected', corrective_reason_ia: 'Reason for a recommended corrective adjustment', corrective_reason_to: 'Reason for a recommended corrective transfer' }],
      ['Physical-stock checks (Balance Audit)', { negative_stock_preorder_aware: 'Ignore negative stock covered by a pre-order', phantom_outside_subsystem: 'Report adjustments made outside this subsystem', phantom_ignore_before: 'Ignore adjustments before (YYYY-MM-DD)', phantom_min_qty: 'Smallest quantity that counts', receipt_over_tolerance: 'Units over the order before a duplicate receipt', discrepancy_sum_check: 'Check that warehouses add up to the item total', discrepancy_bin_check: 'Check that bins add up to the warehouse total' }],
      ['AI summaries (Qwen on Catalyst QuickML)', { llm_enabled: 'Use AI text at all', llm_digest_summary: 'Let Qwen write the digest paragraph', llm_max_words: 'Longest answer (words)', llm_timeout_ms: 'Give up after (milliseconds)', llm_digest_runs: 'Audit runs the paragraph may cover', llm_payload_style: 'Request body the endpoint expects', llm_response_path: 'Where the answer sits in the reply' }],
      ['People and email', { owner_ia: 'Adjustment owner (email)', owner_to: 'Transfer owner (email)', owner_po: 'Purchase Order owner (email)', owner_sr: 'Sales Return owner (email)', owner_so: 'Sales Order owner (email)', mail_from: 'Sender email', app_url: 'Link to this app', inventory_count_url: 'Inventory Count web app URL' }],
    ];
    const known = new Set(GROUPS.flatMap(([, items]) => Object.keys(items)));
    const other = Object.fromEntries(Object.keys(d.help).filter((k) => !known.has(k)).map((k) => [k, nice(k)]));
    if (Object.keys(other).length) GROUPS.push(['Other', other]);
    // "IA-3 (OPEN-1): quantity above…" -> "Quantity above…".
    const explain = (k) => {
      const text = String(d.help[k] || '').replace(/^(?:[A-Z]{2,4}-\d+|OPEN-\d+)(?: \([^)]*\))?: /, '');
      return text.charAt(0).toUpperCase() + text.slice(1);
    };
    // Settings with a fixed set of answers get a dropdown, not a text box: a
    // mistyped "Block" or "yes" would otherwise switch a guardrail off silently.
    const PICKS = {
      llm_payload_style: ['prompt', 'data-prompt', 'messages', 'input'],
      ia4_pending_outcome: ['BLOCK', 'NEEDS_APPROVAL'],
      flag_mode: ['WARN', 'APPROVAL'],
      to_create_mode: ['in_transit', 'transferred'],
      draft_bill_qty_basis: ['received', 'ordered'],
    };
    const choices = (k) => {
      if (PICKS[k]) return PICKS[k];
      if (/_outcome$/.test(k)) return ['BLOCK', 'NEEDS_APPROVAL', 'FLAG', 'OFF'];
      if (['true', 'false'].includes(String(d.defaults[k]))) return ['true', 'false'];
      return null;
    };
    const field = (k) => {
      const list = choices(k);
      if (!list) return `<input id="set-${esc(k)}" data-k="${esc(k)}" value="${esc(d.values[k])}" placeholder="${esc(d.defaults[k] || 'not set')}" title="${esc(k)}">`;
      // Blank is never one of the answers here: an empty true/false reads as
      // false, which would switch a check off while the box still said "true".
      // Nothing saved yet shows the default, already selected.
      const saved = String(d.values[k] === undefined || d.values[k] === null ? '' : d.values[k]);
      const cur = saved || String(d.defaults[k] || list[0]);
      // A value saved before the dropdown existed stays visible instead of being swapped for something else.
      const all = list.concat(list.includes(cur) ? [] : [cur]);
      const opts = all.map((v) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(v)}</option>`).join('');
      return `<select id="set-${esc(k)}" data-k="${esc(k)}" title="${esc(k)}">${opts}</select>`;
    };
    const row = (k, label) => `<div class="set-row"><div class="set-text"><label for="set-${esc(k)}">${esc(label)}${/OPEN-/.test(d.help[k]) ? ' <span class="pill FLAG">To decide</span>' : ''}</label><p>${esc(explain(k))}</p></div>
      ${field(k)}</div>`;
    setView(`${head}
      ${GROUPS.map(([title, items]) => `<div class="card set-card"><h2>${esc(title)}</h2>${Object.entries(items).filter(([k]) => k in d.help).map(([k, label]) => row(k, label)).join('')}</div>`).join('')}`);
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

  // Balance Audit writes its notes as "Zoho API calls: N. <check> failed: <the
  // whole exception> | ...", so a run with a problem put raw JSON and a Zoho
  // document id in the table. Evidence reads in plain words here; the raw text
  // stays one click away, because whoever chases the error still needs it.
  const CHECK_LABELS = {
    check_draft_adjustments: 'Draft adjustments',
    check_negative_stock: 'Negative stock',
    check_phantom_adjustments: 'Phantom adjustments',
    check_purchase_orders: 'Purchase orders',
    check_purchase_receipts: 'Purchase receipts',
    check_sales_returns: 'Sales returns',
    check_transfer_from_negative_source: 'Transfer from a negative source',
    check_unexplained_discrepancy: 'Unexplained discrepancy',
    check_wrong_warehouse_so: 'Wrong-warehouse sales orders',
  };

  // Zoho's own words where it gave any, the HTTP status where it gave one.
  function shortReason(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    const msg = (s.match(/"message"\s*:\s*"([^"]+)"/) || [])[1] || '';
    const code = (s.match(/\((\d{3})\)/) || [])[1] || '';
    let out = msg || s;
    if (/not authoriz|not authoris/i.test(out)) out = 'Zoho refused the read: not authorised';
    if (out.length > 140) out = `${out.slice(0, 137)}…`;
    return code ? `${out} (${code})` : out;
  }

  function runNotes(raw) {
    const text = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!text) return '';
    const calls = (text.match(/Zoho API calls:\s*(\d+)/) || [])[1];
    const rest = text.replace(/Zoho API calls:\s*\d+\.?/, '').trim();
    const fails = [];
    const plain = [];
    rest.split('|').map((p) => p.trim()).filter(Boolean).forEach((p) => {
      const m = p.match(/^(check_[a-z_]+)\s+failed:\s*([\s\S]*)$/);
      if (m) fails.push({ label: CHECK_LABELS[m[1]] || nice(m[1].replace(/^check_/, '')), reason: shortReason(m[2]) });
      else plain.push(p);
    });
    const head = [calls ? `${calls} Zoho API call${calls === '1' ? '' : 's'}` : '', ...plain].filter(Boolean).join(' · ');
    if (!fails.length) return esc(head);
    const unauthorised = fails.some((f) => /not authorised/.test(f.reason));
    return `${head ? `<div>${esc(head)}</div>` : ''}
      <div style="margin-top:6px"><b>${fails.length} check${fails.length === 1 ? '' : 's'} could not run</b>, so this run is not a complete picture.</div>
      <ul style="margin:4px 0 0;padding-left:18px">${fails.map((f) => `<li>${esc(f.label)} — ${esc(f.reason)}</li>`).join('')}</ul>
      ${unauthorised ? '<p class="hint" style="margin:6px 0 0">A 401 here means the Balance Audit token is missing that read scope — add it with the live-org Self Client.</p>' : ''}
      <button type="button" class="btn-link" data-raw style="margin-top:6px">Show what Zoho said</button>
      <pre class="mono" hidden style="white-space:pre-wrap;word-break:break-word;margin:6px 0 0;font-size:11px">${esc(text)}</pre>`;
  }

  async function health() {
    const section = (title, help, btn, out) => `<div class="card"><div class="section-head" style="margin-top:0"><div><h2>${title}</h2>${help ? `<p class="page-sub">${help}</p>` : ''}</div>${btn || ''}</div>${out}</div>`;
    setView(`${pageHead('System Health', { sub: 'Checks to run after every deploy and before go-live.' })}
      ${section('1. DataStore tables', 'Checks that every table and column from the setup guide exists.',
        '<div class="page-actions"><button class="btn btn-ghost" id="schemaApply" type="button">Apply schema</button><button class="btn" id="schema" type="button">Run schema check</button></div>', '<div id="schemaOut"></div>')}
      ${section('2. Zoho connection', 'Reads warehouses, searches items and reads Stock on Hand (read-only).', '<button class="btn" id="zoho" type="button">Test Zoho connection</button>', '<div id="zohoOut"></div>')}
      ${section('3. Email', 'Sends one test email to your own address, from the sender set in Settings (mail_from).', '<button class="btn" id="mail" type="button">Send test email</button>', '<div id="mailOut"></div>')}
      ${section('4. Balance Audit runs', '', '', '<div id="runsOut" class="muted">Loading…</div>')}
      ${section('5. Recent Zoho writes', '', '', '<div id="pushOut" class="muted">Loading…</div>')}
      ${section('6. AI summary', 'Writes the morning digest paragraph now. Reads only — nothing is sent or saved, and the figures are counted by the subsystem either way. Only the wording comes from the model.',
        '<button class="btn" id="llm" type="button">Test AI summary</button>', '<div id="llmOut"></div>')}
      ${section('7. Jev (TypeSafe) photo check', 'Tests the TYPESAFE_API_KEY connection used for Transfer Order dispatch and receiving photo verification.',
        '<button class="btn" id="jevTest" type="button">Test Jev connection</button>', '<div id="jevOut"></div>')}
      ${section('8. Sample data', 'Fills every module with example records (marked SAMPLE) so the screens can be reviewed before Zoho is connected. Remove them before real use.',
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
    $('#schemaApply').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.post('/admin/schema-apply');
      toast('Schema applied.');
      $('#schemaOut').innerHTML = `<div class="alert ${r.ok ? 'ok' : 'bad'}">${r.ok ? 'All tables OK.' : 'Some tables still need fixing:'}</div>${table(['Table', 'Result', 'Missing / wrong columns'],
        r.results.map((x) => `<tr><td class="mono">${esc(x.table)}</td><td>${x.ok ? pill('OK') : pill('FAILED')}</td><td class="mono">${esc((x.missing_or_wrong_columns || []).join(', ') || (x.ok ? '' : x.error))}</td></tr>`))}`;
    }));
    $('#schema').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.get('/admin/schema-check');
      $('#schemaOut').innerHTML = `<div class="alert ${r.ok ? 'ok' : 'bad'}">${r.ok ? 'All tables OK.' : 'Some tables need fixing:'}</div>${table(['Table', 'Result', 'Missing / wrong columns'],
        r.results.map((x) => `<tr><td class="mono">${esc(x.table)}</td><td>${x.ok ? pill('OK') : pill('FAILED')}</td><td class="mono">${esc((x.missing_or_wrong_columns || []).join(', ') || (x.ok ? '' : x.error))}</td></tr>`))}
        ${(r.short_columns || []).length ? `<div class="alert warn" style="margin-top:16px"><b>${r.short_columns.length} text columns are too short.</b> Postgres truncates longer text without an error (names, SKUs). Run <code>ALTER TABLE ... ALTER COLUMN ... TYPE VARCHAR(255)</code> on each of these:</div>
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
    $('#llm').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.post('/admin/llm-test');
      // Always show the plain sentence as well: it is what the digest carries
      // when the model is off or does not answer, and it is the wording that
      // can be relied on.
      $('#llmOut').innerHTML = `<div class="alert ${r.ok ? 'ok' : 'bad'}">${esc(r.message)}${r.ms ? ` <span class="small">(${r.ms} ms)</span>` : ''}</div>
        <p class="small">Switch: <b>${r.enabled ? 'on' : 'off'}</b> · Digest paragraph: <b>${r.digest_summary_on ? 'on' : 'off'}</b> · Endpoint set: <b>${r.endpoint_set ? 'yes' : 'NO'}</b> · Body: <b>${esc(r.payload_style || '')}</b> · Answer field: <b>${esc(r.response_path || '')}</b></p>
        ${r.text ? `<div class="card" style="margin-top:12px"><h4 style="margin:0 0 6px">${r.generated ? 'Written by Qwen' : 'Plain sentence (no model)'}</h4><p style="margin:0">${esc(r.text)}</p></div>` : ''}
        ${r.generated && r.plain && r.plain !== r.text ? `<div class="card" style="margin-top:12px"><h4 style="margin:0 0 6px">The figures it was given</h4><p class="small" style="margin:0">${esc(r.plain)}</p></div>` : ''}`;
    }));
    $('#jevTest').addEventListener('click', (e) => act(e.target, async () => {
      const r = await API.post('/admin/jev-test');
      $('#jevOut').innerHTML = `<div class="alert ${r.ok ? 'ok' : 'bad'}">${esc(r.message)}${r.ms ? ` <span class="small">(${r.ms} ms)</span>` : ''}</div>`;
    }));
    API.get('/admin/runs').then(({ rows }) => {
      $('#runsOut').classList.remove('muted');
      $('#runsOut').innerHTML = table(['Run', 'Started', 'Finished', 'Status', ['New', 'num'], ['Updated', 'num'], ['Auto-resolved', 'num'], 'Notes'],
        rows.slice(0, 30).map((x) => `<tr><td class="mono">${esc(x.run_id)}</td><td class="nowrap">${dt(x.started_at)}</td><td class="nowrap">${dt(x.finished_at)}</td><td>${pill(x.status)}</td>
        <td class="num">${esc(x.findings_new)}</td><td class="num">${esc(x.findings_updated)}</td><td class="num">${esc(x.findings_auto_resolved)}</td><td class="small">${runNotes(x.notes)}</td></tr>`), 'No runs yet.');
      // "Show what Zoho said" reveals the raw text for the one run, for anyone
      // who has to chase the error itself.
      $$('#runsOut [data-raw]').forEach((b) => b.addEventListener('click', () => {
        const box = b.nextElementSibling;
        box.hidden = !box.hidden;
        b.textContent = box.hidden ? 'Show what Zoho said' : 'Hide what Zoho said';
      }));
    }).catch((e) => { $('#runsOut').textContent = e.message; });
    API.get('/admin/push-log').then(({ rows }) => {
      $('#pushOut').classList.remove('muted');
      const WHAT = { CREATE_ADJUSTMENT: 'Adjustment created in Zoho', CREATE_TRANSFER: 'Transfer order created in Zoho', ADOPT_EXISTING: 'Existing Zoho record linked (no double write)', VERIFY: 'Read back from Zoho and compared', MARK_TRANSFERRED: 'Receipt confirmed in Zoho', ERROR: 'Zoho refused the write' };
      $('#pushOut').innerHTML = table(['Time', 'Request', 'What happened', 'Result'],
        rows.slice(0, 20).map((x) => `<tr class="clickable" data-go="#/${esc(String(x.request_type).toLowerCase())}/${esc(x.request_id)}"><td class="nowrap">${dt(x.logged_at)}</td><td class="nowrap"><b>${esc(x.request_no || `#${String(x.request_id).slice(-6)}`)}</b></td><td>${esc(/^CREATE_/.test(x.operation) && x.status !== 'OK' ? WHAT.ERROR : WHAT[x.operation] || nice(x.operation))}</td><td>${pill(x.status)}</td></tr>`), 'Nothing written yet.');
      $$('#pushOut [data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
    }).catch((e) => { $('#pushOut').textContent = e.message; });
  }

  function inventoryCount() {
    if (!has('ADMIN')) { setView('<div class="alert bad">Admin access required.</div>'); return; }
    const rawUrl = (S.meta && S.meta.settings && S.meta.settings.inventory_count_url)
      || 'https://item-checker-web-production.up.railway.app';
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : 'https://item-checker-web-production.up.railway.app';
    const head = pageHead('Inventory Count', {
      sub: 'Manage Opening Stock & Cycle Count sessions and send variances directly into Inventory Adjustments.',
      actions: `<button class="btn btn-plain" id="icReload" type="button">Reload</button><a class="btn" href="${esc(url)}" target="_blank" rel="noopener">Open in new tab ↗</a>`,
    });
    setView(`${head}<div class="card" style="padding:0;overflow:hidden"><iframe id="icFrame" src="${esc(url)}" title="Inventory Count" style="display:block;width:100%;height:calc(100vh - 190px);min-height:640px;border:0;background:#fff"></iframe></div>`);
    $('#icReload').addEventListener('click', () => {
      const f = $('#icFrame');
      if (f) f.src = url;
    });
  }

  window.AdminViews = { users, warehouses, reasons, settings, health, inventoryCount };
})();
