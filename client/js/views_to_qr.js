/* QR box labels for a Transfer Order: generate one label per box, then scan
   them while packing (Sent) and again on arrival (Received). Counting boxes
   this way is reliable even for a single bulky item per box, which a photo a
   person (or an AI) has to count by eye is not. */
(function () {
  const { esc, $, $$, pageHead, setView, toast, act, table } = UI;

  function tallyTable(tally) {
    return table(['SKU', 'Item name', ['Expected', 'num'], ['Sent', 'num'], ['Received', 'num']],
      tally.map((t) => `<tr><td><b>${esc(t.sku)}</b></td><td>${esc(t.item_name)}</td><td class="num">${t.expected}</td><td class="num">${t.sent}</td><td class="num">${t.received}</td></tr>`),
      'No boxes generated yet.');
  }

  async function labels(id) {
    setView('<p class="muted">Loading…</p>');
    const r = await API.get(`/to/requests/${id}`);
    const req = r.request;
    const back = [`#/to/${id}`, req.request_no];

    async function render() {
      const data = await API.get(`/to/requests/${id}/qr-labels`);
      if (!data.labels.length) {
        setView(`${pageHead(`QR boxes — ${esc(req.request_no)}`, { back })}
          <div class="card"><p class="muted">No boxes generated yet. One QR label is made per unit on each line — a line with qty 5 gets 5 boxes, one per physical box.</p>
          <button class="btn btn-ok" id="genBtn">Generate QR Codes</button></div>`);
        $('#genBtn').addEventListener('click', () => act($('#genBtn'), async () => { await API.post(`/to/requests/${id}/qr-labels/generate`); await render(); }));
        return;
      }
      const cards = data.labels.map((l) => `<div class="qr-box"><img data-code="${esc(l.code)}" alt="QR code for box ${l.box_seq}">
          <div class="qr-cap"><b>${esc(l.sku)}</b><br>${esc(l.item_name)}<br>Box ${l.box_seq}${l.scanned_sent_at ? ' · Sent' : ''}${l.scanned_received_at ? ' · Received' : ''}</div></div>`).join('');
      const totalSent = (data.tally || []).reduce((n, t) => n + (Number(t.sent) || 0), 0);
      const scanStage = totalSent > 0 && ['PUSHED', 'RECEIPT_REVIEW'].includes(req.status) ? 'received' : 'sent';
      setView(`${pageHead(`QR boxes — ${esc(req.request_no)}`, { back, actions: `<a class="btn" href="#/to/${id}/scan/${scanStage}">Scan boxes</a> <button class="btn btn-plain" id="printBtn">Print</button>` })}
        <div class="card print-hide"><h2>Tally</h2>${tallyTable(data.tally)}</div>
        <h2 class="print-hide">Box labels</h2><div class="qr-grid">${cards}</div>`);
      $$('img[data-code]').forEach((img) => {
        const qr = window.qrcode(0, 'M');
        qr.addData(img.dataset.code);
        qr.make();
        // A full 4-module quiet zone (margin = cellSize * 4) around the code
        // so jsQR can reliably find it later when scanned off a printed label.
        img.src = qr.createDataURL(4, 16);
      });
      $('#printBtn').addEventListener('click', () => window.print());
    }
    await render();
  }

  async function scan(id, presetStage) {
    const [r, initialQr] = await Promise.all([
      API.get(`/to/requests/${id}`),
      API.get(`/to/requests/${id}/qr-labels`),
    ]);
    const req = r.request;
    const sentCount = (data) => (data.tally || []).reduce((n, t) => n + (Number(t.sent) || 0), 0);
    const hasSent = sentCount(initialQr) > 0;
    // Never default or switch to "received" while Sent qty is still 0 --
    // packing at source must be scanned first before arrival/receiving.
    const defaultStage = hasSent && ['PUSHED', 'RECEIPT_REVIEW'].includes(req.status) ? 'received' : 'sent';
    const stage = hasSent ? (presetStage || defaultStage) : 'sent';
    setView(`${pageHead(`Scan boxes — ${esc(req.request_no)}`, { back: [`#/to/${id}/qr`, req.request_no] })}
      <div class="card">
        <label for="scanType">Scanning</label>
        <select id="scanType"><option value="sent">Packing at source (Sent)</option><option value="received">Arrived at destination (Received)</option></select>
        <p id="scanModeBanner" class="scan-mode-banner"></p>
        <div class="scan-wrap"><video id="scanVideo" playsinline muted></video><canvas id="scanCanvas" class="hidden"></canvas></div>
        <p id="scanMsg" class="muted">Point the camera at a box's QR label.</p>
        <button class="btn btn-plain" id="finishBtn">Finish scanning</button>
      </div>
      <div class="card"><h2>Tally</h2><div id="scanTally"></div></div>`);

    const video = $('#scanVideo');
    const canvas = $('#scanCanvas');
    const ctx2d = canvas.getContext('2d');
    let stream = null;
    let scanning = false;
    let busy = false;

    function updateModeBanner() {
      const v = $('#scanType').value;
      $('#scanModeBanner').textContent = v === 'received'
        ? 'Scanning as RECEIVED (arrival at destination)'
        : 'Scanning as SENT (packing at source)';
      $('#scanModeBanner').className = `scan-mode-banner ${v}`;
    }

    function syncModeLock(data) {
      const canReceive = sentCount(data) > 0;
      const sel = $('#scanType');
      const recOpt = sel.querySelector('option[value="received"]');
      if (recOpt) recOpt.disabled = !canReceive;
      if (!canReceive && sel.value !== 'sent') sel.value = 'sent';
      updateModeBanner();
    }

    $('#scanType').value = stage;
    $('#scanType').addEventListener('change', updateModeBanner);
    $('#scanTally').innerHTML = tallyTable(initialQr.tally);
    syncModeLock(initialQr);

    async function refreshTally() {
      const data = await API.get(`/to/requests/${id}/qr-labels`);
      $('#scanTally').innerHTML = tallyTable(data.tally);
      syncModeLock(data);
      return data;
    }

    // Once every generated box has been scanned for the active side, there is
    // nothing left to point the camera at -- finish automatically (same check
    // as the manual button) and head back to the transfer instead of leaving
    // the camera running on an already-complete scan.
    async function finishAndClose(activeStage) {
      stop();
      const res = await API.post(`/to/requests/${id}/qr-labels/finish`, { stage: activeStage });
      let msg;
      if (res.mismatches) msg = `${res.mismatches} SKU${res.mismatches === 1 ? '' : 's'} short — flagged to the TO Findings Inbox for review.`;
      else if (activeStage === 'sent') msg = 'All boxes scanned Sent — upload dispatch photo(s) on the TO page for Jev verification.';
      else if (res.auto_completed === 'transferred') msg = 'All boxes matched on arrival — transfer marked as Transferred.';
      else if (res.auto_completed === 'awaiting_photo_check') msg = 'All boxes scanned Received — upload receiving photo(s) on the TO page for Jev verification.';
      else if (res.auto_completed === 'verify_failed') msg = 'All boxes matched, but Zoho did not confirm Transferred — check the transfer page.';
      else if (res.auto_completed === 'failed') msg = 'All boxes matched, but marking it Transferred in Zoho failed — check the transfer page.';
      else msg = 'All boxes accounted for.';
      toast(msg, !!res.mismatches || (res.auto_completed && !['transferred', 'awaiting_photo_check'].includes(res.auto_completed)));
      setTimeout(() => { window.location.hash = `#/to/${id}`; }, 1500);
    }

    $('#finishBtn').addEventListener('click', () => act($('#finishBtn'), () => finishAndClose($('#scanType').value)));

    function stop() {
      scanning = false;
      if (stream) stream.getTracks().forEach((t) => t.stop());
    }

    async function tick() {
      if (!scanning) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA && !busy) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx2d.getImageData(0, 0, canvas.width, canvas.height);
        const found = window.jsQR(img.data, img.width, img.height);
        if (found && found.data) {
          busy = true;
          const stageNow = $('#scanType').value;
          try {
            await API.post(`/to/requests/${id}/qr-labels/scan`, { code: found.data, type: stageNow });
            toast('Box scanned.');
            const data = await refreshTally();
            const complete = data.tally.length > 0 && data.tally.every((t) => (stageNow === 'sent' ? t.sent >= t.expected : t.received >= t.sent));
            if (complete) { await finishAndClose(stageNow); return; }
          } catch (e) {
            toast(e.message, true);
          } finally {
            // A brief pause so the same box held in frame isn't read again immediately.
            setTimeout(() => { busy = false; }, 1200);
          }
        }
      }
      if (scanning) requestAnimationFrame(tick);
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream;
      await video.play();
      scanning = true;
      requestAnimationFrame(tick);
    } catch (e) {
      $('#scanMsg').textContent = `Could not access the camera: ${e.message}`;
    }

    window.addEventListener('hashchange', stop, { once: true });
  }

  window.ToQrViews = { labels, scan };
})();
