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
      toFrom: 'from_warehouse_id', toTo: 'to_warehouse_id',
    };
  }
  return {
    listPath: '/locations', listKey: 'locations',
    id: 'location_id', name: 'location_name',
    itemStockArray: 'locations', stockOnHand: 'location_stock_on_hand',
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

  async call(method, path, { query = {}, body } = {}) {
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
      body: body ? JSON.stringify(body) : undefined,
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
    const r = await this.call('GET', '/storagelocations', { query: { location_id: warehouseId, item_id: itemId } });
    const bins = (r.storage_locations || [])
      .filter((b) => String(b.location_id) === key && Number(b.status) !== 0)
      .map((b) => ({ id: String(b.storage_id), name: b.name, qty: Number(b.balance_quantity || 0) }));
    if (!itemId) binCache.set(key, { at: Date.now(), bins });
    return bins;
  }

  // ---- Items ----
  async searchItems(text) {
    const r = await this.call('GET', '/items', { query: { search_text: text, per_page: 25 } });
    return (r.items || []).map((i) => ({ item_id: String(i.item_id), name: i.name, sku: i.sku || '', unit: i.unit || '', status: i.status }));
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

  // ---- Inventory Adjustments (IA push + IA-7 verify) ----
  // Verified on the test org: quantity_adjusted + location_id per line. A line's
  // bin goes in `storages` with in_quantity (stock added) or out_quantity (removed).
  buildAdjustmentPayload(reqRow, lines, reasonLabel) {
    return {
      date: String(reqRow.submitted_at || '').slice(0, 10) || undefined,
      reason: reasonLabel,
      reference_number: reqRow.request_no,
      description: `${reqRow.request_no} — Inventory Subsystem${reqRow.notes ? ` — ${String(reqRow.notes).slice(0, 400)}` : ''}`,
      adjustment_type: 'quantity',
      line_items: lines.map((l) => {
        const li = { item_id: l.item_id, quantity_adjusted: Number(l.qty), [this.f.id]: reqRow.warehouse_id };
        if (isBinId(l.bin_id)) {
          const n = Math.abs(Number(l.bin_qty === null || l.bin_qty === undefined || l.bin_qty === '' ? l.qty : l.bin_qty));
          li.storages = [{ storage_id: String(l.bin_id), [Number(l.qty) < 0 ? 'out_quantity' : 'in_quantity']: n }];
        }
        return li;
      }),
    };
  }

  async createAdjustment(payload) {
    const r = await this.call('POST', '/inventoryadjustments', { body: payload });
    return r.inventory_adjustment;
  }

  async getAdjustment(id) {
    const r = await this.call('GET', `/inventoryadjustments/${id}`);
    return r.inventory_adjustment;
  }

  // Duplicate guard (IA-7): the request number is written to reference_number.
  async findAdjustmentByReference(ref) {
    const r = await this.call('GET', '/inventoryadjustments', { query: { reference_number: ref, search_text: ref } });
    return (r.inventory_adjustments || []).find((a) => String(a.reference_number) === String(ref)) || null;
  }

  // ---- Transfer Orders ----
  // VERIFY: quantity_transfer, is_intransit_order, markastransferred.
  buildTransferPayload(reqRow, lines, inTransit) {
    return {
      // Zoho refuses a transfer without a number (verified on the test org).
      // The request number is used, so the two systems share one reference.
      transfer_order_number: reqRow.request_no,
      date: String(reqRow.submitted_at || '').slice(0, 10) || undefined,
      [this.f.toFrom]: reqRow.source_wh,
      [this.f.toTo]: reqRow.dest_wh,
      description: `${reqRow.request_no} — Inventory Subsystem${reqRow.so_number ? ` — SO ${reqRow.so_number}` : ''}`,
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
