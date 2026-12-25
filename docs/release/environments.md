# Environments and the staging contract

Owner: Session 02 (release infrastructure). Issue: REL-002 [#23](https://github.com/GeneratedArt/platform/issues/23). Tracking: [#101](https://github.com/GeneratedArt/platform/issues/101).

This is the contract feature sessions build against. Change it by commenting on #23 first.

Status on 2026-12-23: **declared in config, not created in the account** (read back from the account lists; see `production-state.md` F8). The staging ids in `workers/api/wrangler.toml` are `staging-pending-*` placeholders until OPS runs the commands below. Until then, use local `wrangler dev` with the mocks (see "Local").

## Hosts

| Environment | Site | API | Worker names |
|---|---|---|---|
| dev (local) | `http://localhost:5000` (Jekyll) | `http://127.0.0.1:8787` (`wrangler dev`) | n/a |
| staging | `https://staging.generatedart.com` (proposed; DNS: owner) | `https://api.staging.generatedart.com` | `generatedart-staging`, `generatedart-api-staging` |
| production | `https://generatedart.com`, `https://www.generatedart.com` | `https://api.generatedart.com` | `generatedart`, `generatedart-api` |

Staging is built with `_config.staging.yml`. Every page carries `<meta name="robots" content="noindex, nofollow">` and every path is served with `X-Robots-Tag: noindex, nofollow`. Every build writes `/build.txt` with `commit=<sha>`.

Security headers come from `_headers.tmpl`, rendered at build time. Two build variables choose between enforcing a Content Security Policy and only reporting violations:

| Build variable | Pages | Production default | Staging |
|---|---|---|---|
| `CSP_MODE` | consumer pages and the workbench | `enforce` | `enforce` |
| `SITE_CSP_MODE` | every other page | `report-only`, until the owner ends the report period (#98) | `enforce` |

`CONNECT_GOOGLE_CSP=1` lets `/make/`, and no other page, read `https://health.googleapis.com` (#71). It is off when unset. Set it for the site build in the same change that gives the Worker a Google client and lets anyone connect (`CONNECT_GOOGLE_HEALTH_MODE`); without it the browser blocks every read after a visitor has connected. It opens nothing by itself.

A staging build puts the API host from `_config.staging.yml` in the policy. If `GA_RPC_URL` in `workers/api/wrangler.toml` moves to another host, set `RPC_ORIGIN` to it for the site build, or `/mint/` cannot read the chain.

## API bindings (`workers/api/wrangler.toml`)

Bindings and vars are **not** inherited between wrangler environments. Each environment declares all of them.

| Binding | Kind | dev | staging | production |
|---|---|---|---|---|
| `DB` | D1, maker | `generatedart-dev` (local) | `generatedart-staging` (synthetic rows only) | `generatedart` |
| `CONSUMER_DB` | D1, consumer, **EU** | `generatedart-consumer-dev` (local) | `generatedart-consumer-staging` | `generatedart-consumer`: commented out until created |
| `SESSIONS` | KV | local | own namespace | existing |
| `RATE_LIMIT` | KV | local | own namespace | existing |
| `CAPTURES` | R2, maker, public base | `generatedart-assets-dev` | `generatedart-assets-staging` | `generatedart-assets` |
| `CONSUMER_BUCKET` | R2, private, **EU** (`jurisdiction = "eu"`) | `generatedart-consumer-dev` | `generatedart-consumer-staging` | `generatedart-consumer`: commented out until created |
| `IMAGES` | Images | yes | yes | yes |
| `AI` | Workers AI | no | no (use `AI_MOCK`) | yes |

Rules (enforced by `workers/api/test/config.wrangler.test.mjs`):
- Every `CONSUMER_BUCKET` binding declares `jurisdiction = "eu"`. Every `CONSUMER_DB` uses `migrations_dir = "migrations-consumer"`.
- Staging and production share no database id or name, no namespace id and no bucket name.
- `env.production.vars` contains none of `RENDER_MOCK`, `TRAINING_MOCK`, `AI_MOCK`, `GITHUB_MOCK`, `PINNING_MOCK`.
- Staging origins and the cookie domain stay on `*.staging.generatedart.com`.
- No query, batch or foreign key joins `DB` and `CONSUMER_DB`. D1 has no cross-database transaction.

## Vars

| Var | staging | production |
|---|---|---|
| `ENVIRONMENT` | `staging` | `production` (`dev` when unset) |
| `COOKIE_DOMAIN` | `.staging.generatedart.com` | `.generatedart.com` |
| `ALLOWED_ORIGINS` | `https://staging.generatedart.com` | `https://generatedart.com,https://www.generatedart.com` |
| `CAPTURES_PUBLIC_BASE` | `https://api.staging.generatedart.com` | `https://api.generatedart.com` |
| `SITE_ORIGIN` | `https://staging.generatedart.com` | not set |
| `SENTRY_ENVIRONMENT` | `staging` | `production` |
| `UPTIME_*`, Slack | unset (drills never page production channels) | set |
| Mock flags | `RENDER_MOCK`, `TRAINING_MOCK`, `AI_MOCK`, `GITHUB_MOCK`, `PINNING_MOCK` = `1` | never |

Feature sessions add their own mock flags with the same rule: settable in staging, absent in production. Examples are `MAIL_MOCK` (#33), `PAYMENT_MOCK` (#59), `SUPPLIER_MOCK` (#55), `ANALYTICS_MOCK` and `ALERT_MOCK` (#41) and `PROVIDER_MOCK` (#70). To add one, extend `MOCKS` in `config.wrangler.test.mjs` in the same PR.

## Secrets (names only, per environment)

Set with `npx wrangler secret put <NAME> --env staging`. Staging values are always different from production values.

| Secret | Needed by | staging |
|---|---|---|
| `JWT_SECRET` | maker sign-in | required, different from production |
| `SIGNAL_SALT` | #45 | when #45 lands |
| recipe encryption key | #46 | when #46 lands |
| email-code HMAC key, mail key | #33, #43 | when those land |
| payment secret key, webhook secret | #59, #60 | sandbox values only |
| supplier key | #55 | sandbox only |
| Turnstile secret | #42 | test key |
| provider client secret | #70 | staging project |
| `SENTRY_DSN`, `SLACK_WEBHOOK_URL` | ops | optional; a staging-only destination |

Every consumer route fails closed with 503 when its secret or binding is missing.

## Health contract

`GET /health` returns:

```json
{ "ok": true, "service": "generatedart-api", "ts": 0, "env": "dev|staging|production", "consumer": { "db": true, "bucket": true } }
```

The booleans report binding presence only and never an id or a name. Smoke and acceptance suites use this response to assert which environment answered.

## Consumer bucket key prefixes (reserved; documented only)

`recipes/`, `previews/`, `masters/draft/`, `masters/ordered/{order_id}/`, `backups/`, `spike/`. Lifecycle rules and locks are added by #53, #77 and #80.

## Consumer migrations

Directory `workers/api/migrations-consumer/`. Every `NNNN_name.sql` has a `down/NNNN_name.down.sql` twin, and CI applies up, down, up. Allocated so far: `0001_meta` (#23) and `0002`–`0006` (Session 06, see #32). Claim the next number on #23 before using it.

Apply order is always local, then staging, then production, and remote applies go through `scripts/migrate_with_bookmark.sh` (runbook: `runbooks/d1-migrations.md`):

```bash
npm run migrate:consumer:local
npm run migrate:consumer:staging
npm run migrate:consumer:prod
```

`migrate:consumer:prod` needs `--yes` and `MIGRATE_APPROVED_BY`.

## Local

```bash
cd workers/api
cp .dev.vars.example .dev.vars   # random JWT_SECRET, COOKIE_DOMAIN=localhost, ALLOWED_ORIGINS=http://localhost:5000, mocks=1
npm run migrate:local && npm run migrate:consumer:local
npm run dev
```

```bash
npm run smoke
```

To point the smoke at another API, set `BASE`, `ORIGIN` and `DOMAIN`, for example: `BASE=https://api.staging.generatedart.com ORIGIN=https://staging.generatedart.com DOMAIN=staging.generatedart.com npm run smoke`.

## Creating staging (OPS, owner-approved; not done by any session)

```bash
cd workers/api
npx wrangler d1 create generatedart-staging
npx wrangler d1 create generatedart-consumer-staging --jurisdiction eu
npx wrangler kv namespace create SESSIONS --env staging
npx wrangler kv namespace create RATE_LIMIT --env staging
npx wrangler r2 bucket create generatedart-assets-staging
npx wrangler r2 bucket create generatedart-consumer-staging --jurisdiction eu
npx wrangler r2 bucket create generatedart-consumer-backups-staging --jurisdiction eu
# paste the ids over the staging-pending-* placeholders, then:
npx wrangler secret put JWT_SECRET --env staging
npm run migrate:staging && npm run migrate:consumer:staging
npm run deploy:staging
cd ../.. && npx --prefix workers/api wrangler deploy --env staging   # the staging site
```

Read back, names and jurisdiction only, and record the result below:

```bash
npx wrangler d1 info generatedart-consumer-staging
npx wrangler r2 bucket list --jurisdiction eu   # EU buckets do not appear in the plain list
```

| Date (UTC) | Resource | Jurisdiction read back | By |
|---|---|---|---|
| _pending_ | | | |

## Disposable production copy (ledger rehearsal)

`generatedart-prodcopy` is a temporary D1 database, inside the Cloudflare account, that holds an import of a production export. It contains maker personal data, so it is never used as staging data, and both the database and the export file are deleted when #23 closes:

| Date (UTC) | Deleted | By |
|---|---|---|
| _pending_ | | |

## Open owner decisions (from #23)

- Staging hostnames and DNS. The production cookie `ga_session` is set for `.generatedart.com`, so browsers also send it to staging subdomains. Either accept this (staging uses a different `JWT_SECRET` and never logs cookies) or move staging to a separate registrable domain.
- Whether staging sits behind Cloudflare Access.
- D11 (EU) is assumed. If the owner changes it, the empty consumer resources are deleted and recreated, because jurisdiction is fixed at creation.
