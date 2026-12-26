/* Inventory Adjustment (IA) and Transfer Order (TO) screens. */
(function () {
  const { S, esc, $, $$, pill, dt, nice, shortId, facts, statusBar, has, setView, toast, modal, closeModal, ask, formModal, pageHead, req, act, whName, warehouseOptions, reasonOptions, reason, checkBox, table, attachItemPicker } = UI;

  const NAMES = { ia: 'Inventory Adjustment', to: 'Transfer Order' };
  // Transfer Order status wording matched to Zoho's own Transfer Order screen
  // (Pending Approval / In Transit / Transferred) plus our own extra step
  // (For review, while a receipt claim waits on an Approver) — only for TO;
  // an Inventory Adjustment's PUSHED means something different (awaiting
  // IA-7 verification, not "in transit"), so it keeps the generic wording.
  const TO_LABELS = { PUSHED: 'In transit', RECEIPT_REVIEW: 'For review' };
  const toLabel = (mod, status) => (mod === 'to' ? TO_LABELS[status] : undefined);

  // ---------- Lists ----------
  async function list(mod, scope) {
    const titles = { mine: `My ${NAMES[mod]}s`, approval: `${NAMES[mod]} — Approval Queue`, all: `All ${NAMES[mod]}s` };
    const canRequest = has('REQUESTER') || has('RESOLVER');
    const head = pageHead(titles[scope], {
      sub: scope === 'approval' ? 'Requests waiting for an Approver. Your own submissions never appear here.' : '',
      actions: scope === 'mine' && canRequest ? `<button class="btn" id="newReq" type="button">+ New ${NAMES[mod]}</button>` : '',
    });
    setView(`${head}<p class="muted">Loading…</p>`);
    const { rows } = await API.get(`/${mod}/requests?scope=${scope}`);
    const body = rows.map((r) => `<tr class="clickable" data-go="#/${mod}/${r.ROWID}" data-status="${esc(r.status)}">
      <td><b>${esc(r.request_no)}</b></td><td>${pill(r.status, toLabel(mod, r.status))}</td>
      <td>${mod === 'ia' ? esc(whName(r.warehouse_id)) : `${esc(whName(r.source_wh))} → ${esc(whName(r.dest_wh))}`}</td>
      <td>${esc((reason(mod.toUpperCase(), r.reason_code) || {}).label || r.reason_code)}</td>
      <td>${esc(r.submitter_name)}</td><td class="nowrap">${dt(r.submitted_at || r.created_at)}</td></tr>`);
    setView(`${head}${statusBar(rows.map((r) => r.status), mod === 'to' ? TO_LABELS : undefined)}
      ${table(['Request', 'Status', mod === 'ia' ? 'Warehouse' : 'Route', 'Reason', 'Submitted by', 'Submitted'], body, scope === 'approval' ? 'Nothing is waiting for your approval.' : 'No requests yet.', 'Search by number, status, warehouse, person…')}`);
    $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
    const newBtn = $('#newReq');
    if (newBtn) newBtn.addEventListener('click', () => act(newBtn, () => form(mod, null, null, true)));
  }

  async function openTransfers() {
    const head = pageHead('Open Transfers', { sub: 'Transfers still pending or in transit. TO-6 lists anything older than the threshold as an open item.' });
    setView(`${head}<p class="muted">Loading…</p>`);
    const { all, rows: overdue } = await API.get('/to/open');
    const overdueIds = new Set(overdue.map((r) => String(r.ROWID)));
    const since = (r) => String(r.pushed_at || r.submitted_at || r.created_at || '');
    const body = all.slice().sort((a, b) => since(a).localeCompare(since(b))).map((r) => {
      const o = overdue.find((x) => String(x.ROWID) === String(r.ROWID));
      return `<tr class="clickable" data-go="#/to/${r.ROWID}" data-status="${esc(r.status)}"><td><b>${esc(r.request_no)}</b></td><td>${pill(r.status, TO_LABELS[r.status])}</td>
      <td>${esc(whName(r.source_wh))} → ${esc(whName(r.dest_wh))}</td><td>${esc(r.submitter_name)}</td>
      <td class="nowrap">${dt(r.pushed_at || r.submitted_at)}</td><td>${overdueIds.has(String(r.ROWID)) ? `<span class="pill LOCK">${Math.floor(o.age_days)} days — overdue (TO-6)</span>` : ''}</td></tr>`;
    });
    setView(`${head}${statusBar(all.map((r) => r.status), TO_LABELS)}
      ${table(['Transfer', 'Status', 'Route', 'Requester', 'Since', 'Age'], body, 'No open transfers.', 'Search transfers')}`);
    $$('[data-go]').forEach((tr) => tr.addEventListener('click', () => { location.hash = tr.dataset.go; }));
  }

  // ---------- Form (new / edit / corrective) ----------
  const blankLine = (mod) => (mod === 'ia'
    ? { item_id: '', sku: '', item_name: '', qty: '', bin_id: '', bin_qty: '' }
    : { item_id: '', sku: '', item_name: '', qty: '', source_bin: '', dest_bin: '' });

  // ---- Small conveniences kept in this browser only (never sent to the server) ----
  const store = {
    get(key) { try { return JSON.parse(localStorage.getItem(`is.${key}`) || 'null'); } catch (e) { return null; } },
    set(key, value) { try { if (value === null) localStorage.removeItem(`is.${key}`); else localStorage.setItem(`is.${key}`, JSON.stringify(value)); } catch (e) { /* storage off */ } },
  };
  const activeWarehouses = () => S.meta.warehouses.filter((w) => w.active);
  // Today on this computer's clock (not UTC, which is yesterday here until 08:00).
  const todayLocal = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  // The Account / Branch / Sub-reason dropdowns an Admin set up in Settings.
  const iaFields = () => (S.meta && S.meta.ia_fields) || { accounts: [], branches: [], sub_reasons: [], sub_reason_so_value: '', allow_value_adjustment: false };
  const toFields = () => (S.meta && S.meta.to_fields) || { sub_reasons: [], sub_reason_so_value: '' };
  const pickOptions = (list, selected) => `<option value="">— choose —</option>${list.map((v) => `<option value="${esc(v)}" ${String(v) === String(selected || '') ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
  // Header fields that travel with a request: restored draft, copy as new.
  const HEADER_KEYS = ['warehouse_id', 'source_wh', 'dest_wh', 'reason_code', 'reference_no', 'notes', 'so_number', 'sub_reason', 'account_label', 'branch', 'adjustment_type', 'adjustment_date', 'transfer_date'];
  const pickHeader = (h) => Object.fromEntries(HEADER_KEYS.map((k) => [k, h[k]]).filter(([, v]) => v !== undefined));
  const hasContent = (st) => !!(st.header.reason_code || st.header.reference_no || st.header.notes
    || st.header.sub_reason || st.header.account_label || st.header.branch || st.header.so_number
    || st.lines.some((l) => l.item_id));


  // The reason is never guessed from history — it is part of the audit trail (IA-2 / TO-3).
  // A new form starts with "— choose —" in every dropdown. The warehouse is not
  // carried over from the last request (the user asked for this on 2026-10-02):
  // an adjustment or transfer must never land in a warehouse nobody picked.
  // Both forms carry their own date; they just store it under different names.
  const dateKey = (mod) => (mod === 'ia' ? 'adjustment_date' : 'transfer_date');
  function applyDefaults(st) {
    st.prefilled = false;
    // The date starts on today, the way the Zoho screens do.
    st.header[dateKey(st.mod)] = st.header[dateKey(st.mod)] || todayLocal();
    if (st.mod === 'ia') st.header.adjustment_type = st.header.adjustment_type || 'quantity';
  }
  // A new request is dated today. A copy of an older request, or a draft typed
  // yesterday and restored now, must not keep that older date — it is the date
  // the adjustment is posted with in Zoho.
  function freshDate(st) {
    if (st.id) return;
    const key = dateKey(st.mod);
    const today = todayLocal();
    if (!st.header[key] || String(st.header[key]) < today) st.header[key] = today;
  }
  function rememberChoices(st) {
    store.set(`last.${st.mod}`, null); // clears what earlier versions remembered
    store.set(`unsaved.${st.mod}`, null);
  }
  // A new request that was typed but never saved is kept here, so a closed tab does not lose it.
  function keepUnsaved(st) {
    if (!st.popup || st.id) return;
    st.unsaved = null; // typing a new request replaces the older unfinished one
    const banner = $('#f-restore');
    if (banner) banner.remove();
    store.set(`unsaved.${st.mod}`, hasContent(st) ? { at: new Date().toISOString(), header: pickHeader(st.header), lines: st.lines } : null);
  }

  // ---- Stock on Hand next to each line (read from Zoho, cached while the form is open) ----
  const stockKey = (itemId, wh) => `${itemId}|${wh}`;
  function stockHint(st, l) {
    const h = st.header;
    if (!l || !l.item_id) return '';
    const q = Number(l.qty) || 0;
    const at = (wh) => st.stock[stockKey(l.item_id, wh)];
    const pending = (v) => v === undefined;
    if (st.mod === 'ia') {
      if (!h.warehouse_id) return '';
      const v = at(h.warehouse_id);
      if (pending(v)) return 'Checking stock…';
      if (v === null) return '';
      return `On hand: <b>${v}</b>${q ? ` → <b class="${v + q < 0 ? 'neg' : ''}">${v + q}</b> after this adjustment` : ''}`;
    }
    if (!h.source_wh) return '';
    const s = at(h.source_wh);
    const d = h.dest_wh ? at(h.dest_wh) : null;
    if (pending(s) || pending(d)) return 'Checking stock…';
    if (s === null) return '';
    const short = q > s;
    return `Source: <b>${s}</b>${q ? ` → <b class="${short ? 'neg' : ''}">${s - q}</b>` : ''}${d === null ? '' : ` · Destination: <b>${d}</b>${q ? ` → <b>${d + q}</b>` : ''}`}${short ? ' <span class="neg">— not enough stock, TO-1 will block this</span>' : ''}`;
  }
  // The adjustment grid carries the two numbers the Zoho screen shows: what is
  // at the warehouse now, and what will be there after this line. A dash means
  // nothing to show yet, "..." that Zoho has not answered.
  function haveQty(st, l) {
    if (!l || !l.item_id || !st.header.warehouse_id) return undefined;
    return st.stock[stockKey(l.item_id, st.header.warehouse_id)];
  }
  function onHand(st, l) {
    const v = haveQty(st, l);
    if (v === undefined) return l && l.item_id && st.header.warehouse_id ? '<span class="muted">...</span>' : '<span class="muted">-</span>';
    return v === null ? '<span class="muted">-</span>' : `${v}`;
  }
  function afterQty(st, l) {
    const v = haveQty(st, l);
    const q = Number(l && l.qty) || 0;
    if (v === undefined || v === null || !q) return '<span class="muted">-</span>';
    const after = v + q;
    return `<b class="${after < 0 ? 'neg' : ''}">${after}</b>`;
  }
  // Transfer grid: stock at each end, and a warning when the source is short.
  function atWh(st, l, wh) {
    if (!l || !l.item_id || !wh) return '<span class="muted">-</span>';
    const v = st.stock[stockKey(l.item_id, wh)];
    if (v === undefined) return '<span class="muted">...</span>';
    if (v === null) return '<span class="muted">-</span>';
    const q = Number(l.qty) || 0;
    if (!q) return `${v}`;
    const out = String(wh) === String(st.header.source_wh);
    const after = out ? v - q : v + q;
    return `${v} <span class="muted">&rarr;</span> <b class="${after < 0 ? 'neg' : ''}">${after}</b>`;
  }
  function shortWarning(st, l) {
    if (!l || !l.item_id || !st.header.source_wh) return '';
    const v = st.stock[stockKey(l.item_id, st.header.source_wh)];
    const q = Number(l.qty) || 0;
    return v === undefined || v === null || q <= v ? '' : '<span class="neg">Not enough stock at the source — TO-1 will block this.</span>';
  }
  function refreshHints(st) {
    if (!st.root) return;
    $$('tr[data-i]', st.root).forEach((tr) => {
      const l = st.lines[Number(tr.dataset.i)];
      const el = $('.stock', tr);
      if (el) el.innerHTML = st.mod === 'ia' ? stockHint(st, l) : shortWarning(st, l);
      const src = $('.qty-src', tr);
      if (src) src.innerHTML = atWh(st, l, st.header.source_wh);
      const dst = $('.qty-dst', tr);
      if (dst) dst.innerHTML = atWh(st, l, st.header.dest_wh);
      const have = $('.qty-have', tr);
      if (have) have.innerHTML = onHand(st, l);
      const after = $('.qty-after', tr);
      if (after) after.innerHTML = afterQty(st, l);
    });
  }
  async function loadStock(st) {
    const h = st.header;
    const whs = (st.mod === 'ia' ? [h.warehouse_id] : [h.source_wh, h.dest_wh]).filter(Boolean);
    const wanted = [];
    st.lines.forEach((l) => { if (l.item_id) whs.forEach((wh) => { if (st.stock[stockKey(l.item_id, wh)] === undefined && !wanted.some((w) => w[0] === l.item_id && w[1] === wh)) wanted.push([l.item_id, wh]); }); });
    await Promise.all(wanted.map(async ([itemId, wh]) => {
      try {
        const r = await API.get(`/zoho/stock?item_id=${encodeURIComponent(itemId)}&warehouse_id=${encodeURIComponent(wh)}`);
        st.stock[stockKey(itemId, wh)] = Number(r.stock_on_hand) || 0;
      } catch (e) {
        st.stock[stockKey(itemId, wh)] = null; // Zoho not reachable: show no number rather than a wrong one
      }
    }));
    if (wanted.length) refreshHints(st);
  }

  // ---- Bins: the warehouse's real bins, read from Zoho, with how many of the item each holds ----
  // A line stores the bin's Zoho ID; that is what Zoho needs when the request is written.
  // `out` = stock is leaving this bin (source side): only bins that actually
  // hold the item make sense to pick from. Incoming (destination) side keeps
  // every bin, since stock can be placed anywhere.
  // A bin belongs to the item's category when its zone name starts with the
  // category (e.g. "Table Lamp" item -> "Table Lamp Zone" / "Table Lamp Zone
  // 2.0" bins). The three generic zones take anything, regardless of category.
  const isGenericZone = (zone) => !!zone && /default|package|receiv/i.test(zone);
  const isCategoryZone = (zone, category) => !!zone && !!category && zone.trim().toLowerCase().startsWith(category.trim().toLowerCase());
  // Source (stock leaving) keeps only bins that actually hold the item.
  // Destination (stock arriving) keeps only bins matching the item's category
  // plus the generic zones -- but only when this warehouse actually zones by
  // category at all. Some warehouses have no category zones (just one big
  // catch-all room), and there filtering down to 3 bins would be useless.
  const binsFor = (all, l, out) => {
    if (out) return all.filter((b) => b.qty > 0);
    if (!l.category || !all.some((b) => isCategoryZone(b.zone, l.category))) return all;
    return all.filter((b) => !b.zone || isGenericZone(b.zone) || isCategoryZone(b.zone, l.category));
  };
  function binOptions(st, l, wh, val, out) {
    const cur = val === undefined || val === null ? '' : String(val);
    if (!l.item_id || !wh) return `<option value="${esc(cur)}">—</option>`;
    const all = st.bins[stockKey(l.item_id, wh)];
    if (all === undefined) return `<option value="${esc(cur)}">Loading bins…</option>`;
    const list = binsFor(all, l, out);
    if (!list.length) return `<option value="">${all.length ? (out ? 'No bin here has stock' : 'No matching bin here') : 'No bins here'}</option>`;
    return `<option value="">— choose —</option>${list.map((b) => `<option value="${esc(b.id)}"${b.id === cur ? ' selected' : ''}>${esc(b.name)}${b.qty === null ? '' : ` (${b.qty})`}</option>`).join('')}`;
  }
  function refreshBins(st) {
    if (!st.root) return;
    const h = st.header;
    // When there is one obvious bin it is filled in: the only bin, or for stock going out the only bin that holds the item.
    const obvious = (list, l, out) => { const c = binsFor(list, l, out); return c.length === 1 ? c[0].id : ''; };
    $$('tr[data-i]', st.root).forEach((tr) => {
      const l = st.lines[Number(tr.dataset.i)];
      if (!l || !l.item_id) return;
      const fill = (sel, key, wh, out) => {
        const el = $(sel, tr);
        const list = wh ? st.bins[stockKey(l.item_id, wh)] : undefined;
        if (!el || list === undefined) return;
        if (!list.some((b) => b.id === String(l[key] || ''))) l[key] = obvious(list, l, out);
        el.innerHTML = binOptions(st, l, wh, l[key], out);
        el.value = l[key] || '';
      };
      if (st.mod === 'ia') fill('.f-bin', 'bin_id', h.warehouse_id, Number(l.qty) < 0);
      else { fill('.f-sbin', 'source_bin', h.source_wh, true); fill('.f-dbin', 'dest_bin', h.dest_wh, false); }
    });
  }
  async function loadBins(st) {
    const h = st.header;
    const whs = (st.mod === 'ia' ? [h.warehouse_id] : [h.source_wh, h.dest_wh]).filter(Boolean);
    const wanted = [];
    st.lines.forEach((l) => { if (l.item_id) whs.forEach((wh) => { const k = stockKey(l.item_id, wh); if (st.bins[k] === undefined && !wanted.includes(k)) wanted.push(k); }); });
    await Promise.all(wanted.map(async (k) => {
      const [itemId, wh] = k.split('|');
      try {
        st.bins[k] = (await API.get(`/zoho/bins?item_id=${encodeURIComponent(itemId)}&warehouse_id=${encodeURIComponent(wh)}`)).bins || [];
      } catch (e) {
        st.bins[k] = [];
      }
    }));
    if (wanted.length) refreshBins(st);
  }

  // `popup` shows the form in a dialog over the current page (used for new requests).
  // `seed` = { header, lines } starts the form as a copy of an earlier request.
  async function form(mod, id, findingId, popup, seed) {
    const st = { mod, id: id || null, finding: null, header: {}, lines: [blankLine(mod)], check: null, popup: !!popup, stock: {}, bins: {} };
    if (id) {
      const d = await API.get(`/${mod}/requests/${id}`);
      if (!['DRAFT', 'BLOCKED', 'PENDING_APPROVAL'].includes(d.request.status)) { location.hash = `#/${mod}/${id}`; return; }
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
      if (f.item_id) st.lines = [{ ...blankLine(mod), item_id: f.item_id, sku: f.sku, item_name: '' }];
      if (f.reference_no) st.header.reference_no = f.reference_no;
      st.header.notes = `Correction for finding #${String(f.ROWID).slice(-6)} (${nice(f.finding_type)})`;
      // Warehouse, quantity and bin worked out by the system investigation (finding page).
      let pre = null;
      try { pre = JSON.parse(sessionStorage.getItem('is.prefill') || 'null'); sessionStorage.removeItem('is.prefill'); } catch (e) { pre = null; }
      if (pre && String(pre.finding) === String(f.ROWID) && pre.mod === mod) {
        Object.assign(st.header, pre.header || {});
        if (Array.isArray(pre.lines) && pre.lines.length) st.lines = pre.lines.map((l) => ({ ...blankLine(mod), ...l }));
        st.dirty = true;
      }
    }
    if (seed) {
      st.header = { ...seed.header };
      st.lines = seed.lines.length ? seed.lines.map((l) => ({ ...blankLine(mod), ...l })) : [blankLine(mod)];
      st.dirty = true;
    }
    // Every new request — empty, copied, or started from a finding — gets the
    // form defaults; only an existing request keeps what was saved on it.
    if (!id) {
      applyDefaults(st);
      freshDate(st);
      if (!seed && !findingId) {
        const u = popup ? store.get(`unsaved.${mod}`) : null;
        if (u && u.header && Array.isArray(u.lines)) st.unsaved = u;
      }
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
    // Bins are mandatory in bin-tracked warehouses (IA-6 / TO-8).
    const binWh = (id) => !!(S.meta.warehouses.find((w) => String(w.id) === String(id)) || {}).bin_tracked;
    const star = (on) => (on ? ` ${req}` : '');
    const lineHead = mod === 'ia'
      ? `<th class="col-n">${isPair ? 'Role' : '#'}</th><th class="col-sku">SKU</th><th class="col-item">Item details ${req}</th><th class="col-read">Quantity available</th><th class="col-qty">Quantity adjusted ${isPair ? '' : '(+ / −) '}${req}</th><th class="col-read">New quantity on hand</th><th class="col-bin">Bin${star(binWh(h.warehouse_id))}</th><th class="col-qty">Bin qty${star(binWh(h.warehouse_id))}</th><th class="cell-actions"></th>`
      : `<th class="col-n">#</th><th class="col-sku">SKU</th><th class="col-item">Item details ${req}</th><th class="col-read">Source stock</th><th class="col-read">Destination stock</th><th class="col-qty">Transfer quantity ${req}</th><th class="col-bin">Source bin${star(binWh(h.source_wh))}</th><th class="col-bin">Destination bin${star(binWh(h.dest_wh))}</th><th class="cell-actions"></th>`;
    const lineRows = st.lines.map((l, i) => `<tr data-i="${i}">
      <td>${isPair ? (i === 0 ? '<b>Source</b> (−)' : '<b>Target</b> (+)') : i + 1}</td>
      <td class="f-sku">${l.item_id && l.sku ? esc(l.sku) : '<span class="muted">—</span>'}</td>
      <td><div class="item-picker"><input class="f-item" value="${esc(l.item_id ? (l.item_name || l.sku || '') : '')}" placeholder="Type or click to select an item"></div>${mod === 'ia' ? '' : `<div class="stock">${shortWarning(st, l)}</div>`}</td>
      ${mod === 'ia'
        ? `<td class="num qty-have">${onHand(st, l)}</td>`
        : `<td class="num qty-src">${atWh(st, l, h.source_wh)}</td><td class="num qty-dst">${atWh(st, l, h.dest_wh)}</td>`}
      <td><input class="f-qty num" type="number" step="any"${isPair || mod === 'to' ? ' min="0"' : ''} value="${esc(isPair && l.qty !== '' ? Math.abs(l.qty) : l.qty)}" placeholder="${isPair || mod === 'to' ? '' : 'Eg. +10, -10'}"></td>
      ${mod === 'ia'
        ? `<td class="num qty-after">${afterQty(st, l)}</td><td><select class="f-bin">${binOptions(st, l, h.warehouse_id, l.bin_id, Number(l.qty) < 0)}</select></td><td><input class="f-binqty num" type="number" step="any" value="${esc(l.bin_qty === null ? '' : l.bin_qty)}"${l.autoBin ? ' data-auto="1"' : ''}></td>`
        : `<td><select class="f-sbin">${binOptions(st, l, h.source_wh, l.source_bin, true)}</select></td><td><select class="f-dbin">${binOptions(st, l, h.dest_wh, l.dest_bin, false)}</select></td>`}
      <td class="cell-actions">${isPair ? '' : `<button class="btn btn-plain btn-sm btn-icon f-del" type="button" title="Remove this line" aria-label="Remove line ${i + 1}">✕</button>`}</td></tr>`).join('');

    const sameWh = mod === 'to' && h.source_wh && String(h.source_wh) === String(h.dest_wh);
    // The adjustment header is laid out like the Zoho "New Adjustment" screen the
    // warehouse already uses: one field per row, label on the left, same order.
    // A dropdown with nothing configured in Settings is not part of this org's
    // process, so it is not shown at all.
    const iaf = iaFields();
    // Exactly one configured choice means there is nothing to pick — set it
    // automatically and show it as read-only instead of an editable dropdown.
    if (iaf.accounts.length === 1) h.account_label = iaf.accounts[0];
    const isValue = h.adjustment_type === 'value';
    const mode = (v, label) => `<label class="radio"><input type="radio" name="f-type" value="${v}"${(isValue ? 'value' : 'quantity') === v ? ' checked' : ''}${v === 'value' && !iaf.allow_value_adjustment ? ' disabled' : ''}> ${label}</label>`;
    const iaHeader = `
      <div><label>Mode of adjustment</label><div class="radio-set" id="f-type">
        ${mode('quantity', 'Quantity Adjustment')}${mode('value', 'Value Adjustment')}
        ${iaf.allow_value_adjustment ? '' : '<span class="hint">Value adjustments are switched off in Settings.</span>'}</div></div>
      ${isValue ? '<div><label></label><p class="hint">A value adjustment changes what the stock is worth, not how many there are. Quantities and bins are ignored.</p></div>' : ''}
      <div><label for="f-ref">Reference number${star(r.requires_reference)}</label><input id="f-ref" value="${esc(h.reference_no)}"></div>
      <div><label for="f-date">Date ${req}</label><input id="f-date" type="date" value="${esc(h.adjustment_date || todayLocal())}"></div>
      ${iaf.accounts.length === 1 ? `<div><label>Account</label><span class="read-only">${esc(iaf.accounts[0])}</span></div>`
        : iaf.accounts.length ? `<div><label for="f-account">Account ${req}</label><select id="f-account">${pickOptions(iaf.accounts, h.account_label)}</select></div>` : ''}
      <div><label for="f-reason">Reason ${req}</label><select id="f-reason">${reasonOptions('IA', h.reason_code)}</select></div>
      ${iaf.branches.length ? `<div><label for="f-branch">Branch ${req}</label><select id="f-branch">${pickOptions(iaf.branches, h.branch)}</select></div>` : ''}
      <div><label for="f-wh">Warehouse ${req}</label><select id="f-wh">${warehouseOptions(h.warehouse_id)}</select></div>
      <div class="row-top"><label for="f-notes">Description</label><textarea id="f-notes" maxlength="500" placeholder="Max. 500 characters">${esc(h.notes)}</textarea></div>
      ${iaf.sub_reasons.length ? `<div><label for="f-subreason">Sub-reason ${req}</label><select id="f-subreason">${pickOptions(iaf.sub_reasons, h.sub_reason)}</select>
        <span class="row-extra"><label for="f-so">For SO #${iaf.sub_reason_so_value && String(h.sub_reason || '') === iaf.sub_reason_so_value ? ` ${req}` : ''}</label><input id="f-so" value="${esc(h.so_number)}" placeholder="Sales order number"></span></div>` : ''}`;
    // The transfer header follows the Zoho "New Transfer Order" screen: the
    // number, the date, the reason and sub-reason, who is asking, then the two
    // warehouses side by side with a swap between them.
    const tof = toFields();
    const toSo = tof.sub_reason_so_value && String(h.sub_reason || '') === tof.sub_reason_so_value;
    const toHeader = `
      <div><label>Transfer order #</label><span class="read-only">${st.id && h.request_no ? esc(h.request_no) : 'Given when you save'}</span></div>
      <div><label for="f-date">Date ${req}</label><input id="f-date" type="date" value="${esc(h.transfer_date || todayLocal())}"></div>
      <div><label for="f-reason">Reason ${req}</label><select id="f-reason">${reasonOptions('TO', h.reason_code)}</select></div>
      ${tof.sub_reasons.length ? `<div><label for="f-subreason">Sub-reason ${req}</label><select id="f-subreason">${pickOptions(tof.sub_reasons, h.sub_reason)}</select>
        ${toSo ? `<span class="row-extra"><label for="f-so">For SO # ${req}</label><input id="f-so" value="${esc(h.so_number)}" placeholder="Sales order number"></span>` : ''}</div>` : ''}
      ${!tof.sub_reasons.length || !toSo ? `<div id="soWrap" class="${r.requires_so_number ? '' : 'hidden'}"><label for="f-so">Sales Order number ${req}</label><input id="f-so" value="${esc(h.so_number)}"></div>` : ''}
      <div><label>Requested by</label><span class="read-only">${esc((S.me && S.me.name) || '')}</span></div>
      <div><label for="f-ref">Reference number${star(r.requires_reference)}</label><input id="f-ref" value="${esc(h.reference_no)}"></div>
      <div class="row-top"><label for="f-notes">Description</label><textarea id="f-notes" maxlength="500" placeholder="Max. 500 characters">${esc(h.notes)}</textarea></div>
      <hr class="row-rule">
      <div class="row-pair"><label for="f-src">Source warehouse ${req}</label><select id="f-src">${warehouseOptions(h.source_wh)}</select>
        <button class="btn btn-plain btn-icon" id="f-swap" type="button" title="Swap the two warehouses" aria-label="Swap the two warehouses">⇄</button>
        <label for="f-dst" class="lbl-dst">Destination warehouse ${req}</label><select id="f-dst" class="${sameWh ? 'invalid' : ''}">${warehouseOptions(h.dest_wh)}</select></div>
      ${sameWh ? '<div><label></label><p class="hint" style="color:var(--bad)">Same as the source — TO-2 will block this.</p></div>' : ''}`;
    const backTo = st.id ? `#/${mod}/${st.id}` : `#/${mod}/mine`;

    const title = st.id ? `Edit ${esc(h.request_no || '')}` : `New ${NAMES[mod]}`;
    const intro = `Fields marked ${req} are required. Nothing is written to Zoho until every guardrail passes.`;
    const body = `
      ${st.unsaved ? `<div class="alert info" id="f-restore">You have an unfinished ${NAMES[mod]} from ${dt(st.unsaved.at)} that was never saved.
        <div class="actions"><button class="btn btn-sm" id="f-restore-yes" type="button">Restore it</button><button class="btn btn-plain btn-sm" id="f-restore-no" type="button">Start fresh</button></div></div>` : ''}
      ${S.meta.warehouses.length ? '' : `<div class="alert warn">No warehouses yet. ${has('ADMIN') ? '<a href="#/admin/warehouses">Sync them from Zoho</a> first.' : 'Ask the Admin to sync them from Zoho.'}</div>`}
      ${S.meta.reasons.some((x) => x.module === mod.toUpperCase()) ? '' : `<div class="alert warn">No ${mod.toUpperCase()} reason codes yet. ${has('ADMIN') ? '<a href="#/admin/reasons">Add them</a> first.' : 'Ask the Admin to add them.'}</div>`}
      ${h.status === 'PENDING_APPROVAL' ? '<div class="alert warn">This request is waiting for an Approver. Saving here pulls it out of the approval queue until it is resubmitted.</div>' : ''}
      ${st.finding ? `<div class="alert info">Corrective ${mod.toUpperCase()} for finding <a href="#/finding/${st.finding.ROWID}">${shortId(st.finding.ROWID)} ${esc(nice(st.finding.finding_type))}</a>. It still goes through every guardrail and approval.</div>` : ''}
      ${h.finding_id && !st.finding ? `<div class="alert info">Corrective request linked to finding <a href="#/finding/${esc(h.finding_id)}">${shortId(h.finding_id)}</a>.</div>` : ''}
      <div id="checkBox">${checkBox(st.check)}</div>
      <div class="${st.popup ? '' : 'card'}"><div class="form-rows">
        ${mod === 'ia' ? iaHeader : toHeader}
      </div>${st.prefilled && !st.id ? '<p class="hint">Warehouse filled in from your last request — change it if this one is different.</p>' : ''}</div>
      <div class="section-head"><h2>Item table</h2></div>
      ${isPair ? '<div class="alert info">Repaint / Variant Conversion: exactly two lines — the source SKU going out and the target SKU coming in. Enter both quantities as positive numbers; the source is sent as a minus.</div>' : ''}
      <div class="table-wrap lines-wrap"><table class="lines"><thead><tr>${lineHead}</tr></thead><tbody>${lineRows}</tbody></table></div>
      ${mod === 'ia' && !isPair ? '<p class="hint">Quantity: positive adds stock, negative removes stock (a write-down needs approval).</p>' : ''}`;
    const buttons = `
        ${isPair ? '' : '<button class="btn btn-ghost" id="f-add" type="button">+ Add line</button>'}
        <span class="spacer"></span>
        <button class="btn btn-plain" id="f-cancel" type="button">Cancel</button>
        <button class="btn btn-ghost" id="f-save" type="button">Save draft</button>
        <button class="btn" id="f-submit" type="button">${mod === 'to' ? 'Review &amp; confirm…' : 'Submit'}</button>`;
    let rootEl;
    if (st.popup) {
      rootEl = modal(`<div class="modal-head"><h2>${title}</h2><button class="modal-x" id="f-x" type="button" aria-label="Close">×</button></div>
        <div class="modal-body"><p class="hint" style="margin:0 0 16px">${intro}</p>${body}
          <div class="alert warn hidden" id="f-discard" style="margin:16px 0 0">You have unsaved changes. Close without saving?
            <div class="actions"><button class="btn btn-plain btn-sm" id="f-keep" type="button">Keep editing</button><button class="btn btn-danger btn-sm" id="f-drop" type="button">Discard</button></div></div></div>
        <div class="modal-foot">${buttons}</div>`, 'lg');
      rootEl.dataset.sticky = '1'; // Esc or a click outside must not throw the form away
    } else {
      setView(`${pageHead(title, { back: [backTo, st.id ? 'Back to request' : `My ${NAMES[mod]}s`], sub: intro })}${body}<div class="form-footer">${buttons}</div>`);
      rootEl = $('#view');
    }
    st.root = rootEl;

    // Wire inputs back into state.
    const sync = () => { collect(st); st.dirty = true; keepUnsaved(st); };
    $$('select, input, textarea', rootEl).forEach((el) => el.addEventListener('change', sync));
    $$('#f-reason, #f-wh, #f-src, #f-dst, #f-subreason, #f-type').forEach((el) => el.addEventListener('change', () => {
      // With only two warehouses, choosing the source decides the destination.
      const active = activeWarehouses();
      if (el.id === 'f-src' && active.length === 2 && h.source_wh && (!h.dest_wh || String(h.dest_wh) === String(h.source_wh))) {
        h.dest_wh = (active.find((w) => String(w.id) !== String(h.source_wh)) || {}).id || '';
      }
      st.prefilled = false;
      renderForm(st);
      // Keep the cursor where the user is working; jump to a field that just became required.
      const next = el.id === 'f-reason' && (reason(mod.toUpperCase(), h.reason_code) || {}).requires_so_number && !h.so_number ? $('#f-so')
        : el.id === 'f-reason' && (reason(mod.toUpperCase(), h.reason_code) || {}).requires_reference && !h.reference_no ? $('#f-ref') : $(`#${el.id}`);
      if (next) next.focus();
    }));
    if (st.unsaved) {
      $('#f-restore-yes').addEventListener('click', () => { st.header = { ...st.unsaved.header }; st.lines = st.unsaved.lines; st.unsaved = null; st.dirty = true; st.prefilled = false; freshDate(st); renderForm(st); });
      $('#f-restore-no').addEventListener('click', () => { st.unsaved = null; store.set(`unsaved.${mod}`, null); $('#f-restore').remove(); });
    }
    const cancel = async () => {
      if (st.popup) {
        if (!st.dirty) { closeModal(); return; }
        $('#f-discard').classList.remove('hidden');
        $('#f-discard').scrollIntoView({ block: 'nearest' });
        return;
      }
      if (st.dirty && !(await ask({ title: 'Discard changes?', text: 'Your unsaved changes on this form will be lost.', okText: 'Discard', okClass: 'btn-danger' }))) return;
      location.hash = backTo;
    };
    $('#f-cancel').addEventListener('click', cancel);
    if (st.popup) {
      $('#f-x').addEventListener('click', cancel);
      $('#f-keep').addEventListener('click', () => $('#f-discard').classList.add('hidden'));
      $('#f-drop').addEventListener('click', () => { store.set(`unsaved.${mod}`, null); closeModal(); });
    }
    const focusRow = (i, sel) => { const el = $(sel, $$('tr[data-i]', st.root)[i]); if (el) { el.focus(); if (el.select) el.select(); } };
    $$('tr[data-i]', rootEl).forEach((tr) => {
      const i = Number(tr.dataset.i);
      // Picking an item moves on to its quantity and opens the next empty line.
      attachItemPicker($('.f-item', tr), (it) => {
        Object.assign(st.lines[i], { item_id: it.item_id, sku: it.sku, item_name: it.name, category: it.category || '' });
        sync();
        if (!isPair && i === st.lines.length - 1) st.lines.push(blankLine(mod));
        renderForm(st);
        focusRow(i, '.f-qty');
      });
      const qtyEl = $('.f-qty', tr);
      const binQty = $('.f-binqty', tr);
      qtyEl.addEventListener('input', () => {
        const typed = qtyEl.value === '' ? '' : Math.abs(Number(qtyEl.value));
        // Bin-tracked warehouse: the bin quantity follows the line quantity until it is typed over (IA-6).
        if (binQty && binWh(h.warehouse_id) && (binQty.value === '' || binQty.dataset.auto === '1')) { binQty.value = typed; binQty.dataset.auto = '1'; st.lines[i].autoBin = true; }
        // Repaint / Variant Conversion: the target quantity must equal the source (IA-5).
        if (isPair && i === 0) { const target = $$('.f-qty', st.root)[1]; if (target && (target.value === '' || target.dataset.auto === '1')) { target.value = typed; target.dataset.auto = '1'; } }
        if (isPair && i === 1) delete qtyEl.dataset.auto;
        collect(st);
        st.dirty = true;
        refreshHints(st);
      });
      if (binQty) binQty.addEventListener('input', () => { delete binQty.dataset.auto; st.lines[i].autoBin = false; });
      // Enter moves down to the next line instead of doing nothing.
      $$('input', tr).forEach((inp) => inp.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || inp.classList.contains('f-item')) return;
        e.preventDefault();
        sync();
        if (i === st.lines.length - 1 && !isPair && st.lines[i].item_id) { st.lines.push(blankLine(mod)); renderForm(st); }
        focusRow(Math.min(i + 1, st.lines.length - 1), '.f-item');
      }));
      const del = $('.f-del', tr);
      if (del) del.addEventListener('click', () => { sync(); st.lines.splice(i, 1); if (!st.lines.length) st.lines.push(blankLine(mod)); renderForm(st); });
    });
    // The two warehouses change places, like the swap button on the Zoho screen.
    const swap = $('#f-swap');
    if (swap) swap.addEventListener('click', () => {
      collect(st);
      const from = h.source_wh;
      h.source_wh = h.dest_wh;
      h.dest_wh = from;
      st.lines.forEach((l) => { const b = l.source_bin; l.source_bin = l.dest_bin; l.dest_bin = b; });
      st.dirty = true;
      renderForm(st);
    });
    const add = $('#f-add');
    if (add) add.addEventListener('click', () => { sync(); st.lines.push(blankLine(mod)); renderForm(st); focusRow(st.lines.length - 1, '.f-item'); });
    loadStock(st);
    loadBins(st);
    $('#f-save').addEventListener('click', (e) => act(e.target, () => save(st, false)));
    $('#f-submit').addEventListener('click', (e) => act(e.target, () => (mod === 'to' ? confirmTransfer(st) : save(st, true))));
  }

  function collect(st) {
    const h = st.header;
    // Read a field only while it is on screen. The transfer confirmation
    // replaces the pop-up form, and submitting from there must keep what was entered.
    const take = (key, sel) => { const el = $(sel); if (el) h[key] = el.value; };
    if (st.mod === 'ia') {
      take('warehouse_id', '#f-wh');
      take('adjustment_date', '#f-date');
      const type = $('input[name="f-type"]:checked'); // radios, like the Zoho screen
      if (type) h.adjustment_type = type.value;
      take('sub_reason', '#f-subreason');
      // No #f-account when there's only one choice (set automatically, read-only) --
      // take() would silently no-op there anyway, but this keeps it explicit.
      const accounts = iaFields().accounts;
      if (accounts.length === 1) h.account_label = accounts[0];
      else take('account_label', '#f-account');
      take('branch', '#f-branch');
      take('so_number', '#f-so');
    } else {
      take('source_wh', '#f-src');
      take('dest_wh', '#f-dst');
      take('so_number', '#f-so');
      take('sub_reason', '#f-subreason');
      take('transfer_date', '#f-date');
    }
    take('reason_code', '#f-reason');
    take('reference_no', '#f-ref');
    take('notes', '#f-notes');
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
    st.dirty = false;
    rememberChoices(st);
    st.header = { ...st.header, ...d.request };
    if (!submit) {
      toast('Draft saved.');
      if (st.popup) await list(st.mod, 'mine'); // the new draft appears in the list behind the pop-up
      else history.replaceState(null, '', `#/${st.mod}/edit/${st.id}`);
      renderForm(st);
      return;
    }
    if (d.request.status === 'BLOCKED') {
      st.check = d.check && d.check.summary;
      if (!st.popup) history.replaceState(null, '', `#/${st.mod}/edit/${st.id}`);
      renderForm(st);
      if (d.check && d.check.results.some((r) => r.rule_id === 'IA-1' && r.outcome === 'BLOCK')) {
        $('#checkBox').insertAdjacentHTML('beforeend', '<div class="actions" style="margin:-8px 0 16px"><a class="btn" href="#/to/new">Open the Transfer Order form</a></div>');
      }
      toast('Blocked — see the reasons at the top.', true);
      return;
    }
    const msg = { PENDING_APPROVAL: 'Submitted — waiting for an Approver.', VERIFIED: 'Written to Zoho and verified.', TRANSFERRED: 'Transferred in Zoho and verified.', PUSHED: 'Written to Zoho (in transit).' }[d.request.status];
    toast(msg || `Status: ${d.request.status}`, /FAILED/.test(d.request.status));
    if (st.popup) closeModal();
    location.hash = `#/${st.mod}/${st.id}`;
  }

  // TO-7: confirmation screen with balances before submit.
  async function confirmTransfer(st) {
    collect(st);
    const p = await API.post('/to/preview', { source_wh: st.header.source_wh, dest_wh: st.header.dest_wh, lines: st.lines });
    const rows = p.balances.map((b) => `<tr><td class="nowrap"><b>${esc(b.sku || b.item_id)}</b></td><td>${esc(b.name || '')}</td><td class="num">${b.requested}</td>
      <td class="num">${b.stock_on_hand} → <b>${b.source_after}</b></td><td class="num">${b.dest_stock_on_hand} → <b>${b.dest_after}</b></td>
      <td>${b.enough ? pill('OK') : '<span class="pill BLOCK">NOT ENOUGH</span>'}</td></tr>`).join('');
    const box = modal(`<div class="modal-head"><h2>Confirm transfer (TO-7)</h2><button class="modal-x" id="m-x" type="button" aria-label="Close">×</button></div>
      <div class="modal-body"><p><b>${esc(whName(st.header.source_wh))}</b> → <b>${esc(whName(st.header.dest_wh))}</b> · Zoho will record it as <b>${p.mode === 'in_transit' ? 'In transit (destination confirms receipt here)' : 'Transferred'}</b></p>
      <div class="table-wrap"><table><thead><tr><th>SKU</th><th>Item name</th><th class="num">Qty</th><th class="num">Source Stock on Hand</th><th class="num">Destination Stock on Hand</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="hint">Balances read from Zoho at ${esc(p.checked_at)}. These numbers are saved with the request. Every transfer waits for an Approver, and stock is re-checked right before it is written to Zoho.</p></div>
      <div class="modal-foot"><button class="btn btn-plain" id="m-cancel" type="button">Back to form</button>
      <button class="btn" id="m-ok" type="button">I confirm — submit transfer</button></div>`);
    const backToForm = () => (st.popup ? renderForm(st) : closeModal());
    $('#m-cancel', box).addEventListener('click', backToForm);
    $('#m-x', box).addEventListener('click', backToForm);
    $('#m-ok', box).addEventListener('click', (e) => act(e.target, async () => {
      if (!st.popup) closeModal();
      await save(st, true, { confirmed: true, balances_shown: p.balances });
    }));
  }

  // ---------- Detail ----------
  // Oldest first, by the logged time. Row IDs only break ties: Catalyst does not
  // hand them out in time order, and at 18 digits they are too long for Number().
  const byRow = (a, b) => String(a.logged_at || '').localeCompare(String(b.logged_at || ''))
    || (String(a.ROWID).length - String(b.ROWID).length) || String(a.ROWID).localeCompare(String(b.ROWID));
  const parsed = (raw) => {
    let v = raw;
    if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch (e) { v = raw; } }
    return v && typeof v === 'object' ? v : { message: v ? String(v) : '' };
  };
  const tone = (outcome) => (['PASS', 'OK', 'AUTO_APPROVED'].includes(outcome) ? 'ok' : ['BLOCK', 'REJECTED', 'FAILED', 'MISMATCH'].includes(outcome) ? 'bad' : 'warn');

  // Checks: one line per rule (its latest result). Anything that needs attention
  // is shown; passed checks and the full audit log are one click away.
  function checksSection(rows) {
    if (!rows.length) return table([], [], 'Not checked yet.');
    const sorted = rows.slice().sort(byRow);
    const latest = new Map();
    sorted.forEach((a) => latest.set(a.rule_id, a));
    const text = (a) => {
      const ev = parsed(a.evidence);
      if (a.rule_id === 'APPROVAL') {
        if (a.outcome === 'AUTO_APPROVED') return 'Approved automatically by Balance Audit';
        return a.outcome === 'PASS' ? `Approved by ${ev.approver || 'an Approver'}` : `Rejected${ev.reason ? `: ${ev.reason}` : ''}`;
      }
      if (a.rule_id === 'EDIT') return `Edited by ${ev.editor || 'someone'}`;
      return ev.message || nice(a.outcome);
    };
    const line = (a) => `<li class="${tone(a.outcome)}"><span class="step-text">${esc(text(a))}</span><span class="step-tag">${esc(a.rule_id)}</span></li>`;
    const all = [...latest.values()];
    const isPass = (a) => ['PASS', 'AUTO_APPROVED'].includes(a.outcome);
    const open = all.filter((a) => !isPass(a));
    const passed = all.filter(isPass);
    const head = open.length
      ? `${open.length} ${open.length === 1 ? 'check needs' : 'checks need'} attention, ${passed.length} passed`
      : `All ${passed.length} checks passed`;
    // Full log: one block per run of the checks (Submit, Pre push, Approval),
    // each check on one line with the facts it recorded underneath.
    const runs = [];
    sorted.forEach((a) => {
      const key = `${a.phase}|${a.logged_at}`;
      if (!runs.length || runs[runs.length - 1].key !== key) runs.push({ key, phase: a.phase, at: a.logged_at, rows: [] });
      runs[runs.length - 1].rows.push(a);
    });
    const logLine = (a) => {
      const { message, ...rest } = parsed(a.evidence);
      const list = facts(rest);
      return `<li class="${tone(a.outcome)}"><span class="step-text">${esc(text(a))}${a.outcome === 'PASS' ? '' : ` ${pill(a.outcome)}`}${list ? `<div class="step-facts">${list}</div>` : ''}</span><span class="step-tag">${esc(a.rule_id)}</span></li>`;
    };
    const log = runs.map((g) => `<div class="log-run"><div class="log-head"><b>${esc(nice(g.phase))}</b><span>${dt(g.at)}</span><span>${g.rows.length} ${g.rows.length === 1 ? 'check' : 'checks'}</span></div><ul class="steps">${g.rows.map(logLine).join('')}</ul></div>`).join('');
    return `<div class="card steps-card">
      <p class="steps-head ${open.length ? 'warn' : 'ok'}"><b>${head}</b><span class="muted">Last checked ${dt(sorted[sorted.length - 1].logged_at)}</span></p>
      ${open.length ? `<ul class="steps">${open.map(line).join('')}</ul>` : ''}
      ${passed.length ? `<details><summary>Show the ${passed.length} ${passed.length === 1 ? 'check' : 'checks'} that passed</summary><ul class="steps">${passed.map(line).join('')}</ul></details>` : ''}
      <details><summary>Full audit log (${sorted.length} entries)</summary>${log}</details>
    </div>`;
  }

  function techPanel(title, raw, emptyText) {
    const body = facts(parsed(raw));
    return `<div class="tech-panel"><div class="ev-label">${esc(title)}</div>${body || `<span class="muted">${esc(emptyText)}</span>`}</div>`;
  }

  // Zoho: what happened, in order, one sentence per step. What was sent and
  // what Zoho answered sit behind "Technical details".
  function zohoSection(rows) {
    if (!rows.length) return table([], [], 'Nothing written to Zoho yet.');
    const story = (p) => {
      const res = parsed(p.response);
      const ok = p.status === 'OK';
      const refused = String(res.message || '').replace(/^Zoho \w+ \S+ failed: /, '');
      if (/^CREATE_/.test(p.operation) && !ok) return ['Zoho refused the write, nothing was created', refused || (res.error ? String(res.error) : '')];
      switch (p.operation) {
        case 'CREATE_ADJUSTMENT': return ['Adjustment created in Zoho', `Zoho status: ${res.status || '—'}${res.adjustment_account_name ? ` · Account: ${res.adjustment_account_name}` : ''}`];
        case 'CREATE_TRANSFER': return ['Transfer order created in Zoho', `Zoho status: ${String(res.status || '—').replace(/_/g, ' ')}`];
        case 'ADOPT_EXISTING': return ['Already in Zoho, so nothing was written twice', 'The existing Zoho record was linked to this request.'];
        case 'MARK_TRANSFERRED': return ok ? ['Receipt confirmed, marked as transferred in Zoho', ''] : ['Zoho refused the receipt', refused];
        case 'VERIFY':
          if (ok) return ['Read back from Zoho: it matches this request', ''];
          return [p.status === 'MISMATCH' ? 'Read back from Zoho: it does NOT match this request' : 'Could not read the record back from Zoho', (res.mismatches || []).join(' ') || refused];
        case 'ERROR': return ['Zoho refused the write, nothing was created', refused];
        default: return [nice(p.operation), refused];
      }
    };
    const items = rows.slice().sort(byRow).map((p) => {
      const [title, sub] = story(p);
      return `<li class="${tone(p.status)}"><span class="step-text"><b>${esc(title)}</b>${sub ? `<span class="step-sub">${esc(sub)}</span>` : ''}
        <details><summary>Technical details</summary><div class="tech-pair">${techPanel('Sent to Zoho', p.payload, 'Nothing sent')}${techPanel('Zoho answered', p.response, 'No answer')}</div></details></span>
        <span class="step-tag">${dt(p.logged_at)}</span></li>`;
    });
    return `<div class="card steps-card"><ul class="steps">${items.join('')}</ul></div>`;
  }

  // The proof-of-receipt photo, stored as base64 on the request row (also
  // pushed to Zoho as an attachment once an Approver confirms the claim).
  function receiptPhoto(r) {
    if (!r.receipt_photo_b64) return '';
    return `<div style="margin-top:6px"><img src="data:${esc(r.receipt_photo_mime || 'image/jpeg')};base64,${r.receipt_photo_b64}" style="max-width:220px;max-height:220px;border-radius:8px" alt="Receipt photo"></div>`;
  }

  const IA_RULE_LABEL = {
    'IA-FORM': 'Form & picklist completeness',
    'IA-2': 'Reason code & reference',
    'IA-6': 'Warehouse bin requirement',
    'IA-5': 'Repaint / variant pair',
    'SKU-LOCK': 'SKU lock status',
    'IA-1': 'Disguised transfer check',
    'IA-4-PENDING': 'Duplicate pending adjustment',
    'IA-5-PO': 'Repaint SKU open PO',
    'IA-8-ITEM': 'Zoho item & bin tracking setup',
    'IA-9-STOCK': 'Zoho stock, committed SO & incoming PO',
    'IA-10-PO': 'Open purchase order coverage',
    'IA-11-TO': 'In-transit transfer order check',
    'IA-12-SO': 'Open sales order & unshipped package',
    'IA-4-RECENT': '24-hour repeat adjustment',
    'IA-3': 'Write-down & quantity threshold',
    'IA-13-RISK': 'Risk & anomaly check (value, %, wipeout, repeat, drift)',
  };

  // Plain-English milestones built from timestamps, automation guardrail runs,
  // Jev photo checks, linked Findings, and Zoho push/verify events.
  function timelineSection(r, mod, audit, photoData, findingHistory, pushes) {
    const items = [];
    const history = Array.isArray(findingHistory) ? findingHistory : [];
    const sortedAudit = (audit || []).slice().sort(byRow);
    const pct = (v) => `${Math.round((Number(v) || 0) * 100)}%`;
    const findResolutionNote = (labelStr) => {
      const m = String(labelStr || '').match(/via Finding #(\d+)/i);
      if (!m) return '';
      const shortFid = m[1];
      const hits = history.filter((h) => h.action === 'RESOLVED' && String(h.finding_id).endsWith(shortFid) && h.notes);
      return hits.length ? hits[hits.length - 1].notes : '';
    };

    if (r.created_at) {
      let createSub = '';
      if (mod === 'ia' && String(r.submitter_id) === 'SYSTEM_INV_COUNT') {
        const flags = String(r.source_flags || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
        createSub = flags.includes('drifted')
          ? 'Automated batch from Inventory Count · Stock moved in Zoho during count (drifted)'
          : 'Automated batch from Inventory Count';
      }
      items.push({ at: r.created_at, order: 10, outcome: 'OK', text: `Created by ${r.submitter_name}`, sub: createSub });
    }
    // Every edit is logged (rule_id EDIT in the same audit log Checks reads), so
    // a request edited more than once shows every edit, not just the last.
    sortedAudit.filter((a) => a.rule_id === 'EDIT').forEach((a) => {
      const ev = parsed(a.evidence);
      const factsObj = { ...(ev.changed || {}), ...(ev.lines && ev.lines.length ? { lines: ev.lines } : {}) };
      items.push({
        at: a.logged_at, order: 20, outcome: 'OK', text: `Edited by ${ev.editor || 'someone'}`,
        sub: ev.was ? `Was ${nice(ev.was)} before this edit` : '',
        factsObj: Object.keys(factsObj).length ? factsObj : null,
      });
    });
    if (r.submitted_at) items.push({ at: r.submitted_at, order: 30, outcome: 'OK', text: `Submitted for approval by ${r.submitter_name}` });

    // For Inventory Adjustments, show every automated guardrail & risk-check run
    // (both SUBMIT checks and PRE_PUSH live Zoho re-checks) directly in Timeline.
    let latestSubmitRun = null;
    if (mod === 'ia') {
      const checkRuns = [];
      sortedAudit
        .filter((a) => (a.phase === 'SUBMIT' || a.phase === 'PRE_PUSH') && a.rule_id !== 'EDIT' && a.rule_id !== 'APPROVAL')
        .forEach((a) => {
          let cur = checkRuns[checkRuns.length - 1];
          if (!cur || cur.phase !== a.phase || cur.at !== a.logged_at || cur.seen.has(a.rule_id)) {
            cur = { phase: a.phase, at: a.logged_at, rows: [], seen: new Set() };
            checkRuns.push(cur);
          }
          cur.seen.add(a.rule_id);
          cur.rows.push(a);
        });

      checkRuns.forEach((g) => {
        const isPre = g.phase === 'PRE_PUSH';
        const blocked = g.rows.filter((a) => a.outcome === 'BLOCK');
        const flagged = g.rows.filter((a) => a.outcome === 'NEEDS_APPROVAL' || a.outcome === 'FLAG');
        const passed = g.rows.filter((a) => a.outcome === 'PASS');
        const total = g.rows.length;
        const outcome = blocked.length ? 'BLOCK' : (flagged.length ? 'NEEDS_APPROVAL' : 'OK');
        let text;
        if (isPre) {
          text = blocked.length
            ? `Pre-push automation re-check blocked write to Zoho (${blocked.length} blocked, ${passed.length} passed)`
            : (flagged.length
              ? `Pre-push automation re-check flagged (${flagged.length} flagged, ${passed.length} passed)`
              : `Pre-push automation re-check passed (${passed.length}/${total} live Zoho checks clean)`);
        } else {
          latestSubmitRun = { at: g.at, blocked: blocked.length, flagged: flagged.length, passed: passed.length, total };
          text = blocked.length
            ? `Automation guardrails blocked request (${blocked.length} blocked, ${passed.length} passed)`
            : (flagged.length
              ? `Automation guardrails & risk check flagged for review (${flagged.length} flagged, ${passed.length} passed)`
              : `Automation guardrails & risk check passed (${passed.length}/${total} checks clean)`);
        }

        let sub = '';
        if (blocked.length || flagged.length) {
          sub = [...blocked, ...flagged].map((a) => {
            const ev = parsed(a.evidence);
            return `${a.rule_id}: ${ev.message || nice(a.outcome)}`;
          }).join(' · ');
        } else if (isPre) {
          sub = 'Re-verified live Zoho stock, committed SO, open PO/TO & SKU locks right before writing';
        } else {
          const ia3 = g.rows.find((a) => a.rule_id === 'IA-3');
          const ia13 = g.rows.find((a) => a.rule_id === 'IA-13-RISK');
          const ia3Ev = ia3 ? parsed(ia3.evidence) : {};
          const ia13Ev = ia13 ? parsed(ia13.evidence) : {};
          const bits = ['Form, bins, SKU lock, Zoho stock/SO/PO/TO, threshold & risk/anomaly checks all clean'];
          if (ia3Ev.bin_relocation_only) bits.push('Same-warehouse bin relocation only (net qty = 0)');
          else if (typeof ia13Ev.batch_value === 'number') bits.push(`Batch value: ₱${Math.round(ia13Ev.batch_value).toLocaleString()}`);
          sub = bits.join(' · ');
        }

        const ruleList = g.rows.map((a) => {
          const ev = parsed(a.evidence);
          const lbl = IA_RULE_LABEL[a.rule_id] || a.rule_id;
          const badge = a.outcome === 'PASS' ? '' : ` ${pill(a.outcome)}`;
          return `<li class="${tone(a.outcome)}"><span class="step-text"><b>${esc(lbl)}</b>${badge}<span class="step-sub">${esc(ev.message || nice(a.outcome))}</span></span><span class="step-tag">${esc(a.rule_id)}</span></li>`;
        }).join('');
        const detailsHtml = `<details><summary>View ${total} automated ${isPre ? 'pre-push ' : ''}${total === 1 ? 'check' : 'checks'}</summary><ul class="steps step-checks">${ruleList}</ul></details>`;

        items.push({ at: g.at, order: isPre ? 65 : 35, outcome, text, sub, detailsHtml });
      });

      if (r.status === 'PENDING_APPROVAL' && !r.approved_at && latestSubmitRun && !latestSubmitRun.blocked && !latestSubmitRun.flagged) {
        items.push({
          at: latestSubmitRun.at,
          order: 45,
          outcome: 'NEEDS_APPROVAL',
          text: 'Auto-approval skipped — waiting for manual Approver',
          sub: String(r.submitter_id) === 'SYSTEM_INV_COUNT'
            ? 'All automated checks passed, but IA auto-approval is currently switched off in Admin → Settings'
            : 'All automated checks passed — manual Inventory Adjustments require Approver sign-off before writing to Zoho',
        });
      }
    }

    if (mod === 'to' && photoData) {
      const addJevChecks = (stage, label, order) => {
        const checks = (photoData[stage] && photoData[stage].checks) || [];
        checks.forEach((c) => {
          const isMatch = c.status === 'MATCH';
          const isErr = c.status === 'ERROR';
          const outcome = isMatch ? 'OK' : (isErr ? 'BLOCK' : 'FLAG');
          const text = isMatch
            ? `Jev ${label} photo check passed (MATCH)`
            : (isErr ? `Jev ${label} photo check error` : `Jev ${label} photo check flagged mismatch`);
          let sub = `Checked by ${c.checked_by || 'staff'} (${c.photo_count || 0} photo${c.photo_count === 1 ? '' : 's'})`;
          if (isErr && c.error_message) {
            sub += ` · ${c.error_message}`;
          } else if (Array.isArray(c.results) && c.results.length) {
            const skuSummary = c.results.map((x) => {
              const skuPart = `SKU ${x.sku_match ? 'Match' : 'Mismatch'} ${pct(x.sku_prob)}`;
              const qtyPart = `Qty ${x.qty_match ? 'Match' : 'Mismatch'} ${pct(x.qty_prob)}`;
              return `${x.sku} ×${x.expected_qty}: ${skuPart}, ${qtyPart}`;
            }).join(' | ');
            sub += ` · ${skuSummary}`;
          }
          items.push({ at: c.checked_at, order, outcome, text, sub });
        });
      };
      addJevChecks('dispatch', 'dispatch', 40);
      addJevChecks('receiving', 'receiving', 90);
    }

    if ((mod === 'to' || mod === 'ia') && history.length) {
      const inboxName = mod === 'ia' ? 'IA Findings Inbox' : 'TO Findings Inbox';
      history.forEach((h) => {
        if (!h.action_at) return;
        const isRecv = h.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH';
        const isBlocked = /BLOCKED/.test(h.finding_type || '');
        const shortFid = String(h.finding_id).slice(-6);
        const typeLabel = nice(h.finding_type || 'Finding');
        const skuBit = h.sku ? ` · ${h.sku}` : '';
        if (h.action === 'OPENED') {
          items.push({
            at: h.action_at,
            order: isRecv ? 95 : 42,
            outcome: isBlocked ? 'BLOCK' : 'FLAG',
            textHtml: `Routed to ${inboxName} — <a href="#/finding/${esc(h.finding_id)}">Finding #${esc(shortFid)}</a> (${esc(typeLabel)}${esc(skuBit)})`,
            sub: h.notes || (isBlocked ? 'Blocked by guardrail — resolve the conflict and resubmit' : 'Waiting for Approver manual review in Findings Inbox'),
          });
        } else if (h.action === 'REOPENED') {
          items.push({
            at: h.action_at,
            order: isRecv ? 96 : 43,
            outcome: isBlocked ? 'BLOCK' : 'FLAG',
            textHtml: `Reopened <a href="#/finding/${esc(h.finding_id)}">Finding #${esc(shortFid)}</a> (${esc(typeLabel)}${esc(skuBit)})`,
            sub: h.notes || '',
          });
        } else if (h.action === 'RESOLVED') {
          items.push({
            at: h.action_at,
            order: isRecv ? 100 : 50,
            outcome: 'OK',
            textHtml: `Resolved <a href="#/finding/${esc(h.finding_id)}">Finding #${esc(shortFid)}</a> (${esc(typeLabel)}${esc(skuBit)}) by ${esc(h.user_name || 'Approver')}`,
            sub: h.notes ? `Resolution notes: ${h.notes}` : '',
          });
        } else if (h.action === 'AUTO_RESOLVED') {
          const afterApprove = /approved by/i.test(h.notes || '');
          items.push({
            at: h.action_at,
            order: isRecv ? 100 : (afterApprove ? 62 : 45),
            outcome: 'OK',
            textHtml: `Auto-resolved <a href="#/finding/${esc(h.finding_id)}">Finding #${esc(shortFid)}</a> (${esc(typeLabel)}${esc(skuBit)})`,
            sub: h.notes || '',
          });
        }
      });
    }

    if (r.approved_at) {
      const rejected = !!r.decision_notes;
      const resolveNote = rejected ? '' : findResolutionNote(r.approver_name);
      const isAuto = !rejected && r.approver_name === 'Balance Audit';
      const approveSub = rejected
        ? r.decision_notes
        : (resolveNote
          ? `Approved via Finding — Resolution notes: ${resolveNote}`
          : (isAuto
            ? (mod === 'ia'
              ? 'All automated guardrails and risk checks passed — approved automatically'
              : 'All guardrails and Jev dispatch photo check passed')
            : ''));
      items.push({
        at: r.approved_at, order: 60, outcome: rejected ? 'REJECTED' : 'OK',
        text: isAuto ? 'Auto-approved by Balance Audit' : `${rejected ? 'Rejected' : 'Approved'} by ${r.approver_name}`,
        sub: approveSub,
      });
    }

    if (mod === 'ia' && Array.isArray(pushes) && pushes.length) {
      pushes.slice().sort(byRow).forEach((p) => {
        const res = parsed(p.response);
        const refused = String(res.message || '').replace(/^Zoho \w+ \S+ failed: /, '');
        if (p.operation === 'ADOPT_EXISTING') {
          items.push({
            at: p.logged_at, order: 68, outcome: 'OK',
            text: 'Duplicate guard matched existing Zoho adjustment',
            sub: 'Linked existing Zoho record without writing a duplicate',
          });
        } else if (p.operation === 'ERROR' || (/^CREATE_/.test(p.operation) && p.status !== 'OK')) {
          items.push({
            at: p.logged_at, order: 69, outcome: 'FAILED',
            text: 'Zoho write attempt failed',
            sub: refused || (res.error ? String(res.error) : 'Zoho refused the write'),
          });
        } else if (p.operation === 'VERIFY' && p.status !== 'OK') {
          items.push({
            at: p.logged_at, order: 79, outcome: p.status === 'MISMATCH' ? 'MISMATCH' : 'FAILED',
            text: p.status === 'MISMATCH' ? 'Zoho read-back verification mismatch (IA-7)' : 'Zoho read-back verification failed (IA-7)',
            sub: (res.mismatches || []).join(' ') || refused || '',
          });
        }
      });
    }

    if (r.pushed_at) {
      const zid = r.zoho_adjustment_id || r.zoho_to_id;
      items.push({ at: r.pushed_at, order: 70, outcome: 'OK', text: 'Posted in Zoho Inventory', sub: zid ? `Zoho ID: ${zid}` : '' });
    }
    if (r.verified_at) {
      items.push({
        at: r.verified_at, order: 80, outcome: 'OK',
        text: mod === 'ia' ? 'Verified against Zoho (IA-7)' : 'Verified against Zoho',
        sub: mod === 'ia' ? 'Automated read-back confirmed Zoho status, warehouse, items & quantities match' : '',
      });
    }
    if (mod === 'to' && r.status === 'RECEIPT_REVIEW' && r.receipt_claimed_at) {
      items.push({ at: r.receipt_claimed_at, order: 85, outcome: 'OK', text: `Receipt claimed by ${r.receipt_claimed_by} — waiting for an Approver`, sub: r.receipt_notes || '' });
    }
    if (mod === 'to' && r.transferred_at) {
      const recvResolveNote = findResolutionNote(r.receipt_approved_by);
      const subBits = [];
      if (r.receipt_approved_by) subBits.push(`Confirmed by ${r.receipt_approved_by}`);
      if (recvResolveNote) subBits.push(`Resolution notes: ${recvResolveNote}`);
      items.push({
        at: r.transferred_at, order: 110, outcome: 'OK',
        text: `Marked Transferred / Received at destination${r.received_by ? ` by ${r.received_by}` : ''}`,
        sub: subBits.join(' · '),
      });
    }
    if (!items.length) return table([], [], 'Nothing recorded yet.');
    items.sort((a, b) => String(a.at).localeCompare(String(b.at)) || ((a.order || 0) - (b.order || 0)));
    const rows = items.map((x) => `<li class="${tone(x.outcome)}"><span class="step-text"><b>${x.textHtml || esc(x.text)}</b>${x.sub ? `<span class="step-sub">${esc(x.sub)}</span>` : ''}${x.factsObj ? `<div class="step-facts">${facts(x.factsObj)}</div>` : ''}${x.detailsHtml || ''}</span><span class="step-tag">${dt(x.at)}</span></li>`);
    return `<div class="card steps-card"><ul class="steps">${rows.join('')}</ul></div>`;
  }

  // Prepares a photo file for Jev (TypeSafe): scales down to at most 1400px
  // (safely below TypeSafe's 1568px ceiling) and pads/keeps each side at least
  // 320px (safely above TypeSafe's minimum image dimension), outputting clean
  // JPEG base64 so multi-photo uploads stay fast and never trip dimension errors.
  async function preparePhotoFile(file) {
    if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} is larger than 10MB.`);
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const el = new Image();
        el.onload = () => res(el);
        el.onerror = () => rej(new Error(`Could not read ${file.name}.`));
        el.src = url;
      });
      const maxDim = 1400;
      const minDim = 320;
      const srcW = img.width || 1;
      const srcH = img.height || 1;
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      const drawW = Math.max(1, Math.round(srcW * scale));
      const drawH = Math.max(1, Math.round(srcH * scale));
      const c = document.createElement('canvas');
      c.width = Math.max(minDim, drawW);
      c.height = Math.max(minDim, drawH);
      const ctx2d = c.getContext('2d');
      ctx2d.fillStyle = '#ffffff';
      ctx2d.fillRect(0, 0, c.width, c.height);
      ctx2d.drawImage(img, Math.floor((c.width - drawW) / 2), Math.floor((c.height - drawH) / 2), drawW, drawH);
      const dataUrl = c.toDataURL('image/jpeg', 0.85);
      return { data: dataUrl.split(',')[1], mime: 'image/jpeg', name: file.name.replace(/\.[^.]+$/, '') + '.jpg' };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function toVerificationSection(r, photoData) {
    const canUpload = has('REQUESTER') || has('RESOLVER') || has('ADMIN');
    const pct = (v) => `${Math.round((Number(v) || 0) * 100)}%`;

    function stageCard(stage, title, sub, editable, lockHint) {
      const st = (photoData && photoData[stage]) || { photos: [], latest_check: null, is_current: false, matched: false };
      const latest = st.latest_check;
      const mismatchLabel = (x) => {
        if (x.matched) return pill('MATCH', 'Match');
        if (!x.sku_match && !x.qty_match) return pill('MISMATCH', 'SKU & Qty mismatch');
        if (!x.sku_match) return pill('MISMATCH', 'SKU mismatch');
        return pill('MISMATCH', 'Qty mismatch');
      };
      const stageBadgeLabel = () => {
        if (!latest || latest.status !== 'MISMATCH') return 'Jev mismatch';
        const bad = (latest.results || []).filter((x) => !x.matched);
        const skuBad = bad.some((x) => !x.sku_match);
        const qtyBad = bad.some((x) => !x.qty_match);
        if (skuBad && qtyBad) return 'SKU & Qty mismatch';
        if (skuBad) return 'SKU mismatch';
        if (qtyBad) return 'Qty mismatch';
        return 'Jev mismatch';
      };
      let jevPill = pill('PENDING_APPROVAL', editable ? 'Waiting for photo' : 'Not started');
      if (st.photos.length && !st.is_current) jevPill = pill('FLAG', 'Needs Jev check');
      else if (latest && latest.status === 'MATCH') jevPill = pill('MATCH', 'Jev matched');
      else if (st.resolved_override) jevPill = pill('OK', 'Resolved in Findings');
      else if (latest && latest.status === 'MISMATCH') jevPill = pill('MISMATCH', stageBadgeLabel());
      else if (latest && latest.status === 'ERROR') jevPill = pill('ERROR', 'Jev error');

      let pendingSuffix = ' — verified.';
      if (stage === 'dispatch' && r.status === 'PENDING_APPROVAL') {
        let reasons = [];
        try {
          const lc = typeof r.last_check === 'string' ? JSON.parse(r.last_check) : (r.last_check || {});
          reasons = [...new Set([...(lc.approvals || []), ...(lc.flags || [])])];
        } catch (e) { reasons = []; }
        pendingSuffix = reasons.length
          ? ` — dispatch cleared (waiting for Approver: ${esc(reasons.join('; '))}).`
          : ' — dispatch cleared (waiting for Approver).';
      }
      const overrideNote = st.resolved_override
        ? `<div class="alert ok" style="margin-top:10px">Mismatch manually verified &amp; resolved in Findings (${(st.resolved_findings || []).map((f) => `<a href="#/finding/${esc(f.ROWID)}">#${esc(String(f.ROWID).slice(-6))}</a>`).join(', ')})${pendingSuffix}</div>`
        : '';

      const thumbs = st.photos.length
        ? `<div class="photo-thumbs">${st.photos.map((p) => `<div class="photo-thumb">
            <img src="data:${esc(p.photo_mime || 'image/jpeg')};base64,${p.photo_b64}" alt="${esc(p.photo_name || stage)}">
            <div class="photo-meta"><span title="${esc(p.photo_name || '')}">${esc(p.photo_name || 'photo')}</span>${editable && canUpload ? `<button type="button" class="photo-del" data-photo-del="${esc(p.ROWID)}" title="Remove photo">&times;</button>` : ''}</div>
          </div>`).join('')}</div>`
        : '';

      const resultsHtml = latest && latest.status === 'ERROR'
        ? `<div class="alert bad" style="margin-top:10px"><b>Jev check error:</b> ${esc(latest.error_message || 'Could not reach Jev.')}</div>`
        : (latest && latest.results && latest.results.length
          ? `<div style="margin-top:10px">${table(['SKU', ['Expected', 'num'], 'SKU check', 'Qty check', 'Result'],
              latest.results.map((x) => `<tr><td class="nowrap"><b>${esc(x.sku)}</b></td><td class="num">${esc(x.expected_qty)}</td><td>${x.sku_match ? pill('MATCH', `Match (${pct(x.sku_prob)})`) : pill('MISMATCH', `Mismatch (${pct(x.sku_prob)})`)}</td><td>${x.qty_match ? pill('MATCH', `Match (${pct(x.qty_prob)})`) : pill('MISMATCH', `Mismatch (${pct(x.qty_prob)})`)}</td><td>${mismatchLabel(x)}</td></tr>`))}
              <p class="small muted" style="margin:6px 0 0">Checked ${dt(latest.checked_at)} by ${esc(latest.checked_by)}${latest.model ? ` · ${esc(latest.model)}` : ''}${!st.is_current ? ' · <b>Photos changed — run Jev check again</b>' : ''}</p></div>`
          : '');

      const controls = editable && canUpload
        ? `<div class="photo-upload-row">
            <label class="btn btn-sm photo-pick" data-photo-pick="${stage}">Choose photos<input type="file" accept="image/*" multiple data-photo-input="${stage}"></label>
            <span class="small muted photo-selected" data-photo-selected="${stage}">Select photo(s) — uploads &amp; checks with Jev automatically</span>
            ${st.photos.length ? `<button type="button" class="btn btn-plain btn-sm" data-photo-recheck="${stage}">Re-check with Jev</button>` : ''}
          </div>`
        : (lockHint ? `<p class="small muted verify-lock">${esc(lockHint)}</p>` : '');

      return `<div class="card verify-card" id="verify-${stage}">
        <div class="verify-head">
          <div><h3>${esc(title)}</h3><p class="small muted" style="margin:2px 0 0">${esc(sub)}</p></div>
          ${jevPill}
        </div>
        ${thumbs}
        ${overrideNote}
        ${controls}
        ${resultsHtml}
      </div>`;
    }

    const canDispatch = ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL'].includes(r.status);
    const canReceiving = ['PUSHED', 'RECEIPT_REVIEW'].includes(r.status);
    const dispatchCard = stageCard(
      'dispatch',
      'Dispatch photo check',
      'Required before approval: upload photo(s) of packed items/labels for Jev SKU & qty check.',
      canDispatch,
      '',
    );
    const receivingCard = stageCard(
      'receiving',
      'Receiving photo check',
      'Required before Transferred: upload photo(s) on arrival for Jev SKU & qty check.',
      canReceiving,
      !canReceiving && ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL', 'APPROVED'].includes(r.status)
        ? 'Opens once this Transfer Order is approved and in transit.'
        : '',
    );
    return `<h2>Photo Verification (Jev)</h2><div class="verify-grid">${dispatchCard}${receivingCard}</div>`;
  }

  async function detail(mod, id) {
    setView('<p class="muted">Loading…</p>');
    const d = await API.get(`/${mod}/requests/${id}`);
    const r = d.request;
    const photoData = mod === 'to' ? await API.get(`/to/requests/${id}/photos`).catch(() => null) : null;
    const mine = String(r.submitter_id) === String(S.me.id);
    let lastCheck = null;
    try { lastCheck = r.last_check ? JSON.parse(r.last_check) : null; } catch (e) { /* ignore */ }

    const bin = (v) => esc((d.bins || {})[v] || v || '—');
    const num = (v) => (v === null || v === undefined || v === '' ? '—' : esc(v));
    // What the checks read from Zoho for this line, the way the Creator grid keeps it.
    const checkedLines = mod === 'ia' && d.lines.some((l) => l.validation_status);
    const snapshot = (l) => `<tr class="line-check"><td></td><td colspan="5">
      <span class="pill ${l.validation_status === 'Blocked' ? 'BLOCKED' : 'OK'}">${esc(l.validation_status)}</span>
      <span class="muted">On hand ${num(l.system_qty)} · committed ${num(l.committed_stock)} · incoming PO ${num(l.incoming_po)}${l.bin_location ? ` · bins: ${esc(l.bin_location)}` : ''}</span>
      ${l.validation_notes ? `<div class="step-sub">${esc(l.validation_notes)}</div>` : ''}</td></tr>`;
    const lines = d.lines.flatMap((l, i) => (mod === 'ia'
      ? [`<tr><td>${i + 1}</td><td class="nowrap"><b>${esc(l.sku || '—')}</b></td><td>${esc(l.item_name || '—')}</td><td class="num">${esc(l.qty)}</td><td>${bin(l.bin_id)}</td><td class="num">${num(l.bin_qty)}</td></tr>`,
        ...(checkedLines && l.validation_status ? [snapshot(l)] : [])]
      : [`<tr><td>${i + 1}</td><td class="nowrap"><b>${esc(l.sku || '—')}</b></td><td>${esc(l.item_name || '—')}</td><td class="num">${esc(l.qty)}</td><td>${bin(l.source_bin)}</td><td>${bin(l.dest_bin)}</td></tr>`]));

    // Least destructive on the left, the main action on the right.
    const metaSet = (S.meta && S.meta.settings) || {};
    const allowSelf = !!metaSet.allow_self_approval;
    const openFindings = Array.isArray(d.open_findings) ? d.open_findings : [];
    const openDispatchF = mod === 'to'
      ? openFindings.filter((f) => ['TO_PHOTO_DISPATCH_MISMATCH', 'TO_GUARDRAIL_REVIEW', 'TO_GUARDRAIL_BLOCKED'].includes(f.finding_type))
      : [];
    const openRecvF = mod === 'to' ? openFindings.filter((f) => f.finding_type === 'TO_PHOTO_RECEIVING_MISMATCH') : [];
    const openIaF = mod === 'ia'
      ? openFindings.filter((f) => ['IA_GUARDRAIL_REVIEW', 'IA_GUARDRAIL_BLOCKED'].includes(f.finding_type))
      : [];
    const hideToApprove = mod === 'to' && (openDispatchF.length > 0 || (metaSet.to_auto_approve && metaSet.to_require_dispatch_check));
    const hideIaApprove = mod === 'ia' && openIaF.length > 0;
    const hideToConfirmReceipt = mod === 'to' && (openRecvF.length > 0 || !!metaSet.to_require_receiving_check);
    const canDelete = has('ADMIN') || !!(S.me && S.me.can_delete_requests);
    const sysOwned = String(r.submitter_id) === 'SYSTEM_INV_COUNT' && (has('REQUESTER') || has('RESOLVER'));
    const canManage = mine || sysOwned || has('ADMIN');
    const canEdit = canManage || !!(S.me && S.me.can_edit_requests);
    const btn = [];
    if (canManage && ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL', 'APPROVED', 'PUSH_FAILED'].includes(r.status)) btn.push('<button class="btn btn-plain" data-a="cancel">Cancel request</button>');
    // Hard delete, not a status change -- only while nothing has been decided yet.
    if (canDelete && r.status === 'PENDING_APPROVAL') btn.push('<button class="btn btn-danger" data-a="delete">Delete</button>');
    if (has('APPROVER') && (!mine || allowSelf) && r.status === 'PENDING_APPROVAL') {
      btn.push('<button class="btn btn-danger" data-a="reject">Reject…</button>');
      if (!hideToApprove && !hideIaApprove) btn.push('<button class="btn btn-ok" data-a="approve">Approve</button>');
    }
    // Editing while PENDING_APPROVAL pulls it out of the approval queue (back to DRAFT) until resubmitted.
    if (canEdit && ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL'].includes(r.status)) btn.push(`<a class="btn" href="#/${mod}/edit/${r.ROWID}">Edit &amp; resubmit</a>`);
    // APPROVED normally lasts a moment; if a push was interrupted it stays, and this sends it again safely.
    if (canManage && ['PUSH_FAILED', 'VERIFY_FAILED', 'APPROVED'].includes(r.status)) btn.push(`<button class="btn" data-a="retry">${r.status === 'VERIFY_FAILED' ? 'Re-verify' : r.status === 'APPROVED' ? 'Write to Zoho now' : 'Retry push'}</button>`);
    if (mod === 'to' && r.status === 'PUSHED' && !hideToConfirmReceipt) btn.push('<button class="btn btn-ok" data-a="confirm-receipt">Confirm receipt at destination</button>');
    // A receipt claim needs a different Approver to confirm or reject it — not the person who claimed it (unless allow_self_approval is on).
    if (mod === 'to' && r.status === 'RECEIPT_REVIEW' && has('APPROVER') && (r.receipt_claimed_by !== S.me.name || allowSelf)) {
      btn.push('<button class="btn btn-danger" data-a="reject-receipt">Reject claim…</button>');
      if (!hideToConfirmReceipt) btn.push('<button class="btn btn-ok" data-a="approve-receipt">Confirm receipt</button>');
    }
    // Start a new request with the same warehouse, reason and lines (a rejected one can be fixed this way).
    if ((has('REQUESTER') || has('RESOLVER')) && ['REJECTED', 'CANCELLED', 'VERIFIED', 'TRANSFERRED'].includes(r.status)) {
      btn.push(`<button class="btn ${r.status === 'REJECTED' && mine ? '' : 'btn-plain'}" data-a="copy">${r.status === 'REJECTED' ? 'Fix &amp; submit as new' : 'Copy as new'}</button>`);
    }
    const back = mine ? [`#/${mod}/mine`, `My ${NAMES[mod]}s`] : (r.status === 'PENDING_APPROVAL' && has('APPROVER') ? [`#/${mod}/approval`, 'Approval Queue'] : [`#/${mod}/all`, `All ${NAMES[mod]}s`]);
    const findingsBanner = openFindings.length
      ? (mod === 'ia'
        ? `<div class="alert warn"><b>Open in IA Findings:</b> ${openFindings.map((f) => `<a href="#/finding/${esc(f.ROWID)}"><b>#${esc(String(f.ROWID).slice(-6))} (${esc(nice(f.finding_type))})</b></a>`).join(', ')} — ${r.status === 'PENDING_APPROVAL' ? 'an Approver must review and resolve the open finding in IA Findings to approve and write this Inventory Adjustment to Zoho.' : 'review the guardrail block and resubmit once fixed.'}</div>`
        : `<div class="alert warn"><b>Open in TO Findings:</b> ${openFindings.map((f) => `<a href="#/finding/${esc(f.ROWID)}"><b>#${esc(String(f.ROWID).slice(-6))} (${esc(nice(f.finding_type))})</b></a>`).join(', ')} — ${r.status === 'PENDING_APPROVAL' ? 'an Approver must resolve the open finding(s) in Findings to approve and send this Transfer Order to Zoho.' : (['PUSHED', 'RECEIPT_REVIEW'].includes(r.status) ? 'an Approver must resolve the open receiving finding in Findings to mark this Transfer Order as Transferred.' : 'review and resolve in Findings.')}</div>`)
      : '';

    setView(`${pageHead(`${esc(r.request_no)} ${pill(r.status, toLabel(mod, r.status))}`, { back, actions: btn.join('') })}
      ${findingsBanner}
      ${r.status === 'PENDING_APPROVAL' && mine && !allowSelf && !openFindings.length ? '<div class="alert info">Waiting for an Approver. You cannot approve your own request.</div>' : ''}
      ${r.last_error ? `<div class="alert bad"><b>Last error:</b> ${esc(r.last_error)}</div>` : ''}
      ${r.decision_notes ? `<div class="alert bad"><b>Rejected:</b> ${esc(r.decision_notes)}</div>` : ''}
      ${checkBox(lastCheck, ['DRAFT', 'BLOCKED'].includes(r.status) ? '' : 'Blocked at the last check:', { showPending: ['DRAFT', 'BLOCKED', 'PENDING_APPROVAL'].includes(r.status) })}
      <div class="card"><dl class="kv">
        ${mod === 'ia' ? `<dt>Warehouse</dt><dd>${esc(whName(r.warehouse_id))}</dd>` : `<dt>Route</dt><dd>${esc(whName(r.source_wh))} → ${esc(whName(r.dest_wh))}</dd>`}
        <dt>Reason</dt><dd>${esc((reason(mod.toUpperCase(), r.reason_code) || {}).label || r.reason_code)}</dd>
        ${r.sub_reason ? `<dt>Sub-reason</dt><dd>${esc(r.sub_reason)}</dd>` : ''}
        ${r.so_number ? `<dt>${mod === 'ia' ? 'For SO #' : 'Sales Order'}</dt><dd>${esc(r.so_number)}</dd>` : ''}
        ${mod === 'ia' && r.adjustment_date ? `<dt>Date</dt><dd>${esc(r.adjustment_date)}${r.adjustment_type === 'value' ? ' · value adjustment' : ''}</dd>` : ''}
        ${mod === 'to' && r.transfer_date ? `<dt>Date</dt><dd>${esc(r.transfer_date)}</dd>` : ''}
        ${r.account_label ? `<dt>Account</dt><dd>${esc(r.account_label)}</dd>` : ''}
        ${r.branch ? `<dt>Branch</dt><dd>${esc(r.branch)}</dd>` : ''}
        <dt>Reference</dt><dd>${esc(r.reference_no || '—')}</dd>
        <dt>Notes</dt><dd>${esc(r.notes || '—')}</dd>
        <dt>Submitted by</dt><dd>${esc(r.submitter_name)} · ${dt(r.submitted_at)}</dd>
        ${r.approver_name ? `<dt>Decided by</dt><dd>${esc(r.approver_name)} · ${dt(r.approved_at)}</dd>` : ''}
        ${r.finding_id ? `<dt>Corrective for</dt><dd><a href="#/finding/${esc(r.finding_id)}">Finding ${shortId(r.finding_id)}</a></dd>` : ''}
        <dt>Zoho</dt><dd>${esc(r.zoho_adjustment_id || r.zoho_to_id || '—')} ${r.zoho_status ? `(${esc(r.zoho_status)})` : ''} ${r.verified_at ? `· verified ${dt(r.verified_at)}` : ''}</dd>
        ${r.status === 'RECEIPT_REVIEW' ? `<dt>Receipt claimed by</dt><dd>${esc(r.receipt_claimed_by)} · ${dt(r.receipt_claimed_at)}
          ${r.receipt_notes ? `<div class="small muted">${esc(r.receipt_notes)}</div>` : ''}${receiptPhoto(r)}</dd>` : ''}
        ${r.receipt_rejected_notes && r.status === 'PUSHED' ? `<dt>Last receipt claim rejected</dt><dd>${esc(r.receipt_rejected_notes)}</dd>` : ''}
        ${r.received_by ? `<dt>Received by</dt><dd>${esc(r.received_by)}${r.receipt_approved_by ? `, confirmed by ${esc(r.receipt_approved_by)}` : ''} · ${dt(r.transferred_at)}${receiptPhoto(r)}</dd>` : ''}
      </dl></div>
      <h2>Lines</h2>${table(mod === 'ia' ? [['#', 'col-n'], 'SKU', 'Item name', ['Qty', 'num'], 'Bin', ['Bin qty', 'num']] : [['#', 'col-n'], 'SKU', 'Item name', ['Qty', 'num'], 'Source bin', 'Destination bin'], lines)}
      ${mod === 'to' && !['CANCELLED', 'REJECTED'].includes(r.status) ? toVerificationSection(r, photoData) : ''}
      ${d.why_blocked ? `<div class="card inv"><div class="inv-head"><h2>Why this was stopped</h2></div><p class="inv-say bad">${esc(d.why_blocked)}</p></div>` : ''}
      <h2>Checks</h2>${checksSection(d.audit)}
      <h2>Timeline</h2>${timelineSection(r, mod, d.audit, photoData, d.finding_history, d.pushes)}
      <h2>What happened in Zoho</h2>${zohoSection(d.pushes)}`);

    $$('[data-a]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
      const a = b.dataset.a;
      if (a === 'copy') {
        const copyLine = ({ item_id, sku, item_name, qty, bin_id, bin_qty, source_bin, dest_bin }) => (mod === 'ia' ? { item_id, sku, item_name, qty, bin_id, bin_qty } : { item_id, sku, item_name, qty, source_bin, dest_bin });
        await form(mod, null, null, true, { header: pickHeader(r), lines: d.lines.map(copyLine) });
        return;
      }
      if (a === 'reject') {
        const reasonText = await ask({ title: `Reject ${r.request_no}`, text: 'Nothing will be written to Zoho. The requester is notified with your reason.', input: 'Reason for rejecting', required: true, okText: 'Reject request', okClass: 'btn-danger' });
        if (!reasonText) return;
        await API.post(`/${mod}/requests/${id}/reject`, { reason: reasonText });
      } else if (a === 'cancel') {
        if (!(await ask({ title: `Cancel ${r.request_no}?`, text: 'The request is withdrawn. Nothing will be written to Zoho.', okText: 'Cancel request', okClass: 'btn-danger' }))) return;
        await API.post(`/${mod}/requests/${id}/cancel`);
      } else if (a === 'delete') {
        if (!(await ask({ title: `Delete ${r.request_no}?`, text: 'This removes the request permanently — not a status change, and there is no undo.', okText: 'Delete permanently', okClass: 'btn-danger' }))) return;
        await API.del(`/${mod}/requests/${id}`);
        toast(`${r.request_no} deleted.`);
        location.hash = mine ? `#/${mod}/mine` : `#/${mod}/approval`;
        return;
      } else if (a === 'approve') {
        if (!(await ask({ title: `Approve ${r.request_no}?`, text: 'Blocking checks run again, then the request is written to Zoho and verified.', okText: 'Approve', okClass: 'btn-ok' }))) return;
        await API.post(`/${mod}/requests/${id}/approve`);
      } else if (a === 'confirm-receipt') {
        const done = await new Promise((resolve) => {
          formModal({
            title: 'Confirm receipt',
            okText: 'Submit for approval',
            okClass: 'btn-ok',
            body: `<p>This says ${esc(r.request_no)} was received at ${esc(whName(r.dest_wh))}. Jev receiving photo verification must match SKU and quantity before marking as Transferred.</p>
              <div><label for="rc-notes">Notes</label><textarea id="rc-notes" placeholder="Optional"></textarea></div>
              <div><label for="rc-photo">Receiving photos for Jev SKU &amp; qty check (multiple allowed, max 10MB each)</label><input id="rc-photo" type="file" accept="image/*" multiple></div>`,
            onOk: async (box) => {
              const notes = $('#rc-notes', box).value.trim();
              const files = Array.from($('#rc-photo', box).files || []);
              let photos = [];
              if (files.length) photos = await Promise.all(files.map(preparePhotoFile));
              await API.post(`/${mod}/requests/${id}/confirm-receipt`, { notes, photo: photos[0] });
              if (photos.length) {
                try {
                  const jr = await API.post(`/to/requests/${id}/photos`, { stage: 'receiving', photos });
                  if (jr && jr.check && jr.check.status === 'MISMATCH') toast('Receiving photo mismatch flagged to TO Findings Inbox.', true);
                  else if (jr && jr.auto_completed === 'transferred') toast('Jev receiving photo matched — transfer marked as Transferred!');
                } catch (e) {
                  toast(e.message, true);
                }
              }
              resolve(true);
            },
            onClose: () => resolve(false),
          });
        });
        if (!done) return;
      } else if (a === 'approve-receipt') {
        if (!(await ask({ title: `Confirm the receipt on ${r.request_no}?`, text: 'This tells Zoho the transfer is complete, and uploads the photo (if one was attached).', okText: 'Confirm receipt', okClass: 'btn-ok' }))) return;
        await API.post(`/${mod}/requests/${id}/approve-receipt`);
      } else if (a === 'reject-receipt') {
        const reasonText = await ask({ title: `Reject the receipt claim on ${r.request_no}?`, text: 'It goes back to in-transit so receipt can be claimed again.', input: 'Reason', required: true, okText: 'Reject claim', okClass: 'btn-danger' });
        if (!reasonText) return;
        await API.post(`/${mod}/requests/${id}/reject-receipt`, { notes: reasonText });
      } else {
        await API.post(`/${mod}/requests/${id}/${a}`);
      }
      // An Approver working through the queue is taken straight to the next request.
      if (a === 'approve' || a === 'reject') {
        const after = (await API.get(`/${mod}/requests/${id}`)).request;
        const failed = /FAILED|BLOCKED/.test(after.status);
        const queue = failed ? [] : (await API.get(`/${mod}/requests?scope=approval`)).rows;
        if (queue.length) {
          toast(`${r.request_no}: ${nice(after.status)}. ${queue.length} more waiting — opening the next one.`);
          location.hash = `#/${mod}/${queue[0].ROWID}`;
          return;
        }
        toast(`${r.request_no}: ${nice(after.status)}.${failed ? '' : ' The approval queue is empty.'}`, failed);
      } else {
        toast('Done.');
      }
      detail(mod, id);
    })));

    if (mod === 'to') {
      const notifyJevResult = (res, stage) => {
        const chk = res && res.check;
        if (!chk) { toast('Photos updated.'); return; }
        if (chk.status === 'ERROR') toast(`Jev check failed: ${chk.error_message || 'error'}`, true);
        else if (chk.status === 'MISMATCH') {
          const detailText = (chk.results || []).filter((x) => !x.matched).map((x) => {
            const why = !x.sku_match && !x.qty_match ? 'SKU & Qty mismatch' : (!x.sku_match ? 'SKU mismatch' : 'Qty mismatch');
            return `${x.sku}: ${why}`;
          }).join('; ');
          toast(`Jev ${stage} mismatch (${detailText || `${res.mismatches} SKU`}) — flagged to TO Findings Inbox.`, true);
        } else if (res.auto_approved === 'pushed' || res.auto_approved === 'transferred') toast('Dispatch photo matched & all guardrails passed — Transfer Order approved automatically and sent to Zoho!');
        else if (res.auto_approved === 'needs_approval') toast('Dispatch photo matched — waiting for an Approver because a guardrail flagged this transfer.');
        else if (res.auto_approved === 'blocked') toast('Dispatch photo matched, but a guardrail blocked this transfer — see Checks below.', true);
        else if (res.auto_completed === 'transferred') toast('Jev receiving check matched — transfer marked as Transferred!');
        else toast(`Jev ${stage} photo check matched!`);
      };
      $$('[data-photo-input]').forEach((inp) => inp.addEventListener('change', async () => {
        const stage = inp.dataset.photoInput;
        const files = Array.from(inp.files || []);
        if (!files.length) return;
        const lbl = $(`[data-photo-selected="${stage}"]`);
        const pick = $(`[data-photo-pick="${stage}"]`);
        inp.disabled = true;
        if (pick) pick.classList.add('disabled');
        if (lbl) lbl.textContent = `Uploading ${files.length} photo${files.length === 1 ? '' : 's'} & checking with Jev…`;
        try {
          const photos = await Promise.all(files.map(preparePhotoFile));
          const res = await API.post(`/to/requests/${id}/photos`, { stage, photos });
          notifyJevResult(res, stage);
          detail(mod, id);
        } catch (e) {
          toast(e.message || 'Upload failed.', true);
          inp.disabled = false;
          inp.value = '';
          if (pick) pick.classList.remove('disabled');
          if (lbl) lbl.textContent = 'Select photo(s) — uploads & checks with Jev automatically';
        }
      }));
      $$('[data-photo-recheck]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
        const stage = b.dataset.photoRecheck;
        const res = await API.post(`/to/requests/${id}/photos/check`, { stage });
        notifyJevResult(res, stage);
        detail(mod, id);
      })));
      $$('[data-photo-del]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
        await API.del(`/to/requests/${id}/photos/${b.dataset.photoDel}`);
        toast('Photo removed.');
        detail(mod, id);
      })));
    }
  }

  window.RequestViews = { list, form, detail, openTransfers };
})();
