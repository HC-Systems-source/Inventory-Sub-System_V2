/* Small UI helpers shared by all views. */
(function () {
  const S = { me: null, meta: null };

  const esc = (v) => String(v === undefined || v === null ? '' : v)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  // Line icons (24×24 paths), drawn with the current text colour.
  const ICONS = {
    home: 'M3 11l9-8 9 8M5 10v10h14V10',
    bell: 'M6 9a6 6 0 0112 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 004 0',
    plus: 'M12 5v14M5 12h14',
    list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    check: 'M9 12l2 2 4-4M12 21a9 9 0 100-18 9 9 0 000 18z',
    layers: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5',
    inbox: 'M3 13h5l1 3h6l1-3h5M5 5h14l2 8v6H3v-6l2-8z',
    truck: 'M2 6h11v10H2zM13 9h5l3 3v4h-8M6.5 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM17.5 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3z',
    swap: 'M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7',
    lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3',
    file: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6',
    undo: 'M4 8h10a5 5 0 010 10H8M4 8l4-4M4 8l4 4',
    users: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.5a3.5 3.5 0 010 6.5M18 14.5a6.5 6.5 0 013.5 5.5',
    building: 'M4 21V9l8-5 8 5v12M4 21h16M9 21v-6h6v6',
    tag: 'M3 12V4h8l10 10-8 8L3 12zM7.5 8h.01',
    sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M16 4v4M10 10v4M18 16v4',
    activity: 'M3 12h4l3-8 4 16 3-8h4',
    search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM21 21l-5-5',
    menu: 'M4 6h16M4 12h16M4 18h16',
    moon: 'M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z',
    sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M6 6L4.6 4.6M19.4 19.4L18 18M18 6l1.4-1.4M4.6 19.4L6 18M16 12a4 4 0 11-8 0 4 4 0 018 0z',
    alert: 'M12 9v4M12 17h.01M10.3 4.3L2.6 18a2 2 0 001.7 3h15.4a2 2 0 001.7-3L13.7 4.3a2 2 0 00-3.4 0z',
    clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
    xcircle: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9 9l6 6M15 9l-6 6',
    clipboard: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2M9 14l2 2 4-4',
  };
  const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name] || ''}"/></svg>`;

  // Status chip: "PENDING_APPROVAL" reads as "Pending approval"; short codes (IA, TO, OK) stay as they are.
  const pillText = (s) => (s.length <= 3 ? s : s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' '));
  // `label`, when given, overrides the text shown (the class/colour still
  // comes from the raw status) -- used to match Zoho's own wording for a
  // status that means something different to Zoho than the generic text would say.
  const pill = (status, label) => `<span class="pill ${esc(status)}">${esc(label || pillText(String(status || '')))}</span>`;
  const dt = (v) => (v ? esc(String(v).slice(0, 16).replace('T', ' ')) : '');

  // "CREATE_TRANSFER" / "age_days" -> "Create transfer" / "Age days".
  const nice = (code) => { const t = String(code || '').replace(/_/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase(); };
  // Catalyst row IDs are 18 digits; show the last 6 and keep the full one on hover.
  const shortId = (id) => `<span title="Full ID ${esc(id)}">#${esc(String(id).slice(-6))}</span>`;

  // Evidence, payloads and responses are stored as JSON. Show them as a plain
  // sentence plus a short list of facts, never as raw code.
  function plain(v) {
    if (v === null || v === undefined || v === '') return '—';
    if (v === true) return 'Yes';
    if (v === false) return 'No';
    if (Array.isArray(v)) return v.map(plain).join(v.some((x) => x && typeof x === 'object') ? '; ' : ', ') || '—';
    if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${nice(k)}: ${plain(x)}`).join(', ');
    return String(v);
  }
  // Facts as a tidy two-column list: one field per row, empty fields and
  // Zoho's housekeeping fields left out, lists (line items, comments) as
  // their own indented blocks.
  const NOISE = /^(lock_|locked_|custom_field|tags$|documents$|item_order$|is_restricted_view$)|_formatted$|photo_url$|_hash$/;
  const blank = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.values(v).some((x) => !blank(x)));
  const scalar = (v) => (v === true ? 'Yes' : v === false ? 'No' : String(v));
  function facts(obj) {
    const rows = [];
    const blocks = [];
    for (const [k, v] of Object.entries(obj || {})) {
      if (blank(v) || NOISE.test(k)) continue;
      if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) {
        v.forEach((item, i) => blocks.push(`<div class="tech-block"><div class="tech-sub">${esc(nice(k))}${v.length > 1 ? ` ${i + 1} of ${v.length}` : ''}</div>${typeof item === 'object' && item ? facts(item) : esc(scalar(item))}</div>`));
      } else if (typeof v === 'object' && !Array.isArray(v)) {
        blocks.push(`<div class="tech-block"><div class="tech-sub">${esc(nice(k))}</div>${facts(v)}</div>`);
      } else {
        rows.push(`<dt>${esc(nice(k))}</dt><dd>${esc(Array.isArray(v) ? v.map(scalar).join(', ') : scalar(v))}</dd>`);
      }
    }
    return `${rows.length ? `<dl class="tech">${rows.join('')}</dl>` : ''}${blocks.join('')}`;
  }
  function evidence(raw, emptyText) {
    let data = raw;
    if (typeof raw === 'string') { try { data = JSON.parse(raw); } catch (e) { data = raw; } }
    if (data === null || data === undefined || data === '') return `<span class="muted">${esc(emptyText || '—')}</span>`;
    if (typeof data !== 'object') return `<div class="ev"><p>${esc(plain(data))}</p></div>`;
    if (Array.isArray(data)) return `<div class="ev">${facts({ items: data }) || `<p>${esc(plain(data))}</p>`}</div>`;
    const { message, ...rest } = data;
    const list = facts(rest);
    if (!message && !list) return `<span class="muted">${esc(emptyText || '—')}</span>`;
    return `<div class="ev">${message ? `<p>${esc(plain(message))}</p>` : ''}${list}</div>`;
  }
  const has = (role) => !!(S.me && S.me.roles.includes(role));

  // Views print this while they fetch; it is shown as a shimmer placeholder.
  const LOADING = '<p class="muted">Loading…</p>';
  const SKELETON = '<div class="skeleton" aria-label="Loading"><i></i><i></i><i></i><i></i></div>';
  function setView(html) {
    $('#view').innerHTML = html.replace(LOADING, SKELETON);
    window.scrollTo(0, 0);
  }

  // Search box above a table (see table()): hides the rows that do not contain the text.
  document.addEventListener('input', (e) => {
    if (!e.target.classList || !e.target.classList.contains('table-filter')) return;
    const tools = e.target.closest('.table-tools');
    const wrap = tools.nextElementSibling;
    const text = e.target.value.trim().toLowerCase();
    const rows = $$('tbody tr:not(.no-match-row)', wrap);
    let shown = 0;
    rows.forEach((tr) => {
      // A row hidden by the status filter (see statusBar) stays hidden whatever is typed.
      const hit = !tr.classList.contains('status-out') && (!text || tr.textContent.toLowerCase().includes(text) || $$('input:not([type="checkbox"])', tr).some((i) => i.value.toLowerCase().includes(text)));
      tr.classList.toggle('filtered-out', !hit);
      if (hit) shown += 1;
    });
    $('.table-count', tools).textContent = shown < rows.length ? `${shown} of ${rows.length}` : `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`;
    $('.no-match-row', wrap).classList.toggle('hidden', shown > 0);
  });

  let toastTimer;
  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `toast${bad ? ' bad' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), bad ? 8000 : 4000);
  }

  // Page title row: title (+ optional pills) on the left, action buttons on the right.
  // `title`, `actions` and `back` are HTML; `sub` is HTML help text.
  function pageHead(title, { sub, actions, back } = {}) {
    return `${back ? `<a class="back" href="${back[0]}"><span aria-hidden="true">&larr;</span> ${esc(back[1])}</a>` : ''}
      <div class="page-head"><div><h1>${title}</h1>${sub ? `<p class="page-sub">${sub}</p>` : ''}</div>
      ${actions ? `<div class="page-actions">${actions}</div>` : ''}</div>`;
  }

  const req = '<span class="req" title="Required">*</span>';
  const check = (cls, label, checked, value) => `<label class="check"><input type="checkbox" class="${cls}"${value ? ` value="${esc(value)}"` : ''}${checked ? ' checked' : ''}>${esc(label)}</label>`;

  let onModalClose = null;
  function modal(html, size) {
    const box = $('#modalBox');
    box.className = `modal-box${size ? ` ${size}` : ''}`;
    box.innerHTML = html;
    $('#modal').classList.remove('hidden');
    return box;
  }
  function closeModal() {
    $('#modal').classList.add('hidden');
    delete $('#modalBox').dataset.sticky;
    const fn = onModalClose;
    onModalClose = null;
    if (fn) fn();
  }
  // A "sticky" dialog (a form being filled in) only closes through its own buttons.
  const sticky = () => !!$('#modalBox').dataset.sticky;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').classList.contains('hidden') && !sticky()) closeModal(); });
  document.addEventListener('mousedown', (e) => { if (e.target.id === 'modal' && !sticky()) closeModal(); });

  // Dialog with a title, a body, Cancel and one confirm button. `onOk(box)`
  // may throw: the message is shown inside the dialog and it stays open.
  function formModal({ title, body, okText, okClass, size, onOk, onClose }) {
    const box = modal(`<div class="modal-head"><h2>${esc(title)}</h2><button class="modal-x" type="button" aria-label="Close">×</button></div>
      <div class="modal-body">${body}<div class="alert bad form-error hidden"></div></div>
      <div class="modal-foot"><button class="btn btn-plain m-cancel" type="button">Cancel</button>
      <button class="btn ${okClass || ''} m-ok" type="button">${esc(okText || 'Save')}</button></div>`, size || 'sm');
    onModalClose = onClose || null;
    $('.modal-x', box).addEventListener('click', closeModal);
    $('.m-cancel', box).addEventListener('click', closeModal);
    const ok = $('.m-ok', box);
    ok.addEventListener('click', async () => {
      const err = $('.form-error', box);
      err.classList.add('hidden');
      ok.disabled = true;
      try {
        await onOk(box);
        onModalClose = null;
        closeModal();
      } catch (e) {
        err.textContent = e.message;
        err.classList.remove('hidden');
      } finally {
        ok.disabled = false;
      }
    });
    const first = $('input:not([type="checkbox"]), textarea, select', box);
    if (first) first.focus(); else ok.focus();
    return box;
  }

  // Yes/no question, optionally with a notes box. Resolves to the text (or
  // true when there is no notes box) on confirm, and to null on cancel.
  function ask({ title, text, okText, okClass, input, required, value }) {
    return new Promise((resolve) => {
      formModal({
        title, okText: okText || 'Confirm', okClass,
        body: `${text ? `<p>${esc(text)}</p>` : ''}${input ? `<label>${esc(input)}${required ? ` ${req}` : ''}</label><textarea class="m-input">${esc(value || '')}</textarea>` : ''}`,
        onOk: (box) => {
          if (!input) { resolve(true); return; }
          const v = $('.m-input', box).value.trim();
          if (required && !v) throw new Error(`${input} is required.`);
          resolve(v);
        },
        onClose: () => resolve(null),
      });
    });
  }

  // Runs an async action with a disabled button + error toast.
  async function act(btn, fn) {
    if (btn) btn.disabled = true;
    try {
      return await fn();
    } catch (e) {
      toast(e.message, true);
      return undefined;
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function whName(id) {
    const w = (S.meta && S.meta.warehouses || []).find((x) => String(x.id) === String(id));
    return w ? w.name : id || '';
  }

  function warehouseOptions(selected, onlyActive = true) {
    const list = (S.meta && S.meta.warehouses || []).filter((w) => !onlyActive || w.active || String(w.id) === String(selected));
    return `<option value="">— choose —</option>${list.map((w) => `<option value="${esc(w.id)}" ${String(w.id) === String(selected) ? 'selected' : ''}>${esc(w.name)}${w.bin_tracked ? ' (bins)' : ''}</option>`).join('')}`;
  }

  function reasonOptions(module, selected) {
    const list = (S.meta && S.meta.reasons || []).filter((r) => r.module === module);
    return `<option value="">— choose —</option>${list.map((r) => `<option value="${esc(r.code)}" ${r.code === selected ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}`;
  }
  const reason = (module, code) => (S.meta && S.meta.reasons || []).find((r) => r.module === module && r.code === code);

  // Guardrail result box shown after submit. A request that can no longer be
  // submitted again (cancelled, rejected, already in Zoho) is told what stopped
  // it, not to fix it: blockTitle carries that wording.
  // showPending=false hides the Needs-approval/Warnings banners — for a request
  // already past PENDING_APPROVAL, a decision has already been made, so the
  // last check's "needs approval" is history, not something still waiting.
  function checkBox(check, blockTitle, { showPending = true } = {}) {
    if (!check) return '';
    const s = check.summary || check;
    const part = (cls, title, items) => (items && items.length ? `<div class="alert ${cls}"><b>${title}</b><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '');
    return part('bad', blockTitle || 'Blocked — fix these and submit again:', s.blocks)
      + (showPending ? part('warn', 'Needs approval:', s.approvals) : '')
      + (showPending ? part('warn', 'Warnings (FLAG):', s.flags) : '');
  }

  // Status summary above a list: one button per status with its count, in the
  // order a request moves through them. Clicking one shows only those rows.
  // Rows need data-status; the list must use table(..., search).
  const STATUS_ORDER = ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL', 'APPROVED', 'PUSHED', 'RECEIPT_REVIEW', 'VERIFIED', 'TRANSFERRED', 'PUSH_FAILED', 'VERIFY_FAILED', 'REJECTED', 'CANCELLED'];
  function statusBar(statuses, labels) {
    const count = {};
    statuses.forEach((s) => { count[s] = (count[s] || 0) + 1; });
    const keys = Object.keys(count).sort((a, b) => ((STATUS_ORDER.indexOf(a) + 1) || 99) - ((STATUS_ORDER.indexOf(b) + 1) || 99));
    if (keys.length < 2) return '';
    return `<div class="status-bar" role="group" aria-label="Filter by status"><button type="button" class="status-chip active" data-status="">All <b>${statuses.length}</b></button>${
      keys.map((k) => `<button type="button" class="status-chip" data-status="${esc(k)}"><span class="pill ${esc(k)}">${esc((labels && labels[k]) || pillText(k))}</span> <b>${count[k]}</b></button>`).join('')}</div>`;
  }
  document.addEventListener('click', (e) => {
    const chip = e.target.closest ? e.target.closest('.status-chip') : null;
    if (!chip) return;
    const bar = chip.parentNode;
    $$('.status-chip', bar).forEach((c) => c.classList.toggle('active', c === chip));
    const want = chip.dataset.status;
    $$('#view tbody tr[data-status]').forEach((tr) => tr.classList.toggle('status-out', !!want && tr.dataset.status !== want));
    const box = $('#view .table-filter');
    if (box) box.dispatchEvent(new Event('input', { bubbles: true })); // recount, and keep any typed search
  });

  function table(headers, rows, emptyText, search) {
    if (!rows.length) return `<div class="card empty"><span class="empty-ic">${icon('inbox')}</span>${esc(emptyText || 'Nothing here.')}</div>`;
    // A header may be [text, className] to align its column.
    const th = (h) => (Array.isArray(h) ? `<th class="${h[1]}">${esc(h[0])}</th>` : `<th>${esc(h)}</th>`);
    // `search` is the placeholder of an optional search box above the table.
    const tools = search ? `<div class="table-tools"><div class="table-search">${icon('search')}<input class="table-filter" type="search" placeholder="${esc(search)}" aria-label="${esc(search)}"></div>
      <span class="table-count">${rows.length} ${rows.length === 1 ? 'row' : 'rows'}</span></div>` : '';
    const noMatch = search ? `<tr class="no-match-row hidden"><td class="no-match" colspan="${headers.length}">No rows match your search.</td></tr>` : '';
    return `${tools}<div class="table-wrap"><table><thead><tr>${headers.map(th).join('')}</tr></thead><tbody>${rows.join('')}${noMatch}</tbody></table></div>`;
  }

  // Item search box: calls onPick({item_id, sku, name}).
  function attachItemPicker(input, onPick) {
    let timer;
    const box = document.createElement('div');
    box.className = 'item-results hidden';
    input.parentNode.appendChild(box);
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const text = input.value.trim();
      if (text.length < 2) { box.classList.add('hidden'); return; }
      timer = setTimeout(async () => {
        try {
          const { items } = await API.get(`/zoho/items?search=${encodeURIComponent(text)}`);
          box.innerHTML = items.length
            ? items.map((i, n) => `<div class="pick" data-n="${n}"><b>${esc(i.sku || '—')}</b><span>${esc(i.name)}</span></div>`).join('')
            : '<div class="muted">No items found</div>';
          box.classList.remove('hidden');
          $$('[data-n]', box).forEach((d) => d.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const it = items[Number(d.dataset.n)];
            input.value = it.name || it.sku; // the SKU has its own column
            box.classList.add('hidden');
            onPick(it);
          }));
        } catch (e) {
          toast(e.message, true);
        }
      }, 300);
    });
    input.addEventListener('blur', () => setTimeout(() => box.classList.add('hidden'), 150));
  }

  window.UI = { S, esc, $, $$, icon, pill, dt, nice, shortId, evidence, facts, statusBar, has, setView, toast, modal, closeModal, formModal, ask, pageHead, req, check, act, whName, warehouseOptions, reasonOptions, reason, checkBox, table, attachItemPicker };
})();
