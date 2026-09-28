/* Router, sidebar, dashboard and notifications. */
(function () {
  const { S, esc, $, $$, pill, dt, has, setView, toast, table } = UI;

  function sidebar() {
    const link = (href, text) => `<a href="${href}">${text}</a>`;
    const canRequest = has('REQUESTER') || has('RESOLVER');
    const parts = ['<h4>Home</h4>', link('#/', 'Dashboard'), link('#/notifications', 'Notifications')];
    parts.push('<h4>Inventory Adjustment</h4>');
    if (canRequest) parts.push(link('#/ia/new', '+ New Adjustment'), link('#/ia/mine', 'My Requests'));
    if (has('APPROVER')) parts.push(link('#/ia/approval', 'Approval Queue'), link('#/ia/all', 'All Adjustments'));
    parts.push(link('#/findings/IA/open', 'Findings Inbox'));
    parts.push('<h4>Transfer Order</h4>');
    if (canRequest) parts.push(link('#/to/new', '+ New Transfer Order'), link('#/to/mine', 'My Transfer Orders'));
    if (has('APPROVER')) parts.push(link('#/to/approval', 'Approval Queue'), link('#/to/all', 'All Transfer Orders'));
    parts.push(link('#/to/open', 'Open Transfers'), link('#/findings/TO/open', 'Findings Inbox'));
    parts.push('<h4>Corrections</h4>', link('#/findings/PO/open', 'Purchase Order Findings'), link('#/findings/SR/open', 'Sales Return Findings'), link('#/locks', 'Locked SKUs'));
    if (has('ADMIN')) {
      parts.push('<h4>Admin</h4>', link('#/admin/users', 'Users &amp; Roles'), link('#/admin/warehouses', 'Warehouses'), link('#/admin/reasons', 'Reason Codes'),
        link('#/admin/settings', 'Settings'), link('#/admin/health', 'System Health'));
    }
    $('#sidebar').innerHTML = parts.join('');
  }

  function highlight() {
    $$('#sidebar a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === location.hash || (location.hash === '' && a.getAttribute('href') === '#/')));
  }

  async function reloadMeta() {
    S.meta = await API.get('/meta');
  }

  async function refreshBell() {
    try {
      const d = await API.get('/dashboard');
      const b = $('#bellCount');
      b.textContent = d.unread;
      b.classList.toggle('hidden', !d.unread);
      return d;
    } catch (e) {
      return null;
    }
  }

  async function dashboard() {
    setView('<h1>Dashboard</h1><p class="muted">Loading…</p>');
    const d = await refreshBell();
    if (!d) return;
    const stat = (href, n, label, alert) => `<a class="stat${alert && n ? ' alert' : ''}" href="${href}"><b>${n}</b><span>${label}</span></a>`;
    setView(`<h1>Dashboard</h1>
      <p class="muted">Hello ${esc(S.me.name)} — roles: ${S.me.roles.map((r) => pill(r)).join(' ')}</p>
      <h2>My requests</h2><div class="grid">
        ${stat('#/ia/mine', d.my.ia_pending, 'Adjustments waiting')}
        ${stat('#/ia/mine', d.my.ia_blocked, 'Adjustments blocked / draft', true)}
        ${stat('#/ia/mine', d.my.ia_failed, 'Adjustments failed', true)}
        ${stat('#/to/mine', d.my.to_pending, 'Transfers waiting / in transit')}
        ${stat('#/to/mine', d.my.to_blocked, 'Transfers blocked / draft', true)}
        ${stat('#/to/mine', d.my.to_failed, 'Transfers failed', true)}
      </div>
      ${has('APPROVER') ? `<h2>Approvals</h2><div class="grid">${stat('#/ia/approval', d.approvals.ia, 'Adjustments to approve', true)}${stat('#/to/approval', d.approvals.to, 'Transfers to approve', true)}</div>` : ''}
      <h2>Open findings</h2><div class="grid">
        ${stat('#/findings/IA/open', d.findings.IA, 'IA inbox')}${stat('#/findings/TO/open', d.findings.TO, 'TO inbox')}
        ${stat('#/findings/PO/open', d.findings.PO, 'PO inbox')}${stat('#/findings/SR/open', d.findings.SR, 'SR inbox')}
        ${stat('#/locks', d.findings.locked, 'SKUs locked', true)}
      </div>`);
  }

  async function notifications() {
    setView('<h1>Notifications</h1><p class="muted">Loading…</p>');
    const { rows } = await API.get('/notifications');
    const body = rows.slice(0, 200).map((n) => `<tr style="${n.is_read === true || n.is_read === 'true' ? 'opacity:.6' : 'font-weight:600'}">
      <td>${dt(n.created_at)}</td><td>${pill(n.type)}</td><td>${esc(n.message)}</td><td class="small">${esc(n.reference)}</td></tr>`);
    setView(`<h1>Notifications</h1><div class="actions" style="margin:0 0 12px"><button class="btn btn-ghost" id="readAll">Mark all as read</button></div>
      ${table(['When', 'Type', 'Message', 'Reference'], body, 'No notifications.')}`);
    $('#readAll').addEventListener('click', async () => { await API.post('/notifications/read-all'); refreshBell(); notifications(); });
  }

  // ---------- Router ----------
  const routes = [
    [/^#?\/?$/, () => dashboard()],
    [/^#\/notifications$/, () => notifications()],
    [/^#\/(ia|to)\/new$/, (m) => RequestViews.form(m[1])],
    [/^#\/(ia|to)\/new\/f\/(\d+)$/, (m) => RequestViews.form(m[1], null, m[2])],
    [/^#\/(ia|to)\/edit\/(\d+)$/, (m) => RequestViews.form(m[1], m[2])],
    [/^#\/(ia|to)\/(mine|approval|all)$/, (m) => RequestViews.list(m[1], m[2])],
    [/^#\/to\/open$/, () => RequestViews.openTransfers()],
    [/^#\/(ia|to)\/(\d+)$/, (m) => RequestViews.detail(m[1], m[2])],
    [/^#\/findings\/(IA|TO|PO|SR)(?:\/(\w+))?$/, (m) => FindingViews.inbox(m[1], m[2])],
    [/^#\/finding\/(\d+)$/, (m) => FindingViews.detail(m[1])],
    [/^#\/locks$/, () => FindingViews.locks()],
    [/^#\/admin\/(users|warehouses|reasons|settings|health)$/, (m) => AdminViews[m[1]]()],
  ];

  async function route() {
    $('#sidebar').classList.remove('open');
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
    $('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
    $('#logoutBtn').addEventListener('click', () => {
      try {
        if (window.catalyst && catalyst.auth && catalyst.auth.signOut) { catalyst.auth.signOut(`${location.origin}/app/index.html`); return; }
      } catch (e) { /* fall through */ }
      location.href = API.LOGIN_URL;
    });
    try {
      S.me = (await API.get('/me')).user;
    } catch (e) {
      setView(`<div class="alert bad">${esc(e.message)}</div>`);
      return;
    }
    $('#userName').textContent = S.me.name;
    if (!S.me.active || !S.me.roles.length) {
      setView(`<h1>Welcome</h1><div class="alert warn">You are logged in as <b>${esc(S.me.email)}</b>, but you have no role yet. Ask the Admin to assign you a role (Requester, Approver, Resolver or Admin).</div>`);
      return;
    }
    await reloadMeta();
    sidebar();
    window.addEventListener('hashchange', route);
    route();
    setInterval(refreshBell, 60000);
  }

  window.App = { reloadMeta };
  document.addEventListener('DOMContentLoaded', start);
})();
