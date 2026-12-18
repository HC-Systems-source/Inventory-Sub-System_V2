'use strict';
// TypeSafe AI "Jev" System One client for visual SKU & quantity verification
// on Transfer Order dispatch and receiving photos.
//
// Endpoint: POST https://api.typesafe.ai/v1/systemone
// Auth:     Authorization: Bearer <TYPESAFE_API_KEY>
// Images:   TypeSafe-Danger-Zone-Images: true + top-level `assets` map.
const config = require('./config');
const { numSetting } = require('./settings');

const DEFAULT_URL = 'https://api.typesafe.ai/v1/systemone';
const DEFAULT_MODEL = 'jev-latest';
const TIMEOUT_MS = 25000;

const apiKey = () => String(config.get('TYPESAFE_API_KEY') || '').trim();
const apiUrl = () => String(config.get('TYPESAFE_API_URL') || DEFAULT_URL).trim();
const configured = () => !!apiKey();

function imageFormat(mime, name) {
  const m = String(mime || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  if (m.includes('png') || n.endsWith('.png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg') || n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'jpeg';
  return null;
}

// Group TO lines by SKU so a transfer with the same SKU on two lines is checked
// as one combined expected quantity.
function groupLines(lines) {
  const map = new Map();
  for (const l of lines || []) {
    const sku = String(l.sku || l.item_id || '').trim();
    if (!sku) continue;
    if (!map.has(sku)) map.set(sku, { sku, item_name: String(l.item_name || '').trim(), expected_qty: 0 });
    map.get(sku).expected_qty += Number(l.qty) || 0;
  }
  return [...map.values()];
}

function buildPayload({ request, lines, stage, photos, model }) {
  const grouped = groupLines(lines);
  const assets = {};
  const photoKeys = [];
  photos.forEach((p, idx) => {
    const key = `photo_${idx + 1}`;
    const fmt = imageFormat(p.photo_mime || p.mime, p.photo_name || p.name);
    if (!fmt) throw new Error(`Photo "${p.photo_name || p.name || key}" must be JPEG or PNG for Jev verification.`);
    const rawB64 = String(p.photo_b64 || p.data || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!rawB64) throw new Error(`Photo "${p.photo_name || p.name || key}" has no image data.`);
    assets[key] = { type: 'image', format: fmt, data_base64: rawB64 };
    photoKeys.push(key);
  });

  const stageLabel = stage === 'dispatch' ? 'dispatch (packing at source warehouse)' : 'receiving (arrival at destination warehouse)';
  const questions = {};
  grouped.forEach((g, idx) => {
    // Keep image asset placeholders ONLY in state.photos (not repeated inside
    // instructions), because TypeSafe performs string replacement on every
    // occurrence of an asset key -- repeating keys duplicates the image tokens.
    questions[`sku_${idx}`] = {
      type: 'noul',
      instructions: `Inspect the uploaded ${stageLabel} photo(s) in state.photos. Does any visible carton, sticker, barcode label, or product marking show the SKU "${g.sku}"?`,
      criteria: {
        true: `A visible label, sticker, or box marking matches SKU "${g.sku}" (ignore minor case, spacing, or hyphen differences; product name/description does not need to match word-for-word).`,
        false: `No visible label matches SKU "${g.sku}", the label clearly shows a different SKU code, or the SKU text is unreadable.`,
      },
    };
    questions[`qty_${idx}`] = {
      type: 'noul',
      instructions: `Inspect the uploaded ${stageLabel} photo(s) in state.photos. Is the quantity of SKU "${g.sku}" shown consistent with the expected quantity of ${g.expected_qty}?`,
      criteria: {
        true: `The visible boxes/units for SKU "${g.sku}" — or the printed quantity on the label/carton (e.g. QTY ${g.expected_qty}) — are consistent with ${g.expected_qty} unit(s). Note: multiple photos may show different angles or close-ups of the same box(es), not extra units.`,
        false: `The photo(s) clearly show a different quantity than ${g.expected_qty} (too few or too many units/boxes, or a label stating a different quantity).`,
      },
    };
  });

  return {
    grouped,
    payload: {
      model: model || DEFAULT_MODEL,
      state: {
        stage,
        transfer_order: request.request_no || String(request.ROWID || ''),
        expected_items: grouped.map((g) => ({ sku: g.sku, expected_qty: g.expected_qty })),
        photos: photoKeys,
      },
      assets,
      questions,
    },
  };
}

function readProb(ans) {
  if (!ans || typeof ans !== 'object') return 0;
  if (typeof ans.noul === 'number') return ans.noul;
  if (typeof ans.probability === 'number') return ans.probability;
  return 0;
}

async function callSystemOne(payload, { withImages = true } = {}) {
  const key = apiKey();
  if (!key) throw new Error('TYPESAFE_API_KEY is not configured.');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(apiUrl(), {
      method: 'POST',
      signal: ac.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        ...(withImages ? { 'TypeSafe-Danger-Zone-Images': 'true' } : {}),
      },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    if (!res.ok) {
      const msg = (json && json.detail && (json.detail.message || json.detail)) || (json && json.message) || text || `HTTP ${res.status}`;
      const err = new Error(`Jev (TypeSafe) error (${res.status}): ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
      err.statusCode = res.status;
      throw err;
    }
    if (!json || !json.answers) throw new Error('Jev (TypeSafe) returned an unexpected response without answers.');
    return json;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Jev (TypeSafe) timed out after ${TIMEOUT_MS}ms.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyPhotos(ctx, { request, lines, stage, photos }) {
  const s = ctx && typeof ctx.settings === 'function' ? await ctx.settings() : {};
  const threshold = numSetting(s, 'jev_match_threshold') ?? 0.7;
  const model = String((s && s.jev_model) || config.get('TYPESAFE_MODEL') || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const { grouped, payload } = buildPayload({ request, lines, stage, photos, model });
  if (!grouped.length) throw new Error('Transfer order has no SKU lines to verify.');

  const resp = await callSystemOne(payload, { withImages: true });
  const answers = resp.answers || {};
  const results = grouped.map((g, idx) => {
    const skuProb = Math.round(readProb(answers[`sku_${idx}`]) * 1000) / 1000;
    const qtyProb = Math.round(readProb(answers[`qty_${idx}`]) * 1000) / 1000;
    const skuMatch = skuProb >= threshold;
    const qtyMatch = qtyProb >= threshold;
    const mismatchReason = skuMatch && qtyMatch
      ? ''
      : (!skuMatch && !qtyMatch ? 'SKU & Qty mismatch' : (!skuMatch ? 'SKU mismatch' : 'Qty mismatch'));
    return {
      sku: g.sku,
      item_name: g.item_name,
      expected_qty: g.expected_qty,
      sku_prob: skuProb,
      qty_prob: qtyProb,
      sku_match: skuMatch,
      qty_match: qtyMatch,
      matched: skuMatch && qtyMatch,
      mismatch_reason: mismatchReason,
    };
  });
  const allMatched = results.length > 0 && results.every((r) => r.matched);
  return {
    model: resp.model || model,
    threshold,
    matched: allMatched,
    results,
    usage: resp.usage || null,
  };
}

async function testConnection(ctx) {
  if (!configured()) return { ok: false, message: 'TYPESAFE_API_KEY is not set in environment variables or secrets.json.' };
  const s = ctx && typeof ctx.settings === 'function' ? await ctx.settings() : {};
  const model = String((s && s.jev_model) || config.get('TYPESAFE_MODEL') || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const started = Date.now();
  try {
    const resp = await callSystemOne({
      model,
      state: 'SKU: TEST-001, Qty: 2',
      questions: {
        ping: { type: 'noul', instructions: 'Does this state mention SKU TEST-001 with quantity 2?' },
      },
    }, { withImages: false });
    const prob = readProb(resp.answers && resp.answers.ping);
    return {
      ok: true,
      ms: Date.now() - started,
      model: resp.model || model,
      message: `Connected to Jev (${resp.model || model}). Probe confidence: ${Math.round(prob * 100)}%.`,
    };
  } catch (e) {
    return { ok: false, ms: Date.now() - started, message: e.message };
  }
}

module.exports = { configured, imageFormat, groupLines, verifyPhotos, testConnection };
