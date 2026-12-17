/* Router, sidebar, dashboard and notifications. */
(function () {
  const { S, esc, $, $$, icon, pill, dt, nice, has, setView, toast, pageHead, table } = UI;

  function sidebar() {
    // `badge` names a counter filled in by refreshBell(); "hot" counters are red.
    const link = (href, text, ic, badge, hot) => `<a href="${href}">${icon(ic)}<span class="label">${text}</span>${badge ? `<span class="nav-badge${hot ? ' hot' : ''} hidden" data-badge="${badge}"></span>` : ''}</a>`;
    const canRequest = has('REQUESTER') || has('RESOLVER');
    const seeAll = has('APPROVER') || has('RESOLVER') || has('ADMIN');
    const parts = ['<h4>Home</h4>', link('#/', 'Dashboard', 'home')]; // notifications live on the bell in the top bar
    parts.push('<h4>Inventory Adjustment</h4>');
    if (canRequest) parts.push(link('#/ia/mine', 'My Requests', 'list'));
    if (has('APPROVER')) parts.push(link('#/ia/approval', 'Approval Queue', 'check', 'appr_ia', true));
    if (seeAll) parts.push(link('#/ia/all', 'All Adjustments', 'layers'));
    parts.push(link('#/findings/IA/open', 'Findings Inbox', 'inbox', 'f_IA'));
    parts.push('<h4>Transfer Order</h4>');
    if (canRequest) parts.push(link('#/to/mine', 'My Transfer Orders', 'list'));
    if (has('APPROVER')) parts.push(link('#/to/approval', 'Approval Queue', 'check', 'appr_to', true));
    if (seeAll) parts.push(link('#/to/all', 'All Transfer Orders', 'layers'));
    parts.push(link('#/to/open', 'Open Transfers', 'truck'), link('#/findings/TO/open', 'Findings Inbox', 'inbox', 'f_TO'));
    parts.push('<h4>Corrections</h4>', link('#/findings/PO/open', 'Purchase Order Findings', 'file', 'f_PO'), link('#/findings/SR/open', 'Sales Return Findings', 'undo', 'f_SR'), link('#/findings/SO/open', 'Sales Order Findings', 'swap', 'f_SO'), link('#/locks', 'Locked SKUs', 'lock', 'locked', true));
    if (has('ADMIN')) {
      parts.push('<h4>Admin</h4>', link('#/admin/users', 'Users &amp; Roles', 'users'), link('#/admin/warehouses', 'Warehouses', 'building'), link('#/admin/reasons', 'Reason Codes', 'tag'),
        link('#/admin/settings', 'Settings', 'sliders'), link('#/admin/health', 'System Health', 'activity'));
    }
    $('#sidebar').innerHTML = parts.join('');
  }

  // Top bar trail: "Section › Page", taken from the lit menu link.
  function crumbs() {
    const a = $('#sidebar a.active');
    const m = (location.hash || '').match(/^#\/(ia|to|finding|admin)/);
    const section = { ia: 'Inventory Adjustment', to: 'Transfer Order', finding: 'Findings', admin: 'Admin' };
    let group = m ? section[m[1]] : 'Home';
    let page = /^#\/notifications/.test(location.hash) ? 'Notifications' : '';
    if (a) {
      let h = a.previousElementSibling;
      while (h && h.tagName !== 'H4') h = h.previousElementSibling;
      group = h ? h.textContent : group;
      page = $('.label', a).textContent;
    }
    $('#crumbs').innerHTML = `<span>${esc(group)}</span>${page ? `<span class="sep">/</span><b>${esc(page)}</b>` : ''}`;
  }

  function highlight() {
    // Findings tabs (#/findings/IA/RESOLVED) keep their inbox link lit.
    const hash = (location.hash || '#/').replace(/^(#\/findings\/\w+)\/\w+$/, '$1/open');
    $$('#sidebar a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === hash));
    crumbs();
    $('#bell').classList.toggle('active', hash === '#/notifications');
  }

  async function reloadMeta() {
    S.meta = await API.get('/meta');
  }

  async function refreshBell() {
    try {
      const d = await API.get('/dashboard');
      S.counts = d;
      const b = $('#bellCount');
      b.textContent = d.unread;
      b.classList.toggle('hidden', !d.unread);
      const counts = { unread: d.unread, appr_ia: d.approvals.ia, appr_to: d.approvals.to, f_IA: d.findings.IA, f_TO: d.findings.TO, f_PO: d.findings.PO, f_SR: d.findings.SR, locked: d.findings.locked };
      $$('[data-badge]').forEach((el) => {
        const n = counts[el.dataset.badge] || 0;
        el.textContent = n;
        el.classList.toggle('hidden', !n);
      });
      return d;
    } catch (e) {
      return null;
    }
  }

  // `quiet` redraws the numbers in place (the once-a-minute refresh) without the loading placeholder.
  async function dashboard(quiet) {
    // The dashboard opens with a banner instead of a plain heading; the two
    // things people come here to start are right inside it.
    const canStart = has('REQUESTER') || has('RESOLVER');
    const head = `<div class="hero"><h1>Welcome back, ${esc(S.me.name.split(' ')[0])}</h1>
      <p>Adjustments and transfers are raised here, checked against Zoho, approved, and only then written. What needs your attention is below.</p>
      ${canStart ? `<div class="hero-actions"><a class="btn btn-plain" href="#/ia/new">${icon('plus')} New Adjustment</a><a class="btn btn-plain" href="#/to/new">${icon('swap')} New Transfer Order</a></div>` : ''}</div>`;
    const setView = quiet ? (html) => { $('#view').innerHTML = html; } : UI.setView;
    if (!quiet) setView(`${head}<p class="muted">Loading…</p>`);
    const d = await refreshBell();
    if (!d) { setView(`${head}<div class="alert bad">The dashboard could not be loaded. Refresh the page to try again.</div>`); return; }
    const canRequest = has('REQUESTER') || has('RESOLVER');
    // `tone`: 'alert' turns red and 'attn' amber, but only while the count is above zero.
    const stat = (href, n, label, tone, ic) => `<a class="stat${n ? (tone === true ? ' alert' : tone ? ` ${tone}` : '') : ' zero'}" href="${href}">
      <span class="stat-top"><span class="stat-label">${label}</span><span class="stat-ic">${icon(ic || 'list')}</span></span><b>${n}</b></a>`;
    setView(`${head}
      ${canRequest ? `<div class="section-head" style="margin-top:0"><h2>My requests</h2></div><div class="grid cols-3">
        ${stat('#/ia/mine', d.my.ia_pending, 'Adjustments waiting', 'attn', 'clock')}
        ${stat('#/ia/mine', d.my.ia_blocked, 'Adjustments blocked / draft', true, 'alert')}
        ${stat('#/ia/mine', d.my.ia_failed, 'Adjustments failed', true, 'xcircle')}
        ${stat('#/to/mine', d.my.to_pending, 'Transfers waiting / in transit', 'attn', 'truck')}
        ${stat('#/to/mine', d.my.to_blocked, 'Transfers blocked / draft', true, 'alert')}
        ${stat('#/to/mine', d.my.to_failed, 'Transfers failed', true, 'xcircle')}
      </div>` : ''}
      ${has('APPROVER') ? `<h2>Approvals</h2><div class="grid">${stat('#/ia/approval', d.approvals.ia, 'Adjustments to approve', 'attn', 'check')}${stat('#/to/approval', d.approvals.to, 'Transfers to approve', 'attn', 'check')}</div>` : ''}
      <h2>Open findings</h2><div class="grid">
        ${stat('#/findings/IA/open', d.findings.IA, 'IA inbox', '', 'inbox')}${stat('#/findings/TO/open', d.findings.TO, 'TO inbox', '', 'inbox')}
        ${stat('#/findings/PO/open', d.findings.PO, 'PO inbox', '', 'file')}${stat('#/findings/SR/open', d.findings.SR, 'SR inbox', '', 'undo')}
        ${stat('#/findings/SO/open', d.findings.SO, 'SO inbox', '', 'swap')}
        ${stat('#/locks', d.findings.locked, 'SKUs locked', true, 'lock')}
      </div>
      <h2>The numbers</h2>
      <div id="charts" class="chart-grid"><p class="muted">Loading charts…</p></div>`);
    drawCharts();
  }

  // The charts come second: the counts above are what people act on, and the
  // chart figures are one more Data Store pass, so a slow answer must not hold
  // the page back. A failure here leaves the dashboard standing.
  async function drawCharts() {
    const box = $('#charts');
    if (!box) return;
    let c;
    try { c = await API.get('/dashboard/charts'); } catch (e) {
      box.innerHTML = `<p class="muted">The charts could not be loaded. ${esc(e.message)}</p>`;
      return;
    }
    if (!$('#charts')) return; // the user moved on while it loaded
    const card = (title, sub, body) => `<div class="card chart-card"><h3>${title}</h3>${sub ? `<p class="chart-sub">${sub}</p>` : ''}${body}</div>`;
    const whName = (id) => (((S.meta && S.meta.warehouses) || []).find((w) => String(w.id) === String(id)) || {}).name || id;
    const reasonName = (code) => (((S.meta && S.meta.reasons) || []).find((r) => r.code === code) || {}).label || code;
    $('#charts').innerHTML = [
      card('Adjustments by status', `${c.totals.ia} in all`, Charts.donut(c.ia_status, { centreLabel: 'adjustments' })),
      card('Transfers by status', `${c.totals.to} in all`, Charts.donut(c.to_status, { centreLabel: 'transfers' })),
      card('Open findings by inbox', `${c.totals.findings_open} open of ${c.totals.findings_all}`, Charts.donut(c.findings_module, { centreLabel: 'open' })),
      card('Raised over the last 14 days', 'Adjustments and transfers, by the day they were created',
        Charts.columns(c.activity, [{ key: 'ia', name: 'Adjustments', colour: '#7c3aed' }, { key: 'to', name: 'Transfers', colour: '#22c55e' }])),
      card('Adjustments by reason', 'Which reason codes are actually used',
        Charts.bars((c.ia_reason || []).map((x) => ({ label: reasonName(x.label), value: x.value })))),
      card('Adjustments by warehouse', 'Where stock is being corrected',
        Charts.bars((c.ia_warehouse || []).map((x) => ({ label: whName(x.label), value: x.value })))),
      card('Open findings by type', 'What the Balance Audit keeps finding', Charts.bars(c.findings_type, { max: 8 })),
    ].join('');
  }

  async function notifications() {
    setView(`${pageHead('Notifications')}<p class="muted">Loading…</p>`);
    const { rows } = await API.get('/notifications');
    // "IA_PUSH_FAILED" reads as a red "Push failed"; the module prefix is already in the message.
    const kind = (type) => {
      const t = String(type || '').replace(/^(SAMPLE|IA|TO|PO|SR)_/, '');
      const tone = /FAIL|REJECT|BLOCK|LOCK|OVER|INTERRUPT/.test(t) ? 'FAILED' : /APPROVAL|NEED|DIGEST/.test(t) ? 'FLAG' : /VERIFIED|APPROVED|RECEIVED/.test(t) ? 'OK' : '';
      return `<span class="pill ${tone}">${esc(nice(t))}</span>`;
    };
    const body = rows.slice(0, 200).map((n) => `<tr class="clickable ${n.is_read === true || n.is_read === 'true' ? 'read' : 'unread'}" data-id="${esc(n.ROWID)}" data-ref="${esc(n.reference)}" title="Open ${esc(n.reference)}">
      <td class="nowrap">${dt(n.created_at)}</td><td>${kind(n.type)}</td><td>${esc(n.message)}</td></tr>`);
    const unread = rows.some((n) => !(n.is_read === true || n.is_read === 'true'));
    setView(`${pageHead('Notifications', { actions: `<button class="btn btn-ghost" id="readAll" type="button"${unread ? '' : ' disabled'}>Mark all as read</button>` })}
      ${table(['When', 'About', 'Message'], body, 'You are all caught up — no notifications.', 'Search notifications')}`);
    $('#readAll').addEventListener('click', async () => { await API.post('/notifications/read-all'); refreshBell(); notifications(); });
    // Opening a notification marks it read and goes to the request or finding it is about.
    $$('#view tr[data-id]').forEach((tr) => tr.addEventListener('click', async () => {
      try {
        if (tr.classList.contains('unread')) { await API.post(`/notifications/${tr.dataset.id}/read`); tr.className = 'clickable read'; refreshBell(); }
        const ref = tr.dataset.ref || '';
        const f = ref.match(/^Finding #(\d+)$/);
        if (f) { location.hash = `#/finding/${f[1]}`; return; }
        const hit = ref ? await API.get(`/lookup?ref=${encodeURIComponent(ref)}`) : {};
        if (hit.id) location.hash = `#/${hit.type}/${hit.id}`;
      } catch (e) {
        toast(e.message, true);
      }
    }));
  }

  // Once a minute: refresh the menu counts, tell an Approver about new work,
  // and redraw the dashboard when its numbers changed.
  async function tick() {
    const before = S.counts;
    const d = await refreshBell();
    if (!d || !before) return;
    const waiting = (x) => x.approvals.ia + x.approvals.to;
    if (waiting(d) > waiting(before)) toast('A new request is waiting for your approval.');
    const onDashboard = /^#?\/?$/.test(location.hash);
    if (onDashboard && $('#modal').classList.contains('hidden') && JSON.stringify(d) !== JSON.stringify(before)) dashboard(true);
  }

  // ---------- Router ----------
  const routes = [
    [/^#?\/?$/, () => dashboard()],
    [/^#\/notifications$/, () => notifications()],
    // "New" is a pop-up over the requester's own list, not a page of its own.
    [/^#\/(ia|to)\/new$/, async (m) => {
      history.replaceState(null, '', `#/${m[1]}/mine`);
      highlight();
      await RequestViews.list(m[1], 'mine');
      await RequestViews.form(m[1], null, null, true);
    }],
    [/^#\/(ia|to)\/new\/f\/(\d+)$/, (m) => RequestViews.form(m[1], null, m[2])],
    [/^#\/(ia|to)\/edit\/(\d+)$/, (m) => RequestViews.form(m[1], m[2])],
    [/^#\/(ia|to)\/(mine|approval|all)$/, (m) => RequestViews.list(m[1], m[2])],
    [/^#\/to\/open$/, () => RequestViews.openTransfers()],
    [/^#\/to\/(\d+)\/qr$/, (m) => ToQrViews.labels(m[1])],
    [/^#\/to\/(\d+)\/scan\/(sent|received)$/, (m) => ToQrViews.scan(m[1], m[2])],
    [/^#\/to\/(\d+)\/scan$/, (m) => ToQrViews.scan(m[1])],
    [/^#\/(ia|to)\/(\d+)$/, (m) => RequestViews.detail(m[1], m[2])],
    [/^#\/findings\/(IA|TO|PO|SR|SO)(?:\/(\w+))?$/, (m) => FindingViews.inbox(m[1], m[2])],
    [/^#\/finding\/(\d+)$/, (m) => FindingViews.detail(m[1])],
    [/^#\/locks$/, () => FindingViews.locks()],
    [/^#\/admin\/(users|warehouses|reasons|settings|health)$/, (m) => AdminViews[m[1]]()],
  ];

  async function route() {
    $('#side').classList.remove('open');
    if (!$('#modal').classList.contains('hidden')) UI.closeModal();
    highlight();
    const hash = location.hash || '#/';
    for (const [re, fn] of routes) {
      const m = hash.match(re);
      if (m) {
        try {
          await fn(m);
        } catch (e) {
          setView(`<div class="alert bad">${esc(e.message)}</div>`);
        }
        return;
      }
    }
    setView('<div class="alert warn">Page not found.</div>');
  }

  async function start() {
    // Light or dark look; the choice is remembered on this computer.
    const themeBtn = $('#themeBtn');
    const paintTheme = () => { themeBtn.innerHTML = icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'); };
    themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('is.theme', next); } catch (e) { /* private window */ }
      paintTheme();
    });
    paintTheme();
    $('#menuBtn').innerHTML = icon('menu');
    $('#bellIcon').innerHTML = icon('bell');
    $('#menuBtn').addEventListener('click', () => $('#side').classList.toggle('open'));
    $('#scrim').addEventListener('click', () => $('#side').classList.remove('open'));
    $('#logoutBtn').addEventListener('click', async () => {
      try { localStorage.removeItem('previewKey'); } catch (e) { /* ignore */ }
      try { await API.post('/auth/logout'); } catch (e) { /* ignore, redirect anyway */ }
      location.href = API.LOGIN_URL;
    });
    try {
      S.me = (await API.get('/me')).user;
    } catch (e) {
      setView(`<div class="alert bad">${esc(e.message)}</div>`);
      return;
    }
    if (S.me.preview) {
      // Preview login has no real accounts, so offer a second person for approvals.
      const sw = $('#switchBtn');
      sw.classList.remove('hidden');
      sw.addEventListener('click', () => {
        try { localStorage.setItem('previewAs', S.me.id === 'preview-2' ? '1' : '2'); } catch (e) { /* storage off */ }
        location.reload();
      });
    }
    $('#userName').textContent = S.me.name;
    $('#userAvatar').textContent = S.me.name.split(/\s+/).map((w) => w.charAt(0)).join('').slice(0, 2).toUpperCase();
    $('#userRoles').textContent = S.me.roles.map((r) => r.charAt(0) + r.slice(1).toLowerCase()).join(' · ') || 'No role yet';
    if (!S.me.active || !S.me.roles.length) {
      setView(`${pageHead('Welcome')}<div class="alert warn">You are logged in as <b>${esc(S.me.email)}</b>, but you have no role yet. Ask the Admin to assign you a role (Requester, Approver, Resolver or Admin).</div>`);
      return;
    }
    await reloadMeta();
    sidebar();
    window.addEventListener('hashchange', route);
    route();
    if (!/^#?\/?$/.test(location.hash)) refreshBell(); // the dashboard loads the counts itself
    setInterval(tick, 60000);
  }

  window.App = { reloadMeta };
  document.addEventListener('DOMContentLoaded', start);
})();
