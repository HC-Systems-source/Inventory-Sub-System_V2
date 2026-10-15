# Qwen (Catalyst QuickML) — setting up the digest paragraph

The subsystem can have **Qwen** write the opening paragraph of the morning
digest email. It is **off by default** and it has to be switched on in two
places (a secret and a setting) before a single call is made.

## What it does, and what it must never do

The paragraph says what last night's Balance Audit found: the run id, its
status, new / updated / auto-resolved counts, how many findings are open per
module, which SKUs are locked, and the age of the oldest open finding.

**Every one of those figures is counted by the subsystem, in code**
(`src/services/digest_summary.js`). The model is handed the finished figures
and asked to phrase them. It is not asked to judge, explain or recommend
anything, and it is told not to add a number of its own.

What it is never allowed near:

| Not allowed | Why |
|---|---|
| Deciding whether a finding exists (`physical_checks.py`) | Findings are deduplicated on stable keys. Wording that changes between runs would raise the same condition again every night. |
| IA-1…IA-12, TO-1…TO-8, SKU locks, severity | An auditor has to be able to replay why a request was blocked. "The model judged it" is not an answer. |
| `guardrail_audit_log`, `zoho_push_log`, a finding's `evidence` | These are the audit record. Generated text is never written to them. |
| Any write to Zoho | Nothing in this path writes anywhere. |

If the model is off, slow, broken or absent, the digest carries the plain
sentence the subsystem built itself. **The email always goes out.**

## 1. Create the endpoint (Catalyst Console)

QuickML is only served from the **US, IN and EU** data centres. This project is
on the US DC (`catalystserverless.com`), so it is available.

1. Catalyst Console → your project → **QuickML**.
2. Open **LLM Serving**. The catalogue now offers two models, and
   **Qwen 2.5 – 14B Instruct no longer exists**. Pick
   **Qwen 3.6 – 35B Vision Language** (35B total, 3B active, 8-bit; its text
   input cap is 3k tokens, which this prompt sits well inside). The other
   option, GLM-4.7-Flash, is the text-native model with a 200k window.
3. Set **Temperature low** — 0.1–0.2. These are stock figures; you want the
   same input to read the same way each morning. **Temperature and Max Tokens
   are fixed when the endpoint is created and cannot be overridden per call**,
   which is why they are not in the subsystem's settings. Put the writing rules
   in **Instructions (System Prompt)** and leave **Your Prompt** empty — the
   subsystem sends the prompt. Leave **Conversation Mode** off: each digest is
   a single shot with no history.
4. Save the parameters as a **configuration**, then **Create Endpoint** from
   it. The endpoint shows **Publish Status: Published** when it is live.
5. Copy the **endpoint URL** and the **header** the console lists under its
   integration details, and note the **OAuth scope** it shows.

The console's sample request body for an LLM endpoint is:

```json
{ "images": ["<base64-encoded image>"], "prompt": "<Optional if saved in the configuration>" }
```

which is why `llm_payload_style` defaults to `prompt` and the subsystem sends
`{"prompt": "…"}` and nothing else. `images` is never sent.

QuickML bills its own credits, separately from the Catalyst Lite allowances in
`SUBSYSTEM_AND_DEPLOYMENT_PLAN.md`. The digest makes **one call a day**.

## WORKING since 15 Oct 2026 — endpoint `inventory-digest-paragraph-v2`

| | |
|---|---|
| Endpoint | `inventory-digest-paragraph-v2` (id `4819000000006010`), **Published** |
| Model | **GLM-4.7-Flash** (text-native, 30B, 200k window) |
| URL | `…/quickml/v1/project/110540000000024066/genai/endpoints/glm-flash-47/generate` |
| Body | **`application/json`**, `{"prompt": "…"}` |
| Answer | **`data.0.data`** |
| Headers | `x-quickml-endpoint-key`, `CATALYST-ORG`, `Environment` |
| Auth | Catalyst SDK, function's own admin — **no Self Client** |

`Admin → AI test` reports `generated: true` in about 0.8s.

**A text endpoint and a vision endpoint differ in two ways**, and `llm.js`
switches on `/vlm/` in the URL: a vision one takes `multipart/form-data` and a
text one takes JSON; the vision reply lands in `response`, the text reply in
`data.0.data`.

## Why the first endpoint never worked - a vision model (found 15 Oct 2026)

**Qwen 3.6 - 35B Vision Language demands an image on every call.** Its own Test
tab in the console refuses a text-only prompt with *"Attach a file to continue
with this vision model."*, and through the API every text-only request - as
JSON or as multipart, with any field naming - answers
`500 INTERNAL_SERVER_ERROR`. The digest sends no images and never will, so a
vision model cannot serve it.

**Use GLM-4.7-Flash**, the text-native model in the same catalogue (200k
window), or any later text model. Everything else in this file stands: the
transport, headers and parsing are already proven against the live endpoint.

What *is* settled and working, so none of it needs redoing for a new endpoint:

- **Authentication.** A QuickML endpoint refuses a Zoho Inventory OAuth token
  with `401 INVALID_OAUTHSCOPE`. Catalyst signs these itself, so `llm.js` calls
  through the SDK's authorized client as the function's own admin. **No Self
  Client and no `QuickML.deployment.READ` scope are needed.**
- **Headers.** `CATALYST-ORG` (else `ORGID_HEADER_UNAVAILABLE`),
  `x-quickml-endpoint-key` (the genai spelling; `predict()` uses
  `X-ZIAHUB-ENDPOINT-KEY`), and `Environment`.
- **Body.** `multipart/form-data`, built with `form-data`. The SDK replays a
  body when it retries and asks the stream to clone itself, so the form carries
  a `createClone`.
- **The answer** arrives in `response`, which the parser already reads.
- **`POST /api/admin/llm-probe`** sends a list of bodies and URLs and reports
  each answer, so a new endpoint is confirmed in one call. **Admin -> AI test**
  shows `last_error`.

Only `QUICKML_ENDPOINT_URL` and `QUICKML_ENDPOINT_KEY` change for a new
endpoint.

## What already exists (created 14 Oct 2026, Development)

The endpoint has been created in the console and is live:

| | |
|---|---|
| Endpoint / configuration name | `inventory-digest-paragraph` |
| Endpoint id (from the console URL) | `4819000000005004` |
| Model | Qwen 3.6 - 35B Vision Language (`VL-Qwen3.6-35B-A3B`) |
| Endpoint type | LLM |
| Publish status | **Published** |
| Temperature / Max Tokens | 0.15 / 250 |
| Top-P / Top-K | 0.9 / 50 |
| Conversation mode | Disabled (single shot) |
| Your Prompt (default) | empty - the subsystem sends the prompt |

The system prompt saved on it is the writing rules: use only the figures given,
never add, estimate, infer or round a number, no causes, no blame, no
recommended actions, say plainly when a SKU is locked, one short paragraph of
at most 90 words, no greeting or sign-off.

**Still to fill in:** `QUICKML_ENDPOINT_URL` (and `QUICKML_ENDPOINT_KEY` if the
console lists a key header) in `functions/inventory_api/secrets.json`. They are
on the endpoint's own page in the console, under its integration details. Until
they are set the subsystem makes no call and the digest uses the plain sentence.

## 2. Put the endpoint in secrets.json

In `functions/inventory_api/secrets.json`:

```json
{
  "QUICKML_ENDPOINT_URL": "https://…  (from step 1)"
}
```

The call is authenticated with a Zoho OAuth refresh token. Either:

- **Leave `QUICKML_CLIENT_ID` / `_SECRET` / `_REFRESH_TOKEN` blank** and add the
  QuickML scope to the existing Zoho Self Client, so the `ZOHO_*` credentials
  are reused; or
- **Fill them in** with a separate Self Client carrying only the QuickML scope.
  Tidier, and the recommended one: a token that cannot touch Inventory.

Then `catalyst deploy`.

## 3. Match the request and reply shape

A QuickML endpoint's body and reply shape are fixed when it is created, so both
are **settings**, not code. Compare the console's sample call with:

- **`llm_payload_style`** — `messages` (chat, the default), `prompt`, or `input`.
- **`llm_response_path`** — leave blank first. The client already tries the
  usual fields (`choices.0.message.content`, `choices.0.text`, `output`,
  `response`, `answer`, `generated_text`, `text`, `data.output`, …). Only if the
  reply puts the text somewhere else, set the dot path here, e.g. `data.output`.

## 4. Switch it on and test

Admin → **Settings** → *AI summaries (Qwen on Catalyst QuickML)*:

| Setting | Set to |
|---|---|
| `llm_enabled` | `true` — the master switch. `false` means no call is ever made. |
| `llm_digest_summary` | `true` |
| `llm_max_words` | `90` |
| `llm_timeout_ms` | `8000` — abandoned after this, plain text is used |
| `llm_digest_runs` | `1` |

Then Admin → **System Health → 6. AI summary (Qwen)** → *Test AI summary*. It
builds the real paragraph and shows both what Qwen wrote and the figures it was
given. Nothing is sent and nothing is saved.

When it does not work, the test says so and the reason is in the function logs
(Catalyst Console → Functions → `inventory_api` → Logs). The prompt itself is
never logged — it carries warehouse figures.

## 5. What the email looks like

The module line comes first, then the paragraph, then the lists. Generated text
always carries the line:

> *Written by Qwen from the figures in this email. The lists below are the record.*

## Turning it off

Set `llm_enabled` to `false`. No call is made and the digest goes back to the
plain sentence. Nothing else in the subsystem changes — no table, no guardrail
and no finding depends on any of this.
