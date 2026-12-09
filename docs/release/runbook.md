# Deploy and operations runbook (REL-100, #100)

This runbook follows what REL-609 (#22) observed on 2026-12-09 (`docs/release/production-state.md`). Every command below names its environment:
- The API Worker uses `--env production` or `--env staging`.
- The static-site Worker's production is its top-level configuration, so its commands use `--env ""`; its staging uses `--env staging`.

Read-only checks come first. A command that changes production needs the owner's go-ahead.

## Environments
| Environment | Static site Worker (root `wrangler.toml`) | API Worker (`workers/api/wrangler.toml`) | State |
|---|---|---|---|
| production | `generatedart` (top level), routes `generatedart.com` | `generatedart-api`, `[env.production]`, `api.generatedart.com` | live; account-side state UNVERIFIED (#22) |
| staging | `generatedart-staging` (`[env.staging]`), noindex | `generatedart-api-staging`, `[env.staging]`, `api.staging.generatedart.com` | declared, not created (#23); D1 ids are `staging-pending-*` |
| local | `bundle exec jekyll serve` | `wrangler dev` (top level, `ENVIRONMENT=dev`, mocks from `.dev.vars`) | — |

Bindings by name only (values live in Cloudflare, never in this repository):
- **API, both environments:**
  - bindings `DB`, `SESSIONS` (KV), `RATE_LIMIT` (KV), `CAPTURES` (R2), `IMAGES`, `AI`, `ANALYTICS` (#41)
  - consumer bindings `CONSUMER_DB` and `CONSUMER_BUCKET`, both EU (#23; commented out in production until OPS creates them)
- **API secrets:** `JWT_SECRET`, `GITHUB_PAT`, `W3S_TOKEN`, `PINATA_JWT`, `SENTRY_DSN`, `SENTRY_DSN_PUBLIC`, `SLACK_WEBHOOK_URL`, optional `ALERT_WEBHOOK_URL`.
- **Must be absent in production:** every `*_MOCK` var, `TEST_HOOKS`, `PAYMENT_MODE=fake`, `SUPPLIER_MODE=mock`, `FAULT_INJECT`, `LOG_STRICT`. `workers/api/scripts/check_prod_config.mjs` (#33) enforces the mock rule.

**`GITHUB_SITE_REPO = "generatedart/generatedart"`** is the value in `[env.production.vars]`. It does not match this repository (`GeneratedArt/platform`). The owner decides whether maker profile files sync to that repository or the sync is retired (REL-601 #95). Until then the value is kept and documented here. The config test in `scripts/test/docs.test.mjs` keeps this line and `wrangler.toml` in step. `GITHUB_ORG` and `GITHUB_TEMPLATE_REPO` are not set in production; the code falls back to its defaults.

## Build
Static site (the same path Workers Builds runs):
```bash
bash scripts/cf-build.sh
```
Staging overlay (adds noindex):
```bash
JEKYLL_CONFIG_EXTRA=_config.staging.yml bash scripts/cf-build.sh
```
API, without deploying:
```bash
cd workers/api && npm ci && npx wrangler deploy --env production --dry-run --outdir /tmp/api-dry
```

## Deploy static site
- **Production** deploys automatically: Workers Builds (`generatedart`) builds every push to `main` with `scripts/cf-build.sh` and deploys `_site/`. To deploy by hand:
  ```bash
  npx wrangler deploy --env ""
  ```
- **Staging**:
  ```bash
  npx wrangler deploy --env staging
  ```
- **GitHub Pages** (`pages build and deployment`) also builds every push to `main`, to `generatedart.github.io/platform/`. It reports no custom domain, so it probably does not serve generatedart.com (#22 F1, inference).
  - OPS: confirm, then disable it under Settings → Pages, and record the setting here.
  - No Cloudflare Pages project was observed. The README section that described one is removed.
- **`functions/p/_middleware.ts`** is a Cloudflare Pages Function. The static-assets Worker never runs it, so it is unused today. Shared `/p/?id=` links get their preview from `GET /v1/og/projects/:id`. It stays in the repository until OPS confirms that no Pages project serves the domain; then it is deleted.

## Deploy API
```bash
cd workers/api && node scripts/check_prod_config.mjs && npx wrangler deploy --env production
```
For staging:
```bash
cd workers/api && npx wrangler deploy --env staging
```
Before the first production deploy after a schema change, run the migrations step below. Never deploy new Worker code while the production ledger is unreconciled (#22 F5).

## Roll back
- **Worker code:** list the versions, then roll back to the previous one:
  ```bash
  npx wrangler versions list --env production
  ```
  ```bash
  npx wrangler rollback <version-id> --env production
  ```
  Run these from `workers/api/` for the API. For the static site, run them from the repository root with `--env ""`. Workers Builds keeps building `main`, so revert the commit as well, or the next push redeploys the fault.
- **Configuration:** revert the `wrangler.toml` commit and redeploy. A var such as `UPTIME_PROJECT_PROBE_URL` is reset to `""`, never to a known-broken value (#41).
- **Schema:** schema changes are never rolled back by Worker rollback. See Migrations and Restore.

## Migrations
Always go through the bookmark wrapper (#23). It records a Time Travel bookmark before applying, and it refuses to run on placeholder ids:
```bash
cd workers/api && npm run migrate:staging
```
Production adds a confirmation flag:
```bash
cd workers/api && MIGRATE_APPROVED_BY="<name>" bash scripts/migrate_with_bookmark.sh DB production --yes
```
The consumer database uses the same wrapper. Staging:
```bash
cd workers/api && npm run migrate:consumer:staging
```
Production needs the same confirmation. `npm run migrate:consumer:prod` on its own stops with "production apply needs --yes", because npm passes `--yes` to the script only after `--`:
```bash
cd workers/api && MIGRATE_APPROVED_BY="<name>" npm run migrate:consumer:prod -- --yes
```
- Rehearse the production ledger repair first:
  ```bash
  cd workers/api && npm run ledger:rehearse
  ```
- The procedure is in `docs/release/runbooks/d1-migrations.md`.

## Restore
See `docs/release/restore-runbook.md` (#80): Time Travel first, the nightly export second. The drill runs on staging only. Without `--execute` it is a dry run that prints the steps and writes no record:
```bash
bash workers/api/scripts/restore_drill.sh --env staging --t1 <ISO>
```
To run it, name the person running it:
```bash
DRILL_OPERATOR="<name>" bash workers/api/scripts/restore_drill.sh --env staging --t1 <ISO> --execute
```

## Re-check production state (read-only, production only)
```bash
cd workers/api && npm run prod:state -- --out ../../docs/release/observations/<date>.json
```
This probes production only, through GET requests and read-only wrangler subcommands. It needs a read-only Cloudflare token; without one, the cells stay UNVERIFIED.
