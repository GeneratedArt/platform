# Production state: exists / configured / exercised

Generated from `production-state.json` by `workers/api/scripts/render_production_state.mjs`. Do not edit by hand.

- Observed at: 2026-12-23T13:25:00.000Z (repository commit `95f66137`)
- Observer: Session S01 through the Cloudflare read-only MCP tools (account lists and SELECT); production hosts still refused by the session proxy
- Status: partial: account inventory and the maker ledger observed 2026-12-23. Secret names, routes, DNS, cron and live responses stay UNVERIFIED until OPS runs the probe with a read-only token
- Raw observations: `docs/release/observations/2026-12-23.json`
- Re-run: `cd workers/api && CLOUDFLARE_API_TOKEN=<read-only> CLOUDFLARE_ACCOUNT_ID=<id> CLOUDFLARE_ZONE_ID=<id> node scripts/prod_state_check.mjs --out ../../docs/release/observations/$(date -u +%F).json`

## Headline answers

| Question | Answer | Blocked reason |
|---|---|---|
| site_deploy_path | unknown | Workers Builds deployed 95f66137 to the Worker generatedart (success 2026-12-23T11:22:32Z) and GitHub Pages is still enabled. Which of them answers generatedart.com needs the Worker's routes and DNS, not observed |
| api_deployed_version | behind |  |
| connect_default_live | unknown | Production hosts refused by the session proxy. On main no page defaults to http://localhost:8787 any more |
| d1: Commit served and localhost default | unknown | Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403) (next: OPS) |
| d2: Domain vs ALLOWED_ORIGINS and COOKIE_DOMAIN | unknown | Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403) (next: OPS) |
| d3: GITHUB_SITE_REPO vs the real repository | mismatch in repository config | Deployed value not observed. No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set) (next: OPS) |
| d4: Mint, token, pinning, model-provider and R2 configuration | unknown | No read-only Cloudflare API token in this session (wrangler: CLOUDFLARE_API_TOKEN not set) (next: OPS) |
| d5: D1 migrations applied and content present | incompatible schema | Not a pending apply: ledger holds 0001_init, 0002_site_fields, 0003_applications; the last two are not in this repository, and users.id is TEXT where the repository has INTEGER (next: owner decision, #23) |
| d6: Uptime probe target /projects/genesis/ | target is /make/ on main; live status unknown | Production hosts refused by the session proxy (next: OPS (#41)) |

## Capabilities

| Capability | Exists in code | Configured in repo | Configured in account | Exercised | Evidence (UTC) | Issues |
|---|---|---|---|---|---|---|
| D1 maker database (binding DB, database generatedart) | yes | yes | partial | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.d1_databases]] DB -> generatedart, migrations_dir migrations; no jurisdiction<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia<br>probe 2026-12-23T13:25Z: database exists with the id in wrangler.toml; its schema is not this repository's | #22 #23 |
| KV sessions (SESSIONS) | yes | yes | yes | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.kv_namespaces]] SESSIONS<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia<br>probe 2026-12-23T13:25Z: generatedart-sessions, id as in wrangler.toml | #32 #97 |
| KV rate limit (RATE_LIMIT) | yes | yes | yes | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.kv_namespaces]] RATE_LIMIT<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia<br>probe 2026-12-23T13:25Z: generatedart-rate-limit, id as in wrangler.toml | #42 #43 #78 |
| R2 captures bucket (CAPTURES, generatedart-assets) | yes | yes | yes | UNVERIFIED | repo 2026-12-09T10:37Z: [[env.production.r2_buckets]] CAPTURES -> generatedart-assets<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia<br>probe 2026-12-23T13:25Z: exists, location APAC, jurisdiction default | #22 #23 |
| Workers Images (IMAGES) | yes | yes | UNVERIFIED | no | repo 2026-12-09T10:37Z: [env.production.images] binding IMAGES<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #22 |
| Workers AI (AI) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: [env.production.ai] binding AI (production only)<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #40 #82 |
| Queues | no | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: queues block commented out | #58 #64 |
| Cron triggers (* * * * *, */5 * * * *, 0 4 * * *) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-23T13:25Z: [[env.production.triggers.crons]] 0 4 * * *, * * * * * and */5 * * * *<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #64 #79 #80 #81 |
| Sentry error reporting | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: SENTRY_DSN, SENTRY_DSN_PUBLIC named in comments; SENTRY_ENVIRONMENT=production<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #39 #40 |
| Logpush / external log drain | no | no | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: dashboard-only drain described in comments (Better Stack)<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #40 |
| Uptime probe and Slack alert | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-23T13:25Z: UPTIME_PROJECT_PROBE_URL=https://generatedart.com/make/<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled. | #41 #81 |
| Metric counters | yes | yes | no | no | repo 2026-12-09T10:37Z: table metric_counters<br>probe 2026-12-23T13:25Z: table metric_counters absent | #41 |
| Internal stats and client-error sink | yes | n/a | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: pull-only, 60-minute window | #39 #76 #81 |
| Admin access (handle allow-list) | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: ADMIN_HANDLES = "" so /v1/internal/* returns 403 admin_unconfigured | #76 #97 |
| Pinning providers | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: W3S_TOKEN, PINATA_JWT secret names only<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #22 |
| Mint factory | yes | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: GA_FACTORY_ADDRESS commented out -> 503 mint_unconfigured | #22 #37 |
| Token treasury | yes | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: TOKEN_TREASURY_ADDRESS commented out -> 503 purchase_unconfigured | #48 #99 |
| GitHub site-repo sync | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: GITHUB_SITE_REPO = generatedart/generatedart, not GeneratedArt/platform<br>probe 2026-12-09T10:43Z: could not observe: CLOUDFLARE_API_TOKEN not set | #95 |
| CI | yes | yes | n/a | yes | repo 2026-12-09T10:37Z: typecheck, typecheck:client, npm test, wrangler deploy --dry-run; paths workers/api/** only<br>github 2026-12-09T10:36Z: `Worker API` push run on main 6022b04 success 2026-12-09T09:52:22Z; `Dependency Review` and CodeQL runs present | #24 #69 |
| Static build and deploy | yes | yes | yes | yes | repo 2026-12-09T10:37Z: assets-only Worker generatedart, build scripts/cf-build.sh<br>github 2026-12-09T10:36Z: `Workers Builds: generatedart` (app cloudflare-workers-and-pages) success at 2026-12-09T10:26:18Z<br>github 2026-12-09T10:36Z: `pages build and deployment` (dynamic/pages/pages-build-deployment) succeeded for d6d2141 at 2026-12-09T10:25:15Z; deployment environment gi<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled.<br>github 2026-12-23T13:25Z: success 2026-12-23T11:22:32Z | #21 #100 |
| Preview deployments | yes | partial | no | no | repo 2026-12-23T13:25Z: env.staging declared for the API and the site; ids are staging-pending-* placeholders<br>probe 2026-12-23T13:25Z: no staging Worker, database, namespace or default-jurisdiction bucket | #23 |
| Backups and restore | yes | partial | UNVERIFIED | no | repo 2026-12-23T13:25Z: backup Workflow, manifest check, restore drill and runbook exist; production bucket and vars are not configured<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #80 #23 |
| Migrations process | yes | yes | partial | no | repo 2026-12-09T10:37Z: migrate:prod = wrangler d1 migrations apply DB --env production --remote<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: "text": "In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment vari<br>probe 2026-12-23T13:25Z: ledger holds 0001_init, 0002_site_fields, 0003_applications; the last two are not in this repository, and users.id is TEXT where the reposit | #23 |
| Rollback path | partial | no | UNVERIFIED | no | repo 2026-12-09T10:37Z: Pages Function not run by the assets-only Worker<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #80 #100 |
| Secrets management | yes | partial | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: secret names in comments; .dev.vars ignored<br>probe 2026-12-09T10:42Z: could not observe: wrangler exit 1: [ERROR] In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment varia | #23 #45 |
| CORS and maker cookie | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-09T10:37Z: COOKIE_DOMAIN=.generatedart.com; ALLOWED_ORIGINS=https://generatedart.com,https://www.generatedart.com<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled.<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled. | #21 #32 |
| Rate-limit coverage | partial | n/a | n/a | no | repo 2026-12-09T10:37Z: fixed window, non-atomic get then put | #42 #43 #78 #97 |
| Request size limits | partial | n/a | n/a | no | repo 2026-12-09T10:37Z: per handler, after full body parse | #34 #45 |
| Dependency and vulnerability scanning | yes | yes | yes | yes | repo 2026-12-23T13:25Z: dependency-review-action, fail-on-severity high; .github/dependabot.yml committed<br>github 2026-12-09T10:36Z: `Worker API` push run on main 6022b04 success 2026-12-09T09:52:22Z; `Dependency Review` and CodeQL runs present<br>github 2026-12-09T10:36Z: Dependabot Updates and CodeQL dynamic workflows active; no .github/dependabot.yml committed | #24 |
| CSP and security headers | yes | yes | UNVERIFIED | UNVERIFIED | repo 2026-12-23T13:25Z: _headers.tmpl rendered at build time; CSP enforced on consumer pages and the workbench, report-only elsewhere (SITE_CSP_MODE)<br>probe 2026-12-09T10:42Z: could not observe: fetch failed: Request was cancelled. | #39 #98 |

UNVERIFIED cells carry `blocked_reason` and `next_owner` in the JSON.

## Site origins

- https://generatedart.com: preflight not observed; in ALLOWED_ORIGINS: true (Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403))
- https://www.generatedart.com: preflight not observed; in ALLOWED_ORIGINS: true (Session proxy refused CONNECT to generatedart.com and api.generatedart.com (HTTP 403))

## Findings

- **F1** Two static deploy paths run on every push to main: Workers Builds `generatedart` and GitHub Pages (`pages build and deployment`, environment_url https://generatedart.github.io/platform/). GitHub Pages reports no custom domain, so it probably does not serve generatedart.com (inference). Retire one path. Owner: OPS, #100.
- **F2** README.md now names Workers Builds as the host. Whether a Cloudflare Pages project still exists is not observed. Owner: OPS, #100.
- **F3** GITHUB_SITE_REPO points at generatedart/generatedart, not this repository. Owner: API, #95.
- **F4** Resolved on main: the uptime probe now targets /make/. Owner: OPS, #41.
- **F5** The production maker database was built from a different set of migrations: ledger holds 0001_init, 0002_site_fields, 0003_applications; the last two are not in this repository, and users.id is TEXT where the repository has INTEGER. `wrangler d1 migrations apply` would skip 0001 as done and stop at 0002 on the duplicate `projects.license` column. The reconciliation tool refuses this database (needs_review), as it should. Do not deploy the repository's Worker against it. Recommendation: a new, empty maker database, with the old one kept read-only (runbooks/d1-migrations.md). Owner: owner decision, then OPS, #23.
- **F6** Done on main: the build writes /build.txt with the commit id. Reading it from production still needs a network that reaches generatedart.com. Owner: OPS, #23.
- **F7** The deployed API is not this repository's code: generatedart-api last modified 2026-04-23T07:44:19Z; the first repository commit under workers/api is 2026-05-03. Nothing merged under workers/api has reached production. Owner: OPS, #22.
- **F8** No staging resource exists: no staging Worker, database or KV namespace, and no staging bucket in the default jurisdiction. EU buckets are listed separately and were not observed. There is no consumer database in any environment. Owner: owner approval, then OPS, #23.

## Migration ledger diff (input to REL-002 #23)

Compared against: fresh in-memory apply of workers/api/migrations (scripts/lib/schema_snapshot.mjs). Observed: true.

| Migration | Status | Missing | Differing |
|---|---|---|---|
| 0001_init.sql | drift | table follows, table briefs, table gallery_projects, table mints, table search_index, index idx_applications_applicant, index idx_applications_brief, index idx_briefs_author, index idx_briefs_status, index idx_follows_followed, index idx_gallery_projects_position, index idx_mints_owner, index idx_mints_project, index idx_projects_owner, index idx_users_handle, trigger briefs_ad, trigger briefs_ai, trigger briefs_au, trigger projects_ad, trigger projects_ai, trigger projects_au, trigger users_ad, trigger users_ai, trigger users_au | users.id type TEXT != INTEGER, users.address missing, users.handle missing, users.updated_at missing, users.github_login not in migrations, users.wallet_address not in migrations, users.avatar_r2_key not in migrations, users.role not in migrations, users.location not in migrations, projects.id type TEXT != INTEGER, projects.owner_id missing, projects.repo_url missing, projects.cover_url missing, projects.updated_at missing, projects.artist_id not in migrations, projects.github_repo not in migrations, projects.release_tag not in migrations, projects.bundle_cid not in migrations, projects.edition_size not in migrations, projects.price_wei not in migrations, projects.royalty_bps not in migrations, projects.minted_count not in migrations, projects.tagline not in migrations, projects.starts_at not in migrations, applications.id type TEXT != INTEGER, applications.brief_id missing, applications.applicant_id missing, applications.project_id missing, applications.message missing, applications.updated_at missing, applications.user_id not in migrations, applications.artist_slug not in migrations, applications.bio not in migrations, applications.portfolio_links not in migrations, applications.wallet_address not in migrations, applications.github_issue not in migrations, applications.github_url not in migrations, applications.reviewed_by not in migrations, applications.reviewed_at not in migrations, galleries.id type TEXT != INTEGER, galleries.title missing, galleries.curator_id missing, galleries.cover_url missing, galleries.created_at missing, galleries.updated_at missing, galleries.name not in migrations, galleries.city not in migrations, galleries.country not in migrations, galleries.steward_user_id not in migrations, galleries.physical not in migrations, galleries.address not in migrations, galleries.website not in migrations, galleries.tagline not in migrations, galleries.featured not in migrations, galleries.active not in migrations |
| 0002_projects_extras.sql | drift | column projects.engine, column projects.repo_full, index idx_projects_repo_full |  |
| 0003_user_profile_extras.sql | drift | column users.socials, column users.cover_image |  |
| 0004_seed_demo_users.sql | absent |  |  |
| 0005_project_mint_state.sql | drift | column projects.frozen_cid, column projects.deploy_tx_hash, column projects.chain_id, index idx_projects_contract_address |  |
| 0006_briefs_extras.sql | absent | column briefs.industry, column briefs.budget, column briefs.deadline, index idx_briefs_created, index idx_briefs_industry |  |
| 0007_frozen_versions.sql | absent | table frozen_versions, index idx_frozen_versions_active_unique, index idx_frozen_versions_cid, index idx_frozen_versions_project |  |
| 0008_frozen_versions_provider_cids.sql | absent | column frozen_versions.cid_w3s, column frozen_versions.cid_pinata |  |
| 0009_discovery_search.sql | absent | table featured_projects, table project_view_events, index idx_featured_position, index idx_pve_project_ts, index idx_pve_ts |  |
| 0010_project_last_capture.sql | absent | column projects.last_capture_key |  |
| 0011_frozen_capture_and_display_name_fts.sql | absent | column projects.frozen_capture_key |  |
| 0012_fts_triggers_display_name_and_explore_indexes.sql | absent | index idx_projects_status_created, index idx_projects_updated |  |
| 0013_events.sql | absent | table events, index idx_events_actor_created, index idx_events_recipient_created, index idx_events_unread |  |
| 0014_traits.sql | absent | table mint_traits, column mints.traits_json, index idx_mint_traits_filter, index idx_mint_traits_mint |  |
| 0015_mint_seed.sql | absent | column mints.seed |  |
| 0016_galleries_extras.sql | absent | column users.is_curator, column galleries.body_md, column galleries.location, column galleries.lat, column galleries.lon, column galleries.starts_at, column galleries.ends_at, column gallery_projects.created_at, index idx_galleries_curator, index idx_gallery_projects_project |  |
| 0017_metric_counters.sql | absent | table metric_counters, index idx_metric_counters_bucket |  |
| 0018_token_service.sql | absent | table token_accounts, table token_ledger, table token_packs, table token_purchases, table render_models, table render_model_versions, table render_jobs, index idx_render_jobs_model_version, index idx_render_jobs_user, index idx_render_model_versions_model, index idx_render_models_owner, index idx_render_models_public, index idx_token_ledger_user, index idx_token_purchases_user |  |
| 0019_custom_model_provider.sql | absent | column render_model_versions.training_method, column render_model_versions.base_model, column render_model_versions.dataset_note, column render_model_versions.weights_ref |  |
| 0020_dataset_library.sql | absent | table datasets, table dataset_items, table training_jobs, index idx_dataset_items_dataset, index idx_datasets_owner, index idx_training_jobs_dataset, index idx_training_jobs_status, index idx_training_jobs_user |  |
| 0021_signal_core.sql | absent | table data_sources, table signal_imports, table derivations, table consent_records, index idx_consent_user_scope, index idx_data_sources_user, index idx_derivations_import, index idx_derivations_user, index idx_signal_imports_source, index idx_signal_imports_user |  |
