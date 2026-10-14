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

let memToken = null;
let memExpiry = 0;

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

  const started = Date.now();
  const ac = new AbortController();
  // A slow model must never hold up the job that called it. The digest cron has
  // emails to send after this.
  const timer = setTimeout(() => ac.abort(), Math.max(1000, timeoutMs));
  try {
    const token = await accessToken();
    if (!token) {
      console.error('LLM is enabled but no QuickML/Zoho OAuth credentials are set.');
      return null;
    }
    // QuickML identifies the endpoint by a key, which the console shows beside
    // the URL. It is sent when it is set; an endpoint that does not want it is
    // unharmed by the extra header.
    const key = String(config.get('QUICKML_ENDPOINT_KEY') || '').trim();
    const res = await fetch(endpointUrl(), {
      method: 'POST',
      signal: ac.signal,
      headers: {
        Authorization: `Zoho-oauthtoken ${token}`,
        'Content-Type': 'application/json',
        ...(key ? { 'X-ZIAHUB-ENDPOINT-KEY': key } : {}),
      },
      body: JSON.stringify(buildBody(text, s, Math.round(words * 2))),
    });
    const raw = await res.text();
    if (!res.ok) {
      console.error(`QuickML endpoint answered ${res.status}: ${raw.slice(0, 300)}`);
      return null;
    }
    let json;
    try { json = JSON.parse(raw); } catch (e) { json = raw; }
    const answer = extractText(json, String(s.llm_response_path || '').trim());
    if (!answer) {
      // Worth a loud log: it means the endpoint works but llm_response_path
      // needs setting. The keys are shape, not warehouse data.
      console.error(`QuickML answer had no text in a known field. Top-level keys: ${json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json}`);
      return null;
    }
    console.log(`QuickML answered in ${Date.now() - started}ms (${text.length} chars in, ${answer.length} out).`);
    return answer.trim().slice(0, MAX_ANSWER_CHARS);
  } catch (e) {
    console.error(`QuickML call failed after ${Date.now() - started}ms: ${e.name === 'AbortError' ? `timed out at ${timeoutMs}ms` : e.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { complete, configured, endpointUrl, extractText, KNOWN_PATHS };
