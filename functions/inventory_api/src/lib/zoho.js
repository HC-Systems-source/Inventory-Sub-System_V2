'use strict';
// Zoho Inventory API client. EVERY endpoint path and field name used by the
// subsystem lives in this one file, so Phase 0 verification against the test
// org only has to touch here (architecture Section 12 note).
//
// Items marked "VERIFY" are best-known field names that must be confirmed with
// the test organization (Admin > Zoho Test page, and a real test push) before
// going live.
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
let memToken = null;
let memExpiry = 0;

async function accessToken(capp) {
  if (capp && typeof capp.connection === 'function') {
    try {
      const conn = capp.connection({
        zoho_inventory: {
          client_id: config.zohoClientId(),
          client_secret: config.zohoClientSecret(),
          auth_url: `${config.zohoAccountsUrl()}/oauth/v2/token`,
          refresh_url: `${config.zohoAccountsUrl()}/oauth/v2/token`,
          refresh_token: config.zohoRefreshToken(),
          expires_in: '3600',
        },
      });
      return await conn.getConnector('zoho_inventory').getAccessToken();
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
  }

  async call(method, path, { query = {}, body } = {}) {
    if (!config.zohoOrgId()) throw new ZohoError('ZOHO_ORG_ID is not set (secrets.json).', 0, null);
    const token = await accessToken(this.capp);
    const params = new URLSearchParams({ organization_id: config.zohoOrgId() });
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') params.set(k, v);
    const url = `${config.zohoBase()}${path}?${params}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Zoho-oauthtoken ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch (e) { json = { raw: text }; }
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

  // ---- Items ----
  async searchItems(text) {
    const r = await this.call('GET', '/items', { query: { search_text: text, per_page: 25 } });
    return (r.items || []).map((i) => ({ item_id: String(i.item_id), name: i.name, sku: i.sku || '', unit: i.unit || '', status: i.status }));
  }

  async getItem(itemId) {
    const r = await this.call('GET', `/items/${itemId}`);
    return r.item;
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
  // VERIFY: line field names (quantity_adjusted + location_id/warehouse_id) and
  // the bin payload. Bins are only sent when the setting zoho_send_bins = true.
  buildAdjustmentPayload(reqRow, lines, reasonLabel, sendBins) {
    return {
      date: String(reqRow.submitted_at || '').slice(0, 10) || undefined,
      reason: reasonLabel,
      reference_number: reqRow.request_no,
      description: `${reqRow.request_no} — Inventory Subsystem${reqRow.notes ? ` — ${String(reqRow.notes).slice(0, 400)}` : ''}`,
      adjustment_type: 'quantity',
      line_items: lines.map((l) => {
        const li = { item_id: l.item_id, quantity_adjusted: Number(l.qty), [this.f.id]: reqRow.warehouse_id };
        if (sendBins && l.bin_id) li.storages = [{ storage_id: l.bin_id, quantity: Math.abs(Number(l.qty)) }]; // VERIFY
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
      date: String(reqRow.submitted_at || '').slice(0, 10) || undefined,
      [this.f.toFrom]: reqRow.source_wh,
      [this.f.toTo]: reqRow.dest_wh,
      description: `${reqRow.request_no} — Inventory Subsystem${reqRow.so_number ? ` — SO ${reqRow.so_number}` : ''}`,
      is_intransit_order: !!inTransit,
      line_items: lines.map((l) => ({ item_id: l.item_id, name: l.item_name || undefined, quantity_transfer: Number(l.qty) })),
    };
  }

  async createTransfer(payload) {
    const r = await this.call('POST', '/transferorders', { body: payload });
    return r.transfer_order;
  }

  async getTransfer(id) {
    const r = await this.call('GET', `/transferorders/${id}`);
    return r.transfer_order;
  }

  async markTransferred(id) {
    return this.call('POST', `/transferorders/${id}/markastransferred`);
  }

  // Transfer orders have no reference field, so the duplicate guard looks at
  // today's transfers between the same pair and checks the description.
  async findTransferByRequestNo(reqRow) {
    const r = await this.call('GET', '/transferorders', { query: { date: String(reqRow.submitted_at || '').slice(0, 10), sort_column: 'created_time', sort_order: 'D' } });
    for (const t of (r.transfer_orders || []).slice(0, 25)) {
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

  // VERIFY: whether a created bill lands as draft. The finding records the
  // status Zoho actually returned so nobody assumes "draft" blindly.
  async createBill(payload) {
    const r = await this.call('POST', '/bills', { body: payload });
    return r.bill;
  }

  // ---- Sales Returns / Credit Notes (SR module) ----
  async getSalesReturn(id) {
    const r = await this.call('GET', `/salesreturns/${id}`);
    return r.salesreturn;
  }

  // VERIFY: salesreturn_id query param and the draft conversion endpoint.
  async createCreditNote(payload, salesReturnId) {
    const r = await this.call('POST', '/creditnotes', { body: payload, query: { salesreturn_id: salesReturnId } });
    return r.creditnote;
  }

  async markCreditNoteDraft(id) {
    return this.call('POST', `/creditnotes/${id}/status/draft`);
  }
}

module.exports = { Zoho, ZohoError, fields };
