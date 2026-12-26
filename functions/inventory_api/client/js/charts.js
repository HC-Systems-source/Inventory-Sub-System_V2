/* Small SVG charts drawn by hand.

   No chart library: the app already loads from a slow warehouse connection and
   a library would be larger than everything else here put together. These three
   shapes cover what the dashboard needs, they take their colours from the CSS
   variables so both themes work, and every slice carries its own <title> so the
   figure is readable on hover and to a screen reader. */
(function () {
  const { esc } = UI;

  // Violet first, then the status colours, then quieter tints for the long tail.
  const PALETTE = ['#7c3aed', '#a78bfa', '#22c55e', '#f59e0b', '#ef4444', '#3b82f6', '#14b8a6', '#c084fc', '#64748b'];
  // A status keeps the same colour wherever it appears, so the eye can follow it.
  const STATUS_COLOUR = {
    VERIFIED: '#22c55e', TRANSFERRED: '#22c55e', APPROVED: '#16a34a',
    PENDING_APPROVAL: '#f59e0b', PUSHED: '#3b82f6',
    BLOCKED: '#ef4444', PUSH_FAILED: '#dc2626', VERIFY_FAILED: '#dc2626', REJECTED: '#b91c1c',
    DRAFT: '#94a3b8', CANCELLED: '#94a3b8',
  };
  const colourFor = (label, i) => STATUS_COLOUR[label] || PALETTE[i % PALETTE.length];

  const nice = (s) => String(s).replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
  const sum = (rows) => rows.reduce((t, r) => t + Number(r.value || 0), 0);

  function empty(msg) {
    return `<p class="chart-empty">${esc(msg || 'Nothing to show yet.')}</p>`;
  }

  /* Doughnut. One ring, drawn with stroke-dasharray so there is no path maths,
     and the total in the middle where people look first. */
  function donut(rows, { total, centreLabel } = {}) {
    const data = (rows || []).filter((r) => Number(r.value) > 0);
    if (!data.length) return empty();
    const whole = total === undefined ? sum(data) : total;
    const r = 54;
    const c = 2 * Math.PI * r;
    let at = 0;
    const ring = data.map((d, i) => {
      const part = whole ? (Number(d.value) / whole) * c : 0;
      const seg = `<circle class="seg" cx="70" cy="70" r="${r}" fill="none" stroke="${colourFor(d.label, i)}" stroke-width="16"
        stroke-dasharray="${part.toFixed(2)} ${(c - part).toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}" transform="rotate(-90 70 70)"
        ><title>${esc(nice(d.label))}: ${d.value}</title></circle>`;
      at += part;
      return seg;
    }).join('');
    const legend = data.map((d, i) => `<li><span class="dot" style="background:${colourFor(d.label, i)}"></span>
      <span class="k">${esc(nice(d.label))}</span><b>${d.value}</b></li>`).join('');
    return `<div class="chart-donut"><svg viewBox="0 0 140 140" role="img" aria-label="Doughnut chart">${ring}
      <text x="70" y="66" class="c-total">${whole}</text><text x="70" y="84" class="c-sub">${esc(centreLabel || 'total')}</text></svg>
      <ul class="chart-legend">${legend}</ul></div>`;
  }

  /* Horizontal bars for names that need room (reasons, warehouses, finding types). */
  function bars(rows, { max } = {}) {
    const data = (rows || []).filter((r) => Number(r.value) > 0).slice(0, max || 6);
    if (!data.length) return empty();
    const top = Math.max(...data.map((d) => Number(d.value)));
    return `<ul class="chart-bars">${data.map((d, i) => `<li>
      <span class="k" title="${esc(nice(d.label))}">${esc(nice(d.label))}</span>
      <span class="track"><span class="fill" style="width:${top ? (d.value / top) * 100 : 0}%;background:${colourFor(d.label, i)}"></span></span>
      <b>${d.value}</b></li>`).join('')}</ul>`;
  }

  /* Columns over time. Two series side by side; a day with nothing still gets
     its slot, so a quiet week looks quiet instead of disappearing. */
  function columns(days, series) {
    const rows = days || [];
    if (!rows.length) return empty();
    const top = Math.max(1, ...rows.map((d) => Math.max(...series.map((s) => Number(d[s.key]) || 0))));
    const body = rows.map((d) => {
      const pair = series.map((s) => {
        const v = Number(d[s.key]) || 0;
        return `<span class="col" style="height:${(v / top) * 100}%;background:${s.colour}"><title>${esc(d.day)} · ${esc(s.name)}: ${v}</title></span>`;
      }).join('');
      return `<li><span class="cols">${pair}</span><span class="d">${esc(String(d.day).slice(8))}</span></li>`;
    }).join('');
    const key = series.map((s) => `<span><span class="dot" style="background:${s.colour}"></span>${esc(s.name)}</span>`).join('');
    return `<div class="chart-cols"><ul>${body}</ul><div class="chart-key">${key}</div></div>`;
  }

  window.Charts = { donut, bars, columns, colourFor, PALETTE };
})();
