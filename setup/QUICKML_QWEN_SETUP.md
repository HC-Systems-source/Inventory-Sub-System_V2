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
2. Open **LLM serving** and deploy **Qwen 2.5 – 14B Instruct**
   (the Coder and Vision-Language models are the wrong tool here).
3. Set **Temperature low** — 0.1–0.2. These are stock figures; you want the
   same input to read the same way each morning. **Temperature and Max Tokens
   are fixed when the endpoint is created and cannot be overridden per call**,
   which is why they are not in the subsystem's settings.
4. Copy the **endpoint URL**, and note the **OAuth scope** the console shows
   for calling it.
5. Copy the console's **sample request and reply** — you need them for step 3
   below.

QuickML bills its own credits, separately from the Catalyst Lite allowances in
`SUBSYSTEM_AND_DEPLOYMENT_PLAN.md`. The digest makes **one call a day**.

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
