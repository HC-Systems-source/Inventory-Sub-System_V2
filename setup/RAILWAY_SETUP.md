# Deploying to Railway (core pass)

This covers the API, the Postgres database, and the static client — one
Railway service, running on real login. **Deferred to a later pass:**
Balance Audit's cron, email sending, and the Qwen/QuickML integration (all
already safe no-ops or simply not deployed — see `HISTORY.md`).

The project (`inventory-subsystem`, services `Postgres` + `inventory-api`) has
already been created this way once. The steps below are how to do it again
(a second environment, a rebuild from scratch, or for reference).

## 1. Create the project, the database and the app service

Using the [Railway CLI](https://docs.railway.com/guides/cli) (`railway login` first):

```bash
railway init --name inventory-subsystem
railway add --database postgres
railway add --service inventory-api
```

This repo is a monorepo — `functions/inventory_api/` (the app) and `client/`
(the static UI) are siblings, and `index.js` serves `client/` from two
directories up (`path.join(__dirname, '..', '..', 'client')`), matching the
Catalyst/local-dev layout. Railway's deploy methods (CLI `--path-as-root`,
or a GitHub service's Root Directory setting) only upload/build from *inside*
the chosen folder, so that sibling folder would otherwise be missing. `index.js`
already handles this (falls back to a same-directory `./client` if the
two-levels-up one isn't there) — you just need `client/` physically alongside
`index.js` at deploy time:

```bash
rm -rf .railway-deploy && mkdir -p .railway-deploy
cp -r functions/inventory_api/. .railway-deploy/
rm -rf .railway-deploy/node_modules
cp -r client .railway-deploy/client
railway up .railway-deploy --path-as-root --service inventory-api --detach
rm -rf .railway-deploy   # local scratch folder, not committed
```

Re-run those four lines (after `git pull`) for every redeploy until this is
wired to GitHub auto-deploys.

## 2. Environment variables

On the app service → **Variables** (or `railway variable set KEY=value --service inventory-api`):

| Variable | Value |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` — a reference variable, so it tracks the Postgres plugin automatically |
| `JWT_SECRET` | A long random string (`openssl rand -hex 32`) — session cookies are signed with this |
| `SUBSYSTEM_SECRET` | A long random string — shared secret for `/api/system/*` (Balance Audit ingestion, job webhooks, one-time bootstrap) |
| `ZOHO_ORG_ID`, `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` | From the Zoho Self Client, same as the Catalyst setup (`setup/zoho_keys.js` / `STEP_BY_STEP_CATALYST_GUIDE.md` Step 5) — **not set yet on the live service**, so Zoho reads/writes will fail until these are added |
| `ZOHO_LOCATION_MODE` | `locations` (current Zoho Inventory) or `warehouses` (older orgs) — defaults to `locations` if unset |
| `APP_TIMEZONE` | `Asia/Manila` |
| `PREVIEW_LOGIN` | `off` once real users exist (leave unset to default off) |

`PORT` is set by Railway itself — don't set it manually.

## 3. Create the schema and the first Admin

Railway's Postgres is on the private network (`postgres.railway.internal`),
not reachable from outside the project, and this environment had no local
SSH key for `railway connect`/`railway ssh` to tunnel through. Rather than
open a public proxy on the database, `POST /api/system/bootstrap` (gated by
`SUBSYSTEM_SECRET`, same as the rest of `src/routes/system.js`) applies the
table DDL (generated from `src/schema.js`, same as `setup/schema.sql` —
safe to re-run) and creates/updates the first ADMIN user, using the
already-deployed app's own already-private connection to Postgres:

```bash
curl -X POST https://<your-railway-domain>/api/system/bootstrap \
  -H "x-subsystem-secret: <SUBSYSTEM_SECRET>" \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"a-strong-password","name":"Your Name"}'
```

Re-running it with the same email updates that user's password and sets them
ADMIN instead of creating a duplicate. (If you do have a local SSH key and a
public or private network path to the database, `psql "$DATABASE_URL" -f
setup/schema.sql` + `node setup/create_admin.js you@example.com ... "Your Name"`
does the same thing directly — see the top of `setup/create_admin.js`.)

## 4. Deploy and log in

Once the service is up (step 1) and bootstrapped (step 3):

- `https://<your-railway-domain>/login.html` — log in with the account from step 3.
- `https://<your-railway-domain>/health` — should answer `{"ok":true,"service":"inventory_api"}`.
- `https://<your-railway-domain>/api/system/schema-check` (with the
  `x-subsystem-secret` header) — confirms all 14 tables and every column exist.
- Admin → Settings, Admin → Users & roles, Admin → Warehouses → Sync: same as
  the Catalyst setup guide from here (`STEP_BY_STEP_CATALYST_GUIDE.md` Steps 6–12),
  except there is no Catalyst console step any more — everything is a Settings
  row or an Admin screen.

## What's different from the Catalyst build

- **Login** is email + password (`users_roles.password_hash`), not Catalyst
  Authentication. Admin → Users & roles creates people directly, with a
  password; there's no separate "invite via Catalyst" step.
- **Email notifications are off.** In-app notifications work exactly as
  before; `/api/admin/email-test` reports plainly that mail isn't wired up
  yet rather than calling a provider. Pick an email provider and wire it into
  `src/lib/notify.js` / `src/services/jobs_service.js` when that's next.
- **Balance Audit (`functions/balance_audit`) and the two webhook crons
  (`ToMonitorDaily`, `DailyDigestMorning`) are not deployed yet.** The Python
  job already talks to the subsystem over plain HTTP with no Catalyst
  dependency (`subsystem_client.py`), so it can run as a second Railway
  service with a Railway Cron Schedule once that pass starts — point
  `SUBSYSTEM_URL` at this service's Railway domain.
- **Qwen/QuickML** stays off (`llm_enabled=false`, `QUICKML_ENDPOINT_URL`
  unset) — it was hosted on Catalyst's QuickML and needs a replacement
  endpoint before it can be turned back on.
- **Zoho credentials are not set yet** on the live service (they were never
  stored in this repo — only in Catalyst's env console, which this migration
  didn't have access to). Add the four `ZOHO_*` variables from step 2 before
  expecting a push to Zoho to succeed.
