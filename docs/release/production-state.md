# Production state: exists / configured / exercised

Generated from `production-state.json` by `workers/api/scripts/render_production_state.mjs`. Do not edit by hand.

- Observed at: 2026-12-09T10:43:02.648Z (repository commit `d6d2141`)
- Observer: Session 02 cloud container behind an agent proxy; no Cloudflare credential; GitHub read through gh api
- Status: partial: every account and exercised cell that needs Cloudflare or the production hosts is UNVERIFIED until OPS re-runs the probe with a read-only token
- Raw observations: `docs/release/observations/2026-12-09.json`
- Re-run: `cd workers/api && CLOUDFLARE_API_TOKEN=<read-only> CLOUDFLARE_ACCOUNT_ID=<id> CLOUDFLARE_ZONE_ID=<id> node scripts/prod_state_check.mjs --out ../../docs/release/observations/$(date -u +%F).json`

## Headline answers

| Question | Answer | Blocked reason |
|---|---|---|
| site_deploy_path | unknown | Workers Builds (generatedart) and GitHub Pages both deploy main; Cloudflare Pages projects, Worker routes and DNS not observed. No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set) |
| api_deployed_version | unknown | No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set); Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403) |
| connect_default_live | unknown | Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403). On main, connect/index.html:51 still defaults to http://localhost:8787 (REL-001 #21 not merged). |
| d1: Commit served and localhost default | unknown | Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403) (next: OPS) |
| d2: Domain vs ALLOWED_ORIGINS and COOKIE_DOMAIN | unknown | Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403) (next: OPS) |
| d3: GITHUB_SITE_REPO vs the real repository | mismatch in repository config | Deployed value not observed. No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set) (next: OPS) |
| d4: Mint, token, pinning, model-provider and R2 configuration | unknown | No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set) (next: OPS) |
| d5: D1 migrations applied and content present | unknown | No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set) (next: OPS) |
| d6: Uptime probe target /projects/genesis/ | target has no source in the repository | Live status not observed. Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403) (next: OPS (#41)) |

## Capabilities

| Capability | Exists in code | Configured in repo | Configured in account | Exercised | Evidence (UTC) | Issues |
|---|---|---|---|---|---|---|
| D1 maker database (binding DB, database generatedart) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.d1_databases]] DB -> generatedart, migrations_dir migrations; no jurisdiction<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #22 #23 |
| KV sessions (SESSIONS) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.kv_namespaces]] SESSIONS<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #32 #97 |
| KV rate limit (RATE_LIMIT) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.kv_namespaces]] RATE_LIMIT<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #42 #43 #78 |
| R2 captures bucket (CAPTURES, generatedart-assets) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.r2_buckets]] CAPTURES -> generatedart-assets<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #22 #23 |
| Workers Images (IMAGES) | yes | yes | UNVERIFIED | no | repo 2026-12-09T10:37Z: [env.production.images] binding IMAGES<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #22 |
| Workers AI (AI) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: [env.production.ai] binding AI (production only)<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #40 #82 |
| Queues | no | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: queues block commented out | #58 #64 |
| Cron triggers (* * * * *, 0 4 * * *) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.triggers.crons]] 0 4 * * * and * * * * *<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #64 #79 #80 #81 |
| Sentry error reporting | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: SENTRY_DSN, SENTRY_DSN_PUBLIC named in comments; SENTRY_ENVIRONMENT=production<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #39 #40 |
| Logpush / external log drain | no | no | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: dashboard-only drain described in comments (Better Stack)<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #40 |
| Uptime probe and Slack alert | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: UPTIME_PROJECT_PROBE_URL=https://generatedart.com/projects/genesis/; no projects/ directory exists in the repository<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled. | #41 #81 |
| Metric counters | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: table metric_counters | #41 |
| Internal stats and client-error sink | yes | n/a | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: pull-only, 60-minute window | #39 #76 #81 |
| Admin access (handle allow-list) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: ADMIN_HANDLES = "" so /v1/internal/* returns 403 admin_unconfigured | #76 #97 |
| Pinning providers | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: W3S_TOKEN, PINATA_JWT secret names only<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #22 |
| Mint factory | yes | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: GA_FACTORY_ADDRESS commented out -> 503 mint_unconfigured | #22 #37 |
| Token treasury | yes | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: TOKEN_TREASURY_ADDRESS commented out -> 503 purchase_unconfigured | #48 #99 |
| GitHub site-repo sync | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: GITHUB_SITE_REPO = generatedart/generatedart, not GeneratedArt/platform<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #95 |
| CI | yes | yes | n/a | yes | repo 2026-12-09T10:37Z: typecheck, typecheck:client, npm test, wrangler deploy --dry-run; paths workers/api/** only<br>github 2026-12-09T10:36Z: `Worker API` push run on main 6022b04 success 2026-12-09T09:52:22Z; `Dependency Review` and CodeQL runs present | #24 #69 |
| Static build and deploy | yes | yes | partial | yes | repo 2026-12-09T10:37Z: assets-only Worker generatedart, build scripts/cf-build.sh<br>github 2026-12-09T10:36Z: `Workers Builds: generatedart` (app cloudflare-workers-and-pages) success at 2026-12-09T10:26:18Z<br>github 2026-12-09T10:36Z: `pages build and deployment` (dynamic/pages/pages-build-deployment) succeeded for d6d2141 at 2026-12-09T10:25:15Z; deployment environment gi<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled. | #21 #100 |
| Preview deployments | no | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: no env.staging; ALLOWED_ORIGINS production only | #23 |
| Backups and restore | no | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: no export or time-travel script<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #80 #23 |
| Migrations process | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: migrate:prod = wrangler d1 migrations apply DB --env production --remote<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: "text": "In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment vari | #23 |
| Rollback path | partial | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: Pages Function not run by the assets-only Worker<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #80 #100 |
| Secrets management | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: secret names in comments; .dev.vars ignored<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #23 #45 |
| CORS and maker cookie | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: COOKIE_DOMAIN=.generatedart.com; ALLOWED_ORIGINS=https://generatedart.com,https://www.generatedart.com<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled.<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled. | #21 #32 |
| Rate-limit coverage | partial | n/a | n/a | no | repo 2026-12-09T10:37Z: fixed window, non-atomic get then put | #42 #43 #78 #97 |
| Request size limits | partial | n/a | n/a | no | repo 2026-12-09T10:37Z: per handler, after full body parse | #34 #45 |
| Dependency and vulnerability scanning | yes | partial | yes | yes | repo 2026-12-09T10:37Z: dependency-review-action, fail-on-severity high (added by PR #20)<br>github 2026-12-09T10:36Z: `Worker API` push run on main 6022b04 success 2026-12-09T09:52:22Z; `Dependency Review` and CodeQL runs present<br>github 2026-12-09T10:36Z: Dependabot Updates and CodeQL dynamic workflows active; no .github/dependabot.yml committed | #24 |
| CSP and security headers | no | no | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: no CSP meta; no _headers file<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled. | #39 #98 |

UNVERIFIED cells carry `blocked_reason` and `next_owner` in the JSON.

## Site origins

- https://generatedart.com: preflight not observed; in ALLOWED_ORIGINS: true (Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403))
- https://www.generatedart.com: preflight not observed; in ALLOWED_ORIGINS: true (Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403))

## Findings

- **F1** Two static deploy paths run on every push to main: Workers Builds `generatedart` and GitHub Pages (`pages build and deployment`, environment_url https://generatedart.github.io/platform/). GitHub Pages reports no custom domain, so it probably does not serve generatedart.com (inference). Retire one path. Owner: OPS, #100.
- **F2** README.md still documents Cloudflare Pages as the host; whether a Cloudflare Pages project still exists is not observed. Owner: OPS, #100.
- **F3** GITHUB_SITE_REPO points at generatedart/generatedart, not this repository. Owner: API, #95.
- **F4** Uptime probe target /projects/genesis/ has no source page in the repository. Owner: OPS, #41.
- **F5** Production ledger state is unknown; the 2026-08-16 memory note reports apply stopped on a duplicate projects.license column (added by 0002). No new Worker code should deploy until REL-002 reconciles it. Owner: OPS, #23.
- **F6** Recommendation: scripts/cf-build.sh writes _site/build.txt with the commit id so the served commit can be read directly (probe already requests /build.txt). Owner: OPS, #23.

## Migration ledger diff (input to REL-002 #23)

Compared against: fresh in-memory apply of workers/api/migrations (scripts/lib/schema_snapshot.mjs). Observed: false. Blocked: No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set).

| Migration | Status | Missing | Differing |
|---|---|---|---|
| 0001_init.sql | unknown |  |  |
| 0002_projects_extras.sql | unknown |  |  |
| 0003_user_profile_extras.sql | unknown |  |  |
| 0004_seed_demo_users.sql | unknown |  |  |
| 0005_project_mint_state.sql | unknown |  |  |
| 0006_briefs_extras.sql | unknown |  |  |
| 0007_frozen_versions.sql | unknown |  |  |
| 0008_frozen_versions_provider_cids.sql | unknown |  |  |
| 0009_discovery_search.sql | unknown |  |  |
| 0010_project_last_capture.sql | unknown |  |  |
| 0011_frozen_capture_and_display_name_fts.sql | unknown |  |  |
| 0012_fts_triggers_display_name_and_explore_indexes.sql | unknown |  |  |
| 0013_events.sql | unknown |  |  |
| 0014_traits.sql | unknown |  |  |
| 0015_mint_seed.sql | unknown |  |  |
| 0016_galleries_extras.sql | unknown |  |  |
| 0017_metric_counters.sql | unknown |  |  |
| 0018_token_service.sql | unknown |  |  |
| 0019_custom_model_provider.sql | unknown |  |  |
| 0020_dataset_library.sql | unknown |  |  |
| 0021_signal_core.sql | unknown |  |  |
