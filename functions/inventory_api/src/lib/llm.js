'use strict';
// Qwen on Catalyst QuickML (LLM serving), used ONLY to phrase figures the
// subsystem has already worked out for itself.
//
// Three rules this file exists to enforce:
//   1. It never decides anything. No guardrail, no finding, no severity and no
//      Zoho write passes through here. Callers assemble the facts first and
//      send them in; the model returns prose or nothing.
//   2. It fails open. Every error — endpoint missing, token refused, timeout,
//      an answer shape nobody recognises — returns null. A caller that gets
//      null carries on with the deterministic text it already had.
//   3. Nothing it returns is ever stored in `guardrail_audit_log`,
//      `zoho_push_log` or a finding's `evidence`. Those are the audit record.
//
// The request and response shape of a QuickML endpoint is set when the
// endpoint is created in the console, so the body style and the field the
// answer arrives in are SETTINGS, not code — see setup/QUICKML_QWEN_SETUP.md.
// Confirm them against the console's own sample call before switching this on.
const config = require('./config');
const { boolSetting, numSetting } = require('./settings');

// The model is a guest here: it may not see more than this of our data, and it
// may not answer at greater length than the caller asked for.
const MAX_PROMPT_CHARS = 6000;
const MAX_ANSWER_CHARS = 2000;

const endpointUrl = () => String(config.get('QUICKML_ENDPOINT_URL') || '').trim();

// QuickML takes a Zoho OAuth token. It may use its own Self Client (a token
// scoped to QuickML only, which is the tidier arrangement) or, when those are
// left blank, the Zoho Inventory credentials already in secrets.json.
const creds = () => ({
  clientId: config.get('QUICKML_CLIENT_ID') || config.zohoClientId(),
  clientSecret: config.get('QUICKML_CLIENT_SECRET') || config.zohoClientSecret(),
  refreshToken: config.get('QUICKML_REFRESH_TOKEN') || config.zohoRefreshToken(),
  accountsUrl: config.get('QUICKML_ACCOUNTS_URL') || config.zohoAccountsUrl(),
});

// An endpoint URL is the one thing with no sensible default, so it is what
// "is this wired up at all?" means.
const configured = () => !!endpointUrl();

// Catalyst signs its own hosts; a Zoho Inventory OAuth token is refused there
// with 401 INVALID_OAUTHSCOPE, so those calls go through the SDK instead.
// The Catalyst org that owns the project. Catalyst injects it as an
// environment variable in some runtimes and not in others, so secrets.json can
// supply it.
const orgId = () => String(config.get('CATALYST_ORG_ID') || process.env.X_ZOHO_CATALYST_ORG_ID || '').trim();

function isCatalystHost() {
  try { return /(^|\.)catalyst\.zoho\.com$/.test(new URL(endpointUrl()).hostname); }
  catch (e) { return false; }
}

let memToken = null;
let memExpiry = 0;
// Why the last call produced no text. Admin -> AI test reads this, so a wrong
// URL, a refused scope or an unrecognised answer shape is visible there
// instead of only in the function logs.
let lastError = '';

async function accessToken() {
  if (memToken && Date.now() < memExpiry) return memToken;
  const c = creds();
  if (!c.clientId || !c.clientSecret || !c.refreshToken) return null;
  const params = new URLSearchParams({
    refresh_token: c.refreshToken,
    client_id: c.clientId,
    client_secret: c.clientSecret,
    grant_type: 'refresh_token',
  });
  const res = await fetch(`${c.accountsUrl}/oauth/v2/token?${params}`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  if (!body.access_token) throw new Error(`QuickML token refresh failed: ${body.error || res.status}`);
  memToken = body.access_token;
  memExpiry = Date.now() + ((body.expires_in || 3600) - 300) * 1000;
  return memToken;
}

// Walks a dot path ("data.output.0.text") so an answer shape this file has
// never seen can be reached from Settings instead of a code change.
function atPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o === null || o === undefined ? o : o[k]), obj);
}

// The shapes an answer can arrive in, most likely first. QuickML's own
// documented reply is
//   { "status": "success", "result": [ { "content": "…", "finish_reason": "stop" } ] }
// so `result.0.content` leads; `result.0` as a bare string is what the older
// predict() endpoints return. The OpenAI-compatible shapes follow, for an
// endpoint that fronts a vLLM-style server. First string wins.
const KNOWN_PATHS = [
  'result.0.content',
  'result.0.text',
  'result.0.generated_text',
  'result.0',
  'result.content',
  'choices.0.message.content',
  'choices.0.text',
  'output',
  'response',
  'answer',
  'generated_text',
  'text',
  'data.0.data',
  'data.output',
  'data.response',
  'data.0.generated_text',
  'result',
  'content',
];

function extractText(json, override) {
  if (typeof json === 'string') return json;
  if (override) {
    const v = atPath(json, override);
    return typeof v === 'string' ? v : null;
  }
  for (const p of KNOWN_PATHS) {
    const v = atPath(json, p);
    if (typeof v === 'string' && v.trim()) return v;
  }
  return null;
}

function buildBody(prompt, s, maxTokens) {
  const style = String((s && s.llm_payload_style) || 'prompt').toLowerCase();
  // Temperature and Max Tokens are fixed on the endpoint when it is created and
  // cannot be overridden per call, so they are not sent. max_tokens is included
  // only for a server that honours it; an endpoint that ignores it is unharmed.
  //
  // `prompt` is the default because QuickML's own LLM call takes a single
  // prompt string (askLlm(endpointKey, prompt)); `data-prompt` matches the
  // wrapper its predict endpoints use; `messages` is for an endpoint fronting
  // an OpenAI-compatible server.
  if (style === 'data-prompt') return { data: { prompt } };
  if (style === 'input') return { input: prompt };
  if (style === 'messages') return { messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens };
  // The console's own sample body for an LLM endpoint is {"images": [...],
  // "prompt": "..."} and nothing else, so nothing else is sent: Max Tokens is
  // already fixed on the endpoint, and an unexpected field risks a refusal.
  return { prompt };
}

// A QuickML genai endpoint takes **multipart/form-data**, not JSON: its own
// Connection Details say so, and a JSON body is answered with a bare 500 on
// every field name, which is what cost the longest to find. The SDK's 'file'
// type passes the form through and takes the boundary header from it.
function quickmlForm(prompt) {
  const FormData = require('form-data');
  const build = () => {
    const f = new FormData();
    f.append('prompt', prompt);
    // The SDK replays the body when it retries, and asks the stream for a
    // fresh copy of itself to do it. form-data has no such method, so a form
    // that can rebuild itself is handed over instead.
    f.createClone = build;
    return f;
  };
  return build();
}

// Returns the model's prose, or null. NEVER throws, and never logs the prompt
// itself — the facts in it are warehouse data, and a function log is not the
// place for them. Sizes and timings are logged instead.
async function complete(ctx, prompt, { maxWords } = {}) {
  const s = ctx && typeof ctx.settings === 'function' ? await ctx.settings() : {};
  if (!boolSetting(s, 'llm_enabled')) return null;
  if (!configured()) {
    console.error('LLM is enabled but QUICKML_ENDPOINT_URL is not set (secrets.json).');
    return null;
  }
  const timeoutMs = numSetting(s, 'llm_timeout_ms') ?? 8000;
  const words = maxWords || numSetting(s, 'llm_max_words') || 90;
  const text = String(prompt || '').slice(0, MAX_PROMPT_CHARS);
  if (!text.trim()) return null;

  lastError = '';
  const started = Date.now();
  const ac = new AbortController();
  // A slow model must never hold up the job that called it. The digest cron has
  // emails to send after this.
  const timer = setTimeout(() => ac.abort(), Math.max(1000, timeoutMs));
  try {
    // QuickML identifies the endpoint by a key, which the console shows beside
    // the URL. It is sent when it is set; an endpoint that does not want it is
    // unharmed by the extra header.
    const key = String(config.get('QUICKML_ENDPOINT_KEY') || '').trim();
    const body = buildBody(text, s, Math.round(words * 2));

    // A QuickML endpoint sits on a Catalyst host and does NOT accept a Zoho
    // Inventory OAuth token: it answers 401 INVALID_OAUTHSCOPE. Catalyst signs
    // these itself, so the call goes through the SDK's authorized client with
    // the function's own admin credentials -- no Self Client, no scope, and no
    // second Zoho account. The plain fetch below still serves any other host.
    let raw = null;
    let okStatus = true;
    let status = 0;
    if (isCatalystHost() && ctx && ctx.capp) {
      const { AuthorizedHttpClient } = require('zcatalyst-sdk-node/lib/utils/api-request');
      // A vision endpoint takes multipart/form-data; a text one takes JSON and
      // answers in data.0.data. The console's Connection Details say which,
      // and the path carries the model family.
      const wantsForm = /\/vlm\//.test(endpointUrl());
      const resp = await new AuthorizedHttpClient(ctx.capp).send({
        method: 'POST',
        url: endpointUrl(),
        data: wantsForm ? quickmlForm(text) : body,
        type: wantsForm ? 'file' : 'json',
        catalyst: false,
        track: true,
        user: 'admin',
        // QuickML refuses the call with ORGID_HEADER_UNAVAILABLE unless the
        // Catalyst org travels with it. The SDK only adds this header on its
        // own internal (catalyst: true) calls, so it is set here.
        headers: {
          // The genai endpoints ask for 'x-quickml-endpoint-key'; the older
          // predict() ones use the ZIAHUB spelling. Both are sent, and an
          // endpoint that does not want one is unharmed by the extra header.
          ...(key ? { 'x-quickml-endpoint-key': key, 'X-ZIAHUB-ENDPOINT-KEY': key } : {}),
          ...(orgId() ? { 'CATALYST-ORG': orgId() } : {}),
          // The endpoint is published per environment and says which it wants.
          Environment: String(config.get('CATALYST_ENVIRONMENT') || 'Development'),
        },
      });
      // The client hands back different shapes depending on version; take the
      // first one that carries something, and let extractText sort it out.
      const payload = (resp && (resp.data !== undefined ? resp.data : resp.body !== undefined ? resp.body : resp)) || null;
      raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
      status = (resp && (resp.statusCode || resp.status)) || 200;
      okStatus = status < 400;
    } else {
      const token = await accessToken();
      if (!token) {
        console.error('LLM is enabled but no QuickML/Zoho OAuth credentials are set.');
        return null;
      }
      const res = await fetch(endpointUrl(), {
        method: 'POST',
        signal: ac.signal,
        headers: {
          Authorization: `Zoho-oauthtoken ${token}`,
          'Content-Type': 'application/json',
          ...(key ? { 'X-ZIAHUB-ENDPOINT-KEY': key } : {}),
        },
        body: JSON.stringify(body),
      });
      raw = await res.text();
      status = res.status;
      okStatus = res.ok;
    }
    if (!okStatus) {
      lastError = `endpoint answered ${status}: ${String(raw).slice(0, 300)}`;
      console.error(`QuickML endpoint answered ${status}: ${String(raw).slice(0, 300)}`);
      return null;
    }
    let json;
    try { json = JSON.parse(raw); } catch (e) { json = raw; }
    const answer = extractText(json, String(s.llm_response_path || '').trim());
    if (!answer) {
      // Worth a loud log: it means the endpoint works but llm_response_path
      // needs setting. The keys are shape, not warehouse data.
      const shape = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
      lastError = `answer had no text in a known field. Top-level keys: ${shape}. Raw: ${String(raw).slice(0, 200)}`;
      console.error(`QuickML answer had no text in a known field. Top-level keys: ${shape}`);
      return null;
    }
    console.log(`QuickML answered in ${Date.now() - started}ms (${text.length} chars in, ${answer.length} out).`);
    return answer.trim().slice(0, MAX_ANSWER_CHARS);
  } catch (e) {
    lastError = e.name === 'AbortError' ? `timed out at ${timeoutMs}ms` : (e.message || String(e));
    console.error(`QuickML call failed after ${Date.now() - started}ms: ${lastError}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Sends one body exactly as given and reports what came back. Used by the
// Admin probe to find the shape a new endpoint wants, without a deploy per try.
async function rawCall(ctx, body, urlOverride) {
  const key = String(config.get('QUICKML_ENDPOINT_KEY') || '').trim();
  try {
    if (isCatalystHost() && ctx && ctx.capp) {
      const { AuthorizedHttpClient } = require('zcatalyst-sdk-node/lib/utils/api-request');
      const asForm = body && typeof body === 'object' && typeof body.getHeaders === 'function';
      const resp = await new AuthorizedHttpClient(ctx.capp).send({
        method: 'POST', url: urlOverride || endpointUrl(), data: body, type: asForm ? 'file' : 'json',
        catalyst: false, track: true, user: 'admin',
        headers: {
          ...(key ? { 'x-quickml-endpoint-key': key, 'X-ZIAHUB-ENDPOINT-KEY': key } : {}),
          ...(orgId() ? { 'CATALYST-ORG': orgId() } : {}),
          Environment: String(config.get('CATALYST_ENVIRONMENT') || 'Development'),
        },
      });
      const payload = (resp && (resp.data !== undefined ? resp.data : resp.body !== undefined ? resp.body : resp)) || null;
      const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return { ok: true, status: (resp && (resp.statusCode || resp.status)) || 200, raw: String(raw).slice(0, 600), text: extractText(payload, '') };
    }
    return { ok: false, status: 0, raw: 'not a Catalyst host' };
  } catch (e) {
    return { ok: false, status: 0, raw: String(e.message || e).slice(0, 600) };
  }
}

module.exports = { complete, configured, endpointUrl, extractText, KNOWN_PATHS, rawCall, quickmlForm, lastError: () => lastError };
