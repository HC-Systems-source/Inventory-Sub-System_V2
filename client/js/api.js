/* API helper — talks to the inventory_api Express app on the same domain. */
(function () {
  const BASE = '/api';
  const LOGIN_URL = '/login.html';

  // TEMPORARY preview login: opening the app with #key=<shared secret> keeps
  // the key in this browser and skips the Catalyst login (server must allow it).
  function previewKey() {
    try {
      const m = location.hash.match(/^#key=(.+)$/);
      if (m) {
        localStorage.setItem('previewKey', decodeURIComponent(m[1]));
        history.replaceState(null, '', location.pathname + '#/');
      }
      return localStorage.getItem('previewKey') || '';
    } catch (e) {
      return '';
    }
  }

  async function call(method, path, body) {
    const opts = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    const key = previewKey();
    if (key) opts.headers['X-Preview-Key'] = key;
    // Preview only: "Switch user" in the top bar acts as a second person (ignored once login is on).
    try { if (localStorage.getItem('previewAs') === '2') opts.headers['X-Preview-As'] = '2'; } catch (e) { /* storage off */ }
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(BASE + path, opts);
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (res.status === 401) {
      window.location.href = LOGIN_URL;
      throw new Error('Please log in.');
    }
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.details = data.details;
      throw err;
    }
    return data;
  }

  window.API = {
    LOGIN_URL,
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b || {}),
    put: (p, b) => call('PUT', p, b || {}),
    del: (p) => call('DELETE', p),
  };
})();
