'use strict';
// Zoho Inventory API client. EVERY endpoint path and field name used by the
// subsystem lives in this one file, so Phase 0 verification against the test
// org only has to touch here (architecture Section 12 note).
//
// Items marked "VERIFY" are best-known field names that must be confirmed with
// the test organization (Admin > Zoho Test page, and a real test push) before
// going live.
const crypto = require('crypto');
const config = require('./config');

class ZohoError extends Error {
  constructor(message, httpStatus, body) {
    super(message);
    this.httpStatus = httpStatus;
    this.body = body;
  }
}

// Field names differ between the current "Locations" model and older
// "Warehouses" orgs. ZOHO_LOCATION_MODE picks one. VERIFY on the test org.
function fields() {
  if (config.locationMode() === 'warehouses') {
    return {
      listPath: '/settings/warehouses', listKey: 'warehouses',
      id: 'warehouse_id', name: 'warehouse_name',
      itemStockArray: 'warehouses', stockOnHand: 'warehouse_stock_on_hand',
      availableForSale: 'warehouse_actual_available_for_sale_stock',
      committed: 'warehouse_actual_committed_stock',
      actualAvailable: 'warehouse_actual_available_stock',
      toFrom: 'from_warehouse_id', toTo: 'to_warehouse_id',
    };
  }
  return {
    listPath: '/locations', listKey: 'locations',
    id: 'location_id', name: 'location_name',
    itemStockArray: 'locations', stockOnHand: 'location_stock_on_hand',
    availableForSale: 'location_actual_available_for_sale_stock',
    committed: 'location_actual_committed_stock',
    actualAvailable: 'location_actual_available_stock',
    toFrom: 'from_location_id', toTo: 'to_location_id',
  };
}

// ---- OAuth access token --------------------------------------------------
// Preferred: Catalyst Connections SDK (token cached in Catalyst Cache so every
// function instance shares one token). Fallback: in-memory cache.
// Bins of a warehouse change rarely; keep them for ten minutes per function instance.
const binCache = new Map();
// A bin chosen in the form is a Zoho storage_id (all digits). Older rows hold free text.
const isBinId = (v) => /^\d+$/.test(String(v || ''));

let memToken = null;
let memExpiry = 0;
// Zoho keeps only a limited number of access tokens alive per refresh token:
// when others are issued, the one Catalyst cached can stop working while
// Catalyst still believes it is valid. After Zoho refuses a token, this
// instance uses its own freshly issued one for the rest of the hour.
let directUntil = 0;
let lastForced = 0;

async function accessToken(capp, force) {
  if (force) {
    memToken = null;
    directUntil = Date.now() + 55 * 60 * 1000;
  }
  if (Date.now() >= directUntil && capp && typeof capp.connection === 'function') {
    try {
      // Catalyst caches the access token under the connector name. The name
      // carries a fingerprint of the refresh token, so replacing the refresh
      // token (new scopes) never reuses an access token made from the old one.
      const name = `zoho_inventory_${crypto.createHash('sha256').update(config.zohoRefreshToken() || '').digest('hex').slice(0, 10)}`;
      const conn = capp.connection({
        [name]: {
          client_id: config.zohoClientId(),
          client_secret: config.zohoClientSecret(),
          auth_url: `${config.zohoAccountsUrl()}/oauth/v2/token`,
          refresh_url: `${config.zohoAccountsUrl()}/oauth/v2/token`,
          refresh_token: config.zohoRefreshToken(),
          expires_in: '3600',
        },
      });
      return await conn.getConnector(name).getAccessToken();
    } catch (e) {
      console.error('Catalyst connector token failed, using direct refresh:', e.message);
    }
  }
  if (memToken && Date.now() < memExpiry) return memToken;
  const params = new URLSearchParams({
    refresh_token: config.zohoRefreshToken(),
    client_id: config.zohoClientId(),
    client_secret: config.zohoClientSecret(),
    grant_type: 'refresh_token',
  });
  const res = await fetch(`${config.zohoAccountsUrl()}/oauth/v2/token?${params}`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  if (!body.access_token) throw new ZohoError(`Zoho token refresh failed: ${body.error || res.status}`, res.status, body);
  memToken = body.access_token;
  memExpiry = Date.now() + ((body.expires_in || 3600) - 300) * 1000;
  return memToken;
}

class Zoho {
  constructor(capp) {
    this.capp = capp;
    this.f = fields();
    this.itemCache = new Map();
  }

  // `form`, when given, is a FormData (a file upload) — sent as-is so fetch
  // sets its own multipart boundary; `body` (plain JSON) is mutually exclusive.
  async call(method, path, { query = {}, body, form } = {}) {
    if (!config.zohoOrgId()) throw new ZohoError('ZOHO_ORG_ID is not set (secrets.json).', 0, null);
    let token = await accessToken(this.capp);
    const params = new URLSearchParams({ organization_id: config.zohoOrgId() });
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') params.set(k, v);
    const url = `${config.zohoBase()}${path}?${params}`;
    const send = () => fetch(url, {
      method,
      headers: {
        Authorization: `Zoho-oauthtoken ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: form || (body ? JSON.stringify(body) : undefined),
    });
    let res = await send();
    // Rate limited: wait once and try again. Reads only — a write is never
    // repeated blindly (the push retry and its duplicate guard handle those).
    if (res.status === 429 && method === 'GET') {
      await new Promise((r) => setTimeout(r, 2000));
      res = await send();
    }
    let text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch (e) { json = { raw: text }; }
    // "Not authorized" (code 57) is also what Zoho answers for a token it has
    // dropped. Nothing was done, so get a fresh token and send once more — at
    // most once every five minutes, since a real permission problem looks the same.
    if ((res.status === 401 || json.code === 57) && Date.now() - lastForced > 5 * 60 * 1000) {
      lastForced = Date.now();
      token = await accessToken(this.capp, true);
      res = await send();
      text = await res.text();
      try { json = JSON.parse(text); } catch (e) { json = { raw: text }; }
    }
    if (!res.ok || (json.code !== undefined && json.code !== 0)) {
      throw new ZohoError(`Zoho ${method} ${path} failed: ${json.message || res.status}`, res.status, json);
    }
    return json;
  }

  // Attaches a photo/document to a Zoho record — confirmed live for both
  // Transfer Orders and Inventory Adjustments: POST /{module}/{id}/attachment,
  // multipart, one file per call under the field name "attachment" (Zoho's own
  // UI caps this at 5 files / 10MB each, not enforced again here).
  async uploadAttachment(path, { data, mime, name }) {
    const form = new FormData();
    form.append('attachment', new Blob([Buffer.from(data, 'base64')], { type: mime || 'application/octet-stream' }), name || 'attachment');
    return this.call('POST', path, { form });
  }

  // ---- Warehouses / locations (TO-2, warehouse sync) ----
  async listWarehouses() {
    const r = await this.call('GET', this.f.listPath);
    return (r[this.f.listKey] || []).map((w) => ({
      zoho_warehouse_id: String(w[this.f.id]),
      name: w[this.f.name],
      active: String(w.status || 'active').toLowerCase() === 'active',
      raw: w,
    }));
  }

  // ---- Bins (Zoho calls them storage locations) ----
  // Verified on the test org: GET /storagelocations?location_id= lists a
  // warehouse's bins; adding item_id returns only the bins that hold the item,
  // with its quantity. Needs a scope wider than settings.READ.
  async listBins(warehouseId, itemId) {
    const key = String(warehouseId);
    if (!itemId) {
      const hit = binCache.get(key);
      if (hit && Date.now() - hit.at < 600000) return hit.bins;
    }
    // Zoho's /storagelocations answers with the id field named for the
    // current model (warehouse_id or location_id) -- VERIFIED against the
    // live org: a hardcoded location_id here always read undefined and
    // dropped every real bin.
    const f = fields();
    const raw = [];
    let page = 1;
    let hasMore = true;
    // Zoho caps /storagelocations at 200 rows per page — warehouses like HC WH3 BAESA have 265+
    // bins, so paginate until has_more_page is false (capped at 50 pages as a safety guard).
    while (hasMore && page <= 50) {
      const r = await this.call('GET', '/storagelocations', {
        query: { [f.id]: warehouseId, ...(itemId ? { item_id: itemId } : {}), per_page: 200, page },
      });
      raw.push(...(r.storage_locations || []));
      hasMore = !!(r.page_context && r.page_context.has_more_page);
      page += 1;
    }
    const bins = raw
      .filter((b) => String(b[f.id]) === key && Number(b.status) !== 0)
      .map((b) => ({ id: String(b.storage_id), name: b.name, zone: b.zone_name || '', qty: Number(b.balance_quantity || 0) }));
    if (!itemId) binCache.set(key, { at: Date.now(), bins });
    return bins;
  }

  // ---- Items ----
  async findItemBySku(sku) {
    const s = String(sku || '').trim();
    if (!s) return null;
    const r = await this.call('GET', '/items', { query: { sku: s } });
    const list = r.items || [];
    const exact = list.find((i) => String(i.sku || '').trim().toLowerCase() === s.toLowerCase());
    const hit = exact || list[0];
    if (!hit) return null;
    return {
      item_id: String(hit.item_id),
      name: hit.name || '',
      sku: hit.sku || '',
      purchase_rate: Number(hit.purchase_rate || 0),
      status: hit.status || '',
      is_storage_location_enabled: hit.is_storage_location_enabled === undefined ? null : hit.is_storage_location_enabled === true,
    };
  }

  async searchItems(text) {
    const r = await this.call('GET', '/items', { query: { search_text: text, per_page: 25 } });
    return (r.items || []).map((i) => ({ item_id: String(i.item_id), name: i.name, sku: i.sku || '', unit: i.unit || '', status: i.status, category: i.category_name || '' }));
  }

  // Kept for a few seconds within one web request, so the submit check, the
  // pre-push re-check and both sides of a transfer read each item once.
  getItem(itemId) {
    const key = String(itemId);
    const hit = this.itemCache.get(key);
    if (hit && Date.now() - hit.at < 15000) return hit.item;
    const item = this.call('GET', `/items/${itemId}`).then((r) => r.item);
    this.itemCache.set(key, { at: Date.now(), item });
    item.catch(() => this.itemCache.delete(key));
    return item;
  }

  // Stock on Hand for one item in one warehouse (TO-1, TO-7). Architecture
  // Section 3: Stock on Hand, NOT actual_available_stock.
  async stockOnHand(itemId, warehouseId) {
    const item = await this.getItem(itemId);
    const arr = item[this.f.itemStockArray] || [];
    const row = arr.find((w) => String(w[this.f.id]) === String(warehouseId));
    return {
      item_id: String(itemId),
      name: item.name,
      sku: item.sku || '',
      warehouse_id: String(warehouseId),
      stock_on_hand: row ? Number(row[this.f.stockOnHand] || 0) : 0,
      found: !!row,
    };
  }

  // Everything the Creator form's own checks read about one item in one
  // warehouse, in a single item call: stock on hand, the stock Zoho will still
  // sell (available for sale), what open sales orders have committed, and
  // whether the item is bin tracked at all. `bin_enabled` is null when Zoho
  // does not report the flag, so a missing field never counts as "switched off".
  async itemCommitments(itemId, warehouseId) {
    const item = await this.getItem(itemId);
    const row = (item[this.f.itemStockArray] || []).find((w) => String(w[this.f.id]) === String(warehouseId));
    const num = (v, fallback = 0) => (v === undefined || v === null || v === '' || isNaN(Number(v)) ? fallback : Number(v));
    const stock = num(row && row[this.f.stockOnHand]);
    return {
      item_id: String(itemId),
      name: item.name,
      sku: item.sku || '',
      found: !!row,
      stock_on_hand: stock,
      // Older orgs do not return the "actual" figures; stock on hand is the honest fallback.
      available_for_sale: row && row[this.f.availableForSale] !== undefined ? num(row[this.f.availableForSale]) : stock,
      actual_available: row && row[this.f.actualAvailable] !== undefined ? num(row[this.f.actualAvailable]) : stock,
      committed: num(row && row[this.f.committed]),
      bin_enabled: item.is_storage_location_enabled === undefined ? null : item.is_storage_location_enabled === true,
    };
  }

  // Quantity still to arrive on open purchase orders for one item (ordered minus
  // received, summed). The Creator checks treat this as cover for committed stock.
  async incomingPurchaseOrders(itemId) {
    const pos = await this.openPurchaseOrdersForItem(itemId);
    const num = (v) => (isNaN(Number(v)) ? 0 : Number(v));
    const rows = pos.map((p) => {
      const ordered = num(p.total_ordered_quantity !== undefined ? p.total_ordered_quantity : p.quantity);
      const received = num(p.quantity_marked_as_received !== undefined ? p.quantity_marked_as_received : p.quantity_received);
      return {
        purchaseorder_number: p.purchaseorder_number, date: p.date, status: p.status || p.order_status,
        ordered, received, remaining: Math.max(0, ordered - received),
      };
    });
    return { total: rows.reduce((a, b) => a + b.remaining, 0), purchase_orders: rows };
  }

  // Transfer orders still in transit that carry this item (IA-11).
  async inTransitTransfersForItem(itemId) {
    const r = await this.call('GET', '/transferorders', { query: { status: 'in_transit', item_id: itemId, per_page: 200 } });
    return (r.transfer_orders || []).map((t) => ({ transfer_order_number: t.transfer_order_number, date: t.date, status: t.status }));
  }

  // Sales orders that are still live (not closed, void, fulfilled or confirmed)
  // and carry this item, with the packages of that customer that have not left
  // the building yet (IA-12). The Creator checks read every candidate order in
  // full; `maxOrders` keeps the number of Zoho calls bounded.
  async openSalesCommitments(itemId, { maxOrders = 20, includePackages = true } = {}) {
    const DONE = ['closed', 'void', 'fulfilled', 'confirmed'];
    const r = await this.call('GET', '/salesorders', { query: { item_id: itemId, per_page: 200 } });
    const live = (r.salesorders || []).filter((so) => !DONE.includes(String(so.status || '').toLowerCase()));
    const orders = [];
    const packages = [];
    const seenCustomers = new Set();
    for (const so of live.slice(0, Math.max(0, maxOrders))) {
      const full = (await this.call('GET', `/salesorders/${so.salesorder_id}`)).salesorder || {};
      const mine = (full.line_items || []).filter((l) => String(l.item_id) === String(itemId));
      if (!mine.length) continue;
      orders.push({
        salesorder_number: so.salesorder_number, date: so.date, status: so.status,
        quantity: mine.reduce((a, l) => a + (Number(l.quantity) || 0), 0),
      });
      if (!includePackages || !so.customer_id || seenCustomers.has(String(so.customer_id))) continue;
      seenCustomers.add(String(so.customer_id));
      const pr = await this.call('GET', '/packages', { query: { customer_id: so.customer_id, per_page: 200 } });
      for (const pkg of (pr.packages || []).filter((p) => !['shipped', 'delivered'].includes(String(p.status || '').toLowerCase()))) {
        const fullPkg = (await this.call('GET', `/packages/${pkg.package_id}`)).package || {};
        const mineP = (fullPkg.line_items || []).filter((l) => String(l.item_id) === String(itemId));
        if (mineP.length) {
          packages.push({
            package_number: pkg.package_number, date: pkg.date, status: pkg.status,
            quantity: mineP.reduce((a, l) => a + (Number(l.quantity) || 0), 0),
          });
        }
      }
    }
    return { orders, packages, checked: Math.min(live.length, maxOrders), total_live: live.length };
  }

  // "For SO #" on the form is a number; the Zoho custom field is a lookup, so
  // the sales order ID is what has to be sent (Creator script, FOR SO # block).
  async findSalesOrderIdByNumber(soNumber) {
    const no = String(soNumber || '').trim();
    if (!no) return '';
    const r = await this.call('GET', '/salesorders', { query: { salesorder_number: no } });
    const list = r.salesorders || [];
    const exact = list.find((so) => String(so.salesorder_number || '').trim() === no);
    return String((exact || list[0] || {}).salesorder_id || '');
  }

  // ---- Inventory Adjustments (IA push + IA-7 verify) ----
  // Verified on the test org: quantity_adjusted + location_id per line. A line's
  // bin goes in `storages` with in_quantity (stock added) or out_quantity (removed).
  // `extra` carries what the Creator form sends besides the lines: the account
  // the adjustment posts to and the four custom fields (account, branch,
  // sub-reason, For SO #). The reference number stays the request number — the
  // duplicate guard finds the adjustment by it — so the reference the requester
  // typed rides along in the description.
  buildAdjustmentPayload(reqRow, lines, reasonLabel, extra = {}) {
    const type = String(reqRow.adjustment_type || 'quantity').toLowerCase() === 'value' ? 'value' : 'quantity';
    const ref = String(reqRow.reference_no || '').trim();
    const customFields = [];
    const cf = (api_name, label, value) => { if (String(value || '').trim()) customFields.push({ api_name, label, value: String(value).trim() }); };
    // Confirmed live against this org's actual field config (GET
    // /settings/customfields?module=inventoryadjustment): Inventory Adjustment
    // only has TWO custom fields, cf_sub_reason and cf_for_so. Neither "Account"
    // nor "Branch" exist there — Account is the native adjustment_account_id
    // below (from ia_adjustment_account_id); Branch has no Zoho counterpart at
    // all here, so it is local metadata only. Sending either cf_account or
    // cf_branch made Zoho refuse the whole adjustment ("A custom field with the
    // label ... doesnot exist") — found live, on a real push the user tried.
    if (extra.sendCustomFields) {
      cf('cf_sub_reason', 'Sub-reason', reqRow.sub_reason);
      cf('cf_for_so', 'For SO #', extra.forSalesOrderId);
    }
    const payload = {
      date: String(reqRow.adjustment_date || reqRow.submitted_at || '').slice(0, 10) || undefined,
      reason: reasonLabel,
      // Zoho's own "Reference Number" field carries whatever the requester typed
      // into our own Reference field — the subsystem's request number stays in
      // the description instead, alongside who submitted it and the notes.
      reference_number: ref || reqRow.request_no,
      description: [
        `${reqRow.request_no} — Inventory Subsystem`,
        extra.submittedBy ? `Submitted by: ${extra.submittedBy}` : '',
        reqRow.notes ? `Notes: ${String(reqRow.notes).slice(0, 400)}` : '',
      ].filter(Boolean).join(' — '),
      adjustment_type: type,
      // Locations orgs take the warehouse on the header too (the Creator script
      // sends location_id there); warehouses orgs only know it per line.
      ...(this.f.id === 'location_id' ? { location_id: reqRow.warehouse_id } : {}),
      line_items: lines.map((l) => {
        const li = { item_id: l.item_id, [this.f.id]: reqRow.warehouse_id };
        if (type === 'value') {
          li.adjusted_value = Number(l.qty);
          return li;
        }
        li.quantity_adjusted = Number(l.qty);
        if (extra.accountId) li.adjustment_account_id = String(extra.accountId);
        if (isBinId(l.bin_id)) {
          const n = Math.abs(Number(l.bin_qty === null || l.bin_qty === undefined || l.bin_qty === '' ? l.qty : l.bin_qty));
          li.storages = [{ storage_id: String(l.bin_id), [Number(l.qty) < 0 ? 'out_quantity' : 'in_quantity']: n }];
        }
        return li;
      }),
    };
    if (extra.accountId) payload.adjustment_account_id = String(extra.accountId);
    if (customFields.length) payload.custom_fields = customFields;
    return payload;
  }

  async createAdjustment(payload) {
    const r = await this.call('POST', '/inventoryadjustments', { body: payload });
    return r.inventory_adjustment;
  }

  async getAdjustment(id) {
    const r = await this.call('GET', `/inventoryadjustments/${id}`);
    return r.inventory_adjustment;
  }

  // Duplicate guard (IA-7): the request number always opens the description,
  // whatever the requester's own Reference ended up in reference_number with —
  // so this matches on either, description first (it's always there).
  async findAdjustmentByReference(ref) {
    const r = await this.call('GET', '/inventoryadjustments', { query: { search_text: ref } });
    const list = r.inventory_adjustments || [];
    return list.find((a) => String(a.description || '').startsWith(`${ref} —`)) || list.find((a) => String(a.reference_number) === String(ref)) || null;
  }

  // ---- Transfer Orders ----
  // VERIFY: quantity_transfer, is_intransit_order, markastransferred.
  buildTransferPayload(reqRow, lines, inTransit, extra = {}) {
    const customFields = [];
    if (extra.sendCustomFields) {
      const cf = (api_name, label, value) => { if (String(value || '').trim()) customFields.push({ api_name, label, value: String(value).trim() }); };
      // Confirmed live against this org's actual field config (GET
      // /settings/customfields?module=transferorder) — Transfer Order's custom
      // fields are NOT the same api_names as Inventory Adjustment's:
      //   "Sub-Reason" is cf_reason (a fixed dropdown fed by our own Reason's
      //     label — Ordred Item / Transfer Stock / Inventory Revaluation /
      //     Concession - FurRep), not cf_sub_reason.
      //   "For SO #" is cf_for_order, not cf_for_so.
      //   "Created by" is cf_create_by (also a fixed dropdown of real staff
      //     first names — Andrea/Ellen/April/Edwin/Kurt — unrelated to our own
      //     login emails), fed from the submitter's mapped zoho_staff_name.
      cf('cf_reason', 'Sub-Reason', extra.reasonLabel);
      cf('cf_for_order', 'For SO #', extra.forSalesOrderId);
      cf('cf_create_by', 'Created by', extra.zohoCreatedBy);
    }
    return {
      // Zoho refuses a transfer without a number (verified on the test org).
      // The request number is used, so the two systems share one reference.
      transfer_order_number: reqRow.request_no,
      date: String(reqRow.transfer_date || reqRow.submitted_at || '').slice(0, 10) || undefined,
      [this.f.toFrom]: reqRow.source_wh,
      [this.f.toTo]: reqRow.dest_wh,
      // Zoho's own "Reason" field on this screen is this free-text description
      // (not a custom field) — it carries the request number first (for
      // findTransferByRequestNo), followed by Jev's verified SKU & quantity
      // summary (when present) and the subsystem's own Notes (capped at 500
      // chars to stay within Zoho's description limit).
      description: [
        `${reqRow.request_no} — Inventory Subsystem`,
        extra.jevSummary || '',
        reqRow.notes ? `Notes: ${String(reqRow.notes).slice(0, 200)}` : '',
      ].filter(Boolean).join(' — ').slice(0, 500),
      ...(customFields.length ? { custom_fields: customFields } : {}),
      is_intransit_order: !!inTransit,
      // Where bins are on, Zoho refuses the transfer ("Associate bin details")
      // unless each line says which bin the stock leaves and which it enters.
      line_items: lines.map((l) => ({
        item_id: l.item_id, name: l.item_name || undefined, quantity_transfer: Number(l.qty),
        ...(isBinId(l.source_bin) ? { from_storages: [{ storage_id: String(l.source_bin), out_quantity: Number(l.qty) }] } : {}),
        ...(isBinId(l.dest_bin) ? { to_storages: [{ storage_id: String(l.dest_bin), in_quantity: Number(l.qty) }] } : {}),
      })),
    };
  }

  async createTransfer(payload) {
    // Our own number is sent, so Zoho's automatic numbering is switched off for this call.
    const r = await this.call('POST', '/transferorders', { body: payload, query: { ignore_auto_number_generation: true } });
    return r.transfer_order;
  }

  async getTransfer(id) {
    const r = await this.call('GET', `/transferorders/${id}`);
    return r.transfer_order;
  }

  async updateTransfer(id, payload) {
    const r = await this.call('PUT', `/transferorders/${id}`, { body: payload });
    return r.transfer_order || r;
  }

  // Zoho needs the receipt date ("Invalid value passed for date" without it).
  async markTransferred(id, date) {
    return this.call('POST', `/transferorders/${id}/markastransferred`, { query: { date } });
  }

  // Transfer orders have no reference field, so the duplicate guard looks at
  // that day's transfers between the same pair and checks the description
  // (which always carries the request number). VERIFY: the date filter and
  // whether the list rows already include the description and warehouses.
  async findTransferByRequestNo(reqRow) {
    // The transfer carries the request number as its own number, so look for that first.
    const byNo = await this.call('GET', '/transferorders', { query: { transfer_order_number: reqRow.request_no, search_text: reqRow.request_no } });
    const hit = (byNo.transfer_orders || []).find((t) => String(t.transfer_order_number) === String(reqRow.request_no));
    if (hit) return this.getTransfer(hit.transfer_order_id);
    const r = await this.call('GET', '/transferorders', { query: { date: String(reqRow.submitted_at || '').slice(0, 10), sort_column: 'created_time', sort_order: 'D', per_page: 200 } });
    const samePair = (t) => (!t[this.f.toFrom] || String(t[this.f.toFrom]) === String(reqRow.source_wh))
      && (!t[this.f.toTo] || String(t[this.f.toTo]) === String(reqRow.dest_wh));
    for (const t of (r.transfer_orders || []).filter(samePair)) {
      // Skip the detail call when the list row already shows another description.
      if (t.description !== undefined && !String(t.description || '').includes(reqRow.request_no)) continue;
      const d = await this.getTransfer(t.transfer_order_id);
      if (String(d.description || '').includes(reqRow.request_no)) return d;
    }
    return null;
  }

  // ---- Purchase Orders / Bills (PO module) ----
  async getPurchaseOrder(id) {
    const r = await this.call('GET', `/purchaseorders/${id}`);
    return r.purchaseorder;
  }

  // Confirmed live: a GET here answers 405 (method not allowed), not 404, so
  // the route is real even though Zoho's own docs don't surface it plainly.
  async markPurchaseOrderIssued(id) {
    return this.call('POST', `/purchaseorders/${id}/status/issued`);
  }

  async openPurchaseOrdersForItem(itemId) {
    const r = await this.call('GET', '/purchaseorders', { query: { item_id: itemId } });
    const open = ['issued', 'open', 'partially_received'];
    return (r.purchaseorders || []).filter((p) => open.includes(String(p.status || p.order_status || '').toLowerCase()));
  }

  // Zoho's own pre-filled bill for a purchase order. With receive_ids, the lines
  // for received goods carry receive_id + receive_item_id; Zoho refuses a bill
  // on a received PO without them ("un-billed receive(s)"). Verified on the test org.
  async billLinesFromPurchaseOrder(poId, receiveIds) {
    const r = await this.call('GET', '/bills/editpage/frompurchaseorders', { query: { purchaseorder_ids: poId, receive_ids: (receiveIds || []).join(',') } });
    return (r.bill && r.bill.line_items) || [];
  }

  // The finding records the status Zoho actually returned, so nobody assumes "draft" blindly.
  async createBill(payload) {
    const r = await this.call('POST', '/bills', { body: payload });
    return r.bill;
  }

  // ---- Sales Returns / Credit Notes (SR module) ----
  async getSalesReturn(id) {
    const r = await this.call('GET', `/salesreturns/${id}`);
    return r.salesreturn;
  }

  // Zoho's own pre-filled credit note for a sales return: customer, invoice and
  // lines with invoice_item_id + salesreturn_item_id. Zoho answers "You must
  // create an invoice for the corresponding sales order" when there is none.
  // Verified on the test org.
  async creditNoteFromSalesReturn(salesReturnId) {
    const r = await this.call('GET', '/creditnotes/editpage/fromsalesreturn', { query: { salesreturn_id: salesReturnId } });
    return r.creditnote;
  }

  // Draft credit note for a sales return. Verified on the test org:
  //  - the return is named in the query (salesreturn_id), and the body is Zoho's
  //    own pre-filled credit note: with hand-picked fields Zoho answers
  //    "Invalid values are given for creation";
  //  - is_draft: true saves it as a draft (an open credit note cannot be turned
  //    back into a draft afterwards).
  // Display-only fields are left out; if Zoho still names a field it does not
  // accept, that field is dropped and the request sent again (nothing is
  // created by a refused request).
  async createDraftCreditNote(salesReturnId, extra) {
    const tpl = await this.creditNoteFromSalesReturn(salesReturnId);
    const HEAD_DROP = /^(status|current_sub_status|sales_channel|created_by_name|currency_code|currency_symbol|currency_name_formatted|branch_name|location_name|page_width|page_height|orientation|price_precision|tax_on_discount_preference|is_emailed|is_viewed_by_client|sub_total.*|tax_total|total.*|balance|roundoff_value|.*_formatted)$/;
    const LINE_DROP = /^(account_name|name|sku|unit|location_name|item_total|bcy_rate|sales_rate|purchase_rate|item_type|item_order)$/;
    const plain = (o, drop) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== '' && v !== null && typeof v !== 'object' && !drop.test(k)));
    const body = { ...plain(tpl, HEAD_DROP), ...extra, is_draft: true, line_items: (tpl.line_items || []).map((l) => plain(l, LINE_DROP)) };
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await this.call('POST', '/creditnotes', { body, query: { salesreturn_id: salesReturnId } });
        return { creditnote: r.creditnote, payload: body };
      } catch (e) {
        const m = /Invalid (?:value passed for|Element) (\w+)/.exec(e.message);
        const key = m && m[1];
        const inLines = key && (body.line_items || []).some((l) => key in l);
        // `line_items` itself is never dropped: without it there is nothing to
        // create, and deleting it made the retry throw on the line below.
        if (attempt >= 5 || !key || key === 'line_items' || (!(key in body) && !inLines)) throw e;
        delete body[key];
        (body.line_items || []).forEach((l) => { delete l[key]; });
      }
    }
  }
}

module.exports = { Zoho, ZohoError, fields, isBinId };
