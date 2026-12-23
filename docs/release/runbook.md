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
- **API secrets:** see [Secrets](#secrets).
- **Must be absent in production:** every `*_MOCK` var, `TEST_HOOKS`, `PAYMENT_MODE=fake`, `SUPPLIER_MODE=mock`, `FAULT_INJECT`, `LOG_STRICT`, `MAKER_ORIGIN_CHECK=report`. `workers/api/scripts/check_prod_config.mjs` (#33) refuses each of them.

**`GITHUB_SITE_REPO = "generatedart/generatedart"`** is the value in `[env.production.vars]`. It does not match this repository (`GeneratedArt/platform`). The owner decides whether maker profile files sync to that repository or the sync is retired (REL-601 #95). Until then the value is kept and documented here. The config test in `scripts/test/docs.test.mjs` keeps this line and `wrangler.toml` in step. `GITHUB_ORG` and `GITHUB_TEMPLATE_REPO` are not set in production; the code falls back to its defaults.

## Secrets
Set each one per environment, from `workers/api/`. The command asks for the value, so it never appears in the shell history:
```bash
cd workers/api && npx wrangler secret put <NAME> --env <env>
```
A missing secret closes its feature with a 503; nothing falls back to a mock. Use a different value in every environment.

| Feature | Secrets |
|---|---|
| Maker sign-in | `JWT_SECRET`; `JWT_SECRET_PREVIOUS` only during a rotation |
| Maker projects and pinning | `GITHUB_PAT`, `W3S_TOKEN`, `PINATA_JWT` |
| Render models | `ANTHROPIC_API_KEY`, `FAL_KEY` |
| Errors and alerts | `SENTRY_DSN`, `SENTRY_DSN_PUBLIC`, `SLACK_WEBHOOK_URL`, optional `ALERT_WEBHOOK_URL` |
| Guest sessions, email codes | `TURNSTILE_SECRET_KEY`, `EMAIL_CODE_KEY` |
| Kept pieces | `PIECE_KEY_V1` (`PIECE_KEY_V2` after a rotation), `SIGNAL_SALT` |
| Mail | `MAIL_HMAC_KEY`, `MAIL_HTTP_API_KEY`, `MAIL_WEBHOOK_SECRET` |
| Wearable connection | `CONNECT_STATE_KEY`, `GOOGLE_HEALTH_CLIENT_SECRET` |
| Payments | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`; `STRIPE_WEBHOOK_SECRET_PREV` only during a rotation |
| Supplier | `SUPPLIER_API_KEY`, `SUPPLIER_TOKEN_KEY` |
| Order actions without the workbench | `OPS_ACTION_TOKEN` |
| Nightly backup | `CF_API_TOKEN_D1_EXPORT`, limited to export on the consumer database |

Losing `PIECE_KEY_V1` or `SIGNAL_SALT` cannot be undone: kept pieces become unreadable, or numbers stop matching. Store both outside Cloudflare as well.

The workbench needs two plain variables, not secrets: `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`.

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
- **Production** deploys automatically: Workers Builds (`generatedart`) builds every push to `main` with `scripts/cf-build.sh` and deploys `_site/`. To deploy by hand, from the repository root with the wrangler pinned in `workers/api/package-lock.json` (the root has no `package.json`, so a bare `npx wrangler` there fetches whatever version is latest):
  ```bash
  (cd workers/api && npm ci) && npx --prefix workers/api wrangler deploy --env ""
  ```
- **Staging**:
  ```bash
  (cd workers/api && npm ci) && npx --prefix workers/api wrangler deploy --env staging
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
  cd workers/api && npx wrangler versions list --env production
  ```
  ```bash
  cd workers/api && npx wrangler rollback <version-id> --env production
  ```
  For the static site, from the repository root with the same pinned wrangler:
  ```bash
  npx --prefix workers/api wrangler versions list --env ""
  ```
  ```bash
  npx --prefix workers/api wrangler rollback <version-id> --env ""
  ```
  Workers Builds keeps building `main`, so revert the commit as well, or the next push redeploys the fault.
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
The consumer database uses `npm run migrate:consumer:staging` and `npm run migrate:consumer:prod`.
- Rehearse the production ledger repair first:
  ```bash
  npm run ledger:rehearse
  ```
- The procedure is in `docs/release/runbooks/d1-migrations.md`.

## Restore
See `docs/release/restore-runbook.md` (#80): Time Travel first, the nightly export second. The drill runs on staging only:
```bash
bash workers/api/scripts/restore_drill.sh --env staging --t1 <ISO>
```

## Re-check production state (read-only, production only)
```bash
cd workers/api && npm run prod:state -- --out ../../docs/release/observations/<date>.json
```
This probes production only, through GET requests and read-only wrangler subcommands. It needs a read-only Cloudflare token; without one, the cells stay UNVERIFIED.
