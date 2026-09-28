/* Small UI helpers shared by all views. */
(function () {
  const S = { me: null, meta: null };

  const esc = (v) => String(v === undefined || v === null ? '' : v)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const pill = (status) => `<span class="pill ${esc(status)}">${esc(String(status || '').replace(/_/g, ' '))}</span>`;
  const dt = (v) => (v ? esc(String(v).slice(0, 16)) : '');
  const has = (role) => !!(S.me && S.me.roles.includes(role));

  function setView(html) {
    $('#view').innerHTML = html;
    window.scrollTo(0, 0);
  }

  let toastTimer;
  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `toast${bad ? ' bad' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), bad ? 8000 : 4000);
  }

  function modal(html) {
    $('#modalBox').innerHTML = html;
    $('#modal').classList.remove('hidden');
    return $('#modalBox');
  }
  const closeModal = () => $('#modal').classList.add('hidden');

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

  // Guardrail result box shown after submit.
  function checkBox(check) {
    if (!check) return '';
    const s = check.summary || check;
    const part = (cls, title, items) => (items && items.length ? `<div class="alert ${cls}"><b>${title}</b><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '');
    return part('bad', 'Blocked — fix these and submit again:', s.blocks)
      + part('warn', 'Needs approval:', s.approvals)
      + part('warn', 'Warnings (FLAG):', s.flags);
  }

  function table(headers, rows, emptyText) {
    if (!rows.length) return `<div class="card muted">${esc(emptyText || 'Nothing here.')}</div>`;
    return `<div class="table-wrap"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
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
            ? items.map((i, n) => `<div data-n="${n}"><b>${esc(i.sku || '—')}</b> ${esc(i.name)}</div>`).join('')
            : '<div class="muted">No items found</div>';
          box.classList.remove('hidden');
          $$('[data-n]', box).forEach((d) => d.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const it = items[Number(d.dataset.n)];
            input.value = `${it.sku ? `${it.sku} — ` : ''}${it.name}`;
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

  window.UI = { S, esc, $, $$, pill, dt, has, setView, toast, modal, closeModal, act, whName, warehouseOptions, reasonOptions, reason, checkBox, table, attachItemPicker };
})();
