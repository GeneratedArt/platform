# Release issue plan

Generated 2026-12-08 from the approved plan and the platform audit. IDs are plan IDs. P0 = needed for Slice A in staging; P1 = blocks public release; P2 = after release.

## Wave 0

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-001 | P0 | Fix sign-in API default; honour `?api=` on localhost only | – | WEB | none (Wave 0 has no board). `/connect/` stays the maker wallet sign-in; its redesign is B1 `makers` under REL-107. |
| REL-609 | P0 | Read-only production state check: exists / configured / exercised table | – | OPS | none |
| REL-002 | P0 | Staging environment; EU consumer D1 and R2 (D11); reconcile the production migration ledger | REL-609 | OPS, API | none |
| REL-003 | P0 | CI gates: client typecheck, Jekyll build and link crawl, `wrangler dev` smoke with mocks, Playwright keyboard smoke; generated signal fixtures only | REL-002 | API, WEB | none. Viewports follow the sheets in the design brief: 1440 (Boards A) and 390 (Boards B); the 320 run is added by REL-608a. |
| REL-004a | P0 | Technical re-verification with doc hosts allowed: supplier, payment and provider claims re-graded | – | API | none. Results can change copy and states on B4 (`details`, `quote`, `handoff`, `returned`) and the B5 `order` timeline (delivered shown as carrier status or labelled estimate). |
| REL-004b | P0 | Owner decisions D1–D16 signed or changed; payment and supplier sandbox accounts opened | – | OWNER | none. All six boards (B1–B6) are drawn on the defaults; a changed decision creates board amendments listed in the row's `affects` (for example D6 or D8 changes B4 `option`, `details`, `quote`; D13 changes B1 `privacy/liveorder` and B3 `delete/liveorder`; D16 changes B5 `order/hold` and `cancel`). |
| REL-004c | P1 | Counsel review of data stance, consent text, policies and sale terms (gates release, not start) | REL-004b | COUNSEL | none built here. Copy reviewed on B1 `keep`, `privacy`; B2 `consent`, `leaving`, `receipt`, `connections`; B3 `delete`; B4 `details`, `quote`, `receipt`; B5 `cancel`, `problem`. |
| REL-201 | P0 | Provider capability matrix published and kept current | – | API, OWNER | none. B2 `leaving` and `consent` name the provider and the three read permissions from the Google row. |
| REL-005 | P0 | Render spike: 20 full-size renders in Browser Run; R2 upload path; cross-browser comparison; decides D10 and the reproducibility contract | REL-002 | API, WEB | none. The result fixes what B3 `render` (preview number and still variant), B3 `piece` variant `mismatch`, and B4 `proof` variants `queued`, `ready`, `failed` can truthfully show. |
| REL-209a | P0 | Apple export structure check on the owner's own phone; Shortcuts single-window route | – | OWNER, WEB | none. The result sets what B2 `import` may claim in variants `default` (accepted types and stated size limit), `toolarge` and `applelarge`. |
| REL-212 | P0 | Provider onboarding: Google Health API terms read, written position, Testing-status projects, test-user process, verification and security assessment | REL-004b, REL-201 | OWNER, COUNSEL, OPS | none built here. Results feed B2 `invite` (not on the tester list), `leaving` (the three permissions), `returning` variant `partial`, `consent`, `receipt`, and `connections` variant `disconnect` (keep or delete, overridden where the terms require deletion). |

### REL-001 · Fix sign-in API default; honour `?api=` on localhost only

**Priority** P0 · **Owners** WEB · **Depends on** nothing

Today `connect/index.html:51` and `dashboard/projects/index.html:82` set the API base to `?api=` or else `http://localhost:8787`, and `workers/api/client/auth.ts:36` carries the same default, so the only sign-in page posts to localhost for a production visitor. Every page also honours `?api=` on any host (23 inline copies, including `_includes/ga/scripts.html:11`), so a crafted link can make a visitor sign a valid generatedart.com sign-in message and post it to another origin. Done means one resolver decides the API base: off localhost it is the build-time value `site.api_base` and `?api=` is ignored, and the sign-in client refuses any other base.

**Routes**

- /connect/ (maker wallet sign-in; default fixed)
- /dashboard/projects/ (default fixed)
- /studio/ (hostname-derived default at studio/index.html:124-134 replaced by the shared resolver)
- Every page that carries its own inline resolver today: /briefs/, /briefs/new/, /briefs/show/, /dashboard/profile/, /datasets/, /datasets/detail/, /explore/, /galleries/, /galleries/new/, /galleries/edit/, /galleries/show/, /mint/, /models/, /models/detail/, /p/, /search/, /t/, /wallet/, /@handle/ (profile layout)
- /404.html and the routes it serves as fallback (no override today; moved to the shared resolver so staging works)

**Files and components**

- _includes/ga/api-base.html (new): one inline script, included in <head>, that sets `window.GA_API_BASE`. Rule: if `location.hostname` is `localhost` or `127.0.0.1`, use `?api=` when present, else `http://<hostname>:8787`; on any other host use the literal `{{ site.api_base }}` and never read the query string
- _config.yml: add `api_base: https://api.generatedart.com` (the single place the production API host is written; REL-002 overrides it in `_config.staging.yml`)
- _layouts/ga.html and _layouts/profile.html: include `ga/api-base.html` in <head> so it runs before any page script
- _includes/ga/scripts.html: replace lines 8-15 with `document.body.dataset.gaApiBase = window.GA_API_BASE`
- connect/index.html: read `window.GA_API_BASE` instead of line 51; remove the developer paragraph at lines 38-41 (`API endpoint ... Override with ?api=`) and the `#ga-api-base` element
- dashboard/projects/index.html: read `window.GA_API_BASE` instead of line 82
- studio/index.html: delete `defaultApiBase()` (lines 124-133) and read `window.GA_API_BASE`
- The other inline copies, each reduced to `var apiBase = window.GA_API_BASE;`: _layouts/profile.html:193, briefs/index.html:56, briefs/new/index.html:40, briefs/show/index.html:63, dashboard/profile/index.html:108, datasets/index.html:89, datasets/detail/index.html:98, explore/index.html:96, galleries/index.html:64, galleries/new/index.html:32, galleries/edit/index.html:28, galleries/show/index.html:81, mint/index.html:125, models/index.html:111, models/detail/index.html:111, p/index.html:103, search/index.html:66, t/index.html:75, wallet/index.html:96, 404.html:117
- workers/api/client/auth.ts: remove `DEFAULTS.apiBase = http://localhost:8787` (line 36); `connect`, `me` and `logout` default to `window.GA_API_BASE`; `connect` rejects with `api_base_not_allowed` before any wallet call when the given base differs from `window.GA_API_BASE`
- assets/js/ga-auth.js: rebuilt with `npm run build:client` (bundles are committed)

**API contract**

- No endpoint is added or changed.
- POST /v1/auth/siwe/nonce and POST /v1/auth/siwe/verify — public, IP rate-limited — unchanged (workers/api/src/auth/siwe.ts:34, :104) — after this issue the browser sends them only to the resolved base
- GET /v1/me and POST /v1/auth/logout — session cookie `ga_session` — unchanged (workers/api/src/auth/me.ts) — same constraint

**Data contract**

- No table, KV key, R2 key, secret or binding changes.
- New Jekyll site variable `api_base` in `_config.yml` (public value, not a secret).

**Migration** None: no schema or stored data. Rollout is a static-site deploy only (Workers Builds runs `scripts/cf-build.sh`); the API Worker is not redeployed.

**Rollback** Revert the commit; Workers Builds redeploys the previous static files. No data to restore. If REL-609 finds that the production API host is not `api.generatedart.com`, change `api_base` in `_config.yml` only.

**Acceptance tests**

- Playwright: the built `_site` is served under a non-localhost hostname (for example `site.test` mapped to 127.0.0.1 with a browser host-resolver rule), all network is intercepted, and `window.ethereum` is a stub backed by a key generated in the test. On `/connect/` with no query, clicking sign-in sends `POST /v1/auth/siwe/nonce` to `https://api.generatedart.com` and sends nothing to `localhost:8787`. Fails today.
- Playwright, same harness: `/dashboard/projects/` with no query sends `GET /v1/me` to `https://api.generatedart.com`. Fails today.
- Playwright, same harness: each of the routes listed above, loaded with `?api=https://attacker.example`, produces zero requests to `attacker.example`. Fails today on every one.
- Playwright: `window.GAAuth.connect({apiBase: 'https://attacker.example'})` rejects with `api_base_not_allowed` and the wallet stub records no `eth_requestAccounts` or signing call. Fails today.
- Static check (node script, run locally and by the REL-003 site job): in `_site/**/*.html` the text `get(\"api\")` occurs only in the output of `ga/api-base.html`, and `localhost:8787` occurs nowhere in `_site/**/*.html` or `assets/js/ga-auth.js`. Fails today (connect, dashboard/projects, studio, ga-auth.js and 20 more pages).
- Static check: rendered `/connect/` contains neither the text `Override with` nor an element with id `ga-api-base`. Fails today.
- Build check: `bundle exec jekyll build --config _config.yml,<temp config with api_base: https://api.staging.example>` followed by the first test sends the nonce request to `https://api.staging.example`, proving one source of truth. Fails today (no `site.api_base`).

**External decisions and dependencies**

- None for the code change.
- Confirming the fix live depends on REL-609 establishing which deploy path serves generatedart.com (routes audit finding (d) item 1). If a legacy Pages deployment still serves the domain, the fix is not live until that path is retired or redeployed.

**Design** none (Wave 0 has no board). `/connect/` stays the maker wallet sign-in; its redesign is B1 `makers` under REL-107.

**Evidence** Codebase audit (infra section 2; routes table rows `/connect/` and `/dashboard/projects/`; journey section 6), read from source and not executed. Re-confirmed for this spec by reading connect/index.html:51, dashboard/projects/index.html:82, studio/index.html:124-134, _includes/ga/scripts.html:11, workers/api/client/auth.ts:36 and by a search that found 23 `params.get('api')` call sites. The relay path follows from the code and was not run. Live behaviour is UNVERIFIED: the session proxy refused generatedart.com and api.generatedart.com. No vendor claim is relied on.

**Notes** The plan lists four file groups; honouring `?api=` on localhost only on every production page (plan Context) needs all 23 call sites plus auth.ts, so they are listed here. That is the same scope, stated completely. Regression guard that already passes and must keep passing: on `http://localhost:5000` a page with `?api=http://127.0.0.1:8799` calls port 8799, and without the query calls `http://localhost:8787`. The Replit host pattern in studio/index.html:126-127 is dropped; a developer on a hosted dev URL builds with a local config file that sets `api_base`. The critic findings proposed that REL-001 depend on REL-609; the plan keeps no dependency, so the code merges independently and REL-609 re-runs its `connect_default_live` probe after deploy. Out of scope here: the raw `/me` JSON dump and missing return-to on `/connect/` (REL-107), CSRF and Origin checks (REL-101), CSP (REL-607a).

### REL-609 · Read-only production state check: exists / configured / exercised table

**Priority** P0 · **Owners** OPS · **Depends on** nothing

The audit could not reach production (the session proxy returned 403 for every production host), so every statement about deployed state is UNVERIFIED: which commit is served, whether the localhost sign-in default is live, whether the site domain matches `ALLOWED_ORIGINS` and `COOKIE_DOMAIN`, which bindings and secrets exist, whether the D1 migration ledger matches `migrations/0001-0021`, and whether a legacy Pages deployment still runs. Done means a dated table with one row per capability and four columns (exists in code, configured in repo, configured in the account, exercised), each account and exercised cell backed by a recorded read-only observation, plus a migration-ledger diff that REL-002 can act on. Nothing in production is changed.

**Routes**

- No route is created or changed.
- Read with unauthenticated GET only: https://generatedart.com/ , /connect/ , /dashboard/projects/ , /make/ , /orders/ , /how/ (present only after PR #16) and https://www.generatedart.com/

**Files and components**

- docs/release/production-state.md (new): the human-readable table and findings
- docs/release/production-state.json (new): the same data, machine-readable, with a JSON schema at docs/release/schemas/production-state.schema.json
- workers/api/scripts/prod_state_check.mjs (new): runs the read-only command list and HTTP probes, prints names and counts only, supports `--dry-run`
- workers/api/test/prod_state_check.test.mjs (new): allow-list and redaction tests against a stubbed command runner
- _config.yml: add `docs` to `exclude` so release documents are not published by Jekyll (every Wave 0 issue that writes under docs/ relies on this)

**API contract**

- GET https://api.generatedart.com/health — none — no body — expected 200 JSON `{ok:true, service:'generatedart-api', ts}` (workers/api/src/index.ts:137) — any other status or body is recorded as a finding; `/v1/health` is not a route
- OPTIONS https://api.generatedart.com/v1/me — none — headers `Origin: <each site origin found>` and `Access-Control-Request-Method: GET` — expected `Access-Control-Allow-Origin` echoing the origin and `Access-Control-Allow-Credentials: true` (index.ts:127-135) — absence is a finding against `ALLOWED_ORIGINS` (wrangler.toml:138)
- GET site pages listed under routes — none — no cookies sent — record status, sha256 of the body, whether the body contains `localhost:8787`, and whether PR #16-only pages exist — no POST, PATCH or DELETE is sent anywhere, and `POST /v1/auth/siwe/nonce` is not called because it writes a KV key
- Cloudflare account reads through wrangler or the REST API with a read-only token: deployed versions of Workers `generatedart` and `generatedart-api`; D1 `generatedart` ledger rows, `sqlite_master`, `PRAGMA table_info` and `COUNT(*)` per table (SELECT and PRAGMA statements only); KV namespace list; R2 bucket list; secret names; cron triggers; Logpush jobs; Pages projects; DNS records for the zone — errors are recorded as `could not observe` with the reason
- GitHub reads: repository Pages setting and the Actions runs named `build`, `deploy`, `report-build-status` that have no workflow file in the repo

**Data contract**

- Creates no table, KV key, R2 object, secret or binding.
- Reads D1 `generatedart` (id from workers/api/wrangler.toml:85-89): migration ledger, schema, and row counts only; no row content leaves the database.
- Reads names only for secrets: JWT_SECRET, GITHUB_PAT, ANTHROPIC_API_KEY, FAL_KEY, W3S_TOKEN, PINATA_JWT, SENTRY_DSN, SENTRY_DSN_PUBLIC, SLACK_WEBHOOK_URL. Values are never requested or printed.
- Checks that these are absent in production: RENDER_MOCK, TRAINING_MOCK, AI_MOCK, GITHUB_MOCK, PINNING_MOCK.
- Checks bindings DB, SESSIONS, RATE_LIMIT, CAPTURES (bucket `generatedart-assets`), IMAGES, AI and vars COOKIE_DOMAIN, ALLOWED_ORIGINS, CAPTURES_PUBLIC_BASE, GITHUB_SITE_REPO, GA_CHAIN_ID, GA_RPC_URL, ADMIN_HANDLES, UPTIME_PUBLIC_BASE, UPTIME_PROJECT_PROBE_URL, SENTRY_ENVIRONMENT against the deployed Worker.
- Also records facts later issues need: Workers plan (Free or Paid), zone plan, whether DNS for generatedart.com is on Cloudflare, and existing SPF, DKIM and DMARC records (input to REL-110).

**Migration** None. The issue produces the ledger diff that REL-002 uses: for each of 0001-0021, one of `ledger row present`, `schema present without ledger row`, `absent`, `drift`, with the differing column names.

**Rollback** Nothing to roll back; the check changes no resource. Revoke the read-only token when the table is accepted. The script and documents are removed by reverting the commit.

**Acceptance tests**

- Schema test (node, CI): docs/release/production-state.json validates. It has one row for each of the 30 capabilities in audit infra section 1 (D1, KV sessions, KV rate limit, R2 captures, Workers Images, Workers AI, Queues, cron jobs, Sentry, Logpush, uptime probe and Slack, metric counters, internal stats, admin handles, pinning providers, mint factory, token treasury, GitHub site repo sync, CI, static build and deploy, preview deployments, backups and restore, migrations, rollback path, secrets management, CORS and cookies, rate-limit coverage, request size limits, dependency scanning, CSP and security headers). Each row has `exists_in_code`, `configured_in_repo`, `configured_in_account`, `exercised` and `evidence[]` with command or URL, UTC time and result. No cell is `UNVERIFIED` without `blocked_reason` and `next_owner`. Fails today: the file does not exist.
- Schema test: the six UNVERIFIED items of routes finding (d) each have an answer with evidence under ids `d1` to `d6` (commit served and localhost default; domain vs ALLOWED_ORIGINS and COOKIE_DOMAIN; GITHUB_SITE_REPO vs the real repository; mint, token, pinning, model-provider and R2 configuration; D1 migrations applied and content present; the uptime probe target `/projects/genesis/`).
- Unit test with a stubbed runner, no network: every wrangler call the script can issue is in a fixed allow-list of read subcommands; every D1 statement matches `^(SELECT|PRAGMA)`; every HTTP method is GET, HEAD or OPTIONS; `--dry-run` prints the plan and executes nothing.
- Unit test with a stub that returns a fake secret value and a fake token: the script output and the generated JSON contain names only; a scan for value-shaped strings (long hex or base64 runs and common key prefixes) finds nothing.
- Schema test: `site_deploy_path` is one of `workers_builds_only`, `workers_builds_and_pages`, `pages_only`, `unknown`; `api_deployed_version` is `matches_main`, `behind` or `unknown`; `connect_default_live` is `localhost`, `production` or `unknown`. Each `unknown` carries `blocked_reason`. A finding names the owner and issue for retiring any second deploy path.
- Schema test: the ledger section lists all 21 migrations with a status and column-level differences against a fresh local apply of `workers/api/migrations` (compared by a script on table, column and type names).
- Schema test: every site origin found is listed with its preflight result; any mismatch with `ALLOWED_ORIGINS` or `COOKIE_DOMAIN` is a finding linked to an issue.

**External decisions and dependencies**

- OPS needs a Cloudflare API token limited to read permissions for Workers, D1, KV, R2, Pages, Logs, DNS and zone settings, and read access to the GitHub repository settings. The exact permission names are grade C; confirm them in the dashboard when creating the token.
- A network path to generatedart.com and api.generatedart.com is required; this planning session had none.

**Design** none

**Evidence** Codebase audit infra sections 1, 5 and 6 and routes finding (d), read from source and not executed; the memory note .agents/memory/cloudflare-production-setup.md (dated 2026-08-16) for the diverged ledger and duplicate `license` column, current state UNVERIFIED. The expected health and CORS behaviour is read from workers/api/src/index.ts:127-137. Wrangler subcommand names for listing deployments, secrets and migrations are grade C (model recall) except `d1 migrations apply`, which is in workers/api/package.json; `d1 export` and `d1 time-travel restore` are grade A (Cloudflare docs read through the docs search tool).

**Notes** This issue owns the deploy-path determination that the earlier draft left in REL-611. It should be re-run after REL-001 deploys so `connect_default_live` moves to `production`. Recommendation outside this issue's read-only scope: have `scripts/cf-build.sh` write a `/build.txt` with the commit id so the served commit can be read directly later (fits REL-002 or REL-611).

### REL-002 · Staging environment; EU consumer D1 and R2 (D11); reconcile the production migration ledger

**Priority** P0 · **Owners** OPS, API · **Depends on** REL-609

Today there is no staging API, D1, KV or R2 (workers/api/wrangler.toml has only local placeholders and `env.production`), CORS allows production origins only, and the production D1 ledger is reported to have stopped on a duplicate `license` column, so no new Worker code can be deployed safely. D11 requires all consumer data in a new EU-jurisdiction D1 and private R2 bucket, and jurisdiction is fixed at creation. Done means a full `staging` environment for the API and the site, EU consumer D1 and R2 created for staging and production and bound with the jurisdiction declared, the maker ledger reconciled on a copy of production with a scripted parity check, and a migration wrapper that records a Time Travel bookmark before every apply.

**Routes**

- No new route. The whole site is additionally served at a staging host (proposed `https://staging.generatedart.com`), built with `_config.staging.yml`, marked `noindex`.
- API additionally served at a staging host (proposed `https://api.staging.generatedart.com`).

**Files and components**

- workers/api/wrangler.toml: add `[env.staging]` (name `generatedart-api-staging`, its own route, D1 `DB`, D1 `CONSUMER_DB` with `migrations_dir = \"migrations-consumer\"`, KV `SESSIONS` and `RATE_LIMIT`, R2 `CAPTURES`, R2 `CONSUMER_BUCKET` with `jurisdiction = \"eu\"`, vars `ENVIRONMENT`, `COOKIE_DOMAIN`, `ALLOWED_ORIGINS`, both cron triggers; uptime and Slack vars left unset). Add `CONSUMER_DB`, `CONSUMER_BUCKET` and `ENVIRONMENT = \"production\"` to `[env.production]`. Bindings and vars are not inherited between environments, so each is declared explicitly
- workers/api/src/types.ts: add `CONSUMER_DB?: D1Database`, `CONSUMER_BUCKET?: R2Bucket`, `ENVIRONMENT?: string` to `Env`
- workers/api/src/index.ts:137: `/health` also returns `env` and `consumer`
- workers/api/migrations-consumer/0001_meta.sql and workers/api/migrations-consumer/down/0001_meta.down.sql (new directory; convention: every `NNNN_name.sql` has a `down/NNNN_name.down.sql`)
- workers/api/scripts/migrate_with_bookmark.sh (new): reads the current Time Travel bookmark of the target database, appends it to docs/release/migration-log.md with database, environment, pending migration names, operator and UTC time, then runs `wrangler d1 migrations apply`
- workers/api/scripts/verify_schema_parity.mjs (new): compares normalised `sqlite_master` SQL, runs `PRAGMA foreign_key_check`, compares per-table row counts before and after
- workers/api/scripts/reconcile_prod_ledger.sql (new, generated from the REL-609 ledger diff): inserts missing ledger rows for migrations whose schema is verified present and applies only the statements of a partly applied migration that are still missing. Files 0001-0021 are not edited
- workers/api/package.json: scripts `migrate:staging`, `migrate:consumer:local`, `migrate:consumer:staging`, `migrate:consumer:prod`, `deploy:staging`; `migrate:prod` goes through the wrapper
- workers/api/scripts/smoke_api.mjs: read `ORIGIN` and `DOMAIN` from the environment (constants today near line 22) so the smoke can run against staging
- workers/api/test/config.wrangler.test.mjs (new): parses wrangler.toml and asserts the environment rules below
- wrangler.toml (repo root): add `[env.staging]` for the static-site Worker (name `generatedart-staging`)
- _config.staging.yml (new): `url`, `api_base` (the variable REL-001 introduces) and `staging: true`; scripts/cf-build.sh appends it when `JEKYLL_CONFIG_EXTRA` is set; _layouts/ga.html and _layouts/profile.html emit `<meta name=\"robots\" content=\"noindex\">` when `site.staging`
- docs/release/environments.md (new): hosts, bindings, secret names per environment, reserved R2 prefixes; docs/release/runbooks/d1-migrations.md (new): bookmark, apply, verify, restore

**API contract**

- GET /health — public — no body — 200 `{ok:true, service:'generatedart-api', ts, env:'dev'|'staging'|'production', consumer:{db:boolean, bucket:boolean}}` — the booleans report binding presence only and never an id or name; no new error codes

**Data contract**

- D1 (maker, staging): `generatedart-staging`, bound as `DB`, default location, filled by `migrations/0001-0021` and synthetic seed data only.
- D1 (consumer): `generatedart-consumer-staging` and `generatedart-consumer`, created with EU jurisdiction, bound as `CONSUMER_DB`. No cross-database foreign key or batch is assumed anywhere.
- R2 (consumer): `generatedart-consumer-staging` and `generatedart-consumer`, created with EU jurisdiction, no public access and no custom domain, bound as `CONSUMER_BUCKET` with `jurisdiction = \"eu\"`.
- R2 (maker, staging): `generatedart-assets-staging`, bound as `CAPTURES`.
- KV (staging): one namespace each for `SESSIONS` and `RATE_LIMIT`. Consumer sessions will live in D1, not KV, so no consumer KV namespace is created.
- Table `schema_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)` in the consumer database, with rows `jurisdiction = eu` and `schema_owner = consumer`.
- Reserved key prefixes in the consumer bucket, documented only (no objects yet): `recipes/`, `previews/`, `masters/draft/`, `masters/ordered/{order_id}/`, `backups/`, `spike/`.
- Secrets (staging): `JWT_SECRET`, different from production, set with `wrangler secret put ... --env staging`. Mock flags may be set in staging and must be absent in production.
- Temporary D1 `generatedart-prodcopy`: an import of a production export for the rehearsal. It contains maker personal data (`users.address`, handles, `project_view_events.ip_hash`), stays inside the Cloudflare account, and is deleted with the export file when the issue closes.

**Migration** Consumer database: `0001_meta.sql` creates `schema_meta`; down path `down/0001_meta.down.sql` drops it. Maker database: no new migration. The ledger is reconciled by `reconcile_prod_ledger.sql`, rehearsed on `generatedart-prodcopy` until `wrangler d1 migrations apply` reports nothing pending and `verify_schema_parity.mjs` passes against a fresh local apply of 0001-0021. The production run is a separate, owner-approved step through the wrapper, in a low-traffic window, followed by the read-only part of the maker smoke. It must happen before the first deploy of new Worker code.

**Rollback** Staging: delete the staging Workers, databases, namespaces and buckets. Consumer production D1 and R2, while empty: delete and recreate (the only way to change jurisdiction). Production maker ledger: `wrangler d1 time-travel restore` to the bookmark recorded by the wrapper; a restore overwrites in place, cancels in-flight queries and returns an undo bookmark, and writes made after the bookmark are lost, so the apply is done in a quiet window and the result verified at once. Config changes are reverted by commit.

**Acceptance tests**

- CI: `npx wrangler deploy --env staging --dry-run` succeeds and its binding report lists DB, CONSUMER_DB, SESSIONS, RATE_LIMIT, CAPTURES and CONSUMER_BUCKET. Fails today: there is no `env.staging`.
- Unit test (config.wrangler.test.mjs): every environment that binds `CONSUMER_BUCKET` declares `jurisdiction = \"eu\"`; staging and production share no database id, namespace id or bucket name; `env.production.vars` contains none of RENDER_MOCK, TRAINING_MOCK, AI_MOCK, GITHUB_MOCK, PINNING_MOCK; `CONSUMER_DB` uses `migrations-consumer`. Fails today.
- Ops check, recorded in environments.md: reading back each consumer database and bucket from the account shows EU jurisdiction. Manual, names and jurisdiction only.
- Rehearsal (scripted, on `generatedart-prodcopy`): after `reconcile_prod_ledger.sql`, `wrangler d1 migrations apply` exits 0 with nothing pending; normalised schema equals a fresh local apply of 0001-0021; `PRAGMA foreign_key_check` returns no rows; per-table row counts equal the counts before reconciliation. Fails today per the memory note (apply stops on a duplicate `license` column).
- Bookmark drill on the staging maker database with a throwaway migration that is not committed: the wrapper writes a log line with a bookmark before applying; restoring to that bookmark returns the schema to its prior state as shown by `verify_schema_parity.mjs`.
- Unit test on a local D1: `0001_meta.sql`, then its down file, then `0001_meta.sql` again leaves the same schema as a single apply. A lint fails if any file in `migrations-consumer/` lacks a `down/` twin.
- Staging smoke: `BASE`, `ORIGIN` and `DOMAIN` set to the staging hosts, mocks on, `npm run smoke` passes with a generated key; `GET /health` on staging returns `env: 'staging'` and `consumer: {db:true, bucket:true}`; Playwright loads `/connect/` on the staging site and sees the nonce request go to the staging API and a `noindex` meta tag.
- Close-out check: `generatedart-prodcopy` and the export file no longer exist; the deletion is dated in environments.md.

**External decisions and dependencies**

- D11 (owner, REL-004b) is assumed at its default, EU. REL-004b is not a listed dependency; if the owner changes D11 the empty consumer resources are recreated.
- Owner approval and a time window for the production ledger reconciliation.
- Workers plan: Time Travel keeps 30 days on Paid and 7 on Free; REL-609 records the plan.
- Staging hostnames and DNS (owner, OPS). Risk to decide: the production cookie `ga_session` is set with `Domain=.generatedart.com` (workers/api/src/lib/cookies.ts), so browsers also send it to any staging subdomain; either accept this with a different staging `JWT_SECRET` and no cookie logging, or put staging on a separate registrable domain.
- Whether staging sits behind Cloudflare Access.

**Design** none

**Evidence** Grade A (Cloudflare docs read through the docs search tool in this project's research): D1 and R2 jurisdictions are set at creation and cannot be changed; R2 Workers bindings need `jurisdiction`; `batch()` is one transaction and there is no cross-database transaction; Time Travel restore semantics and retention; `d1 export` and import by `d1 execute --file`; wrangler environments do not inherit bindings or vars and secrets are per environment; R2 data access logs are not available for jurisdictional buckets. Codebase audit infra sections 1 and 6 and the critic findings on D11 (ordering and privacy critics). Grade C, to confirm while implementing: the name of the D1 ledger table (`d1_migrations`), the wrangler subcommand that prints the current bookmark, and whether wrangler `^3.78.6` (workers/api/package.json) accepts the jurisdiction settings used here or needs an upgrade. The production ledger state is UNVERIFIED until REL-609 reports.

**Notes** The staging maker database is seeded with synthetic rows only; the production copy is never used as staging data. Preview deployments stay unable to sign in (their origins are not in `ALLOWED_ORIGINS`); staging is the place for signed-in checks. `workers/api/scripts/grant_curator.sh:56` targets the placeholder database because it lacks `--env production`; that is REL-606 or REL-610, not this issue. Lifecycle rules and locks on the reserved prefixes belong to REL-307, REL-309 and REL-605.

### REL-003 · CI gates: client typecheck, Jekyll build and link crawl, `wrangler dev` smoke with mocks, Playwright keyboard smoke; generated signal fixtures only

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-002

Today CI is one workflow (.github/workflows/worker-api.yml) that runs only when `workers/api/**` changes and does a server typecheck, pure unit tests and a dry-run build. Nothing gates `typecheck:client`, the Jekyll build, internal links, the HTTP surface, migrations or any browser behaviour, and nothing stops a real health export from being committed as a fixture. Done means every pull request runs these gates with mocks and generated fixtures only, and a staging smoke runs against the REL-002 environment.

**Routes**

- No route is created. The Playwright smoke loads `/`, `/make/`, `/connect/` and `/privacy/` from the built site.

**Files and components**

- .github/workflows/worker-api.yml: add `npm run typecheck:client`; apply `migrations/` and `migrations-consumer/` to a local D1, including up, down, up for the consumer directory; write a CI-only `.dev.vars` (random `JWT_SECRET`, `COOKIE_DOMAIN=localhost`, `ALLOWED_ORIGINS`, and GITHUB_MOCK, PINNING_MOCK, RENDER_MOCK, TRAINING_MOCK, AI_MOCK set to 1); boot `wrangler dev` and run `npm run smoke`
- .github/workflows/site.yml (new, runs on every pull request and on main): Jekyll build through `bash scripts/cf-build.sh`; `npm run build:all` followed by a check that `assets/js/` is unchanged; link crawl; the static checks from REL-001; Playwright smoke; assertion that `_site/docs`, `_site/e2e` and `_site/tools` do not exist
- .github/workflows/staging-smoke.yml (new, manual and nightly): `npm run smoke` and the Playwright smoke against the staging hosts
- scripts/link_crawl.mjs (new) and scripts/link_crawl.allow.txt (new): every internal `href` and `src` in `_site` must resolve to a file; each allow-list line names the route and cites REL-601
- e2e/ (new, own package.json with `@playwright/test`; added to `_config.yml` `exclude`): e2e/tests/keyboard-smoke.spec.ts, e2e/third-party-hosts.json
- workers/api/test/fixtures/signals/generate.mjs (new) and workers/api/test/fixtures/signals/MANIFEST.json (new): seeded generator and manifest
- scripts/check_fixtures.mjs (new): fixture guard
- workers/api/migrations/CHECKSUMS (new) and scripts/check_migrations.mjs (new): sha256 of 0001-0021; fails if any changes or if a new migration lacks its down file
- workers/api/test/config.wrangler.test.mjs (from REL-002) runs under `npm test`

**API contract**

- No endpoint is added or changed. CI exercises the existing surface through workers/api/scripts/smoke_api.mjs against a local `wrangler dev` with the five existing mock flags; no provider, payment or supplier network call is made.

**Data contract**

- No table, KV or R2 change.
- Generated fixtures, all produced by `generate.mjs` from a fixed seed and shaped for `parseSignal` in workers/api/src/signals/shapes.ts: `hr_overnight.timeseries.json` (8 hours at 5-second spacing), `sleep_stages.intervals.json`, `workout_hr.timeseries.json` (45 minutes at 1-second spacing), `quoted.csv` (quoted commas), `route.gpx` and `route.tcx` (synthetic track around 0,0), `nested.json`. Timestamps start at a fixed date in 2031 so no file can be mistaken for a recording. A 60 MB CSV for REL-208 is generated at test time and never committed.
- MANIFEST.json rows: `file`, `generator`, `seed`, `sha256`, `synthetic: true`.
- CI variables for the staging job: `STAGING_API_BASE`, `STAGING_SITE_BASE`. Pull-request jobs need no Cloudflare credential (the existing dry-run build needs none).

**Migration** None. The gate added here enforces the plan rule for later issues: 0001-0021 unchanged, and every new migration ships a down file that CI applies.

**Rollback** Revert the workflow and script files. A flaky gate is first made non-required in branch protection, with the reason recorded, rather than deleted.

**Acceptance tests**

- A pull request that changes only `make/index.html` starts the site workflow (Jekyll build, link crawl, Playwright). Fails today: the only workflow filters on `workers/api/**`.
- A pull request that introduces a type error in `workers/api/client/make.ts` fails CI on `typecheck:client`. Fails today: that script is not run.
- A pull request that adds a link to `/no-such-page/` fails the link crawl; main passes with the allow-list, and every allow-list entry cites REL-601.
- On main the API job applies both migration directories to a local D1, boots `wrangler dev` with the generated `.dev.vars` and `npm run smoke` exits 0. Fails today: CI never boots the Worker.
- Fixture guard (node test with temporary files): a file placed under any `fixtures/` directory that is not in a manifest fails; a manifest file whose regenerated sha256 differs fails; a file named `export.xml` or with extension `.fit` fails; regenerating all fixtures from their seeds reproduces every sha256.
- Playwright keyboard smoke, Chromium at 1440x900 and 390x844 with touch enabled, against the built site and the local API: Tab reaches the primary navigation and the first control of `/make/`; Enter or Space activates it; no uncaught page error; the set of third-party hosts requested equals e2e/third-party-hosts.json. Assertions that current pages cannot meet (focus placement, live regions, visible skip link) are present as `test.fixme` citing REL-602.
- `scripts/check_migrations.mjs` fails a pull request that edits any of 0001-0021 or adds `migrations-consumer/0002_x.sql` without `down/0002_x.down.sql` (node test with temporary files).
- `npm run build:all` in CI leaves `assets/js/` identical to the committed bundles; a source change without a rebuilt bundle fails.

**External decisions and dependencies**

- A repository admin marks the new checks as required in branch protection.
- CI needs network access to install Playwright browsers and Ruby gems; no secret is needed for pull-request jobs.

**Design** none. Viewports follow the sheets in the design brief: 1440 (Boards A) and 390 (Boards B); the 320 run is added by REL-608a.

**Evidence** Codebase audit infra sections 1 and 6, backend section 9 and journey section 5, read from source; .github/workflows/worker-api.yml, workers/api/package.json and workers/api/scripts/smoke_api.mjs read for this spec. The memory note records that Cloudflare builds use Ruby 3.4 and need `csv` and `base64`, which is why CI builds through scripts/cf-build.sh. No vendor claim is relied on.

**Notes** The ordering critic proposed dropping the dependency on REL-002 because only the staging job needs it; the plan keeps it, so it is kept here. In practice the pull-request jobs can be written before staging exists. Back-to-back smoke runs trip the sign-in rate limiter (noted in PR #8); CI starts from empty local state each job, and the staging job runs once per trigger. The third-party host list starts with what pages load today (Google Fonts hosts from _layouts/ga.html:19-21 and the jsDelivr host used by studio/preview) and is shortened by REL-202 and REL-607a. REL-510a adds leak sentinels to the fixtures; REL-608a adds the 320 px and WebKit runs.

### REL-004a · Technical re-verification with doc hosts allowed: supplier, payment and provider claims re-graded

**Priority** P0 · **Owners** API · **Depends on** nothing

The research session could not open most vendor documentation, so the supplier choice (D7), parts of the payment contract (D8) and the provider gates rest on search excerpts (grade B) or recall (grade C). The supplier review found that no single Prodigi API version was shown to have sandbox, quote, idempotency and callbacks together, and the payments research could not say whether the hosted pay page may be automated in a sandbox. Done means every B or C claim that an issue relies on is listed in a register and either re-graded to A from a first-party page or a sandbox transcript, or left open with a named fallback and the issue it blocks; the supplier API version is chosen under the D7 rule; and release gate G3a states whether the pay step is automated or a recorded manual run.

**Files and components**

- docs/release/claims-register.json (new) with schema docs/release/schemas/claims-register.schema.json: one row per claim with `id`, `statement`, `used_by` (issue ids), `prior_grade`, `new_grade`, `source_url`, `quote_or_field`, `read_on`, `reader`, `fallback`, `blocks`
- docs/release/verification-log.md (new): dated notes, the chosen supplier API version, the D7 rule result, the G3a wording
- scripts/check_claims.mjs (new, run by the REL-003 site job): every claim id cited in an issue spec exists; every row still at B or C has `fallback` and `blocks`
- workers/api/scripts/probe_supplier_sandbox.mjs and workers/api/scripts/probe_payment_sandbox.mjs (new): sandbox-only probes that write redacted transcripts to docs/release/transcripts/; each refuses to run unless the host or key is recognisably a sandbox one
- workers/api/test/probe_redaction.test.mjs (new)

**API contract**

- No endpoint is added to the Worker.
- Supplier sandbox probe (external, sandbox key): request a quote for the D6 variant to a fictitious recipient; create one order twice with the same idempotency key or reference; look the order up by reference; read its status over time; cancel it. Endpoint paths are taken from the first-party reference when read; the paths in the research (`POST /v4.0/quotes`, an `Idempotency-Key` header in v5) are grade B.
- Payment sandbox probe (external, sandbox key): create a Checkout Session in `hosted_page` mode with one allowed country, one shipping option, `adaptive_pricing.enabled = false`, tax-inclusive `price_data` and `client_reference_id`; retrieve it; expire it; read it back.

**Data contract**

- No D1, KV or R2 change.
- Sandbox keys are held only in a local `.dev.vars` or CI secrets for the probe scripts (proposed names `SUPPLIER_API_KEY`, `STRIPE_SECRET_KEY`; final names are set by REL-502a and REL-403). They are never committed and never printed.
- Probe payloads use a generated gradient image at the print size, the email `buyer@example.com` and a clearly fictitious recipient. No real person, address or health-derived image is used.
- Claims to settle. Supplier: SUP-1 one API version with sandbox, quote, callbacks or polling, and either working idempotency or lookup by reference; SUP-2 the idempotency mechanism in that version and what a repeat create returns; SUP-3 whether callbacks are signed, carry an event id, and can repeat; SUP-4 exact SKU for unframed giclee 30x40 cm and its 12x16 in form for US and AU; SUP-5 file rules: formats, automatic bleed on this product, sizing modes, colour profile guidance, size limit, artwork pulled by URL and when it is re-downloaded; SUP-6 whether the sandbox advances orders and fires shipment callbacks; SUP-7 quote fields, tax, validity and which shipping methods are tracked; SUP-8 cancel behaviour once in production, reprint window (14 or 30 days) and the data terms (artwork deleted 45 days after dispatch); SUP-9 rate limits; SUP-10 the same points for Gelato as runner-up. Payment: PAY-1 webhook retry windows in live and sandbox; PAY-2 idempotency key retention; PAY-3 that a hosted session locked to one country with one shipping option cannot be changed by the customer; PAY-4 the `{CHECKOUT_SESSION_ID}` placeholder in `success_url`; PAY-5 Adaptive Pricing off per session; PAY-6 Stripe Tax with tax-inclusive prices and behaviour outside registrations; PAY-7 how to restrict to cards and wallets now that `payment_method_types` is gone from the SDK types; PAY-8 whether the hosted page may be automated in a sandbox; PAY-9 one sandbox per environment; PAY-10 refund-failed and dispute semantics and the evidence fields. Provider: PRV-1 which Google Health scopes are Restricted; PRV-2 the test-user cap and whether a removed user frees a slot; PRV-3 the security assessment tiers, fee and lead time and whether it applies when raw data does not reach our server; PRV-4 the revoke endpoint; PRV-5 rate limits; PRV-6 PKCE support; PRV-7 the legacy Fitbit shutdown date; PRV-8 Apple's own description of the Health export. Platform: CF-1 Cloudflare email sending status, quota and the DMARC record it adds; CF-2 Browser Run limits not in the docs (left to the REL-005 spike); CF-3 Workers Logs pricing after 2026-12-01; CF-4 wrangler version needed for Workflows, Browser Run and jurisdiction settings.

**Migration** None.

**Rollback** Documents only. Sandbox orders are cancelled by the probe or left in the sandbox. The probe scripts refuse non-sandbox credentials, so no live charge or order can result.

**Acceptance tests**

- Schema test (CI): claims-register.json validates and contains every claim id listed in this spec. Fails today: the file does not exist.
- Register check: SUP-1, SUP-2 and SUP-3 are grade A with a quoted first-party passage or a sandbox transcript; verification-log.md names one supplier API version and states the D7 result in one sentence (the chosen version satisfies the rule, or the runner-up is chosen).
- Supplier sandbox transcript (probe script, sandbox key, synthetic image): two creates with the same key or reference, then a lookup by reference, show exactly one order. If the supplier offers neither mechanism the transcript shows that and D7 moves to the runner-up.
- Payment sandbox transcript (probe script): a session created for one country with one shipping option, Adaptive Pricing off and tax-inclusive price has `amount_total` equal to the amount the script computed; expiring it and reading it back shows it is no longer open.
- verification-log.md answers PAY-8 with its source, and the G3a wording is set to one of: automated in the sandbox, or recorded manual run per release with automation up to the redirect and from the webhook onward.
- Redaction unit test (no network): given a transcript containing a fake key, a fake bearer header and a fake email, the writer outputs none of them; the sandbox guard rejects a key or host that is not recognisably sandbox.
- `scripts/check_claims.mjs` passes: no issue spec cites an unregistered claim, and every claim still at B or C names its fallback and the issue it blocks.
- SUP-4 and SUP-5 record the confirmed SKU strings, the pixel size and the bleed rule for the D6 variant, or mark REL-307 and REL-401 as blocked on them.

**External decisions and dependencies**

- The owner must approve adding the documentation hosts to the environment's network allow-list (plan step 5): docs.stripe.com, the supplier documentation and sandbox hosts, developers.google.com, support.google.com, developers.cloudflare.com, support.apple.com.
- The sandbox probes need the sandbox accounts opened in REL-004b. The plan lists no dependency; the documentation reading can finish first and the probe rows stay open until keys exist.
- If neither the chosen supplier version nor the runner-up offers working idempotency or lookup by reference, the owner decides between another supplier and a manual release step (critic commerce finding on REL-502).

**Design** none. Results can change copy and states on B4 (`details`, `quote`, `handoff`, `returned`) and the B5 `order` timeline (delivered shown as carrier status or labelled estimate).

**Evidence** Starting grades. Supplier: all grade B (search excerpts of supplier pages); the reviewer's corrections about a v4 `idempotencyKey` field and callback details are grade C (recall). Payment: grade A for what was read in the payment SDK source and OpenAPI spec (`ui_mode` values, `expires_at` range and 24-hour default, at most 5 shipping options, `tax_code` under `product_data`, removal of `payment_method_types` from the SDK types, default of 2 network retries, pinned API version); grade B for webhook retries, idempotency retention, tax, Adaptive Pricing and disputes; hosted-page automation and the `success_url` placeholder are unverified. Provider: grade A for the Google Health API discovery document and a CORS preflight; grade B for verification, the user cap and the assessment. Platform: Cloudflare docs grade A, email sending grade B. None of the B or C items is treated as settled by this spec.

**Notes** Legal and platform-terms claims (grade C) are re-graded by counsel in REL-004c and by the direct terms read in REL-212, not here; this issue only makes sure they are in the register. Do not hard-code the report-type suffixes or SDK defaults found in research: set `apiVersion`, `maxNetworkRetries` and `timeout` explicitly in REL-403.

### REL-004b · Owner decisions D1–D16 signed or changed; payment and supplier sandbox accounts opened

**Priority** P0 · **Owners** OWNER · **Depends on** nothing

The plan and the six design boards assume the recommended defaults for D1 to D16, and a further list has no engineering default at all (legal entity and payment-account country, tax registrations and shippable countries, refund and damage policy, the regulatory stance, the 18+ wording, the sending domain and support mailbox, and the budget and timing for provider verification). No payment or supplier sandbox account exists, so REL-004a, REL-502a and REL-403 have nothing to call. Done means a dated, append-only decision record in the repository that each issue can check, and sandbox credentials placed in staging and CI secrets by name.

**Files and components**

- docs/release/decisions.md (new): the human-readable record
- docs/release/decisions.json (new) with schema docs/release/schemas/decisions.schema.json: rows with `id`, `default`, `value`, `status` (`signed`, `changed`, `deferred`), `signed_by`, `signed_on`, `affects` (issue ids), `evidence_grade`, `supersedes`
- scripts/check_decisions.mjs (new, run by the REL-003 site job): fails when a P0 issue lists a decision that is not `signed` or `changed`, and when a `changed` row has an empty `affects`

**API contract**

- No endpoint. The only calls are account sign-ups in the payment provider and supplier dashboards, done by the owner.

**Data contract**

- No D1, KV or R2 change.
- Decision rows D1 to D16 exactly as numbered in the plan, with these values made single and concrete: D6 the one variant; D8 the charge currency (ISO 4217), the shippable countries (ISO 3166-1 alpha-2) and tax-inclusive pricing; D12 the reprint window in days and each retention period; D16 the hold before production in minutes; D10 marked pending until REL-005 reports.
- Rows for the items with no engineering default: legal entity and payment-account country; tax registrations; refund and damage policy; regulatory stance (default: assume covered); 18+ attestation wording (final text approved in REL-004c); sending domain and support mailbox; budget and timing for provider verification and the security assessment.
- Further rows raised by the critic findings, each with a recommended default to accept or change: statement descriptor; who holds the operations and support roles (REL-509); whether a beta mail provider is acceptable (REL-110); whether the customer email and phone go to the supplier; Apple Watch owners import-only at release; the release choice between import plus invite-only connect and waiting for verification; consent to one live staff run (REL-608b); staging hostnames (REL-002).
- Sandbox accounts: one payment sandbox per environment (CI and staging) and one supplier sandbox. Credentials go only into `wrangler secret put ... --env staging` and CI secrets; proposed names `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPPLIER_API_KEY` (final names set by REL-403 and REL-502a). No key appears in the repository, a document or a chat.

**Migration** None.

**Rollback** The record is append-only: a decision is changed by adding a dated row that supersedes the earlier one, so history is kept and a change can be reversed the same way. Sandbox keys can be rotated or the accounts closed at any time; no live account is opened by this issue.

**Acceptance tests**

- Schema test (CI): decisions.json validates and has exactly one current row for each of D1 to D16 with `status` `signed` or `changed`, `signed_by` and `signed_on` (D10 may be `deferred` to REL-005 only). Fails today: the file does not exist.
- Schema test: D8 holds a currency code and a non-empty country list; D12 holds a number of days for the reprint window and for each retention class; D16 holds one number of minutes between 30 and 60 unless changed with a reason.
- Schema test: each no-default item has a value or `deferred` with the release gate that needs it; legal entity and payment-account country, currency and country list cannot be deferred because the sandbox account and REL-401 need them.
- `scripts/check_decisions.mjs` (node test with fixture files): a P0 issue that names an unsigned decision fails; a changed decision with no affected issues fails; the real files pass.
- Ops check, names only: the staging Worker's secret list shows the payment and supplier secret names; the REL-004a probes authenticate against both sandboxes with a harmless read.
- Secret scan in CI over the repository, including docs/release/, finds no credential.

**External decisions and dependencies**

- This issue is the decision gate itself (release gate G1). It needs the owner's time and, for legal entity, tax and policy rows, advice the owner chooses to take before signing.
- Opening the payment sandbox may require business details; opening the supplier sandbox requires a supplier account. Neither needs a live payment method to be charged for this phase.

**Design** none. All six boards (B1–B6) are drawn on the defaults; a changed decision creates board amendments listed in the row's `affects` (for example D6 or D8 changes B4 `option`, `details`, `quote`; D13 changes B1 `privacy/liveorder` and B3 `delete/liveorder`; D16 changes B5 `order/hold` and `cancel`).

**Evidence** The defaults rest on mixed grades and the record must carry them: D1 on grade A technical evidence with grade B and C policy gates; D2 on grade A (no web or server API for HealthKit) with the export format unverified; D3 on a grade A CORS preflight but an unconfirmed policy position; D7 grade B; D8 grade A for the session fields and grade B for tax and currency behaviour; D9 and D11 grade A (Cloudflare docs); D10 pending REL-005; D12 and D13 legal claims grade C; D14 and D15 product choices. The critic findings supply the reasons for D12 to D16.

**Notes** The plan gives this issue no dependencies, yet several rows are better signed after REL-201 (matrix), REL-004a (supplier version) and REL-005 (D10) report; the record allows this by signing rows individually. Signing D1 does not clear the provider gate: that is REL-212. Counsel review of the signed stance is REL-004c and gates release, not start.

### REL-004c · Counsel review of data stance, consent text, policies and sale terms (gates release, not start)

**Priority** P1 · **Owners** COUNSEL · **Depends on** REL-004b

Every legal and platform-terms statement in the research is grade C: it comes from model recall and no statute, regulator page or agreement was read. The product will process heart-rate and sleep data, take card payments and ship goods, so the data stance (D3, D4, D11 to D14), the consent wording, the policies and the sale terms need a qualified review before public release. Done means a sign-off record that names each reviewed document by version and content hash, a disposition for each legal claim in the register, and the named outputs below; engineering work does not wait for it, release gate G2 does.

**Routes**

- No route is built here. Texts reviewed are the ones served at `/privacy/`, the consumer health data policy page (REL-202), `/account/privacy/` (REL-109), the consent and receipt screens in `/make/` (REL-302) and the sale terms, returns, shipping and duties pages (REL-408).

**Files and components**

- docs/release/legal/counsel-signoff.json (new) with schema: rows `document`, `path`, `version`, `sha256`, `approved_by`, `approved_on`, `conditions`
- docs/release/legal/review-memo.md (new): classification, consent design, retention, deletion during an order, transfers, age gate, representatives
- docs/release/legal/dpia.md, docs/release/legal/processors.md (hosting, print supplier, mail, payment provider and each one's agreement status), docs/release/legal/breach-runbook.md (new)
- scripts/check_legal_hashes.mjs (new): recomputes the sha256 of each signed document and fails on mismatch; run as part of the G2 gate check

**API contract**

- No endpoint. The review covers the contracts of REL-302 (`purposes` `make_artwork`, `keep_recipe`, `print_and_send_to_printer`; policy version and text hash; 18+ self-declaration; withdrawal) and REL-309 (deletion and retention) as text, not as code.

**Data contract**

- No D1, KV or R2 change.
- The signed `version` and `sha256` values are the ones REL-302 stores with each consent event as policy version and text hash, so an approved text and a recorded consent can be matched.
- Questions counsel answers, each recorded with a disposition: classification of the signals as health data and the need for explicit consent; whether a separate consumer health data policy is required and where it is linked; breach-notification duties and time limits; the three unbundled purposes and what withdrawal does; the 18+ self-declaration wording; the consent receipt contents (controller, purposes, data categories, recipients by role, storage place, retention, how to withdraw) with no measured value; the D12 retention schedule including backups and logs; the D13 rule for deletion or withdrawal during an order; keeping consent events under a random id after account deletion; processor agreements and transfers; representatives; sale terms for made-to-order goods, returns, damage, shipping and duties; how provider and device names may be written (for example the import path worded as an export from the Health app); the supplier's data terms; the Limited Use statement and in-app disclosure prepared with REL-212.

**Migration** None.

**Rollback** A sign-off is withdrawn by adding a dated row with `approved_by` empty and the reason; G2 then fails until a new approval exists. Any edit to a signed text changes its hash and invalidates the approval automatically.

**Acceptance tests**

- Schema test: counsel-signoff.json validates and lists, with version and sha256, the privacy policy, the consumer health data policy, each consent text and the 18+ wording, the consent receipt template, the sale terms, the returns and damage policy, and the shipping and duties page. Fails today: the file does not exist.
- `scripts/check_legal_hashes.mjs` (node test with fixture files): an unchanged document passes; a one-character edit fails; the real files pass at gate time.
- Register check: every claim in docs/release/claims-register.json whose category is legal or platform terms has a counsel disposition of confirmed, corrected or not applicable; none remains at grade C without one.
- Template lint with synthetic sentinels: the approved receipt template and mail texts contain no placeholder for a measured value, a window time or a device name.
- Document check: dpia.md, processors.md and breach-runbook.md exist, each names an owner, and processors.md gives an agreement status for every recipient named on the receipt.
- Gate check (manual checklist with a scripted part): every change counsel requires is filed as an amendment against REL-202, REL-302, REL-309, REL-408 or REL-207 by id; G2 cannot be marked passed while one is open.
- Copy check: the approved D13 wording equals the strings used on B1 `privacy` variant `liveorder` and B3 `delete` variant `liveorder` (string comparison against the copy source file once REL-109 and REL-306 exist).

**External decisions and dependencies**

- The owner engages counsel and sets the jurisdictions to cover (at least the legal entity's home jurisdiction and each shippable country group from D8).
- Counsel's conclusions can change D3, D4 and D11 to D14; any change goes back through REL-004b as a superseding row.

**Design** none built here. Copy reviewed on B1 `keep`, `privacy`; B2 `consent`, `leaving`, `receipt`, `connections`; B3 `delete`; B4 `details`, `quote`, `receipt`; B5 `cancel`, `problem`.

**Evidence** All legal and platform-terms claims in the privacy research are grade C (model recall; the cited statute and regulator URLs were not fetched) and are not presented as settled; the research itself states it is not legal advice. Only the Cloudflare facts used in the stance are grade A: Time Travel keeps restorable history for 30 days on the paid plan, Workers Logs are kept at most 7 days, and D1 and R2 jurisdictions are fixed at creation. The supplier data terms (artwork deleted 45 days after dispatch) are grade B. The required outputs come from the coverage and privacy critic findings on REL-004 and REL-302.

**Notes** This spec lists what must be reviewed and how approval is recorded; it does not state what the law requires. The plan places this issue in Wave 0 at P1: it starts as soon as REL-004b has signed the data stance and runs alongside Waves 1 to 5. The text files it hashes are produced by REL-202, REL-302 and REL-408, so the first acceptance test can only pass after those exist.

### REL-201 · Provider capability matrix published and kept current

**Priority** P0 · **Owners** API, OWNER · **Depends on** nothing

The provider research exists only as session output: nine researched provider groups, each with a reviewer's verdict, and it is not a deliverable that anyone keeps current. The first-provider decision (D1), the Apple path (D2) and any later provider (REL-211) depend on it, and several cells are search excerpts or recall. Done means one source file and one rendered table in the repository with, per provider, access model, approvals, signals, scopes, limits, history, native versus web, raw-data path, export fallback and an evidence grade on every cell, plus a rule that fails a check when the row behind a signed decision goes stale.

**Files and components**

- docs/release/provider-matrix.json (new) with schema docs/release/schemas/provider-matrix.schema.json: per provider the ten fields named in the plan, each as `{text, grade, sources[]}`, plus `last_verified`, `verified_by`, `reviewed_by_owner`, `feasibility`, `open_questions[]`, `change_log[]`
- docs/release/provider-matrix.md (generated): the table, with the grade printed in every cell
- scripts/render_provider_matrix.mjs (new) and scripts/check_provider_matrix.mjs (new, run by the REL-003 site job)

**API contract**

- No endpoint. The matrix records provider API facts for REL-203, REL-204 and REL-211 to build against.

**Data contract**

- No D1, KV or R2 change.
- Rows: Apple Health (HealthKit, Apple Watch); Google Health API (Fitbit, Pixel Watch); Android on-device platforms (Health Connect, Samsung Health Data SDK, Google Fit REST); Oura; WHOOP; Garmin; Strava; Polar; Withings; Suunto; COROS; aggregators (Junction, Terra, others).
- Starting content and grades, from the research and its review. Apple: no web, OAuth or server API, native framework only (A); the user-made export file is the only web path and its file layout and size are not confirmed against any Apple page (B and C). Google Health API: REST API at `health.googleapis.com/v4` behind Google OAuth with a web client, scope names `googlehealth.health_metrics_and_measurements.readonly`, `googlehealth.sleep.readonly`, `googlehealth.activity_and_fitness.readonly`, `googlehealth.location.readonly`, heart-rate roll-up windows down to 1 second with up to 10,000 windows per page inside a 14-day range, list results newest first, sleep stages that can be only ASLEEP and RESTLESS, respiration available only as daily and per-sleep summaries, and a CORS preflight accepted from another origin (A); Restricted scopes, the 100-user cap in Testing, 7-day refresh-token expiry in Testing, the security assessment fee and lead time, and the terms on derived works (B, some C). Android: Health Connect is on-device only and Google Fit REST has taken no new developers since 2024-05-01 and ends by the end of 2026 (A); Samsung details (B). Oura (B, reviewer confidence low): a 10-user cap until approval and an agreement that may bar charging users without consent. WHOOP, Garmin, Strava, Polar, Withings, Suunto, COROS (C): recall only. Aggregators: Junction and Terra technical path read in their docs repositories (A); pricing and terms unread.
- The Google row states the D1 choice: three read-only scopes requested, `location.readonly` not requested (D14), no offline access (D3).

**Migration** None.

**Rollback** Revert the commit. The matrix is a document; nothing depends on it at runtime.

**Acceptance tests**

- Schema test (CI): provider-matrix.json validates; every listed provider is present; every one of the ten fields has a `grade` of A, B or C and at least one source, or `sources: []` with grade C. Fails today: the file does not exist.
- Generation test: running `scripts/render_provider_matrix.mjs` reproduces docs/release/provider-matrix.md byte for byte; a hand edit of the table fails CI.
- Wording test: in the rendered table every cell graded B or C begins with `Unconfirmed:` and shows its grade; no B or C cell is rendered without the marker.
- Content test: the Google row lists exactly the three D1 scopes as requested, marks the location scope as not requested with a reference to D14, and marks respiration as summary only with grade A.
- Staleness test (node test with a fixed clock): the check fails when `last_verified` on the row for the provider named in D1 of docs/release/decisions.json is more than 60 days before the check date, and passes otherwise.
- Review test: the version of the Google and Apple rows used to sign D1 and D2 carries `reviewed_by_owner` with a date, and `change_log` has an entry for each later edit.

**External decisions and dependencies**

- None to start. REL-004a re-grades cells once documentation hosts are reachable, and REL-212 replaces the Google policy cells after the direct terms read.
- The owner confirms the matrix version used for D1 and D2 (REL-004b).

**Design** none. B2 `leaving` and `consent` name the provider and the three read permissions from the Google row.

**Evidence** The matrix carries the research grades unchanged: A for Apple developer documentation, Android Health Connect documentation, the Google Health API discovery document (revision 20261207) and a live CORS preflight, and the Junction and Terra docs repositories; B for Google verification, the test-user cap, token expiry in Testing, the security assessment, Fitbit legacy shutdown and Oura; C for WHOOP, Garmin, Strava, Polar, Withings, Suunto and COROS and for all terms on selling or showing derived artwork. Reviewer confidence was medium for Google, medium for Apple (low for the export file), high for Health Connect and Fit REST, and low for the rest.

**Notes** Published means in the repository under docs/release/ and linked from the issue document; `docs` is excluded from the Jekyll build so it is not on the public site. The 60-day staleness limit is a proposal for the owner to adjust. REL-204 and REL-211 depend on this file; REL-212 depends on it for the questions to put to the provider.

### REL-005 · Render spike: 20 full-size renders in Browser Run; R2 upload path; cross-browser comparison; decides D10 and the reproducibility contract

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-002

Today the artwork is drawn by `workers/api/client/art/bioart.ts` at the canvas's CSS size times the device pixel ratio, with stroke widths and particle counts in pixels, so output depends on the device and is screen resolution, not print resolution. A print master for the D6 variant is 3600x4800 pixels (about 69 MB as RGBA), too close to the 128 MB Worker limit to rasterise in a Worker, and whether Browser Run can render it reliably is not documented. Done means measured results from 20 consecutive full-size renders of one synthetic recipe on staging, a proven path from the page to the EU R2 bucket, a comparison of the same recipe across Chromium, Firefox, WebKit and the renderer, and a written decision for D10 and for the contract REL-304, REL-306 and REL-307 build on.

**Routes**

- No production route. A staging-only render page is served by the spike Worker at `/spike/render-page/`.

**Files and components**

- workers/render-spike/ (new, separate Worker with its own package.json and wrangler config, staging environment only): the Browser Run launcher, the upload route and the report route. Keeping it separate leaves the main Worker's wrangler version (`^3.78.6`) untouched
- workers/render-spike/page/render.ts (new): `renderFixed({recipe, style, engineVersion, captureT, width, height})`, a prototype built on `BioArt.offscreen` and `BioArt.series` from workers/api/client/art/bioart.ts that fixes the device pixel ratio at 1, draws in one logical coordinate space scaled to the output size, and advances a fixed number of steps at a fixed timestep
- workers/render-spike/fixtures/recipe.synthetic-01.json and recipe.synthetic-02.json (new): 600 unitless points each from a seeded generator, same shape as `normalise()` output in workers/api/client/make.ts:82-91, labelled synthetic
- e2e/tests/render-compare.spec.ts (new): runs the page in Chromium, Firefox and WebKit and compares images
- workers/render-spike/tools/png_chunks.mjs (new): lists PNG chunks of an output file
- docs/release/spikes/REL-005-render.md (new): results, decision and inputs for later issues; the D10 row in docs/release/decisions.json is updated

**API contract**

- POST /spike/render (spike Worker, staging only) — header `X-Spike-Key` — `{recipe_id:'synthetic-01'|'synthetic-02', style:'flow'|'diffuse'|'pigment'|'light'|'geo'|'type', width, height, steps, upload:'presigned'|'worker'}` — 200 `{key, sha256_file, sha256_pixels, bytes, ms, browser_version}` — 401 `bad_key`; 422 `bad_params`; 502 `browser_closed` with the close reason; 504 `render_timeout`
- PUT /spike/upload/:run/:n (spike Worker, staging only) — one-time token minted by the render call — raw image body — 201 `{key, bytes, sha256}` — 401 `bad_token`; 409 `already_uploaded`; 413 `too_large`
- GET /spike/report/:run (spike Worker, staging only) — header `X-Spike-Key` — none — 200 JSON with one row per render — 404 `no_such_run`
- The spike Worker has no production environment, so none of these routes exists in production.

**Data contract**

- No D1 table.
- R2, staging consumer bucket (EU): `spike/rel-005/{run_id}/{n}.png` and `spike/rel-005/{run_id}/report.json`. All content is synthetic and is deleted when the decision is recorded.
- Secrets on the spike Worker (staging): `SPIKE_KEY`; for the presigned path, R2 S3 credentials `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and the account id.
- Bindings on the spike Worker: Browser Run, the staging consumer bucket, and a Workflow used for one run to confirm that step results hold only a key and a hash.
- Measurements recorded per render: wall time, browser session seconds, close reason if any, output bytes, sha256 of the file, sha256 of the decoded pixels, browser version string.

**Migration** None.

**Rollback** Delete the spike Worker and the `spike/` prefix. Nothing in the main Worker, the site or any database is touched. The prototype `renderFixed` is reference material for REL-304 and is not shipped.

**Acceptance tests**

- Scripted run against staging: 20 consecutive `POST /spike/render` calls for `synthetic-01`, style `flow`, 3600x4800, each return 200; the report has 20 rows with time, bytes, both hashes and the browser version; no row has a close reason. Cannot pass today: no renderer exists.
- Upload check for both paths: for every render a Worker reads the stored object back and its sha256 equals the hash computed in the page before upload; the bucket is the EU staging bucket; the decision document names the chosen path and why (presigned PUT from the page, or PUT through the Worker).
- Determinism record: the document states how many distinct pixel hashes the 20 renders produced and, if more than one, the largest per-channel difference. It then states the contract in one sentence: either identical output is guaranteed, or the stored master is canonical and is never re-rendered for an order.
- Playwright comparison (Chromium, Firefox, WebKit, local): the same recipe and style rendered at 900x1200 in each browser is compared with the master downscaled to 900x1200; the metrics table (largest difference, mean difference, share of pixels above a fixed per-channel difference) is committed; a threshold is proposed under which all three pass and the pair `synthetic-01` versus `synthetic-02` fails clearly.
- Device independence (Playwright): `renderFixed` at device pixel ratio 1 and 2, and at CSS widths 390 and 1440, downscaled to a common size, differ by less than the proposed threshold. The current engine fails this (bioart.ts sizes strokes and particle counts from the canvas client size and device pixel ratio).
- File inspection: `png_chunks.mjs` output for the Browser Run file and for one file from each browser is in the document, showing which colour and text chunks are present; the document recommends the master file format and any post-processing step for REL-307 and cross-references supplier claim SUP-5 with its grade.
- Capacity and cost: the document gives median and 95th-percentile render time, session seconds per render, behaviour with 2 and with 4 renders in parallel, and projected browser time for 100 and 1,000 proofs a month against the included allowance; one render run from inside a Workflow step completes and its step result contains only an R2 key and a hash.
- Decision and clean-up: D10 in docs/release/decisions.json is `signed` as Browser Run, or as Containers after the same 20-render test is repeated there; the spike Worker and the `spike/` prefix no longer exist.

**External decisions and dependencies**

- D10 (owner) is decided by this issue's result.
- Browser Run and Workflows need the Workers Paid plan; REL-609 records the plan.
- The exact master size and whether bleed is added by the supplier depend on REL-004a claims SUP-4 and SUP-5 (grade B today). The spike uses 3600x4800, the 12x16 in size at 300 dpi; the 30x40 cm trim is 3543x4724.

**Design** none. The result fixes what B3 `render` (preview number and still variant), B3 `piece` variant `mismatch`, and B4 `proof` variants `queued`, `ready`, `failed` can truthfully show.

**Evidence** Grade A (Cloudflare docs read through the docs search tool): Workers have 128 MB per isolate; Browser Run on the paid plan includes 10 browser-hours a month and 10 concurrent browsers, has a 60-second idle timeout extendable to 20 minutes, and documents browser crashes on memory-heavy pages; messages over the browser control connection are capped at 32 MiB; presigned URLs support PUT up to 5 GiB, last at most 7 days and work only on the S3 endpoint; Workflow step results are capped at 1 MiB; Containers are generally available with up to 12 GiB memory. Not documented and therefore measured here: maximum viewport, screenshot and page memory in Browser Run. Inference from the research, not a documented fact: the platform browser version is not pinned, so byte-identical re-renders are not guaranteed. Grade C (recall): a canvas area limit of about 16.7 million pixels on iOS Safari, which would stop a phone from drawing the master at all. Pixel sizes were recomputed by the supplier reviewer. Code facts are from the journey audit section 2 and from reading bioart.ts and make.ts for this spec.

**Notes** The spike is time-boxed work whose output is a decision; the prototype is not production code. If 20 of 20 is not reached, try banded rendering once, then run the same test in a Container with a pinned browser before deciding. The time limits used to judge success (for example a 95th percentile under two minutes, well inside the default 10-minute Workflow step timeout) are proposals to confirm in the decision document. Only the single D6 size is tested; the second size is P2 (REL-412). Passing a recipe to the page must not go through Workflow state; REL-307 inherits that rule. The pass criteria for cross-browser output are deliberately perceptual, because the ordering critic found that hash equality across browsers and GPUs is not established for canvas rendering.

### REL-209a · Apple export structure check on the owner's own phone; Shortcuts single-window route

**Priority** P0 · **Owners** OWNER, WEB · **Depends on** nothing

Apple Health has no web or server API, so D2 offers a local import of the user's own Health export. The export format is not documented by Apple and the research could not confirm, from any Apple page, the file names, layout, sizes or time format on a current iOS version; the present parser reads only track points and cannot read the export at all. Done means the owner has made an export on their own phone, an offline inspector has produced a structure-only report (entry names, size bands, element and attribute names, unit strings, time format) that contains no value, date or device name, the Shortcuts route that emits a single window has been tried, and a short document states which path REL-209b builds and which size limits the product states.

**Routes**

- No site route. The inspector is a single self-contained file opened locally (`tools/apple-export-inspector/index.html`) or served from the owner's own computer to their phone on the local network.

**Files and components**

- tools/apple-export-inspector/index.html (new, one file, no external resource): reads the zip directory with `Blob.slice`, stream-inflates entries, tokenises XML as a stream, and builds the report. A content security policy in the file forbids all network connections. `tools` is added to `_config.yml` `exclude`
- e2e/tests/apple-inspector.spec.ts (new): privacy, offline and large-file tests using archives generated in the test
- docs/release/spikes/apple-export-structure.json (new) with schema docs/release/schemas/apple-export-structure.schema.json: the structure report, input for the REL-209b fixture generator
- docs/release/spikes/REL-209a-apple-export.md (new): owner run record, Shortcuts findings, decision

**API contract**

- No endpoint. The inspector makes no network request; nothing is uploaded.

**Data contract**

- No D1, KV, R2 or secret.
- Report fields, all structural: archive entries as name patterns with size bands; whether the archive uses zip64 and which compression method; root element and its attribute names; element names with count bands; attribute names per element; for an allow-list of record types only (heart rate, heart rate variability, sleep analysis, respiratory rate, step count, oxygen saturation, workouts) presence and a count band, with all other types reported as one number; unit strings for the allow-listed types; the set of sleep category value strings; time format masks with every digit replaced by 9 (expected by research, unconfirmed: `9999-99-99 99:99:99 +9999`); whether more than one UTC offset occurs; presence of child elements under heart-rate-variability records; whether a workout older than 12 months has a different heart-rate record density band than a recent one; counts and size bands of route and electrocardiogram files; whether the inline DTD is present.
- Never in the report: any sample value, any date or time, any source or device name, any free text from the export. The schema has no free-text field except `notes_by_owner`.
- Owner-entered context: iOS version, how long the export took, archive size band, whether the inspector completed on the phone or stopped and at which stage.
- Shortcuts record: the action name as shown on the device, its filter fields, output format and field names, limits met, how a shortcut is shared, and the permission prompts shown.

**Migration** None.

**Rollback** Delete the tool and the two documents by reverting the commit. The owner's export never leaves their own devices, so there is nothing else to remove.

**Acceptance tests**

- Playwright, synthetic archive built in the test with sentinels (heart-rate value `173.31`, date `2031-02-03`, source name `SENTINEL-WATCH`): the report contains none of the three sentinels, contains the time mask with digits replaced, and reports counts only as bands. Cannot pass today: the tool does not exist.
- Playwright with request interception and then with the browser context offline: processing an archive issues zero network requests and completes offline.
- Playwright, Chromium desktop: a synthetic archive whose main XML entry is 1.5 GB uncompressed, generated at test time and never committed, is processed to completion while the page's JavaScript heap stays under a fixed bound; a cancel control stops processing within one second.
- Schema test: apple-export-structure.json validates; a copy with an added date-like or number-like string in any field other than the masks fails the lint.
- Owner run, manual and recorded in the document: iOS version, export duration, size band, inspector outcome on the phone, and the line `I reviewed the report; it contains no values, dates or device names` with the owner's name and date.
- Shortcuts route, manual and recorded: the table described under data is filled in and ends with a verdict, viable or not viable as a single-window import, with reasons.
- Decision check: the document states which path REL-209b builds (full export, Shortcut file, or both), the size limits to state on a computer and on a phone, the handling of sleep values `asleepUnspecified` and legacy `asleep`, and the wording constraint for naming the feature, flagged for REL-004c.

**External decisions and dependencies**

- The owner chooses to run the check on their own device and data; only the structure report is shared, and the owner reads it before sharing.
- After the result: Apple Watch owners are import-only and P1 at release, or REL-209b is promoted (owner, recorded in REL-004b).

**Design** none. The result sets what B2 `import` may claim in variants `default` (accepted types and stated size limit), `toolarge` and `applelarge`.

**Evidence** Grade A (Apple developer documentation read directly): HealthKit is an on-device native framework with no web, OAuth or server access; sleep analysis has seven category values including `asleepUnspecified` and deprecated `asleep`; heart-rate samples of older first-party workouts may be condensed. Grade B or C (search excerpts and third-party parser notes; Apple's support pages were unreachable): that the export is a zip with `export.xml`, `export_cda.xml`, route and electrocardiogram folders; the timestamp format; sizes from hundreds of MB to several GB; that the export is all-or-nothing; the existence and behaviour of a Shortcuts action that returns health samples. The reviewer rated confidence in everything about the export file as low and asked for this empirical check before any build decision. Parser gaps are from the journey audit section 2 (workers/api/client/make.ts:141).

**Notes** The plan says nothing leaves the device. This spec reads that as: the export stays on the owner's own phone or computer and only the structure report is shared. If the owner wants the stricter reading, the inspector is run on the phone only and the report is typed or photographed. Listing every record type present would itself reveal what a person tracks, so the report names only the seven types the product could use. Building a parser, fixtures at realistic size and the iOS memory bound are REL-209b. No real export or extract from one may be committed; the REL-003 fixture guard enforces that.

### REL-212 · Provider onboarding: Google Health API terms read, written position, Testing-status projects, test-user process, verification and security assessment

**Priority** P0 · **Owners** OWNER, COUNSEL, OPS · **Depends on** REL-004b, REL-201

The first-provider choice (D1) rests on technical evidence that was read directly, but its policy gates were not: whether the provider's terms allow a paid print made from a user's own data, sending the rendered image to a print supplier, staff seeing artwork, and keeping pieces after access is revoked, and what verification and the security assessment cost and take. No cloud project, OAuth client or test-user process exists, and in Testing status only listed accounts can authorise. Done means the governing documents have been read and logged, the provider's position on the four questions is requested in writing and recorded, staging and production projects exist in Testing status with exactly the three D1 scopes, a test-user runbook has been exercised, and the verification submission and security assessment are filed and booked or their blocking prerequisite is named.

**Routes**

- No route is built. Redirect URIs registered on the OAuth clients must equal the callback route REL-203 defines (`GET /v1/connect/:provider/callback` on the staging and production API hosts).

**Files and components**

- docs/release/provider-onboarding/google-health.md (new) with a JSON block validated by docs/release/schemas/provider-onboarding.schema.json: terms log, questions and dispositions, project and client inventory (ids and names, no secrets), verification checklist, assessment booking, fallback evaluation
- docs/release/runbooks/google-test-users.md (new): who may add testers, how a visitor asks to join, how the running count is kept, how a tester is removed
- docs/release/provider-matrix.json: Google row updated with re-graded cells (REL-201 file)
- docs/release/decisions.json: D1 row amended if the fallback trigger fires (REL-004b file)
- workers/api/scripts/build_authorize_url.mjs (new): prints the staging authorisation URL for the three scopes with no offline access, for the manual consent-screen check

**API contract**

- No Worker endpoint. This issue fixes the inputs REL-203 and REL-204 use: OAuth client type web application; scopes `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`, `...googlehealth.sleep.readonly`, `...googlehealth.activity_and_fitness.readonly`; the location scope is not requested (D14); no offline access and no refresh token (D3); data host `https://health.googleapis.com/v4`.

**Data contract**

- No D1, KV or R2 change.
- Two cloud projects, one for staging and one for production, each with an OAuth consent screen in Testing status and one web OAuth client.
- Worker secrets per environment, set with `wrangler secret put`: `GOOGLE_HEALTH_CLIENT_ID`, `GOOGLE_HEALTH_CLIENT_SECRET` (names fixed here so REL-203 can declare them in `Env` and return 503 when they are absent). Production values are set only after gate G1.
- Terms log entries: the provider's developer terms for the health API, its developer and user data policy, the general API terms, the user data policy with its limited-use rules, and the OAuth policies; each with URL, effective date, date read, reader and the clauses relied on.
- Questions put in writing, the four the plan names: (i) a paid print for the same user; (ii) sending the rendered image to a print supplier; (iii) staff and supplier quality checks seeing the artwork; (iv) keeping kept pieces after the user revokes access. Two more from the critic findings: (v) confirmation that no gallery or marketing use is made; (vi) whether returning a short-lived access token for these scopes from our server to the user's browser, with nothing stored, is permitted (the D3 pattern).
- Per-provider setting recorded for REL-207: `delete_on_revoke` yes or no, taken from the terms.
- Test-user records: tester addresses live only in the provider console; the repository holds a count, not addresses.

**Migration** None.

**Rollback** Delete the OAuth clients or the projects, rotate the client secret, remove the Worker secrets, and withdraw the verification submission. No user data is involved. If the terms answer is negative, D1 is superseded in the decision record and Slice B leaves the release; nothing built for Slice A depends on this issue.

**Acceptance tests**

- Schema test: the JSON block in google-health.md validates; every governing document has URL, effective date, date read and reader; each of the six questions has a quoted clause or `no clause found`, our reading, and a status of permitted, permitted with condition, refused or unanswered. Fails today: the file does not exist.
- Record check: the written request covering questions (i) to (iv) has a channel, a date and a reference; when a reply exists it is summarised with its date; if (i) or (ii) is refused, D1 has a superseding row and the Slice B issues are marked blocked. A node test with fixture files exercises the refused branch.
- Manual check with a new test account that holds no health data and is on the tester list, staging project: the consent screen reached from `build_authorize_url.mjs` lists exactly three read permissions and no location permission; the token response scope field contains no location scope and no refresh token is returned. Recorded with screenshots that show no personal data.
- Manual check with a second new account that is not on the tester list: the exact behaviour is recorded (where the person is stopped, the message shown, whether the browser returns to the callback). This is the input for the B2 `invite` state in REL-205.
- Ops check, names only: the staging Worker's secret list contains both secret names; a secret scan of the repository finds neither value.
- Runbook dry run: one test account is added and then removed; the running count is updated; whether the freed slot can be reused is recorded.
- Verification record: the checklist links the privacy policy URL, the health data policy URL, the limited-use statement, the in-app disclosure screens and a justification per scope; it shows the submission date and case reference and the security assessment's assessor, quote and booked date, or names the missing prerequisite by issue id with a target date.
- Matrix check: in docs/release/provider-matrix.json the Google cells for approvals, limits and terms are grade A, or carry the text `unanswered by the provider as of <date>`, and `last_verified` is updated.

**External decisions and dependencies**

- The provider's written position on questions (i) to (iv) is the external gate for Slice B and for release gate G9. If (i) or (ii) is refused, the release ships import-only and the next provider is evaluated (plan, evidence section).
- Budget and timing for verification and the security assessment (owner, REL-004b). The reported fee range and lead times are grade B.
- Counsel confirms the reading of the terms and the limited-use statement (with REL-004c).
- The release choice between import plus invite-only connect and waiting for verification is the owner's (G9a and G9b).

**Design** none built here. Results feed B2 `invite` (not on the tester list), `leaving` (the three permissions), `returning` variant `partial`, `consent`, `receipt`, and `connections` variant `disconnect` (keep or delete, overridden where the terms require deletion).

**Evidence** Grade A (read directly): the health API v4 discovery document (revision 20261207) for the data host and scope names, a CORS preflight accepted from another origin, and Android developer documentation describing the API as the web and OAuth path with a web application client. Grade B (search excerpts of the provider's pages, not read in full): all or most scopes are Restricted; an unverified app is limited to 100 manually listed users; refresh tokens expire after 7 days in Testing; the annual security assessment costs 500 to 4,500 USD and takes 2 to 6 weeks and is started on the provider's instruction; the policy covers data derived from raw data; the provider keeps no sandbox or sample data; the redirect URI must match exactly. Grade C (recall or inference): the revoke endpoint URL, any end-to-end verification lead time, and every reading of what the terms allow for a paid print, a print supplier or retained pieces. The reviewer said production feasibility drops to low if the terms restrict commercial derived works. None of the B or C items is treated as settled; settling them is this issue.

**Notes** Ordering concern for the plan owner: the plan places `submit verification and book the security assessment` in this Wave 0 issue, but a submission needs the published policy pages from REL-202 and, most likely, a demonstrable consent flow from REL-203 and REL-205 (the second point is grade C). The terms read, the written request, the projects and the test-user runbook can finish in Wave 0; the submission step will probably stay open until those issues ship, and it overlaps REL-213. The privacy critic also proposed taking the provider name out of the callback path so that access logs do not pair it with an account; the redirect URIs registered here must follow whatever REL-203 decides, so register them last. Because raw readings cannot be written through the API, a test account cannot be filled with synthetic heart-rate data; the first live read is the consenting staff run in REL-608b, outside this phase. The alternative recorded for the owner if the answer is negative: an aggregator whose own application is enabled for this provider (grade A that this is documented), at the cost of a third party holding raw data, which breaks D3.

## Wave 1

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-101 | P0 | Consumer identity: `accounts`, `identities`, `sessions`, cookie `__Host-ga_c`, `requireConsumer`, Origin check on state-changing routes | REL-002 | API | none |
| REL-110 | P0 | Transactional mail adapter: provider and fallback, staged sending subdomain, text and HTML templates, bounce handling, mock transport for CI | REL-002, REL-004b | API, OPS | none |
| REL-301 | P0 | Signal schema v1: seconds epoch, UTC offset and zone, units, gaps, duplicates, coverage and quality, `schema_version`; connect accepts time series and interval series only; fix the categorical window and large-array defects | REL-003 | API | none |
| REL-304 | P0 | Versioned engine: image = f(recipe, style, `engine_version`, capture time), fixed timestep, no device-pixel dependence, the same painters for samples and own data | REL-003, REL-005 | WEB | B3: render (variants default, still) |
| REL-401 | P0 | Server catalogue: `products`, `variants`, per-region supplier SKU and size label, shipping rates, tax code, shippable countries; `GET /v1/catalog`; remove both client price tables; `/objects/*` become labelled previews | REL-002, REL-004b | API, WEB | B4: option (variant unavailable), objects |
| REL-202 | P0 | Copy reconciliation: rewrite every local-only sentence in the audit inventory so it is true for import, connect and keep; consumer health data policy page; self-hosted fonts; `/verify/` says certificates are not issued yet | REL-004b | WEB | B2: consent, leaving, receipt, import, connections (copy on those screens). The `/verify/` state is drawn on B5: certificate (variant notissued); the plan lists B2 only |
| REL-602 | P0 | Accessibility baseline: focus survives re-render and moves to the step heading; live regions; visible skip link; real tab and listbox keyboard patterns; 4.5:1 text; 44 px targets; reduced-motion capture; a text description for every artwork | – | WEB | all boards (B1–B6); Boards C tables 'keyboard order', 'focus return' and 'reduced motion'; the 'Accessibility drawn in' section of the design brief sets the colours, button and focus rules used here |
| REL-607a | P0 | CSP and `Referrer-Policy: no-referrer` on `/make/`, `/account/`, `/pieces/`, `/orders/`, `/checkout/`; wallet bundle not loaded there; error reporter strips query strings | REL-001 | WEB, API | none |
| REL-510a | P0 | Leak-scan harness: sentinel sample values, window time and device label in fixtures; log field allow-list; consumer access lines truncate IP; each later issue adds its outputs to the scan | REL-003 | API | none |
| REL-604a | P0 | Allow-listed analytics emitter (the plan's 14 conversion events) and alert plumbing; fix the uptime probe target | REL-003 | API, OPS | none |

### REL-101 · Consumer identity: `accounts`, `identities`, `sessions`, cookie `__Host-ga_c`, `requireConsumer`, Origin check on state-changing routes

**Priority** P0 · **Owners** API · **Depends on** REL-002

Sign-in today is wallet-only: `users.address` is `NOT NULL UNIQUE` (migration `0001_init.sql:8`), the session is an HS256 JWT whose `sub` is the address (`workers/api/src/auth/jwt.ts`, `src/types.ts` `JwtPayload`), and there is no guest, email or server-side session row (backend audit section 3). This issue adds three consumer tables in the new EU consumer database and an opaque server-side session in a host-only cookie, and leaves the maker `users` table, the `ga_session` cookie and the SIWE flow untouched. Done means: a seeded consumer session can call a consumer route, a consumer session gets 401 on every maker route and a maker session gets 401 on every consumer route, state-changing consumer routes reject a missing or foreign `Origin`, and creating a consumer account never writes a token grant.

**Routes**

- none (no page; `/account/` is REL-109)

**Files and components**

- workers/api/migrations-consumer/0001_identity.sql (new; directory and binding come from REL-002)
- workers/api/migrations-consumer/down/0001_identity.down.sql (new)
- workers/api/src/consumer/session.ts (new): `createSession(env, accountId)`, `rotateSession`, `revokeSession`, `hashSessionToken` (SHA-256 hex of a 32-byte random token), cookie set and clear helpers. Used later by REL-102 and REL-103
- workers/api/src/consumer/middleware.ts (new): `requireConsumer` (reads only `__Host-ga_c`, looks up `sessions` joined to `accounts` in the consumer database, sets `c.set('consumer', {accountId, kind})`), `requireMember` (403 `member_required` for guests), `requireAllowedOrigin` (POST, PATCH, PUT, DELETE must carry an `Origin` listed in `ALLOWED_ORIGINS`, and `Content-Type: application/json` when a body is sent)
- workers/api/src/consumer/handlers.ts (new): `GET /v1/session`, `DELETE /v1/session`
- workers/api/src/db/consumer.ts (new): account, identity and session queries against `env.CONSUMER_DB` only
- workers/api/src/auth/middleware.ts: extend `AuthVariables` with optional `consumer`; `requireAuth` stays unchanged and keeps reading only `ga_session`
- workers/api/src/lib/cookies.ts: add `CONSUMER_COOKIE = '__Host-ga_c'` and a setter with no `Domain` attribute; existing `setSessionCookie` unchanged
- workers/api/src/types.ts: `Env.CONSUMER_DB`, `CONSUMER_SESSION_TTL_GUEST_S`, `CONSUMER_SESSION_TTL_MEMBER_S`
- workers/api/src/index.ts: mount the two routes; no change to the CORS block (it already allows credentials and DELETE)
- workers/api/wrangler.toml: local, staging and production `CONSUMER_DB` binding (declared by REL-002; this issue only reads it)
- workers/api/scripts/smoke_api.mjs: new consumer section (seeded sessions; maker section untouched)
- workers/api/test/consumer.identity.test.mjs (new; same esbuild-bundle pattern as `test/signals.core.test.mjs`)

**API contract**

- GET /v1/session — auth: `requireConsumer` (cookie `__Host-ga_c`) — request: no body — response: 200 `{account:{id, kind:'guest'|'member'}, session:{expires_at}}` with `Cache-Control: no-store` — errors: 401 `unauthenticated` (no cookie), 401 `session_expired` (unknown, expired or revoked; the cookie is cleared), 503 `consumer_unconfigured` (binding missing; fails closed)
- DELETE /v1/session — auth: `requireConsumer` + `requireAllowedOrigin` — request: no body — response: 204, sets `sessions.revoked_at`, clears the cookie — errors: 401 as above, 403 `origin_forbidden` (Origin missing or not in `ALLOWED_ORIGINS`), 415 `unsupported_media_type` if a non-JSON body is sent
- INTERNAL `createSession(env, accountId)` — no HTTP surface in this issue: guest creation is `POST /v1/session/guest` (REL-102) and member upgrade is REL-103; tests seed rows directly

**Data contract**

- Database: the EU-jurisdiction consumer D1 created by REL-002 (D11). Binding name assumed `CONSUMER_DB`, migrations directory assumed `workers/api/migrations-consumer/`; REL-002 fixes both names. No foreign key, join or batch crosses to the maker database `DB`
- `accounts`: `id TEXT PRIMARY KEY` (base64url of 16 random bytes; never derived from an email, wallet or any data), `kind TEXT NOT NULL CHECK (kind IN ('guest','member'))`, `created_at INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`
- `identities`: `id TEXT PRIMARY KEY`, `account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE`, `type TEXT NOT NULL CHECK (type IN ('email','passkey','wallet'))`, `subject TEXT NOT NULL` (email: trimmed lower-case address; passkey: credential id; wallet: lower-case address), `verified_at INTEGER`, `created_at INTEGER NOT NULL`, `UNIQUE (type, subject)`, index on `account_id`. No row of type `passkey` or `wallet` is written before REL-104 and REL-108
- `sessions`: `id_hash TEXT PRIMARY KEY` (hex SHA-256 of the cookie token; the token is never stored), `account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE`, `created_at INTEGER NOT NULL`, `last_seen_at INTEGER NOT NULL`, `expires_at INTEGER NOT NULL`, `revoked_at INTEGER`, indexes on `account_id` and `expires_at`
- Cookie: `__Host-ga_c=<43-char base64url token>; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=<ttl>`, no `Domain`, set by `api.generatedart.com`. It is host-only, so no other `*.generatedart.com` host can read or overwrite it
- Session lifetime vars: `CONSUMER_SESSION_TTL_GUEST_S` and `CONSUMER_SESSION_TTL_MEMBER_S`; proposed default 30 days each, sliding, with `last_seen_at` and `expires_at` written at most once per hour per session
- Sessions live in D1, not KV (KV is eventually consistent; critic privacy finding 7). No new secret
- Never logged or put in an error report: the cookie value, `id_hash`, an email subject. `requireConsumer` does not add the account id to the access line (REL-510a owns the field allow-list)

**Migration** One new file in the consumer migrations directory, expected `0001_identity.sql`: `CREATE TABLE accounts`, `identities`, `sessions` with the constraints and indexes above. Nothing in `workers/api/migrations/0001`–`0021` is edited and `users` is not altered. Apply order: local, staging (`wrangler d1 migrations apply CONSUMER_DB --env staging --remote`), production; REL-002's rule applies (Time Travel bookmark recorded before each remote apply).

**Rollback** Down file `workers/api/migrations-consumer/down/0001_identity.down.sql`: `DROP TABLE sessions; DROP TABLE identities; DROP TABLE accounts;`, run with `wrangler d1 execute CONSUMER_DB --file`, then remove the ledger row from the D1 migrations table (default name `d1_migrations`: grade C, confirm in REL-002). Code rollback is a revert: the two routes disappear and browsers keep a cookie nothing reads. Because no maker table, cookie or route changes, the maker side needs no rollback. Once REL-102 or later tables reference `accounts`, drop them first or restore the bookmark taken before the apply.

**Acceptance tests**

- Migration test (local D1 via wrangler in CI): apply the consumer migrations to an empty database; a second `identities` row with the same `(type, subject)` fails; `kind='admin'` fails the CHECK; deleting an account removes its identities and sessions; the down file leaves no table; `git diff --stat origin/main -- workers/api/migrations` is empty
- Unit (node --test, esbuild bundle): the cookie builder emits `__Host-ga_c=…; Path=/; Secure; HttpOnly; SameSite=Lax` and no `Domain`; `hashSessionToken` is a 64-char hex SHA-256; two created tokens differ
- Smoke (`wrangler dev` with mocks, `scripts/smoke_api.mjs`): with a seeded guest account and session, `GET /v1/session` returns 200 and `kind:'guest'`; with no cookie 401 `unauthenticated`; with a session whose `expires_at` is in the past, or whose `revoked_at` is set, 401 `session_expired` and a cookie-clearing `Set-Cookie`
- Smoke, isolation both ways: the consumer cookie alone gets 401 on `GET /v1/me`, `GET /v1/tokens/account`, `POST /v1/projects` and `GET /v1/internal/stats`; a valid maker `ga_session` JWT alone gets 401 on `GET /v1/session`
- Smoke, Origin check: `DELETE /v1/session` with `Origin: https://evil.example` returns 403 `origin_forbidden` and the row has no `revoked_at`; with no `Origin` header the result is the same; with an allowed Origin it returns 204 and `revoked_at` is set
- Smoke, no token grant: after seeding a guest and a member account and calling the consumer routes, row counts of `token_accounts` and `token_ledger` in the maker database are unchanged (the signup grant at `src/auth/siwe.ts:173-180` is reachable only through SIWE verify)
- Smoke, maker unchanged: the existing maker section of `scripts/smoke_api.mjs` passes with the same number of assertions as on `main`
- Log capture (Worker stdout during the smoke run): no line contains the synthetic cookie token or its `id_hash`

**External decisions and dependencies**

- D5 (identity model) and D11 (EU consumer database) signed in REL-004b; the plan lists only REL-002 as a dependency, so work starts on the recommended defaults
- Session lifetime for guests and members: an owner decision with no default in the plan (identity research lists it as open); 30 days sliding is proposed here
- REL-002 must have created the consumer D1 with `jurisdiction = "eu"` (set at creation, cannot be changed later: grade A, Cloudflare docs)

**Design** none

**Evidence** Backend audit sections 3 and 8 and infra audit section 2 (read from source in this project; first-hand). Critic findings coverage 1, ordering 2 and privacy 7 (new tables instead of altering `users`; sessions in D1). `__Host-` prefix recommendation and guest-upgrade pattern: grade B (search summaries of OWASP, Supabase and Firebase pages). D1 jurisdiction and KV consistency: grade A (Cloudflare docs).

**Notes** 1. `GET /v1/session` and `DELETE /v1/session` are not named in the plan; they are the smallest surface that makes `requireConsumer` and the Origin check testable before REL-102. If the owner prefers, they move to REL-102 and this issue ships middleware and schema only. 2. The plan writes `subject UNIQUE`; this spec uses `UNIQUE (type, subject)`, which gives the same guarantee per identity type. 3. The Origin check is scoped to consumer routes so that 'maker smoke unchanged' holds; maker routes keep SameSite=Lax plus the CORS allow-list (hardening them is REL-606, P2). 4. The acceptance 'maker smoke unchanged' needs the smoke job from REL-003, which is not a listed dependency; until REL-003 lands the smoke run is local. 5. `__Host-` cookies need `Secure`; node-driven smoke tests send the header by hand, and browser testing against `http://localhost:8787` may fail in Safari (grade C).

### REL-110 · Transactional mail adapter: provider and fallback, staged sending subdomain, text and HTML templates, bounce handling, mock transport for CI

**Priority** P0 · **Owners** API, OPS · **Depends on** REL-002, REL-004b

The platform cannot send mail: there is no provider, template or address column, and the only outbound message is the ops Slack webhook (backend audit section 7, infra audit section 3). Sign-in codes (REL-103), consent receipts (REL-302) and order mail (REL-405) all need it. Done means one `sendMail` function with a primary transport, a fallback and a mock; a sending subdomain authenticated without disturbing existing senders on the domain; bounce and complaint events feeding a suppression list; a production deploy that fails when the mock is selected; and a test proving no template can carry artwork inputs.

**Routes**

- none (no page)

**Files and components**

- workers/api/src/mail/index.ts (new): `sendMail(env, {template, to, params, idempotencyKey})`
- workers/api/src/mail/transports/mock.ts, cloudflare.ts, http.ts (new): one interface `send({from, replyTo, to, subject, text, html}) -> {providerMessageId}`; `http.ts` is the fallback provider chosen in REL-004b
- workers/api/src/mail/templates/registry.ts, layout.ts, email_code.ts (new): each template is a pure function from a closed, typed `params` object to `{subject, text, html}`. This issue ships the layout and `email_code`; REL-302, REL-405 and REL-406 each add their own template to the registry
- workers/api/src/mail/events.ts (new): bounce and complaint handling, suppression writes
- workers/api/src/db/mail.ts (new): queries on `env.CONSUMER_DB`
- workers/api/migrations-consumer/0002_mail.sql and down/0002_mail.down.sql (new; next free number)
- workers/api/src/index.ts: mount `POST /v1/webhooks/mail/:transport` and the mock-only read route; add a `queue()` export if the primary provider delivers events through a Queue
- workers/api/src/types.ts and workers/api/wrangler.toml: `EMAIL` send binding, vars and secrets listed under data, per environment
- workers/api/scripts/check_prod_config.mjs (new): reads `workers/api/wrangler.toml` and exits non-zero if `[env.production.vars]` has `MAIL_TRANSPORT` missing or equal to `mock`, or contains any `*_MOCK` var
- workers/api/package.json: `"predeploy:prod": "node scripts/check_prod_config.mjs"` so `npm run deploy:prod` cannot proceed; .github/workflows/worker-api.yml runs the same script
- workers/api/test/mail.adapter.test.mjs, test/mail.templates.test.mjs (new)
- docs/release/mail-dns.md (new, OPS): DNS record inventory before and after, and the staging delivery check

**API contract**

- POST /v1/webhooks/mail/:transport — auth: provider signature over the raw body, verified with `MAIL_WEBHOOK_SECRET` (no cookie; exempt from the Origin check) — request: the provider's event JSON for delivered, bounced, complained — response: 200 `{ok:true}`, also for an event id already in `mail_events` — errors: 401 `bad_signature`, 404 `unknown_transport`, 413 over 64 KB
- GET /v1/internal/mail-mock — auth: none; the route is registered only when `MAIL_TRANSPORT=mock` and `SENTRY_ENVIRONMENT` is not `production` — request: query `idempotency_key` or `template` — response: 200 `{messages:[{id, template, to, subject, text, html, created_at}]}` — errors: 404 `not_found` in every other configuration
- INTERNAL `sendMail(env, {template, to, params, idempotencyKey})` — callers: REL-103, 302, 405, 406 — returns `{status:'sent'|'replayed'|'suppressed'|'failed', messageId}`; a repeated `idempotencyKey` returns `replayed` and sends nothing; a suppressed address returns `suppressed` so callers can keep a uniform response — throws `mail_misconfigured` when the mock is selected in production or no transport is configured
- INTERNAL queue consumer `mail-events` (only if the primary provider publishes delivery events to a Queue; grade B) — same handling and dedupe as the webhook route

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `mail_messages`: `id TEXT PRIMARY KEY`, `idempotency_key TEXT NOT NULL UNIQUE` (caller-scoped, for example `code:{challenge_id}`, `consent:{consent_event_id}`, `receipt:{order_id}`, `shipped:{order_id}:{shipment_id}`), `template TEXT NOT NULL`, `template_version INTEGER NOT NULL`, `to_hmac TEXT NOT NULL`, `transport TEXT`, `provider_message_id TEXT`, `status TEXT NOT NULL CHECK (status IN ('queued','sent','failed','bounced','complained','suppressed'))`, `attempts INTEGER NOT NULL DEFAULT 0`, `last_error_code TEXT`, `created_at INTEGER NOT NULL`, `sent_at INTEGER`; index on `provider_message_id`. No recipient address, subject or body is stored
- `mail_suppressions`: `address_hmac TEXT PRIMARY KEY`, `reason TEXT NOT NULL CHECK (reason IN ('bounce','complaint','manual'))`, `created_at INTEGER NOT NULL`
- `mail_events`: `transport TEXT NOT NULL`, `event_id TEXT NOT NULL`, `kind TEXT NOT NULL`, `received_at INTEGER NOT NULL`, `PRIMARY KEY (transport, event_id)`
- `mail_mock_outbox`: `id TEXT PRIMARY KEY`, `idempotency_key TEXT`, `template TEXT`, `to_address TEXT`, `subject TEXT`, `text TEXT`, `html TEXT`, `created_at INTEGER`. Written only by the mock transport; empty in production
- `to_hmac` and `address_hmac` = HMAC-SHA-256(`MAIL_HMAC_KEY`, lower-cased address). This is pseudonymisation, not anonymisation; it keeps a plain address list out of the database
- Vars: `MAIL_TRANSPORT` (`mock`|`cloudflare`|`http`), `MAIL_FALLBACK_TRANSPORT` (`http`|`none`), `MAIL_FROM`, `MAIL_REPLY_TO`, `MAIL_ALLOWED_RECIPIENT_DOMAINS` (non-production only: any other recipient is refused, so staging cannot mail a real person)
- Secrets: `MAIL_HMAC_KEY`, `MAIL_HTTP_API_KEY`, `MAIL_WEBHOOK_SECRET`. Binding: `EMAIL` (send binding) for the Cloudflare transport
- Template rules: text and HTML parts for every template; no image, no tracking pixel, provider click and open tracking switched off (links carry status tokens later); no artwork image, recipe, kept number, preview number, style name, window time, device or provider name, or signal kind in any template; the sign-in code appears in the body, never in the subject
- Never logged: recipient address, subject, body, the code. Log lines carry `template`, `mail_messages.id`, `transport`, `status`, `last_error_code` only
- Fallback rule: a transient failure of the primary (timeout, 5xx, quota) is retried once and then sent through the fallback; a permanent failure (invalid recipient) is not

**Migration** One new consumer migration, expected `0002_mail.sql`: the four tables above. OPS work that is not a migration: create the sending subdomain (name from REL-004b, never the apex), add its SPF, DKIM and DMARC records, and record the domain's existing mail records first in `docs/release/mail-dns.md`. Provider onboarding is reported to add a DMARC `p=reject` record when none exists (grade B), so the inventory of current senders is taken before onboarding and the records are scoped to the subdomain.

**Rollback** Down file `down/0002_mail.down.sql` drops `mail_mock_outbox`, `mail_events`, `mail_suppressions`, `mail_messages`. Switching provider is a var change: set `MAIL_TRANSPORT` to the fallback and redeploy. DNS rollback: remove the subdomain's records listed in `docs/release/mail-dns.md`; the apex records were never changed. Keep an export of `mail_suppressions` before dropping it, because re-mailing a bounced address harms the sending reputation.

**Acceptance tests**

- Unit (node --test): `scripts/check_prod_config.mjs` exits non-zero for a fixture `wrangler.toml` whose production vars have `MAIL_TRANSPORT = "mock"`, and for one where the var is missing; it exits zero for `cloudflare`. CI runs it against the real file
- Unit: with `SENTRY_ENVIRONMENT=production` and `MAIL_TRANSPORT=mock` in a fake env, `sendMail` throws `mail_misconfigured` and the mock outbox stays empty
- Smoke (`wrangler dev`, mock transport): sending `email_code` to `visitor@example.com` makes `GET /v1/internal/mail-mock` return one message with a text part and an HTML part, both containing the code, and a subject without it; with `MAIL_TRANSPORT=http` the same route returns 404
- Smoke: two `sendMail` calls with the same `idempotencyKey` leave one row in `mail_messages` and one outbox message; the second call returns `replayed`
- Unit, template leak test: every template in the registry is rendered with params built from the REL-510a sentinel fixtures; no output contains a sentinel, an `<img`, or a URL with a query string; a template whose `params` type has a key outside the allow-list (`code`, `expires_minutes`, `order_ref`, `status_url`, `items`, `totals`, `masked_destination`, `carrier`, `tracking_url`, `receipt`) fails the test
- Signed fixture: a synthetic bounce posted to `POST /v1/webhooks/mail/http` with a valid signature adds one `mail_suppressions` row; the next send to that address returns `suppressed` and adds no outbox message; the same event posted again adds nothing; a bad signature returns 401
- Unit, fallback: a stub primary that returns a transient error results in one send through the fallback with `mail_messages.transport` naming it; a stub permanent error results in `failed` and no fallback send
- Manual (staging, OPS, synthetic content): one message to the seeded inbox passes SPF and DKIM alignment for the sending subdomain, and a message from each sender in the pre-change inventory still delivers

**External decisions and dependencies**

- REL-004b: primary provider and fallback. Research recommends Cloudflare Email Service through the Worker binding with Resend or Postmark as fallback; the service is still labelled Beta and its daily quota for new accounts is unpublished (both grade B), so 'accept a beta provider' is an explicit owner choice
- REL-004b: sending subdomain, From and Reply-To addresses, support mailbox. The plan lists these under 'no engineering default' and they are not among D1–D16, so they must be added to the REL-004b checklist
- REL-002: the staging environment and consumer D1 exist
- Counsel (REL-004c, gates release not start): a processor agreement with the mail provider

**Design** none

**Evidence** Backend audit section 7 and infra audit section 3 (no mail capability; first-hand). Critic findings coverage 8, ordering 4 and privacy 13. All mail-provider facts (Cloudflare Email Service beta status, binding shape `env.EMAIL.send`, Queue event subscriptions, automatic suppression, onboarding DNS records, Resend and Postmark webhooks) are grade B: search excerpts, not full first-party reads; REL-004a re-verifies them before the transport code is written. Deliverability thresholds from mailbox providers are grade B.

**Notes** 1. The exact signature scheme of the fallback provider's webhooks and the event payload shapes are not verified; the transport files are written after REL-004a reads the chosen provider's reference. 2. `scripts/check_prod_config.mjs` is shared with REL-604a (`ANALYTICS_MOCK`, `ALERT_MOCK`); whichever issue lands first creates it. 3. A var set as a secret would bypass the file check, which is why the runtime guard in `sendMail` exists as well. 4. The repository has no deploy workflow (deploys are manual, infra audit section 1); the `predeploy:prod` npm hook is what makes 'production deploy fails' true today.

### REL-301 · Signal schema v1: seconds epoch, UTC offset and zone, units, gaps, duplicates, coverage and quality, `schema_version`; connect accepts time series and interval series only; fix the categorical window and large-array defects

**Priority** P0 · **Owners** API · **Depends on** REL-003

`workers/api/src/signals/shapes.ts` validates five shapes but has no version field, no time-zone information, and no notion of gaps, duplicates or coverage; `signalWindow` returns `undefined` start and end for a categorical signal (`shapes.ts:219-231`, `:246-248`), and `features.ts:128,140-141` spreads whole arrays into `Math.max`/`Math.min`, which can throw on long series. Nothing imports the module except its test. This issue defines `SignalV1` as one isomorphic module used by the browser import and connect adapters, with deterministic canonicalisation and a quality summary, and fixes both defects. Done means the new test file passes and no HTTP route accepts a signal.

**Routes**

- none

**Files and components**

- workers/api/src/signals/schema.ts (new): `SCHEMA_VERSION = 1`, `SignalV1` types, `parseSignalV1(input, {path: 'connect'|'import'})`, `canonicalise(signal)`, `quality(signal)`, `windowSummary(signal)`. No Worker-only API, so `workers/api/client/*` can import it
- workers/api/src/signals/shapes.ts: `signalWindow` returns `{start: number|null, end: number|null, sampleCount}` and returns nulls for categorical; `isUnixSeconds` failures on values that look like milliseconds get the code `timestamp_in_milliseconds`
- workers/api/src/signals/features.ts: replace `Math.max(...ts)`, `Math.min(...ts)`, `Math.min(...vs)`, `Math.max(...vs)` with single-pass loops. Features stay browser-side only (D4: no physical-unit features travel)
- workers/api/test/signals.schema.test.mjs (new) and workers/api/test/signals.core.test.mjs (update the window assertions only)
- workers/api/test/fixtures/signals/generate.mjs (new): seeded generator for every fixture; no recorded data (REL-003 rule)
- workers/api/tsconfig.client.json: add `src/signals/schema.ts` to `files` so the client typecheck covers it

**API contract**

- none — no HTTP route accepts a signal or any part of one (D3). The module runs in the browser and in tests; the Worker receives only a recipe at Keep (REL-303)

**Data contract**

- `SignalV1` common fields: `schema_version: 1` (required; any other value is rejected), `shape`, `kind` (connect path: `heart_rate`, `sleep_stage`, `workout_heart_rate` only, per D1), `source_class: 'connect'|'import'|'sample'`, `time: {utc_offset_s, zone?, offset_changes?: [{t, utc_offset_s}]}`
- Time: every `t`, `start`, `end` is Unix seconds (finite, greater than 0, less than 4102444800). `utc_offset_s` is the offset at window start, within ±50400. `zone` is an optional IANA name used only to label times in the picker (REL-206); it reveals location, so it is never part of a recipe, of `windowSummary`, or of any request
- Shapes: `time_series` (`unit` required, at most 32 chars; `samples[{t, v}]`) and `interval_series` (`intervals[{start, end, state}]`, states for `sleep_stage`: `awake`, `light`, `deep`, `rem`, `asleep`, `restless`, `unknown`) on both paths; `point_events` and `categorical` on the import path only; `spatial_trace` is rejected on both paths with `shape_not_supported` (D14: no route geometry; the GPX/TCX parser drops latitude and longitude and emits a `time_series` of a non-spatial channel)
- Canonical form (deterministic for any input order): samples sorted by `t`; samples with equal `t` collapsed to their mean and counted; identical intervals removed, overlapping intervals clipped so the later start wins, both counted
- `quality`: `expected_interval_s` (median successive delta), `gaps[{start, end}]` where a delta exceeds `max(3 × expected_interval_s, 60)`, `gap_count`, `longest_gap_s`, `duplicate_count`, `overlap_count`, `coverage_bp` (0–10000: covered time over window span), `flags[]` (`out_of_range` for known kinds, `single_state`, `short_window`). The gap factor and thresholds are constants in `schema.ts` and change only with `SCHEMA_VERSION`
- `windowSummary` (the only part allowed to be stored as provenance, D4): `source_class`, `kind`, `duration_band`, `coverage_band`. Proposed bands: coverage `full` ≥ 9500 bp, `most` ≥ 7500, `partial` ≥ 4000, `sparse` below; duration `<15 min`, `15–60 min`, one-hour bands up to 24 h (for example `7–8 h`), `1–3 d`, `3–14 d`, `>14 d`
- Error codes (`SignalError.code`): `schema_version_required`, `schema_version_unsupported`, `shape_not_supported`, `shape_not_allowed_for_connect`, `kind_not_allowed_for_connect`, `timestamp_in_milliseconds`, `invalid_offset`, `unit_required`, plus the existing `invalid_signal`, `invalid_sample`, `invalid_interval`, `empty_signal`
- No table, key or secret. The `0021` tables are not touched; `signal_imports` (whose `window_start`/`window_end` are `NOT NULL`) stays unused under D4 and is replaced by `piece_inputs` in REL-305

**Migration** None. Code and tests only.

**Rollback** Revert the commit. Nothing persisted depends on `schema_version` until REL-303 and REL-305 ship, so there is no data to roll back. After they ship, a schema change is a new `SCHEMA_VERSION`, never an edit to version 1.

**Acceptance tests**

- Unit (node --test, generated fixtures): `parseSignalV1` rejects a missing `schema_version` (`schema_version_required`), version 2 (`schema_version_unsupported`) and millisecond timestamps (`timestamp_in_milliseconds`)
- Unit: on the connect path `point_events`, `categorical` and `spatial_trace` are rejected, and a `time_series` of kind `respiration` is rejected with `kind_not_allowed_for_connect`; on the import path `spatial_trace` is rejected with `shape_not_supported`
- Unit: a generated series with 50 duplicated timestamps, shuffled three different ways, canonicalises to the same output each time, strictly increasing in `t`, with `duplicate_count = 50`
- Unit: a generated 8-hour series at 60 s spacing with one 2-hour block removed yields one gap whose bounds are within one interval of the removed block, `coverage_bp` within 50 of 7500, and coverage band `most`
- Unit: a fixture with one offset change yields `time.offset_changes.length === 1`; an offset of 60000 s is rejected with `invalid_offset`; the JSON of `windowSummary()` contains no key named `zone`, no `t`, no epoch value and no IANA zone string
- Unit: `signalWindow` on a categorical signal returns `{start: null, end: null, sampleCount: n}` (today it returns `undefined` for start and end)
- Unit: `extractFeatures` and `canonicalise` complete on a generated 2,000,000-sample series without a RangeError (expected to throw today in the spread calls; the audit marks the failure as unverified at runtime, so the test is the proof)
- Regression: the 22 existing tests in `test/signals.core.test.mjs` pass, changed only where they assert the window return type

**External decisions and dependencies**

- None blocks the start. D14 (no route geometry) and D4 (stored provenance limited to source class, signal kind, duration band, coverage band) are taken as recommended; if REL-004b changes D14, the `spatial_trace` rule changes with it
- Whether elevation from a GPX/TCX file counts as a 'non-spatial channel' under D14 is not stated in the plan; owner to confirm in REL-004b

**Design** none

**Evidence** Backend audit section 4 (exports, both defects, the unused 0021 tables; read from source, first-hand; the RangeError is marked unverified at runtime there). Critic findings privacy 4 (window times and zone), privacy 11 (signal and scope set, respiration is not a series), coverage 14 (D14). The Google Health API shape facts behind the three connect kinds are grade A (discovery document read in this project); the exact V8 argument limit behind the large-array test is grade C.

**Notes** 1. Band edges and the gap factor are proposals; the plan fixes that bands exist, not their edges. Counsel may ask for coarser bands. 2. Under D4 the server never receives features, so `features.ts` and `derive.ts` no longer feed the kept number (REL-303 replaces `deriveSeed` with an HMAC over the recipe). The defect is fixed here because the plan says so and because the browser may still use the features for display. 3. Converting a canonical series into the 600-point recipe belongs to REL-304 (`recipeFromSignal`); this issue ends at the canonical series and the summary. 4. Owner is API in the plan, but the main consumers are browser modules (REL-206, REL-208, REL-204); WEB should review the types.

### REL-304 · Versioned engine: image = f(recipe, style, `engine_version`, capture time), fixed timestep, no device-pixel dependence, the same painters for samples and own data

**Priority** P0 · **Owners** WEB · **Depends on** REL-003, REL-005

Today the picture depends on the device: `BioArt.make` sizes itself from `clientWidth` and `devicePixelRatio`, particle counts and grid columns come from pixel dimensions, animation advances by real frame time (`workers/api/client/art/bioart.ts`), a capture is a screen-resolution PNG data URL with no recipe (`client/make.ts:442-451`), and example windows use six separate renderers the visitor's own data never gets (`make.ts:39-54`). This issue makes the image a pure function of a recipe, a style id, an engine version and a capture time, drawn in a fixed logical space with a fixed timestep, with one set of painters for examples and own data. Done means one recipe renders identically twice in the reference renderer, two synthetic series differ beyond the threshold, and previews at different sizes match within the threshold.

**Routes**

- /make/ (steps 02 and 03 render through the engine)
- /engine/ref/ (new harness page, `chrome: none`, noindex; input only through a script call, never through the URL; reused by REL-307)

**Files and components**

- workers/api/client/engine/v1/index.ts (new): `ENGINE_VERSION = '1.0.0'`, `render(ctx, {recipe, style, captureT}, {width, height})`, `createPlayer(canvas, input)` for live preview
- workers/api/client/engine/v1/recipe.ts (new): `RecipeV1`, `recipeFromSignal(canonicalSeries)`, `encodeRecipeV1`, `decodeRecipeV1`, `validateRecipeV1`
- workers/api/client/engine/v1/painters.ts (new): the six painters `flow`, `pigment`, `diffuse`, `light`, `geo`, `type`, ported from `client/art/bioart.ts` with every size taken from the logical space
- workers/api/client/engine/v1/prng.ts, thresholds.json (new)
- workers/api/client/engine/examples.ts (new): example recipes generated from fixed seeds with the existing `series()` generator
- workers/api/client/engine-ref.ts (new) built to assets/js/ga-engine-ref.js; engine/ref/index.html (new)
- workers/api/client/art/bioart.ts: becomes a thin wrapper over the engine for the landing page, or stays as is for `/` only; `/make/` stops importing it
- workers/api/client/make.ts: remove `hash32`, `seriesFrom`, `normalise`, `sizeCanvas` use for the piece, `MOMENT_STYLES` and the `Moments` import; captures become `{recipe, style, engine_version, capture_t_ms, source_class}`; the PNG is derived from the record on demand
- workers/api/client/art/mount.ts: `prefersStill()` kept; still mode calls `render` once
- workers/api/package.json: `build:engine-ref`, added to `build:all`; workers/api/tsconfig.client.json: add the engine files
- workers/api/test/engine.recipe.test.mjs (new, node) and tests/e2e/engine.spec.ts (new, Playwright, in the REL-003 harness)

**API contract**

- none — the engine runs in the browser and in the reference renderer; it makes no network call

**Data contract**

- `RecipeV1`: `{v: 1, points: number[]}` with 2 to 600 points, each in [0, 1], quantised to 16 bits. Canonical bytes: `0x01`, point count as uint16 big-endian, then each point as uint16 big-endian of `round(p × 65535)`. No times, no units, no device or provider label (D4). REL-303 computes the kept number as an HMAC over these bytes
- `recipeFromSignal`: `time_series` → values in canonical order, mean-downsampled to at most 600 points, scaled between the 2nd and 98th percentile and clamped (today's `normalise` at `make.ts:82-91`); `interval_series` → the state level sampled at 600 evenly spaced positions, with a state-to-level table that is part of the engine version
- Engine seed: FNV-1a 32-bit over the canonical recipe bytes, the style id and the engine major version. All randomness comes from `prng(seed)`. The server number from REL-303 is not an input to the image
- Logical space: 1200 × 1600 units (3:4, the ratio of the D6 print; the 3600 × 4800 master is exactly 3×). Particle counts, grid columns, line widths and margins are computed from logical units; the output scale is target pixel width divided by 1200
- Time: fixed step of 1/30 s. `capture_t_ms` is an integer; the frame index is `round(capture_t_ms × 30 / 1000)`; the state at a capture time is the result of that many steps from the seeded initial state. Live preview uses an accumulator so a slow device shows fewer frames, never different ones
- Capture record (browser only until Keep; stored in IndexedDB by REL-102): `{recipe (bytes), style, engine_version, capture_t_ms, source_class}`. It replaces the PNG data URL as the source of truth
- Thresholds in `thresholds.json`, compared on images box-downscaled to 300 × 400: `diff_ratio` = share of pixels whose largest channel difference exceeds 16 of 255. Proposed starting values `same_max = 0.02`, `different_min = 0.20`; REL-005 sets the final values
- Forbidden inside `client/engine/**`: `Math.random`, `Date`, `performance.now`, `devicePixelRatio`, `clientWidth`, `clientHeight`, `getBoundingClientRect`
- No server table, key or secret

**Migration** None on the server. In the browser the capture shape changes; no captures are persisted today (`S.captures` is memory only), so nothing needs converting.

**Rollback** Revert the client bundle: `/make/` returns to the previous `ga-make.js`. Before REL-305 no kept piece references an engine version, so the revert is clean. From the first kept piece onward, a released engine directory (`client/engine/v1/`) is frozen: a fix that changes pixels ships as a new version directory and the old one stays loadable, so rollback never changes how an existing piece renders.

**Acceptance tests**

- Playwright (reference renderer per the REL-005 outcome; pinned Playwright Chromium as the CI stand-in): for each of the six styles, the same `{recipe, style, captureT}` rendered at 1200 × 1600 in two fresh pages gives the same SHA-256 over the RGBA buffer. Fails today: there is no call that renders a given time, and output depends on frame timing
- Playwright: two generated series (generator seeds 1 and 2), same style and capture time, give `diff_ratio ≥ different_min`
- Playwright: the same input at 600 × 800 with device scale 1, at 1200 × 1600 with device scale 2, and in a 390-px-wide viewport gives pairwise `diff_ratio ≤ same_max` after downscaling. Fails today: particle counts and grid columns follow pixel size
- Playwright: playing live to 12.0 s with the animation frame rate throttled to about 10 fps, then capturing, gives the same hash as a direct `render` at `captureT = 12.0` in the same browser
- Unit (node): no file under `workers/api/client/engine/` contains any forbidden identifier from the list above
- Unit (esbuild metafile): the `/make/` bundle does not import `client/art/moments.ts`; the example path and the own-data path resolve styles from the same list of six ids; every example recipe passes `validateRecipeV1`
- Unit: `recipeFromSignal` on a generated 100,000-sample series returns at most 600 points, all in [0, 1]; encode then decode is exact; rendering from the decoded bytes gives the same hash as from the original
- Playwright: a capture taken at 0.5 s (before the first full pass) records `{engine_version: '1.0.0', style, capture_t_ms: 500}` and re-rendering that record in the same browser reproduces the captured pixels

**External decisions and dependencies**

- REL-005 (render spike) decides D10: which renderer is the reference, the two thresholds, and whether exact hash equality is expected only inside the reference renderer (the plan's default)
- D6 (one 30 × 40 cm variant) fixes the 3:4 logical space; if REL-004b changes the first variant's ratio, the logical space changes before `1.0.0` is released

**Design** B3: render (variants default, still)

**Evidence** Journey audit sections 1 and 2 (in-memory state, device-dependent PNG, client hash, painters reading samples directly; read from source, first-hand). Critic findings coverage 11 and ordering 7 (hash equality across devices is not established; the stored master is canonical; previews match within a threshold), coverage 10 (same painters for examples). Browser Run limits are grade A (Cloudflare docs); 'the platform Chromium version is not pinned, so re-renders may not be byte-identical' is the researcher's inference, not a documented fact, and REL-005 tests it.

**Notes** 1. The plan gives REL-303 the number and REL-304 the engine but names no owner for the recipe byte format; it is defined here because the engine seed needs it. REL-303 must use `encodeRecipeV1` unchanged. 2. The `type` painter draws text; glyph rasterisation differs across platforms more than paths do. If REL-005 shows it cannot meet `same_max`, it is withheld from version 1.0.0 rather than loosening the threshold. 3. The landing page and `/moments/` keep the six bespoke moment renderers as labelled examples; the deep link `/make/?style=marathon` from `/moments/` must map to an example recipe and a default painter (labelling is REL-106). 4. The harness page `/engine/ref/` may already exist from the REL-005 spike; if so this issue adopts it. 5. The 1200 × 1600 logical space and the interval state-to-level table are proposals not stated in the plan.

### REL-401 · Server catalogue: `products`, `variants`, per-region supplier SKU and size label, shipping rates, tax code, shippable countries; `GET /v1/catalog`; remove both client price tables; `/objects/*` become labelled previews

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-002, REL-004b

Prices exist only as client constants, in two tables that disagree: `FORM_DEFS` and `GOLD_SURCHARGE` in `workers/api/client/make.ts:56-65` and `MATS`, `CASTING`, `CLOTH`, `LOOM` in `client/objects.ts:10-29` (steel cuff 780 against 460, silver ring 390 against 550; journey audit section 4). The only server catalogue is `token_packs`, priced in wei. This issue adds the catalogue tables in the consumer database, a public read endpoint, and removes every price constant from client code; the object configurators stay as previews that say they cannot be ordered. Done means a test finds no price constant in client source or bundles, and every amount on a page comes from `GET /v1/catalog`.

**Routes**

- /make/ (steps 04 and 05: the print row shows the catalogue price; other forms show no price and a preview label)
- /objects/
- /objects/jewellery/
- /objects/cloth/

**Files and components**

- workers/api/migrations-consumer/0003_catalog.sql and down/0003_catalog.down.sql (new; next free number)
- workers/api/src/catalog/handlers.ts (new): `catalogHandler`
- workers/api/src/db/catalog.ts (new): queries on `env.CONSUMER_DB`; later reused by REL-402 and REL-307
- workers/api/src/index.ts: mount `GET /v1/catalog`; rate limit with the existing `checkRateLimit` (`src/lib/rateLimit.ts`)
- workers/api/catalog/catalog.staging.json (new, synthetic amounts) and workers/api/scripts/catalog_apply.mjs (new): idempotent upsert that prints a diff, with `--check` to validate completeness; a production data file is added only after REL-004a and REL-004b
- workers/api/client/lib/catalog.ts (new): fetch and format; no arithmetic beyond formatting a server amount
- workers/api/client/make.ts: delete `price` from `FORM_DEFS`, `GOLD_SURCHARGE`, `chf`, `priceOf`, the client total and the hard-coded `CHF 0` delivery line (`:524-539`)
- workers/api/client/objects.ts: delete `price` from `MATS` and `CLOTH`, `CASTING`, `LOOM`, `chf` and the `[data-price]` panels (`:85`, `:119`)
- make/index.html (`:171`, `:199` price and VAT lines), objects/index.html, objects/jewellery/index.html (`:40-43`), objects/cloth/index.html (`:32-35`): remove price copy; add the preview label using the existing `.ga-example` and `.ga-unavail` classes in assets/css/ga-ui.css; replace the disabled order buttons with plain text and a link to `/make/`
- workers/api/test/catalog.test.mjs, test/client.noprices.test.mjs (new); a Playwright spec in the REL-003 harness

**API contract**

- GET /v1/catalog — auth: public, no cookie read; IP rate limit — request: optional query `country` (ISO 3166-1 alpha-2) — response: 200 `{version, currency, products:[{id, slug, name, description, variants:[{id, sku, name, paper, size_label, aspect:'3:4', price:{amount_minor, currency, tax_included:true}, available, unavailable_reason?}]}], shippable_countries:[...], destination: null | {country, shippable, shipping:{method, amount_minor, tracked:true, delivery_days:{min, max}} | null}}` with `Cache-Control: public, max-age=60` and an `ETag` — errors: 400 `invalid_country`, 429 `rate_limited`, 503 `catalog_unconfigured` when no active variant exists (no fallback price). The response never contains `supplier`, `supplier_sku` or any cost field. Amounts shown here are indicative for shipping; the final total is the quote (REL-402)

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `products`: `id TEXT PRIMARY KEY`, `slug TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `description TEXT`, `kind TEXT NOT NULL CHECK (kind IN ('print'))`, `tax_code TEXT NOT NULL`, `active INTEGER NOT NULL DEFAULT 0`, `created_at`, `updated_at`
- `variants`: `id TEXT PRIMARY KEY`, `product_id TEXT NOT NULL REFERENCES products(id)`, `sku TEXT NOT NULL UNIQUE` (our own code), `name`, `paper`, `aspect_w INTEGER`, `aspect_h INTEGER`, `master_px_w INTEGER`, `master_px_h INTEGER`, `safe_area_mm INTEGER`, `currency TEXT NOT NULL CHECK (length(currency) = 3)`, `unit_amount_minor INTEGER NOT NULL CHECK (unit_amount_minor > 0)`, `tax_behavior TEXT NOT NULL CHECK (tax_behavior = 'inclusive')` (D8), `active INTEGER NOT NULL DEFAULT 0`, `sort INTEGER`, `updated_at`
- `variant_regions`: `variant_id TEXT NOT NULL REFERENCES variants(id)`, `region TEXT NOT NULL`, `supplier TEXT NOT NULL`, `supplier_sku TEXT NOT NULL`, `size_label TEXT NOT NULL` (for example '30 × 40 cm' or '12 × 16 in'), `available INTEGER NOT NULL DEFAULT 0`, `PRIMARY KEY (variant_id, region)`
- `shippable_countries`: `country TEXT PRIMARY KEY` (alpha-2), `region TEXT NOT NULL`, `active INTEGER NOT NULL DEFAULT 0`
- `shipping_rates`: `id TEXT PRIMARY KEY`, `country TEXT NOT NULL`, `method TEXT NOT NULL`, `amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0)`, `currency TEXT NOT NULL`, `tracked INTEGER NOT NULL CHECK (tracked = 1)` (D7: tracked shipping only), `delivery_days_min INTEGER`, `delivery_days_max INTEGER`, `active INTEGER NOT NULL DEFAULT 0`, `UNIQUE (country, method)`
- First row set (D6): one product, one variant: unframed giclée print, 30 × 40 cm (12 × 16 in), `master_px_w = 3600`, `master_px_h = 4800`, `safe_area_mm = 5`. Price, currency, tax code, countries and supplier SKUs are data from REL-004a and REL-004b, not constants in code
- Staging and CI seeds use plainly synthetic amounts. `catalog_apply.mjs --check` fails when an active variant has no available `variant_regions` row for an active country's region, or an active country has no shipping rate
- No new secret. `supplier_sku` and supplier names are internal and never leave the API

**Migration** One new consumer migration, expected `0003_catalog.sql`: the five tables above with their constraints. Catalogue rows are applied separately by `scripts/catalog_apply.mjs --env <env>` from a reviewed JSON file, so a price change is a data change with a printed diff, not a schema migration. No change to maker tables; `token_packs` is untouched.

**Rollback** Down file `down/0003_catalog.down.sql` drops `shipping_rates`, `shippable_countries`, `variant_regions`, `variants`, `products` (REL-402 and REL-400 tables that reference them must be dropped first once they exist). Data rollback: re-apply the previous catalogue JSON. Client rollback: revert the bundles; the removed constants return only by reverting, which the no-price test would then fail on purpose. Taking a variant off sale is `active = 0`, after which the endpoint returns 503 or `available: false` and pages show 'Price unavailable'.

**Acceptance tests**

- Migration test (local D1): up then down leaves no table; a duplicate `variants.sku` fails; a `shipping_rates` row with `tracked = 0` fails; a `variants` row with `tax_behavior = 'exclusive'` fails
- Smoke (`wrangler dev`, synthetic seed): `GET /v1/catalog` returns one product with one variant, and a recursive key scan of the JSON finds no `supplier`, `supplier_sku` or `cost`
- Smoke: with the seed's two regions, `?country=US` returns `size_label` '12 × 16 in' and `?country=DE` returns '30 × 40 cm'; `?country=ZZ` returns 400 `invalid_country`; a valid country absent from `shippable_countries` returns 200 with `destination.shippable = false` and no shipping amount
- Smoke: with every variant inactive the endpoint returns 503 `catalog_unconfigured`; Playwright with that response mocked shows 'Price unavailable' on `/make/` step 05 and no digit next to a currency code
- Unit (node, fails today): scanning `workers/api/client/**/*.ts` and the built `assets/js/ga-make.js` and `ga-objects.js` finds no `price:` followed by a number, no `GOLD_SURCHARGE`, `CASTING`, `LOOM`, and no currency code or symbol followed by a digit
- Playwright: `/objects/jewellery/` and `/objects/cloth/` show the label 'Preview · cannot be ordered', contain no match for a currency code or symbol followed by a digit, and contain no disabled order button
- Playwright: with `GET /v1/catalog` mocked to a synthetic amount, `/make/` step 05 shows exactly that amount for the print; changing the mock changes the page; no total is computed in the browser (shipping and total read 'set at the quote')
- Unit: `scripts/catalog_apply.mjs --check` exits non-zero for a fixture catalogue whose active country has no shipping rate

**External decisions and dependencies**

- REL-004b: D6 (the one variant), D7 (supplier), D8 (tax-inclusive prices, one country-locked shipping option), the launch currency, the price, the shippable countries. The plan has no D-row for currency; the legal entity and payment-account country that drive it are listed as 'no engineering default'
- REL-004a: the supplier's SKU codes and regional sizing for 30 × 40 cm. The `GLOBAL-HPR-*` family and inch sizing for US and AU orders are grade B and the exact 30 × 40 code is unverified, so no production `variant_regions` row is written before a sandbox lookup confirms it
- Tax code value: `txcd_99999999` (general tangible goods) is grade B; the value is stored data confirmed with tax registrations in REL-408
- Schema, endpoint and client work can proceed on synthetic seed data before these decisions; the production catalogue file cannot

**Design** B4: option (variant unavailable), objects

**Evidence** Journey audit section 4 (two conflicting client price tables, mismatched catalogues; read from source, first-hand). Backend audit section 5 (`token_packs` is the only catalogue). Critic findings commerce 13 (per-region SKU and size label, shipping rates, tax code, shippable countries, fail closed) and coverage 5 (one size). Supplier facts are grade B (search excerpts; the supplier review could not re-check any of them). Payment facts about `tax_code` and `tax_behavior` placement are grade A (payment SDK source and OpenAPI spec read in this project).

**Notes** 1. REL-106 ('step 4 offers catalogue variants only') restructures `/make/` steps 04–05 later; this issue only removes prices and labels the non-catalogue forms, so the two issues touch the same lines of `client/make.ts` and should be sequenced, not parallel. 2. The landing page (`index.html:140,152`) lists object types that the catalogue will not contain; it carries no price, so it is left to REL-202's copy pass. 3. The `destination.shipping` preview in the response is a convenience not named in the plan; it can be dropped without affecting the acceptance. 4. There is no admin write route by design (audit: admin is read-only); catalogue edits go through the reviewed file and script until REL-509 exists.

### REL-202 · Copy reconciliation: rewrite every local-only sentence in the audit inventory so it is true for import, connect and keep; consumer health data policy page; self-hosted fonts; `/verify/` says certificates are not issued yet

**Priority** P0 · **Owners** WEB · **Depends on** REL-004b

The site states absolutes that stop being true once the Worker exchanges a provider code and stores a recipe at Keep: 'Nothing you bring is uploaded', 'never leaves your device', 'If it is not here, we do not have it', 'What reaches us is a one-way number' (journey audit section 3, about 40 locations). It also loads fonts from a third party on every page (`_layouts/ga.html:19-21`) while saying nothing is sent anywhere, makes capability claims the code does not back ('Our models encode its pulse', 'All at true scale', 'Anyone with the certificate ID can verify it'), and `/verify/` always answers 'No certificate found'. Done means each sentence is true for the stage it describes, a consumer health data policy page exists, fonts are served from the site, `/verify/` says certificates are not issued yet, and a test fails on any retired phrase.

**Routes**

- /
- /make/
- /make/how/
- /moments/
- /privacy/
- /privacy/health-data/ (new)
- /verify/
- /orders/
- /objects/

**Files and components**

- _data/ga_copy.yml (new): the stage statements as single-source strings (`before_keep`, `connect`, `at_keep`, `at_order`), included by Liquid and exposed to the client as `data-copy-*` attributes so pages and `make.ts` cannot drift
- _data/ga_data_map.yml (new): rows of the 'what we hold' table on `/privacy/`, each with `status: live | not_open`, so later issues flip a flag instead of rewriting prose
- make/index.html: lines 33, 39, 45, 51, 57, 66, 76, 77, 99, 108 (local-only sentences); 29, 116, 120 (render-token wording); 93–94 (remove the disabled 'Apple Health' and 'Google Fit' chips; the import card says 'Import an export from the Health app' and that this file type is not supported yet); 167, 179, 199 (true scale, card, insured and tracked, VAT)
- workers/api/client/make.ts: runtime strings at 276, 277, 318, 330, 355 and the header comment at 12–13
- make/how/index.html: lines 12, 15, 27, 28 (add name, address, email and payment to 'what reaches us'; describe the recipe, not 'rounded features')
- privacy/index.html: lines 11, 16, 17, 18, 25, 46; add the font change; link to the new policy page. The `mailto:` paths at 39–41 stay until REL-109 and are described as the current route
- index.html: lines 49, 52, 66, 102, 119, 132, 161, 225–228, 230; moments/index.html: line 52; orders/index.html: line 16; objects/index.html: line 18
- verify/index.html: remove the lede claim (line 11), the inline `onsubmit` form and the 'No certificate found' notice (13, 18), and lines 43, 47; show one notice 'Certificates are not issued yet' and keep the example labelled as an example
- privacy/health-data/index.html (new): consumer health data policy, front matter `policy_version`, body wrapped in `<main data-policy-version>` (REL-302 records the version and a text hash)
- _data/ga_nav.yml: footer link to `/privacy/health-data/`; index.html: a homepage link to it
- _layouts/ga.html: remove the two preconnects and the Google Fonts stylesheet (19–21); assets/fonts/ (new): Inter 400/500/600 and JetBrains Mono 400/500/700 as woff2 with their licence files; assets/css/brand.css: `@font-face` rules with `font-display: swap`
- docs/release/retired-phrases.txt (new) and workers/api/test/copy.retired.test.mjs (new)

**API contract**

- none

**Data contract**

- Stage statements (exact strings from the design brief): before Keep — 'Your data stays in this browser. Nothing derived from it has been sent to us.'; connect — 'We ask for read access to one window. Your browser reads it directly; we do not store a token or the data.'; at Keep — 'Keeping stores a recipe: up to 600 unitless points that redraw this image. No times, no units, no device name. You can delete it at any time.'; at order — 'The print partner receives the image file, the print size, your name and delivery address. Nothing else.'
- A statement about a capability that is not live sits inside a `.ga-unavail` block labelled 'Not open yet', so the page is true on the day it ships and stays true when the capability ships
- Retired phrases (case-insensitive, whitespace-normalised; the full list is the audit inventory): 'never uploaded', 'Nothing you bring is uploaded', 'Nothing you bring is sent to us', 'never leaves your device', 'never leaves your browser', 'nothing left this tab', 'the file never leaves it', 'If it is not here, we do not have it', 'Never anything about a body', 'nothing about a body ever reaches us', 'a body's data never goes there', 'the only thing that reaches us', 'What reaches us is a one-way number', 'rendered again from the number', 'Our models encode', 'true scale', 'insured, tracked', 'VAT included', 'Anyone with the certificate ID can verify it', 'No certificate found', 'Nothing about the window is kept', 'render tokens · sign in'
- Policy page content, each item taken from a signed decision: what is read and where (D3), what is stored and when (D4), stored provenance fields (D4), storage location (D11), retention table including the 30-day backup and 7-day log tails (D12), what happens to an order in progress on deletion or withdrawal (D13), no route geometry (D14), recipients by role (print partner, payment provider, mail provider, hosting), the 18+ declaration, how to withdraw and delete (the current `mailto:` route until REL-109)
- Copy rules from the design brief apply: no health claims or body interpretation, no model or rendering vendor named, partners named by role with '(named here at launch)' on consent and receipt screens, samples always called 'Example'
- Fonts: six woff2 files under `assets/fonts/`; no request to `fonts.googleapis.com` or `fonts.gstatic.com` from any `ga`-layout page
- No table, key or secret

**Migration** None. Static pages, data files, fonts and one client bundle rebuild (`npm run build:make`).

**Rollback** Revert the commit and redeploy the site Worker. Reverting restores sentences that are false once REL-203 or REL-305 are live, so after those ship a rollback must be a forward fix. The fonts change can be reverted alone by restoring the three lines in `_layouts/ga.html`; if REL-607a is live its font-src directive must be reverted with it.

**Acceptance tests**

- Unit (node --test, fails today): `test/copy.retired.test.mjs` scans every `*.html` outside `_site`, `_data/*.yml` and `workers/api/client/**/*.ts` for each entry in `docs/release/retired-phrases.txt` and finds none; the same scan runs over the built `_site` in the Jekyll CI job
- Playwright (fails today): loading `/`, `/make/`, `/privacy/` and `/verify/` produces no request to a host other than the site origin and the API origin; computed `font-family` on body text resolves to Inter and the six font files return 200 from `/assets/fonts/`
- Playwright: `/verify/` shows the text 'Certificates are not issued yet', has no form that reports a lookup result, and the built HTML has no `onsubmit` attribute
- Build check: `/privacy/health-data/` exists in `_site`, is linked from the footer on every `ga`-layout page and from the homepage, and its `<main>` carries a non-empty `data-policy-version`
- Unit: each of the four stage statements appears in `_data/ga_copy.yml` exactly once, and the strings rendered into `make/index.html` and read by `ga-make.js` are byte-equal to it (no second copy in `client/make.ts`)
- Playwright: on `/make/`, the connect card and the wearable chips region contain neither 'Apple Health' nor 'Google Fit', and any sentence about connecting sits inside an element with class `ga-unavail`
- Build check: every row of the `/privacy/` table whose `status` is `not_open` in `_data/ga_data_map.yml` renders the words 'Not open yet', and no row contains the word 'nowhere' or 'never'
- Manual (counsel, gate G2, before public release): the policy page and the four stage statements are reviewed against D3, D4, D11–D14; the review is recorded with the `policy_version` it covered

**External decisions and dependencies**

- REL-004b: D3, D4, D11, D12, D13, D14 and D15 signed, because the page states them as facts
- REL-004c (counsel) reviews the policy page, consent text and stage statements before public release (gate G2); it does not block the merge
- Naming of the print partner, payment provider and mail provider on the policy page waits for REL-004b; until then they appear by role
- Whether Apple Watch owners are told 'import only, not supported yet' at release is an owner choice tied to REL-209a

**Design** B2: consent, leaving, receipt, import, connections (copy on those screens). The `/verify/` state is drawn on B5: certificate (variant notissued); the plan lists B2 only

**Evidence** Journey audit section 3 (the inventory of local-only and capability claims with file and line) and section 2 (third-party font load); read from source, first-hand. Critic findings coverage 10 (capability claims and a test per retired claim), coverage 13 (`/verify/` must not answer 'No certificate found'), privacy 9 (remove the Apple and Google chips), privacy 11 (no respiration or route claims). The legal reasons for a separate consumer health data policy (Washington MHMDA and similar) are grade C: model recall, not read this session; they motivate the page but nothing on it may cite them as settled until counsel confirms.

**Notes** 1. `connect/index.html:20-22` ('We never see, hold, or store a private key') is in the audit inventory but remains true for the maker wallet flow; it stays, and it is not on the retired list. 2. 'VAT included' is retired now because no price is shown after REL-401; the tax wording returns with the quote screen (REL-402, REL-408). 3. REL-102 may add a bot check that loads a third-party script; if it lands on `/make/` the 'no third-party request' test needs an explicit exception, which the critic flagged (privacy finding 1). 4. Font licences (both families are reported to be under the SIL Open Font License) are grade C; ship the licence files with the fonts and confirm before merge. 5. The token-balance element at `make/index.html:29` is removed by REL-106; this issue only retires its wording if REL-106 has not merged yet.

### REL-602 · Accessibility baseline: focus survives re-render and moves to the step heading; live regions; visible skip link; real tab and listbox keyboard patterns; 4.5:1 text; 44 px targets; reduced-motion capture; a text description for every artwork

**Priority** P0 · **Owners** WEB · **Depends on** nothing

On `/make/` every list re-render replaces `innerHTML`, so the control just activated disappears and focus is lost (`workers/api/client/make.ts:235, 455, 487, 528`); step changes move no focus and leave the title unchanged (`:549-562`); the skip link has no focus style (`assets/css/ga-ui.css:49`); there is no live region anywhere; the tablist has no panels or arrow keys and the listbox holds buttons (`make/index.html:41-59`, `make.ts:236`); mute text is 4.35:1, accent buttons 3.99:1 and disabled buttons 2.33:1 (journey audit section 5); small controls are about 27–30 px high; under reduced motion only the frame at t = 0 can be captured; and no artwork has a text description. Done means the eight behaviours in the title are implemented in shared code and proven by keyboard, contrast, target-size and reduced-motion tests.

**Routes**

- /make/
- /verify/
- /orders/
- /privacy/
- every `ga`-layout page (skip link, tokens, focus style)

**Files and components**

- workers/api/client/lib/a11y.ts (new): `announce(text, 'status'|'alert')`, `focusHeading(el)`, `preserveFocus(container, render)` (restores focus to the element with the same `data-focus-key` after a re-render), `rovingTabs(tablist)`, `rovingListbox(listbox)`
- workers/api/client/lib/describe.ts (new): `describeArtwork(style, palette)` returns two plain sentences built from the style template and palette hue names only
- workers/api/client/make.ts: wrap `renderWindows`, `renderCaptures`, `renderForms`, `renderOrder` in `preserveFocus`; `go(step)` sets `document.title`, moves focus to the step `<h1 tabindex="-1">`, sets `aria-current="step"`, scrolls the current step button into view, and announces why steps 4 and 5 are unavailable instead of clamping silently (`:550`); announce file result, no-signal error, recording note, capture-ready and capture-added; captures get the description as `alt`
- make/index.html: one `<main>` with five `<section data-step>` (today five `<main>` elements at 36, 113, 125, 164, 176); tabs get `id`, `aria-controls` and matching `role="tabpanel"` elements (41–59); the window list children become `role="option"` elements that are not buttons (104); the canvas at 131 gets a description element referenced by `aria-describedby`; one `role="status"` and one `role="alert"` region
- _layouts/ga.html: skip link class `ga-skip` (line 37) and a shared status region
- assets/css/ga-ui.css: `.ga-skip:focus` visible style; `.ga-btn--accent` text colour ink instead of paper (97); disabled buttons as dashed outline with mute text instead of the mute-2 fill (102); `min-height: 44px` and matching hit area for `.ga-btn--sm` (100), `.ga-seg` (113), `.ga-switch` (116) and chips; `--ga-warn` to `#8A5800`; no text in `--ga-mute-2`
- assets/css/brand.css: `--ga-mute` from `rgba(10,10,10,0.55)` to `rgba(10,10,10,0.66)` (line 14)
- assets/css/ga-make.css: remove the 0.7 opacity on disabled rows (29); keep the chosen column name visible at 640 px and below (34)
- workers/api/client/art/moments.ts (198) and client/make.ts (427–432): in still mode, scrub draws the single frame for the chosen time and capture is enabled for it
- verify/index.html and orders/index.html: status text inside `role="status"`
- tests/e2e/a11y.spec.ts (new, Playwright with an axe-core dev dependency) and workers/api/test/contrast.test.mjs (new)

**API contract**

- none

**Data contract**

- Colour pairs on paper `#FAFAF7`, contrast computed for this spec (my arithmetic; the unit test recomputes it): mute `rgba(10,10,10,0.66)` about 6.4:1; warn `#8A5800` about 5.8:1; ink on accent `#E63946` about 4.75:1; ok `#1F6F4A` 5.85:1 and err `#8C1D18` 8.72:1 (audit figures). Accent is never used for body text
- Focus rule: after any re-render, focus is on the element with the same `data-focus-key`; if it no longer exists, on the container's heading. After a step change, focus is on that step's `<h1>`
- Keyboard patterns: tabs — Left and Right move, Home and End jump, one tab stop, panel linked by `aria-controls`; listbox — Up and Down move, Home and End jump, `aria-selected` follows, disabled options are skipped and state their reason in text
- Target rule: every interactive element on consumer pages has a bounding box of at least 44 × 44 CSS px at 390 and 320 px wide; inline links inside a sentence are the only exception
- Description rule (critic privacy finding 13): a description states visual form from the style and the palette only. It never contains a metric name, a value, a time, a duration, a device or a provider. It is shown as visible text under the artwork and used as `aria-label` and `alt`
- Reduced motion: `prefersStill()` (`client/art/mount.ts`) keeps deciding; in still mode Pause is hidden, the scrubber is a labelled range input that redraws one frame per change, and capture records the scrubbed time
- No table, key or secret

**Migration** None. CSS, markup and client code; rebuild `ga-make.js`.

**Rollback** Revert the commit. Token changes in `brand.css` and `ga-ui.css` affect every `ga`-layout page, so they ship as their own commit and can be reverted separately from the `/make/` behaviour changes.

**Acceptance tests**

- Playwright, keyboard only (fails today): on `/make/`, Tab to the window list, press Down twice and Enter; after the re-render `document.activeElement` is the option with the same `data-focus-key`
- Playwright (fails today): activating Continue moves focus to the next step's `<h1>`, `document.title` names the step, and the page has exactly one `<main>`
- Playwright (fails today): the first Tab press on `/`, `/make/` and `/privacy/` lands on a skip link whose bounding box is larger than 1 × 1 px and inside the viewport; Enter moves focus into `#ga-content`
- Playwright (fails today): importing a generated CSV fixture puts a result sentence in the `role="status"` region; importing a file with no numeric column puts an error sentence in the `role="alert"` region
- Playwright (fails today): in the tablist, Right, Left, Home and End move the selection and each tab's `aria-controls` points to an existing `role="tabpanel"`; no `role="option"` element is a `<button>`
- Unit plus axe (fails today): `test/contrast.test.mjs` computes each token pair listed under data from the CSS files and requires at least 4.5:1; an axe-core run over `/make/` steps 1–5, `/orders/`, `/verify/` and `/privacy/` reports no `color-contrast` violation
- Playwright at 390 and 320 px wide with touch (fails today): every interactive element on `/make/` measures at least 44 × 44 CSS px, and the page has no horizontal scroll
- Playwright with `prefers-reduced-motion: reduce` (fails today): moving the scrubber to 8 s changes the canvas pixels, Capture is enabled and the capture records 8 s; every artwork canvas and capture image has a non-empty accessible name and a visible description, and no description matches a digit, 'bpm', 'heart', 'sleep', 'hour' or a time pattern

**External decisions and dependencies**

- None. The plan lists no dependency and no decision gate
- Gate G4 (keyboard-only, reduced-motion, 390 and 320 px runs, plus one manual run each on a current iPhone and Android phone) is where the owner signs off on this baseline

**Design** all boards (B1–B6); Boards C tables 'keyboard order', 'focus return' and 'reduced motion'; the 'Accessibility drawn in' section of the design brief sets the colours, button and focus rules used here

**Evidence** Journey audit section 5 (focus loss, missing live regions, hidden skip link, incomplete ARIA patterns, computed contrast ratios, target heights estimated from padding and font size, reduced-motion behaviour, narrow-phone findings); read from source, first-hand, nothing rendered in a browser. Critic finding privacy 13 (descriptions must not be generated from the signal) and coverage 11 (phone and touch runs). The new contrast figures are my arithmetic from the design brief's colours and are re-checked by the unit test.

**Notes** 1. The plan gives this issue no dependency, but its Playwright and axe tests gate in CI only once the REL-003 harness exists; before that they run locally. 2. REL-106 turns the three entry 'tabs' into three separate cards and REL-206 replaces the window list with a list of windows; the tab and listbox helpers built here are still required by the plan and are reused for the style picker and option groups, but the entry markup fixed here will be replaced. 3. Palette hue names in a description come from a palette that is itself derived from the recipe; the critic's rule allows style and palette, and a hue name states nothing about the body. 4. 44 px is stricter than the 24 px minimum in WCAG 2.2 SC 2.5.8; the plan and the design brief ask for 44. 5. If REL-304 merges first, the reduced-motion scrub uses `render` at a capture time and the `moments.ts` change is not needed on `/make/`.

### REL-607a · CSP and `Referrer-Policy: no-referrer` on `/make/`, `/account/`, `/pieces/`, `/orders/`, `/checkout/`; wallet bundle not loaded there; error reporter strips query strings

**Priority** P0 · **Owners** WEB, API · **Depends on** REL-001

The site sends no security headers: there is no `_headers` file and no CSP (infra audit section 1; AUDIT F-07 still open). Every `ga`-layout page loads `ga-auth.js`, a 151 KB wallet bundle, through `_includes/ga/scripts.html:21`, and that include also carries an inline script. The browser error reporter forwards `message` and `stack` verbatim (`workers/api/client/lib/clientErrors.ts`, `workers/api/src/internal/stats.ts:132-144`), so a token in a URL can reach the log drain and the error tracker. The consumer pages are about to hold a provider access token in page memory (D3) and status-link tokens in URLs. Done means the five consumer path prefixes are served with an enforced CSP and `Referrer-Policy: no-referrer`, load no wallet code and no inline script, and no error or CSP report carries a query string or fragment.

**Routes**

- /make/ (and /make/how/)
- /orders/
- /account/, /pieces/, /checkout/ (pages arrive in later waves; the header rules and layout flag are in place for them)

**Files and components**

- scripts/cf-build.sh: after `jekyll build`, write `_site/_headers` from the template below with `API_ORIGIN` (default `https://api.generatedart.com`; staging passes its own)
- _headers.tmpl (new, repo root): rules for `/make/*`, `/account/*`, `/pieces/*`, `/orders/*`, `/checkout/*`
- _layouts/ga.html: `<meta name="referrer" content="no-referrer">` when `page.surface == 'consumer'` (fallback if a header is not applied)
- _includes/ga/scripts.html: move the inline API-base script to assets/js/ga-boot.js (after REL-001's change to it); when `page.surface == 'consumer'` load `ga-boot.js` and `ga-consumer-chrome.js` only, not `ga-auth.js` or `ga-feed.js`
- make/index.html, make/how/index.html, orders/index.html: front matter `surface: consumer`
- workers/api/client/consumer-chrome.ts (new) built to assets/js/ga-consumer-chrome.js: small-screen menu and search shortcut from `client/chrome.ts`, no `window.GAAuth`, no `/v1/me` or `/v1/notifications` call
- workers/api/client/lib/clientErrors.ts: apply the URL scrub to `message` and `stack` as well as `url`; replace long id-like path segments with `:id`; install the reporter on consumer pages (`make.ts` does not install it today)
- workers/api/src/internal/stats.ts: `clientErrorHandler` re-applies the same scrub to `message`, `stack` and `page` before logging or forwarding; new `cspReportHandler`
- workers/api/src/lib/scrub.ts (new): `scrubUrls(text)` shared by both handlers and unit-tested
- workers/api/src/lib/surface.ts (new): `CONSUMER_API_PREFIXES` (`/v1/session`, `/v1/auth/email`, `/v1/consents`, `/v1/pieces`, `/v1/quotes`, `/v1/orders`, `/v1/connect`, `/v1/account`, `/v1/events`); shared with REL-510a
- workers/api/src/index.ts: middleware that adds `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` to responses under those prefixes, and `Cache-Control: no-store` when the request carried `__Host-ga_c`; mount `POST /v1/internal/csp-report`
- workers/api/package.json: `build:boot`, `build:consumer-chrome`, both added to `build:all`
- tests/e2e/csp.spec.ts (new, Playwright) and workers/api/test/scrub.test.mjs (new)

**API contract**

- POST /v1/internal/client-error (changed) — auth: public, per-IP limit of 30 a minute as today — request: `{message, stack, page, url, ts}`, at most 4 KB — response: 200 as today — errors: 400 `bad_json`, 413 `payload_too_large`, 429 `rate_limited`. Change: every URL inside `message`, `stack` and `page` loses its query string and fragment and long id-like path segments before the line is logged or forwarded to the error tracker
- POST /v1/internal/csp-report (new) — auth: public; per-IP limit of 30 a minute through the existing KV counter pattern — request: a CSP violation report, `application/csp-report` or `application/reports+json`, at most 4 KB — response: 204 — errors: 413, 429. Logged fields: `violated_directive`, the origin of `blocked_uri`, and the path of `document_uri` with no query or fragment; nothing else from the report

**Data contract**

- Header block for each of the five prefixes: `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob: <API_ORIGIN>; font-src 'self'; connect-src 'self' <API_ORIGIN>; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; report-uri <API_ORIGIN>/v1/internal/csp-report`, plus `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`
- `style-src-attr 'unsafe-inline'` is a stated interim allowance for the `style=""` attributes in `make/index.html` (21 today) and in `client/make.ts` templates; it allows no `<style>` block and no script. Removing it is tracked under REL-607b
- Later issues extend the policy in the template, never per page: REL-204 adds the provider API origin to `connect-src`; nothing else may be added without a review
- Rollout: one production deploy with the same policy as `Content-Security-Policy-Report-Only`, then the enforcing header once the report log is quiet; staging and CI always enforce
- Never logged or forwarded: query strings, fragments, the raw document URL, a consumer account id on client-error or CSP lines
- No table, key or secret. `_headers` must be copied into `_site` by the build script because Jekyll skips underscore-prefixed files

**Migration** None. Build script, layout, two small bundles and Worker middleware.

**Rollback** Site: remove the generated `_headers` (or switch the template to `Report-Only`) and redeploy the site Worker; pages work without the headers. Bundles: remove `surface: consumer` from a page to load the old script set. API: revert the middleware and the scrub; the client-error route keeps its previous contract.

**Acceptance tests**

- Build check plus HTTP (site served from `_site` in CI): `/make/` and `/orders/` respond with a `Content-Security-Policy` whose `script-src` is exactly `'self'` and with `Referrer-Policy: no-referrer`; `/explore/` has neither (the rest of the site is REL-607b). Fails today: no header exists
- Playwright with the policy enforced (fails today): on `/make/`, import a generated CSV, render and capture; no `securitypolicyviolation` event fires and no request goes to a host other than the site and API origins (until REL-202 merges, the two font hosts are the only permitted exception and must be listed in the test)
- Playwright (fails today): the network log for `/make/` and `/orders/` contains no request for `ga-auth.js` or `ga-feed.js`, and the text of the loaded scripts does not contain `eth_requestAccounts`
- Static plus Playwright (fails today): the built `_site/make/index.html` and `_site/orders/index.html` contain no `<script>` without `src` and no `on*=` attribute; a script element injected by the test is blocked and fires a violation event
- Playwright plus unit (fails today): on `/make/?x=SENTINELQ`, an error thrown with the message `fail https://generatedart.com/orders/view/?o=SENTINELTOKEN#frag` produces a request to `/v1/internal/client-error` whose body contains neither sentinel; a unit test posts both sentinels directly to the handler and the captured log line contains neither
- Playwright: from `/orders/?o=SENTINEL`, following a link to a test host sends no `Referer` header; a POST from `/make/` to the API still carries `Origin` equal to the site origin (needed by REL-101's Origin check)
- Unit: the header middleware adds `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` to a fake route under each prefix in `CONSUMER_API_PREFIXES`, adds `Cache-Control: no-store` when the consumer cookie is present, and adds nothing to `/v1/projects/mine`
- Smoke: a CSP report whose `document-uri` is `https://generatedart.com/orders/view/?o=SENTINEL` is logged with the path only; the 31st report in a minute from one address returns 429

**External decisions and dependencies**

- None blocks the start. REL-001 must be merged first because it rewrites the same inline script in `_includes/ga/scripts.html`
- Whether the bot check planned in REL-102 may load a third-party script on `/make/` is undecided; this policy starts without it

**Design** none

**Evidence** Infra audit section 1 (no `_headers`, no CSP; first-hand) and section 2 (logging risks, the `?api=` override). Routes audit (global calls: every page loads `ga-auth`, `ga-feed`, `ga-chrome`). Critic findings coverage 12 and privacy 1 and 12 (promote CSP and no-referrer to P0, no wallet bundle on token-bearing pages, strip tokens from error reports). That a Worker with static assets honours a `_headers` file in the assets directory is grade C (model recall; not in this project's research): REL-609 or REL-002 confirms it on staging, and if it does not hold the fallback is a `<meta http-equiv="Content-Security-Policy">` plus the referrer meta tag, which cannot express `frame-ancestors` or `report-uri`.

**Notes** 1. Ordering with REL-202: until fonts are self-hosted, `font-src 'self'` and `style-src 'self'` block the Google Fonts stylesheet on these pages. Either REL-202's font change merges first, or this issue ships with `https://fonts.googleapis.com` in `style-src` and `https://fonts.gstatic.com` in `font-src` and removes them when REL-202 lands. The plan does not order the two. 2. With `no-referrer`, browsers still send the real `Origin` on cross-origin CORS requests but may send `Origin: null` on same-origin non-GET requests (grade C, from the Fetch specification as recalled); the site-to-API calls are cross-origin, and acceptance test 6 checks it. 3. `clientErrors.ts` already strips the query from the `url` field; the gap is `message` and `stack`, and that consumer pages do not install the reporter at all. 4. REL-510a goes further for consumer pages (error name and frames only, no message text); the two issues change the same handler and should land in sequence. 5. The CSP report endpoint is not named in the plan; it exists so the first production deploy can run in report-only mode.

### REL-510a · Leak-scan harness: sentinel sample values, window time and device label in fixtures; log field allow-list; consumer access lines truncate IP; each later issue adds its outputs to the scan

**Priority** P0 · **Owners** API · **Depends on** REL-003

Access lines today carry the raw client IP and `user_id` to an external log drain (`workers/api/src/middleware/access.ts:86-93`), `logAccess` spreads whatever fields it is given including a free-form `meta` (`src/lib/log.ts`), an unmatched route logs the raw request path, and `client_error` logs the browser's message and stack verbatim (`src/internal/stats.ts:132-144`). Nothing tests that health-derived values, window times or device names stay out of logs, databases, outbound calls and file names. This issue builds the scanner and its synthetic sentinels, puts every log line behind a field allow-list, truncates the IP on consumer routes, and gives later issues a registry where each adds the outputs it creates. Done means the scan fails on a planted leak in every supported encoding and passes on the current surface after the logging changes.

**Routes**

- none

**Files and components**

- workers/api/test/leak/sentinels.mjs (new): the sentinel constants and a seeded fixture generator
- workers/api/test/leak/scan.mjs (new): `scan(captures)` where a capture is `{name, kind: 'log'|'http_out'|'d1_dump'|'r2_list'|'r2_object'|'mail'|'analytics'|'workflow'|'url'|'filename', content}`; searches every sentinel in every encoding
- workers/api/test/leak/registry.mjs (new): one entry per output a merged issue produces: `{issue, name, kind, capture()}`
- workers/api/test/leak.scan.test.mjs (new, node --test) and a job step in the REL-003 `wrangler dev` smoke that captures Worker stdout, mock outbound calls, a local D1 export and the local R2 listing, then runs the scan
- workers/api/scripts/leak_scan.mjs (new): the same scan as a CLI over a directory of captures, for REL-510b in staging
- workers/api/src/lib/log.ts: `LOG_FIELDS` allow-list per message type; `logEvent(msg, fields)`; `logAccess` and `logError` drop any key not on the list and count it; under `LOG_STRICT=1` (tests) an unknown key throws; `meta` removed
- workers/api/src/middleware/access.ts: `route` is the matched route template or the literal `(unmatched)`, never `c.req.path`; on consumer routes `ip` is truncated and `user_id` is not written; maker routes unchanged
- workers/api/src/lib/ip.ts (new): `truncateIp` — IPv4 to /24, IPv6 to /48
- workers/api/src/lib/surface.ts: `CONSUMER_API_PREFIXES` (shared with REL-607a; created by whichever lands first)
- workers/api/src/internal/stats.ts: `client_error` goes through `logEvent`; for reports from consumer pages only `name`, scrubbed stack frames (file, line, column) and the short `page` id are kept, not `message`
- workers/api/client/lib/clientErrors.ts: on consumer pages send `{name, frames, page}` instead of `message` and `stack`
- workers/api/src/lib/sentry.ts and src/index.ts `onError`: no `user_id` and no error message text for consumer routes; error code and frames only
- workers/api/test/log.allowlist.test.mjs (new) and test/console.calls.test.mjs (new): no `console.log|warn|error(` in `src/**` outside `lib/log.ts` and a checked-in legacy list

**API contract**

- none — no endpoint is added. Observable change: log lines for all routes pass an allow-list, and for routes under `CONSUMER_API_PREFIXES` the access line has a truncated `ip` and no `user_id`

**Data contract**

- Sentinels (all synthetic): sample value `987.654321` placed at fixed positions in the fixture series; a recipe fragment of eight consecutive 16-bit points with a fixed pattern; window start epoch `1234567890`; device label `ZZ-SENTINEL-WATCH-7Q`; provider label `zz-sentinel-provider`. Reserved for later issues to register: kept number and preview number (REL-303), email `leak.sentinel@example.com` and postal line `1 Sentinel Canary Way` (REL-103, REL-402), link and access tokens `tok_SENTINEL_…` (REL-203, REL-405)
- Encodings searched for each sentinel: plain text, the number with 2 to 6 decimals, JSON number arrays, hex, base64 and base64url of the bytes, and for the epoch also the first 7 digits, the ISO date `2009-02-13`, and `23:31`
- Access line allow-list: `ts`, `level`, `msg`, `request_id`, `route`, `method`, `status`, `latency_ms`, `surface` (`maker`|`consumer`), `ip`, `user_id` (maker only), `error_code`, `error_frames`. Consumer routes log no account id; requests are correlated by `request_id`
- Other message types each get their own list in `LOG_FIELDS` (`client_error`, `uptime`, `analytics_event`, `alert`, cron messages); a new log message cannot ship without one
- IP truncation: `203.0.113.77` becomes `203.0.113.0`; `2001:db8:1234:5678::1` becomes `2001:db8:1234::`
- Registry rule: an issue that adds a table, an R2 prefix, an outbound client, a mail template, an analytics event, a file name or a URL parameter adds a registry entry and a journey step that exercises it with sentinel fixtures; its acceptance includes 'the leak scan passes with my entry'. First entries here: Worker logs, `client_error` reports, maker D1 dump, R2 listing
- Fixtures are generated from a seed by `sentinels.mjs`; no recorded or real data exists in the repository
- No table, key or secret. Var: `LOG_STRICT` (tests only)

**Migration** None. Logging code, tests and one CI step. The external log drain (configured in the dashboard, `workers/api/wrangler.toml:194-207`) keeps receiving lines; they have fewer fields.

**Rollback** Revert the commit. If dropped fields are needed during an incident, the allow-list is one object in `src/lib/log.ts` and can be widened in a reviewed change; the strict mode is test-only, so production never throws on an unknown field.

**Acceptance tests**

- Unit (fails today): a request to `/v1/nope/ZZ-SENTINEL-WATCH-7Q` produces an access line whose `route` is `(unmatched)` and which the scan passes; today `route` falls back to the raw path and contains the sentinel
- Unit (fails today): a request under a consumer prefix with `cf-connecting-ip: 203.0.113.77` logs `ip: '203.0.113.0'` and no `user_id`; with `2001:db8:1234:5678::1` it logs `2001:db8:1234::`; the same request to `/v1/projects/mine` logs the full address as before
- Unit (fails today): `logAccess` and `logEvent` called with an extra field `window_start: 1234567890` emit a line without it and increment the dropped-field counter; with `LOG_STRICT=1` the call throws
- Smoke (fails today): a consumer-page error report containing `987.654321` and `ZZ-SENTINEL-WATCH-7Q` in its message results in a `client_error` line with neither; the scan over captured stdout passes
- Unit, scanner self-test: a capture containing each sentinel as plain text, as hex, as base64, as a JSON number array and (for the epoch) as `2009-02-13` is reported with the capture name and encoding; a clean capture passes; the test fails if any encoding goes undetected
- Unit (fails today): `test/console.calls.test.mjs` finds no direct `console.*` call in `workers/api/src/**` outside `lib/log.ts` and the legacy list; adding one in a new file fails the test
- Smoke: the CI job runs the registered journeys with sentinel fixtures against `wrangler dev`, captures stdout, mock outbound calls, the local D1 export and the R2 listing, and the scan reports zero findings; the job prints the registry table (issue, output, kind)
- Unit: regenerating the fixtures with `sentinels.mjs` reproduces the committed fixture files byte for byte

**External decisions and dependencies**

- None blocks the start
- Whether the external log drain is actually configured, and where it stores data, is unverified (REL-609 reports it); the scan covers what the Worker emits, not what the drain retains
- D12 (logs kept 7 days) is the retention this harness assumes for anything that does reach a log

**Design** none

**Evidence** Infra audit section 2, 'Logging risks' (raw IP and `user_id` on access lines to an external drain; `client_error` logs page, stack and user agent; the error tracker is PII-minimal), read from source, first-hand. Critic findings privacy 13 (the method: sentinel fixtures, every outbound call captured, D1 dump, R2 listing, logs, analytics), coverage 12 and privacy 12 (extend the scan to numbers, tokens, emails, addresses, URLs and error reports), ordering 10 (split into a wave-1 harness and a final gate). Workers Logs retention of 7 days is grade A (Cloudflare docs). 'A hash is not anonymisation' is a grade C legal reading used only as a design rule: scan for derived numbers as well as raw values.

**Notes** 1. The plan names three sentinels (sample values, window time, device label); the reserved ones are listed so later issues extend one registry instead of inventing their own, and they are not required to pass here. 2. Dropping the error message on consumer routes costs debugging detail; typed error codes must therefore exist for consumer handlers from REL-101 onward. 3. Rate-limit keys in KV still contain the raw IP (`rl:{key}:{window}`, `cerr:{minute}:{ip}`) with TTLs of 90 seconds to one window; they are not log lines and are left unchanged, but REL-510b should list KV keys as a scanned output. 4. REL-607a changes the same `client_error` path (URL scrub); land the two in sequence. 5. `/v1/connect/:provider/...` would write a provider name into `route` on every access line next to an IP; the critic asked for the provider to move out of the path or for the scan to exempt it. That is REL-203's decision; the route allow-list here takes templates only, so the template `/v1/connect/:provider/start` is what gets logged.

### REL-604a · Allow-listed analytics emitter (the plan's 14 conversion events) and alert plumbing; fix the uptime probe target

**Priority** P0 · **Owners** API, OPS · **Depends on** REL-003

There is no product analytics (the old tag is disabled in `_data/general_settings.yml`), the only alert is the uptime probe posting to Slack, cron failures only `console.error` (`workers/api/src/index.ts:354-381`), and the third probe target `https://generatedart.com/projects/genesis/` is not a route in this repository, so it can never succeed (`workers/api/wrangler.toml:191`; infra audit section 1). This issue adds one emitter that accepts only the 14 events in the plan with closed, enumerated properties, a small endpoint for the three events that happen in the browser, an `alert()` helper with a mock sink, and a probe target that exists. Done means an unknown event, property or value is rejected before it reaches the sink, alerts for cron failures are delivered or loudly unrouted, and the probe checks a real page.

**Routes**

- none (the browser calls `POST /v1/events` from `/make/`; no page is added)

**Files and components**

- workers/api/src/analytics/events.ts (new): the registry — event name, allowed property names, allowed values per property, and whether the browser may send it
- workers/api/src/analytics/emit.ts (new): `emit(env, event, props)`; validates against the registry, then writes to the sink; unknown input throws under `LOG_STRICT=1` and is dropped and counted otherwise
- workers/api/src/analytics/sinks.ts (new): Analytics Engine sink (`env.ANALYTICS.writeDataPoint`) and a mock sink that records datapoints for tests and CI
- workers/api/src/analytics/handlers.ts (new): `eventsHandler` for `POST /v1/events`
- workers/api/client/lib/events.ts (new): `track(event, props)` using `fetch` with `credentials: 'omit'` and `keepalive`
- workers/api/src/lib/alerts.ts (new): `alert(env, {key, severity, summary, fields})` — Slack webhook post lifted from `postSlack` in `src/lib/uptime.ts:99-108`, per-key mute in the `RATE_LIMIT` KV as `uptime:mute:{hash}` does today, mock sink under `ALERT_MOCK=1`
- workers/api/src/lib/uptime.ts: use `alert()`; workers/api/src/index.ts: the `scheduled` handler wraps each job and calls `alert()` on failure; mount `POST /v1/events`
- workers/api/wrangler.toml: `[[analytics_engine_datasets]]` binding `ANALYTICS` per environment; `UPTIME_PROJECT_PROBE_URL = "https://generatedart.com/make/"`; staging values
- workers/api/src/types.ts: `ANALYTICS`, `ANALYTICS_MOCK`, `ALERT_MOCK`, `ALERT_WEBHOOK_URL`
- workers/api/scripts/check_prod_config.mjs (shared with REL-110): fail when `ANALYTICS_MOCK` or `ALERT_MOCK` appears in production vars
- workers/api/test/analytics.emit.test.mjs, test/alerts.test.mjs, test/uptime.config.test.mjs (new); a leak-scan registry entry of kind `analytics` (REL-510a)
- docs/release/alerts.md (new, OPS): where alerts go, who receives them, the staging drill steps

**API contract**

- POST /v1/events — auth: none; cookies are ignored and the client sends none; `Origin` must be in `ALLOWED_ORIGINS`; limit of 60 a minute per truncated IP through `checkRateLimit` (`src/lib/rateLimit.ts`) — request: `Content-Type: application/json`, at most 512 bytes, `{event, props}` where `event` is one of `entry_path_chosen`, `window_selected`, `render_completed` — response: 204, no body, no `Set-Cookie` — errors: 400 `unknown_event`, 400 `invalid_props` (unknown property or value; nothing is recorded), 403 `origin_forbidden`, 413 `payload_too_large`, 415 `unsupported_media_type`, 429 `rate_limited`
- INTERNAL `emit(env, event, props)` — called by later issues for the server-side events (`provider_auth_result` REL-203, `piece_kept` REL-305, `account_upgraded` REL-103, `proof_approved` REL-308, `checkout_started` REL-403, `payment_result` REL-404, `order_shipped` / `order_delivered` / `order_issue` REL-503 and REL-506a, `connection_revoked` REL-207, `piece_deleted` REL-305)
- INTERNAL `alert(env, {key, severity, summary, fields})` — returns `sent`, `muted` or `unrouted`; `fields` pass the log allow-list from REL-510a

**Data contract**

- Event registry, exactly the plan's list: `entry_path_chosen {path: connect|import|sample}`; `provider_auth_result {result: granted|partial|denied|error|expired|not_invited}`; `window_selected {source_class: connect|import|sample, coverage_band: full|most|partial|sparse}`; `render_completed {style: flow|pigment|diffuse|light|geo|type}`; `piece_kept {}`; `account_upgraded {method: email_code|passkey}`; `proof_approved {}`; `checkout_started {sku, currency}` (values must exist in the catalogue); `payment_result {result: paid|pending|declined|expired|abandoned|unfulfillable}`; `order_shipped {}`; `order_delivered {}`; `order_issue {type: address|supplier_hold|damage|not_received|other}`; `connection_revoked {}`; `piece_deleted {}`
- Never accepted as a property: a value, a window time, a device or provider name, a piece or order id, an account id, a session key, an IP, a user agent, free text or a number
- Datapoint layout in the Analytics Engine dataset `ga_events`: `indexes = [event name]`, `blobs = [event name, then property values in registry order]`, `doubles = [1]`. The index is never tied to a session or account
- Analytics Engine is adaptively sampled and keeps three months of data (grade A), so it serves funnels only; order counts for reconciliation come from D1 (REL-407b)
- Alert payload: `key`, `severity` (`page`|`warn`), `summary` from a fixed template, and allow-listed `fields`; no email, address, artwork input or free text from a request. Mute: KV key `alert:mute:{sha256(key) first 16 hex}` with a 5-minute TTL in `RATE_LIMIT`
- Secrets and vars: `SLACK_WEBHOOK_URL` (exists), optional `ALERT_WEBHOOK_URL`; `ANALYTICS_MOCK`, `ALERT_MOCK` (CI and local only; must be absent in production)
- No D1 table. No cookie

**Migration** None in D1. Configuration: add the `ANALYTICS` dataset binding in each environment and change `UPTIME_PROJECT_PROBE_URL` in `[env.production.vars]`.

**Rollback** Revert the commit; `POST /v1/events` disappears and the client `track()` calls fail silently by design. The probe target is a single var: restoring the old value restores the permanent failure, so on rollback set the var to an empty string (the code skips the third probe when it is unset) instead of the old URL. Datapoints already written expire with the dataset's retention.

**Acceptance tests**

- Unit (node --test): `emit` with `piece_kept` and an extra property `piece_id`, and `emit` with the event name `made_up`, both throw under `LOG_STRICT=1` and write nothing to the mock sink
- Unit: the registry's event names equal the 14 names in the plan, in a snapshot; every property is a closed list of strings; a registry entry with a free string or number type fails the test
- Smoke (`wrangler dev`, mock sink): `POST /v1/events` with `{event:'entry_path_chosen', props:{path:'import'}}` returns 204 and the sink holds one datapoint with index `entry_path_chosen` and blobs `['entry_path_chosen','import']`; sending the same request with a consumer cookie attached produces an identical datapoint and no `Set-Cookie`
- Smoke: a body with an extra property `t: 1234567890`, or with `path: 'ZZ-SENTINEL-WATCH-7Q'`, returns 400 and the sink stays empty; the REL-510a scan over the mock sink output passes
- Smoke: the 61st request in a minute from one address returns 429; a request with `Origin: https://evil.example` returns 403; `{event:'payment_result'}` from the browser returns 400 `unknown_event`
- Unit with a fake fetch: `alert()` posts once, a second call with the same key inside the mute window returns `muted` and posts nothing; the posted body contains only allow-listed fields; with no webhook configured it returns `unrouted` and logs one error-level `alert_unrouted` line (today the Slack post returns silently)
- Unit (fails today): with the frozen-pin audit stubbed to throw, the `scheduled` handler for `0 4 * * *` produces exactly one alert with key `cron:frozen_audit` and still runs the two prune jobs
- Unit plus manual: `test/uptime.config.test.mjs` requires the path of `UPTIME_PROJECT_PROBE_URL` in `[env.production.vars]` to exist as a page in the built `_site` (fails today for `/projects/genesis/`); OPS runs one staging drill with a deliberately bad probe URL, records the single Slack message, and restores the var

**External decisions and dependencies**

- None blocks the start
- OPS and owner: which channel receives alerts and who is on it (`SLACK_WEBHOOK_URL` is a secret name only today; whether it is set in production is unverified, REL-609)
- Whether an event dataset outside the EU-jurisdiction stores is acceptable is part of D11's per-system location table; the events carry no personal data by construction, which is the argument put to counsel in REL-004c

**Design** none

**Evidence** Infra audit sections 1 and 3 (uptime probe target that cannot resolve, cron failures only logged, alerting limited to uptime-to-Slack; first-hand) and routes audit finding (d) item 6. The plan's 'Conversion events' list is binding for names. Critic findings ordering 10 (emitter needed by wave-3 screens), privacy 13 (allow-list test, no index tied to a session). Analytics Engine limits, sampling and retention: grade A (Cloudflare docs). Whether `writeDataPoint` records anything under local `wrangler dev` is grade C, which is why a mock sink is specified.

**Notes** 1. `POST /v1/events` is not named in the plan. It is needed because `entry_path_chosen`, `window_selected` and `render_completed` happen in the browser before any other server call exists; if the owner prefers no browser-to-server call before Keep, those three events are dropped instead and the plan's event list shrinks. 2. The plan gives properties for only four events; the `result`, `path`, `style` and `type` enumerations above are proposals, kept to closed lists. 3. `provider_auth_result` carries no provider name because the plan forbids device names and there is one provider in v1. 4. The probe is the Worker probing itself and the site; an outage of the Worker runtime silences it. An external monitor belongs to REL-604b. 5. The health route is `/health`, not `/v1/health` (`src/index.ts:137`); probe and runbook must use the former. 6. `scripts/check_prod_config.mjs` is created by whichever of REL-110 and REL-604a lands first.

## Wave 2

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-102 | P0 | Guest session and drafts | REL-101 | API, WEB | B1: keep, otherdevice |
| REL-103 | P0 | Email code sign-in and guest upgrade | REL-101, REL-110 | API, WEB | B1: code (default, wrong, expired, locked), returned |
| REL-302 | P0 | Consent events | REL-101, REL-202 | API, WEB | B2: consent (default, declined), receipt; B1: keep (default, noconsent) |
| REL-303 | P0 | Server derivation at Keep | REL-301, REL-302 | API | B3: kept, render (preview-number label) |
| REL-305 | P0 | Pieces: kept artwork records with encrypted recipe storage | REL-102, REL-303, REL-304 | API | B3: saving (saving, failed, offline), kept, delete (confirm, deleted); B1: example |
| REL-109 | P0 | Account pages | REL-103, REL-302 | WEB | B1: account (default, empty), privacy (default, withdrawn, deleteconfirm, liveorder), code, otherdevice; B2: receipt |

### REL-102 · Guest session and drafts

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-101

Today `/make/` keeps all state in one in-memory object `S` (`workers/api/client/make.ts:201-213`), so reload, Back or sign-in loses the piece, and no guest or consumer session exists (backend audit sections 3 and 8). Done means a visitor on an own-data path gets a guest consumer session from `POST /v1/session/guest`, the server keeps a draft row holding entry path, style and step only, and the recipe draft lives in IndexedDB in that browser with a visible 'Clear this device' control. A reload restores the same piece with no health-derived byte in any request, and a `/make/` link opened in another browser before Keep shows 'Return to your original tab' instead of a blank piece.

**Routes**

- /make/ (hydrates from the local draft on load; keeps `?d={draft_id}` in the URL with `history.replaceState`; step changes use `history.pushState` so Back moves one step; 'Clear this device' control; other-device state)

**Files and components**

- workers/api/src/consumer/session.ts (new: `createGuestSessionHandler`, `getSessionHandler`)
- workers/api/src/consumer/drafts.ts (new: put, get and delete handlers with a strict body parser that rejects unknown keys)
- workers/api/src/db/consumer/drafts.ts (new: queries for the `drafts` table)
- workers/api/src/lib/turnstile.ts (new: `verifyTurnstile(env, token, {action, hostname})`; shared with REL-103)
- workers/api/src/lib/rateLimit.ts (reuse `checkRateLimit` unchanged; it is a non-atomic KV counter, which is acceptable for throttling)
- workers/api/src/index.ts (mount the five routes behind `requireConsumer` and the Origin check from REL-101)
- workers/api/src/types.ts (Env: `TURNSTILE_SECRET_KEY`, `TURNSTILE_SITE_KEY`, `TURNSTILE_MOCK`, `CONSUMER_GUEST_ENABLED`)
- workers/api/wrangler.toml and workers/api/.dev.vars.example (declare the vars; `TURNSTILE_MOCK` follows the existing opt-in mock convention of `RENDER_MOCK` and must be absent in production)
- workers/api/migrations-consumer/<next>_drafts.sql and <next>_drafts.down.sql (new; directory and numbering as set by REL-002)
- workers/api/client/consumer/draft-store.ts (new: IndexedDB wrapper for database `ga-make`)
- workers/api/client/consumer/session.ts (new: `ensureGuest()`; renders the Turnstile widget explicitly and only when a session is needed)
- workers/api/client/consumer/other-device.ts (new: the 'Return to your original tab' state; REL-109 mounts the same module on `/account/`)
- workers/api/client/make.ts (replace memory-only `S` with hydrate-on-load and write-on-change; write step and draft id to the URL)
- make/index.html (Clear this device control, `role=status` region, Turnstile container)
- workers/api/test/consumer.session.test.mjs (new) and a Playwright spec in the REL-003 harness
- workers/api/scripts/smoke_api.mjs (add guest-session and draft cases)

**API contract**

- POST /v1/session/guest — auth: none; Origin check from REL-101 — request `{turnstile_token}` (strict; Turnstile action `guest_session`, hostname must equal the site host) — 201 `{account:{id,kind:'guest'},session:{expires_at}}` with `Set-Cookie: __Host-ga_c=<opaque>; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`; when a valid consumer cookie is already presented it returns 200 with the same account and creates nothing; `Cache-Control: no-store`; never creates a maker `users` row or a token grant — errors: 400 `invalid_body`, 403 `turnstile_failed`, 403 `origin_forbidden`, 429 `rate_limited` with `Retry-After` (10 per hour per IP prefix), 503 `turnstile_unconfigured` (secret missing: fail closed), 503 `guest_unavailable` (flag off)
- GET /v1/session — auth: consumer cookie — no body — 200 `{account:{id,kind},has_email}` with `Cache-Control: no-store` — errors: 401 `unauthenticated`
- PUT /v1/drafts/current — auth: `requireConsumer` (guest or member); Origin check — request `{draft_id (UUID v4 made in the browser), entry_path: 'connect'|'import'|'sample', style_id, step: 1..5}`; body limit 1 KB checked on Content-Length before parsing; any other key is rejected — 200 `{draft:{draft_id,entry_path,style_id,step,updated_at,expires_at}}`; one row per account, a new `draft_id` replaces the old row — errors: 400 `invalid_body`, 400 `unknown_field`, 400 `unknown_style`, 401 `unauthenticated`, 403 `origin_forbidden`, 413 `body_too_large`, 429 `rate_limited`
- GET /v1/drafts/current — auth: `requireConsumer` — no body — 200 `{draft}` — errors: 401 `unauthenticated`, 404 `no_draft` (also returned for a row past `expires_at`)
- DELETE /v1/drafts/current — auth: `requireConsumer`; Origin check — no body — 204 (idempotent) — errors: 401 `unauthenticated`, 403 `origin_forbidden`

**Data contract**

- Consumer D1 (EU database from REL-002, binding called `CONSUMER_DB` here): table `drafts(account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, draft_id TEXT NOT NULL, entry_path TEXT NOT NULL CHECK (entry_path IN ('connect','import','sample')), style_id TEXT NOT NULL, step INTEGER NOT NULL CHECK (step BETWEEN 1 AND 5), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`. The primary key on `account_id` is the one-draft-per-account constraint. No window, recipe, sample or free-text column.
- `sessions` (table from REL-101): this issue inserts guest rows. The cookie value is 32 random bytes, base64url; only its SHA-256 goes into `sessions.id_hash`. Proposed guest lifetime 30 days, matching D12's draft period.
- `style_id` is validated against the server allow-list of engine styles; until REL-304 fixes that list, the ids are those of `DATA_STYLES` in `workers/api/client/make.ts:47-54` (`flow`, `pigment`, `diffuse`, `light`, `geo`, `type`).
- KV `RATE_LIMIT`: key `rl:guest:{ip_prefix}:{window}` where `ip_prefix` is the /24 (IPv4) or /48 (IPv6) of `cf-connecting-ip`; no full IP in the key.
- Secret `TURNSTILE_SECRET_KEY` (per environment). Vars `TURNSTILE_SITE_KEY` (public), `TURNSTILE_MOCK` (dev and CI only), `CONSUMER_GUEST_ENABLED`.
- Browser IndexedDB: database `ga-make` version 1, object store `draft` keyed by `draft_id`, one record `{draft_id, schema_version, entry_path, is_sample, style_id, step, recipe (at most 600 normalised unitless points), provenance bands, capture time, engine_version, updated_at, expires_at = updated_at + 30 days}`. The raw imported series is not persisted anywhere; it stays in tab memory.
- Never logged: the cookie value, the session id, the Turnstile token. The two request bodies of this issue are added to the REL-510a leak scan.

**Migration** New consumer-database migration `workers/api/migrations-consumer/<next>_drafts.sql` creating `drafts`. Down path `<next>_drafts.down.sql`: `DROP TABLE drafts;` (the table holds no health-derived data, so dropping it loses only step positions). Take a Time Travel bookmark before applying, as REL-002 requires. Migrations `0001`-`0021` and the maker database are not touched.

**Rollback** Set `CONSUMER_GUEST_ENABLED=0`: `POST /v1/session/guest` returns 503 `guest_unavailable` and `/make/` runs on the local draft only, with Keep disabled and the reason written beside it. Then revert the Worker and client deploy and run the down migration. Existing guest sessions simply expire. Local IndexedDB drafts are left in place and age out after 30 days.

**Acceptance tests**

- Playwright (Chromium and WebKit, 1440 and 390 px): import a generated CSV fixture from the REL-003 generator, pick a style, reach the render step, reload. The page returns to the same step with the same style and the canvas matches the pre-reload screenshot within the REL-304 pixel threshold. Fails today because state is memory-only.
- Playwright network capture: from page load, through import and reload, up to but not including the Keep click, no request URL, header or body contains the REL-510a sentinel sample values, the sentinel window epoch, the sentinel device label or the recipe points. The only bodies sent are `{turnstile_token}` and `{draft_id,entry_path,style_id,step}`.
- API fixture test against `wrangler dev` with `TURNSTILE_MOCK=1`: a failing token gives 403 `turnstile_failed` and no row; a passing token gives 201 and a cookie named `__Host-ga_c` with Secure, HttpOnly, SameSite=Lax, Path=/ and no Domain; the D1 `sessions` row holds a hash that is not the cookie value; a second call with the cookie gives 200 and the same account id; the 11th call in an hour from one IP prefix gives 429.
- API fixture test: `PUT /v1/drafts/current` with an extra key (`samples`, `window_start`, `label`) gives 400 `unknown_field` and stores nothing; a 2 KB body gives 413; a valid body is stored and read back by `GET`.
- Playwright with two browser contexts: context B (empty storage) opens the `/make/?d=…` URL copied from context A before Keep. B shows one h1 'Return to your original tab' with focus on it, no canvas and no empty piece, and one action 'Start a new piece'.
- Playwright keyboard-only: activate 'Clear this device'. The `ga-make` database has no records, `GET /v1/drafts/current` returns 404 or 401, the status region announces the result, and a reload shows the entry screen.
- Unit test with a mocked clock: a `drafts` row past `expires_at` reads as 404 `no_draft`; a local record older than 30 days is deleted on page load.
- Handler unit test: without `TURNSTILE_SECRET_KEY` the route returns 503 `turnstile_unconfigured` and writes nothing; a CI config check fails when `TURNSTILE_MOCK` is present under `env.production` in `workers/api/wrangler.toml`.

**External decisions and dependencies**

- REL-004b (owner): guest session lifetime and the 30-day draft period of D12; whether a Turnstile script on `/make/` is acceptable, since it is a third-party request before any consent.
- OPS: create the Turnstile widget for the staging and production hostnames and store the secret per environment.
- REL-101 fixes the names used here on trust: `requireConsumer`, the Origin-check error code, the `accounts` and `sessions` tables. REL-002 fixes the consumer database binding and migrations directory.

**Design** B1: keep, otherdevice

**Evidence** Problem statement: this repository, read directly (grade A): `workers/api/client/make.ts:201-213`, backend audit sections 3 and 8, journey audit section 1. Turnstile behaviour (server-side verification is mandatory; tokens last 300 seconds and are single use; verify action and hostname): Cloudflare documentation, which the plan lists as grade A, but read here as documentation-search excerpts rather than full pages, so REL-004a should re-read it. `__Host-` cookie prefix for session ids (OWASP) and Safari removing script-writable storage after 7 days without interaction (WebKit): grade B, search excerpts; the Safari limit must be stated in the 'Clear this device' help text only after it is re-read. KV rate limiter being non-atomic: repository, grade A.

**Notes** 1) The plan row limits the server draft to path, style and step. The critics also proposed `is_sample` and capture time on the server row, and encrypting the IndexedDB record with a key held in the guest session; neither is in the approved row and neither is specified here. `entry_path='sample'` already carries the sample class. 2) The guest session is created lazily: the sample path never creates one, and an own-data path creates it at the first action that needs the server (here the first draft save; REL-302 moves the first call to the consent step). 3) Turnstile is the one third-party script on `/make/`. REL-607a's CSP must allow it and REL-202's policy page must name it. If the owner wants no third-party script there, the alternative is an edge challenge rule on the route, which was not researched (grade C). 4) The design brief places the other-device screen at `/account/`, but that page is built by REL-109, which comes later; this issue ships the state on `/make/` and REL-109 reuses the module. 5) Deleting expired rows is REL-309's retention job (P1). Until then expired draft rows are ignored on read; they hold only path, style and step. 6) After a reload the visitor can keep the restored piece but must import again to choose a different window, because the raw series is deliberately not persisted. 7) `GET /v1/session` is placed here because the REL-101 row lists no endpoints; drop it if REL-101 ships one.

### REL-103 · Email code sign-in and guest upgrade

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-101, REL-110

Sign-in today is wallet-only: `users.address` is NOT NULL and a search of `workers/api/src` and the migrations for email, guest or magic-link finds nothing (backend audit section 3), and `/connect/` fails with `no_wallet_detected` for a visitor without a wallet (journey audit section 6). Done means `POST /v1/auth/email/start` mails a 6-digit code and `POST /v1/auth/email/verify` turns the current guest into a member, or signs in to the existing member account for that address, in the same tab with one pasteable field. The code is stored only as an HMAC, lasts 10 minutes and allows 5 tries, and the start response is identical for known and unknown addresses.

**Routes**

- /make/ (inline code entry inside the Keep prompt; after success the same piece is still selected and focus returns to Keep)
- /account/ (the same code-entry component; the page itself is built by REL-109)

**Files and components**

- workers/api/src/consumer/emailAuth.ts (new: `startHandler`, `verifyHandler`, `logoutHandler`)
- workers/api/src/consumer/merge.ts (new: `mergeGuestInto(db, guestId, memberId)` as one D1 batch over a registered table list; this issue registers `drafts`, REL-302 and REL-305 add theirs)
- workers/api/src/db/consumer/emailChallenges.ts (new)
- workers/api/src/lib/turnstile.ts (shared with REL-102; whichever issue merges first creates it)
- workers/api/src/lib/rateLimit.ts (reuse `checkRateLimit` for the approximate throttles)
- REL-110 mail adapter: register template `sign_in_code` in text and HTML; tests use its mock transport
- workers/api/src/index.ts (mount the three routes with the Origin check from REL-101)
- workers/api/src/types.ts, workers/api/wrangler.toml, workers/api/.dev.vars.example (`EMAIL_CODE_KEY`, `CONSUMER_EMAIL_SIGNIN`)
- workers/api/migrations-consumer/<next>_email_challenges.sql and .down.sql (new)
- workers/api/client/consumer/code-entry.ts (new: one `<input inputmode="numeric" autocomplete="one-time-code">` with a `<label>`, a Verify button, a Resend button with the wait written as text, and `role=alert` messages for the wrong, expired and locked states)
- workers/api/client/make.ts and make/index.html (mount the component in the Keep prompt; restore focus to Keep)
- workers/api/test/consumer.emailauth.test.mjs (new) and a Playwright spec
- workers/api/scripts/smoke_api.mjs (add start, verify and logout cases)

**API contract**

- POST /v1/auth/email/start — auth: none required; a guest consumer session, if presented, is bound to the challenge; without a session a Turnstile token (action `email_start`) is required; Origin check — request `{email, turnstile_token?}` (strict) — 202 `{challenge_id, expires_in: 600, resend_after: 60}` with `Cache-Control: no-store` for every syntactically valid address, whether known, unknown, suppressed by bounce handling or over its per-address cap; the handler does the same database work on every path and sends the mail in `ctx.waitUntil` after the response — errors: 400 `invalid_email`, 400 `unknown_field`, 403 `turnstile_failed`, 403 `origin_forbidden`, 409 `already_signed_in` (the caller already holds a member session), 429 `rate_limited` with `Retry-After` (per session and per IP prefix only, never per address), 503 `auth_unconfigured` (`EMAIL_CODE_KEY` missing or shorter than 32 bytes: fail closed), 503 `signin_unavailable` (flag off)
- POST /v1/auth/email/verify — auth: none or the guest session that started the challenge; Origin check — request `{challenge_id, code}`; spaces and hyphens are stripped, then the code must match six digits — 200 `{account:{id,kind:'member'}, upgraded, merged}` with a new `__Host-ga_c` value (the old session row is revoked) and `Cache-Control: no-store` — errors: 400 `invalid_code` (wrong code, unknown or already used challenge, or a different session than the one bound), 410 `code_expired`, 429 `too_many_attempts` (after 5 counted tries; the challenge stays dead), 403 `origin_forbidden`, 503 `auth_unconfigured`
- POST /v1/session/logout — auth: consumer cookie, optional; Origin check — no body — 204; the session row is revoked and the cookie cleared — errors: 403 `origin_forbidden`

**Data contract**

- Consumer D1: table `email_challenges(id_hash TEXT PRIMARY KEY, account_id TEXT NULL REFERENCES accounts(id) ON DELETE CASCADE, purpose TEXT NOT NULL CHECK (purpose IN ('sign_in')), email_norm TEXT NOT NULL, code_hmac TEXT NOT NULL, key_version INTEGER NOT NULL DEFAULT 1, attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, consumed_at INTEGER NULL)`; index `(email_norm, created_at)`. `id_hash` is the SHA-256 of a random 128-bit `challenge_id`. The row is deleted on success and on lock; expired rows are ignored on read. The `purpose` column lets REL-105 reuse the table later.
- Code: six digits from `crypto.getRandomValues` with rejection sampling. Stored value: `code_hmac = HMAC-SHA-256(EMAIL_CODE_KEY, challenge_id || ':' || code)`. The plain code exists only in the outgoing mail.
- Attempt counting is exact and happens before comparison: `UPDATE email_challenges SET attempts = attempts + 1 WHERE id_hash = ? AND consumed_at IS NULL AND attempts < 5 AND expires_at > ?`; a comparison runs only when that statement changed one row. The HMAC comparison is constant time.
- Address normalisation: trim, lower-case, NFC, at most 254 characters, exactly one `@`. No provider-specific rewriting.
- State transitions at verify, in one D1 batch: (a) address not in `identities`: insert `identities(type='email', subject=email_norm)` for the current account (table and `UNIQUE(subject)` from REL-101), set `accounts.kind='member'`, keep the account id, `upgraded=true`. (b) address belongs to another account M: run `mergeGuestInto(guest, M)`, which re-points the registered tables (the guest's draft replaces M's older draft), delete the empty guest account, bind the new session to M, `merged=true`. (c) no guest session: create a member session for the existing or new account. Members never receive the maker signup token grant.
- Throttles through `checkRateLimit` (approximate by design): `rl:email_start:s:{account_id}` 1 per 60 s and 5 per hour; `rl:email_start:ip:{ip_prefix}` 20 per hour; `rl:email_start:e:{first 32 hex of HMAC(EMAIL_CODE_KEY, email_norm)}` 5 per hour and 10 per day. Over the per-address cap the response is still 202 and no mail is sent. Worst case against one address is 10 challenges a day times 5 tries.
- Secret `EMAIL_CODE_KEY` (32 random bytes, per environment). Var `CONSUMER_EMAIL_SIGNIN`.
- Mail template `sign_in_code`: the code, the 10-minute validity, and one sentence for people who did not ask for it. No link, no artwork input, no account id.
- Browser: `sessionStorage` key `ga.signin` = `{challenge_id, started_at}`, removed on success or expiry.
- Never logged or sent to analytics: the address, the code, `code_hmac`, `challenge_id`, the cookie. The `account_upgraded` event carries `method: 'email'` only, through the REL-604a emitter.

**Migration** New consumer-database migration `workers/api/migrations-consumer/<next>_email_challenges.sql` creating `email_challenges` and its index. Down path: `DROP TABLE email_challenges;` (rows live at most 10 minutes). The `identities` and `sessions` tables belong to REL-101 and are not altered.

**Rollback** Set `CONSUMER_EMAIL_SIGNIN=0`: `start` returns 503 `signin_unavailable`; existing member sessions keep working and guests stay guests. Revert the deploy and run the down migration. Email identities already created are kept, because removing them would cut members off from their kept pieces; that part of a rollback is forward-only.

**Acceptance tests**

- API fixture test against `wrangler dev` with the REL-110 mock transport: 50 `start` calls for a seeded member address and 50 for a never-seen synthetic address return the same status, the same body keys and the same header set; median response times differ by less than 20 ms; the mock mailbox holds one message per call in both groups.
- After `start`, a dump of `email_challenges` does not contain the six digits read from the mock mailbox and `code_hmac` is 64 hex characters; the captured Worker logs contain neither the address nor the code (added to the REL-510a scan).
- Guest upgrade: a guest with a draft row runs start and verify with the code from the mock mailbox. Result: 200, the same account id now has `kind='member'`, the draft row is unchanged, the cookie value changed, and the old cookie value now gets 401.
- Wrong, locked, expired, reused: five wrong codes give 400 four times then 429 `too_many_attempts`, and the correct code afterwards still fails; with the clock advanced 10 minutes a fresh challenge gives 410 `code_expired`; a consumed code gives 400. Ten parallel wrong verifies leave `attempts` at 5 or less and at most five HMAC comparisons run (counter in the test build).
- Merge: a seeded member M owns address E; a new guest G with a draft verifies E. The session now belongs to M, G's draft row is M's, the G account row is gone, and `identities` still has one row for E.
- Throttles: the 6th `start` in an hour for one address returns 202 and the mock mailbox shows no 6th message; the 21st `start` in an hour from one IP prefix returns 429 with `Retry-After`.
- Playwright keyboard-only at 1440, 390 and 320 px in Chromium and WebKit, synthetic address `visitor@example.com`: pasting `123 456` style input into the single field is accepted; a wrong code shows a `role=alert` message and keeps focus in the field; after success on `/make/` no navigation happened, the canvas still shows the piece (screenshot compare) and focus is on Keep.
- Handler unit test: without `EMAIL_CODE_KEY` the `start` route returns 503 `auth_unconfigured`, inserts nothing and sends nothing.

**External decisions and dependencies**

- REL-110 and REL-004b (owner): sending subdomain, From address and whether a beta mail provider is acceptable. Sign-in codes are time-critical on a new sending domain.
- REL-004b (owner): member session lifetime. No default is fixed here; REL-101 carries the value.
- REL-004c (counsel): the wording of the code mail and of the sign-in screen is part of the copy review.

**Design** B1: code (default, wrong, expired, locked), returned

**Evidence** Problem statement: this repository (grade A), backend audit section 3 and journey audit section 6. Token rules (random, single use, short expiry, stored hashed, identical message and timing for known and unknown addresses, rate-limit without locking the account): OWASP pages, grade B, search excerpts. A plain hash of six digits being brute-forceable, hence the HMAC: reasoning from the identity research, not a vendor fact. NIST SP 800-63B-4 treating emailed codes as low assurance: grade B. WCAG 2.2 SC 3.3.8 and failure F109 (codes must be pasteable): grade B. Link scanners consuming single-use links, the reason for code-only mail: grade B. The Workers rate-limiting binding being approximate: Cloudflare documentation excerpt. Cloudflare Email Sending being in beta with an unpublished new-account quota: grade B. None of the grade B items is settled until REL-004a re-reads it.

**Notes** 1) `start` does not require an existing guest session, so this issue has no hidden dependency on REL-102; a caller without a session passes Turnstile instead. 2) The identity research also proposed a same-browser link in the mail. The plan row specifies one pasteable field, so the mail carries the code only. 3) Open challenges for one address are not cancelled by a newer `start`; cancelling would let anyone invalidate a victim's code. The per-address caps bound guessing instead. 4) Sign-up and sign-in are one flow, so a code is mailed to any valid address; the only silent cases are the per-address cap and a suppressed address. The screen text must say 'If this address can receive mail, a code is on its way'. 5) The design brief places the `code` screen at `/account/`; that page is REL-109. This issue delivers the component and mounts it in the `/make/` Keep prompt. 6) The merge rule (the guest's draft replaces the member's older draft) is a product choice; the owner can reverse it in REL-004b without schema change.

### REL-302 · Consent events

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-101, REL-202

The only consent structure today is `consent_records` in migration `0021` (`workers/api/migrations/0021_signal_core.sql:109`): no code reads or writes it, it has no policy-version or text-hash column, it requires a wallet `users` row, and it cascades on user delete, so proof of consent would vanish with the account (backend audit sections 4 and 8). Done means an append-only `consent_events` log in the consumer database under a random principal id, for the purposes `make_artwork`, `keep_recipe` and `print_and_send_to_printer`, each event recording the policy version, the hash of the text shown and the 18+ self-declaration. A receipt with recipients and retention is shown on screen and can be downloaded at once, is mailed once an address exists, and withdrawal is one request; a gate helper returns 403 where a purpose is missing.

**Routes**

- /make/ (consent step before import or connect; Keep prompt checkbox for `keep_recipe`; receipt shown inline with a download link)
- /account/privacy/ (consent list, receipt view and withdraw; the page is built by REL-109 on these endpoints)

**Files and components**

- workers/api/src/consent/handlers.ts (new: texts, create, list, receipt, withdraw)
- workers/api/src/consent/gate.ts (new: `requireConsent(purpose)` middleware returning 403 `consent_required`; used by REL-305, REL-203 and the proof, quote and order routes)
- workers/api/src/consent/texts.ts (new: versioned consent texts with recipients and retention per purpose; the text hash is computed from exactly what `GET /v1/consents/texts` serves)
- workers/api/src/consent/receipt.ts (new: builds the receipt from an event and its text; fixed key allow-list)
- workers/api/src/db/consumer/consents.ts (new)
- workers/api/src/consumer/merge.ts (register `consent_principals` in the REL-103 merge list)
- REL-110 mail adapter: register template `consent_receipt`; called when an event is created for an account with an email identity and from the REL-103 upgrade hook
- workers/api/src/index.ts (mount routes with `requireConsumer` and the Origin check)
- workers/api/migrations-consumer/<next>_consent_events.sql and .down.sql (new)
- workers/api/client/consumer/consent.ts (new: consent panel with a real, unticked checkbox per purpose, the 18+ checkbox, and the disabled-with-reason Continue button)
- workers/api/client/consumer/consent-receipt.ts (new: receipt view and download link)
- workers/api/client/make.ts and make/index.html (consent step container; import and connect controls stay disabled until `make_artwork` is given)
- workers/api/test/consumer.consent.test.mjs (new) and a Playwright spec

**API contract**

- GET /v1/consents/texts?locale=en — auth: none — no body — 200 `{policy_version, age_statement:{text,text_hash}, texts:[{purpose, title, body, text_hash, data_categories, sensitive, recipients:[{role,name}], storage, retention, withdraw}]}` — errors: 400 `unknown_locale`
- POST /v1/consents — auth: `requireConsumer` (guest or member); Origin check — request `{purpose, policy_version, text_hash, age_18: true, locale}` (strict; any other key is rejected) — 201 `{consent:{id,purpose,state:'given',created_at}, receipt:{…}}`; when the latest event for that principal and purpose is already `given` with the same `text_hash` it returns 200 with the existing record and writes nothing — errors: 400 `invalid_body`, 400 `unknown_field`, 400 `unknown_purpose`, 401 `unauthenticated`, 403 `origin_forbidden`, 409 `stale_consent_text` (version or hash is not the current one), 422 `age_declaration_required`, 429 `rate_limited`
- GET /v1/consents — auth: `requireConsumer` — no body — 200 `{consents:[{id,purpose,state:'given'|'withdrawn',given_at,withdrawn_at,policy_version}]}` with `Cache-Control: no-store` — errors: 401 `unauthenticated`
- GET /v1/consents/:id/receipt — auth: `requireConsumer` and the event must belong to the caller's principal — optional `?format=text` — 200 JSON receipt, or `text/plain` with `Content-Disposition: attachment; filename="consent-receipt.txt"`; `Cache-Control: no-store` — errors: 401 `unauthenticated`, 404 `not_found` (also for another account's event)
- POST /v1/consents/:id/withdraw — auth: `requireConsumer` and owner; Origin check — no body — 200 `{consent:{id,purpose,state:'withdrawn',withdrawn_at}, effects:[…]}`; repeating it returns the same 200 and writes nothing — errors: 401 `unauthenticated`, 403 `origin_forbidden`, 404 `not_found`
- Gate contract for other routes (`requireConsent`): 403 `{error:'consent_required', purpose}` when the latest event for the purpose is missing, withdrawn, or from a policy version marked `requires_reconsent`. `POST /v1/pieces` requires `make_artwork` and `keep_recipe`; proof, quote and order creation require `print_and_send_to_printer`; the connect token route requires `make_artwork`.

**Data contract**

- Consumer D1: `consent_principals(id TEXT PRIMARY KEY, account_id TEXT NULL, created_at INTEGER NOT NULL)` with index `(account_id)`. `id` is a random UUID. There is no foreign key to `accounts`, so deleting an account cannot cascade; REL-309 sets `account_id` to NULL instead.
- Consumer D1: `consent_events(id TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES consent_principals(id) ON DELETE RESTRICT, purpose TEXT NOT NULL CHECK (purpose IN ('make_artwork','keep_recipe','print_and_send_to_printer')), event_type TEXT NOT NULL CHECK (event_type IN ('given','withdrawn')), policy_version TEXT NOT NULL, text_hash TEXT NOT NULL, locale TEXT NOT NULL, age_declared_18 INTEGER NOT NULL CHECK (age_declared_18 = 1), recipients_json TEXT NOT NULL, retention_json TEXT NOT NULL, supersedes_id TEXT NULL REFERENCES consent_events(id), created_at INTEGER NOT NULL)`; index `(principal_id, purpose, created_at DESC)`; unique partial index on `(supersedes_id) WHERE supersedes_id IS NOT NULL`, which makes a second withdrawal a no-op.
- Append-only: triggers `consent_events_no_update` (BEFORE UPDATE) and `consent_events_no_delete` (BEFORE DELETE) raise ABORT. Current state is the latest event per principal and purpose; there is no mutable state column.
- Consumer D1: `consent_receipt_mail(event_id TEXT PRIMARY KEY REFERENCES consent_events(id), sent_at INTEGER NOT NULL)`. The insert claims the send, so each receipt is mailed at most once.
- Receipt keys (allow-list): `receipt_id`, `schema_version`, `issued_at`, `language`, `principal_id`, `controller`, `notice{policy_version,url,text_hash}`, `purpose`, `basis`, `data_categories`, `sensitive`, `collection_method`, `recipients[{role,name}]`, `storage_location`, `retention`, `withdrawal{method,url}`, `event`, `age_declaration`. Recipients are roles with names: hosting, mail, payment provider, print partner. No measured value, window time, device name, piece id, kept number, preview number, email address or IP address appears in an event or a receipt.
- Withdrawal effects: `make_artwork` blocks new imports, connects and keeps, deletes the server draft and tells the client to clear the local draft. `keep_recipe` deletes every kept piece of the account through the REL-305 delete function; pieces tied to a live order follow D13 once orders exist (before production: cancel and refund; in production: finish, then delete after the reprint window) and the response says which applies. `print_and_send_to_printer` blocks new proofs, quotes and orders; existing orders follow D13.
- The maker-database table `consent_records` from migration `0021` is not used and not edited.
- Never logged: `principal_id` next to an account id, receipt bodies, request bodies.

**Migration** New consumer-database migration `workers/api/migrations-consumer/<next>_consent_events.sql` creating `consent_principals`, `consent_events`, `consent_receipt_mail`, the indexes and the two triggers. Down path: drop the triggers, then the three tables. The down path is for staging and for a production database in which the tables are still empty; once real events exist, dropping them destroys proof of consent.

**Rollback** In production the rollback is forward-only: revert the route handlers behind a flag so `POST /v1/consents` returns 503 `consent_unavailable`, which makes every gated route answer 403 and stops Keep, proof and order creation; the tables and their rows stay. In staging, run the down migration. A change of consent text is a new `policy_version`, never an edit of a stored row.

**Acceptance tests**

- API fixture test: a guest with only `make_artwork` calls `POST /v1/pieces` (the REL-305 route, or a test route mounted with `requireConsent('keep_recipe')` if REL-305 is not merged yet) and gets 403 `consent_required` with `purpose: 'keep_recipe'`; after `POST /v1/consents` for `keep_recipe` the same call passes the gate.
- Leak test with REL-510a sentinel fixtures loaded in the browser: the JSON receipt, the text receipt and the mock-mail capture contain none of the sentinel sample values, the sentinel window epoch, the sentinel device label, the preview number or a kept number; a schema test asserts the receipt keys are a subset of the allow-list.
- API fixture test: an old `text_hash` gives 409 `stale_consent_text`; `age_18` false or missing gives 422; an extra key such as `mean_hr` gives 400 `unknown_field`; no row is written in any of the three cases.
- API fixture test: one `POST /v1/consents/:id/withdraw` with no body sets the state to withdrawn, `GET /v1/consents` shows it and the gate returns 403 again; a second call returns 200 and adds no event; the same call from another account returns 404.
- D1 test: a direct `UPDATE` or `DELETE` on `consent_events` aborts with the trigger error; deleting the `accounts` row leaves every `consent_events` row in place and the test then sets `consent_principals.account_id` to NULL without error.
- Mock-mail test: a guest gives two consents (no message captured), then verifies a synthetic address through REL-103; the mock transport holds exactly one `consent_receipt` message per given event, and a later sign-in adds none.
- Playwright keyboard-only at 1440, 390 and 320 px: neither checkbox is pre-ticked; Continue is disabled with the reason written beside it until both are ticked; declining leads to a screen with one next action ('Try an example'); after consent the receipt is on screen with a 'Download receipt' link and focus is on the receipt heading.

**External decisions and dependencies**

- REL-004c (counsel): the consent texts, the lawful-basis wording on the receipt, and whether a text change needs fresh consent. This gates release, not the start of work; staging uses draft texts marked as such.
- REL-004b (owner): controller name and contact, the 18+ wording (the plan lists no engineering default), the length of the reprint window used in the retention line of D12, and the names of the print, payment and mail providers shown as recipients ('named here at launch' until signed).
- REL-202 supplies the consumer health data policy page that the receipt links to.

**Design** B2: consent (default, declined), receipt; B1: keep (default, noconsent)

**Evidence** Problem statement: this repository (grade A), `workers/api/migrations/0021_signal_core.sql:109-122` and backend audit section 8. Receipt field list (ISO/IEC TS 27560, Kantara Consent Receipt), explicit unbundled consent, withdrawal as easy as giving, the 18+ gate, and keeping proof of consent after erasure: all from the privacy research and all grade C (model recall of legal sources, not fetched); they are design inputs for counsel, not settled law. D1 running a batch as one transaction and supporting triggers: Cloudflare documentation (plan grade A) and existing use of triggers in migration `0012`. Supplier name: Prodigi is provisional (grade B, D7); a supplier change needs a new policy version for the print purpose.

**Notes** 1) The plan row says the receipt is 'emailed once an address exists'. That needs the REL-110 adapter and the REL-103 upgrade hook, neither of which is in this issue's dependency list. REL-110 is Wave 1 and REL-103 is in the same wave, so nothing is blocked, but the mail acceptance test can only run once REL-103 is merged. 2) Withdrawal is one request with the consequences written beside the button, not a confirm dialog, to keep it as easy as giving consent; counsel may still ask for a confirm step on `keep_recipe` because it deletes pieces. 3) `make_artwork` cannot be enforced by the server before Keep on the import path, because nothing is sent before Keep (D3, D4). The client disables import and connect until it is given, and the server enforces it at Keep and at the connect token route. 4) The order-related half of the `keep_recipe` and print withdrawal effects is wired by REL-406 and REL-309; this issue ships the hook and the piece deletion. 5) Events store no IP address; if counsel wants stronger proof of who consented, that is a change to this contract.

### REL-303 · Server derivation at Keep

**Priority** P0 · **Owners** API · **Depends on** REL-301, REL-302

Today the number shown in `/make/` is an unsalted 32-bit client hash (`hash32`, `workers/api/client/make.ts:68`), it is written into the download filename `generatedart-<seed>.png` (`make.ts:585`), and the server function `deriveSeed` (`workers/api/src/signals/derive.ts:92`) is called by no route, takes features in physical units and has no configured `SIGNAL_SALT`. Done means the kept number is computed on the server at Keep as HMAC-SHA-256 keyed with `SIGNAL_SALT` over schema version, engine version, style and the recipe bytes; the Keep request schema rejects any field outside its allow-list, including every physical-unit field; shipped sample recipes are recognised on the server and stamped `sample`; and the client number is labelled 'preview' and removed from the filename. The stage fails closed without the salt, and the number appears only in the owner's own piece responses.

**Routes**

- /make/ (client number labelled 'preview, not your kept number' wherever it shows; download filename without a number)

**Files and components**

- workers/api/src/consumer/recipe.ts (new: `parseKeepRequest(input: unknown)` strict validator; modelled on `parseSignal` and `SignalError` in `workers/api/src/signals/shapes.ts:78-109`)
- workers/api/src/consumer/number.ts (new: `canonicalRecipeBytes`, `deriveKeptNumber(salt, input)`, `NUMBER_VERSION = 1`, `SALT_VERSION`; throws `salt_unconfigured` in the same fail-closed style as `workers/api/src/signals/derive.ts:93-102`)
- workers/api/src/consumer/samples.ts and workers/api/src/consumer/sample-recipes.ts (new: `classifySource(points)`; the second file is generated and holds the SHA-256 digests of the shipped sample recipes)
- workers/api/scripts/gen_sample_digests.mjs (new: regenerates the digests from the sample generator the client uses, currently `SIG` in `workers/api/client/art/moments.ts:30`; REL-304 moves samples onto the shared painters)
- workers/api/src/types.ts (add `SIGNAL_SALT` to `Env`; it is missing today), workers/api/.dev.vars.example, workers/api/wrangler.toml (secret name in comments)
- workers/api/src/signals/derive.ts and workers/api/src/signals/features.ts (not imported by any consumer code; left unchanged)
- workers/api/client/make.ts (label at `:392`, `:458`, `:465`, `:485`; filename at `:585` becomes `generatedart-piece.png`) and make/index.html (`data-gen-seed` at `:144`, `data-use-seed` at `:167`)
- workers/api/test/consumer.number.test.mjs (new: known-answer vectors, schema table tests, import-graph guard)

**API contract**

- No route of its own. This issue defines the derivation stage that `POST /v1/pieces` (mounted by REL-305) must run — auth: as that route — request fields accepted by the strict schema: `schema_version` (integer, 1), `engine_version` (must be in the server allow-list), `style_id` (must be in the server allow-list), `capture_t_ms` (integer, 0 or more), `recipe.points_q16` (2 to 600 integers, each 0 to 65535), `provenance.source_class` ('import' or 'connect'), `provenance.signal_kind`, `provenance.duration_band`, `provenance.coverage_band` (enumerations only), plus the preview and idempotency fields owned by REL-305 — result handed to REL-305: `{kept_number (64 lowercase hex), number_version, salt_version, source_class ('sample' when recognised, else the client value), point_count}` — errors surfaced by the route: 400 `unknown_field` (any key outside the allow-list at any depth, for example `bpm`, `mean`, `min`, `max`, `window_start`, `window_end`, `timestamps`, `unit`, `timezone`, `device`, `features`, `samples`, `preview_number`, `is_sample`, `number`), 400 `invalid_recipe`, 400 `unknown_style`, 400 `unsupported_engine`, 400 `unsupported_schema`, 413 `body_too_large` (checked on Content-Length before parsing), 422 `recipe_not_normalised`, 503 `derivation_unconfigured` (salt missing or shorter than 32 characters)
- Response rule for REL-305 and REL-306: `kept_number` is returned only in the body of the owner's `POST /v1/pieces` and `GET /v1/pieces/:id`, with `Cache-Control: no-store`. It is never a path or query parameter, header, filename, R2 key, log field, analytics value, mail field, consent or order receipt field, supplier reference or Workflow parameter.

**Data contract**

- Secret `SIGNAL_SALT`: at least 32 random characters, per environment, set with `wrangler secret put`. It must be backed up by OPS; if it is lost, kept numbers can no longer be recomputed, though pieces still render because the engine does not read the number.
- Canonical message: ASCII `ga-keep-number-v1`, byte 0x00, `schema_version` as uint16 big-endian, `engine_version` as a length-prefixed UTF-8 string, `style_id` as a length-prefixed UTF-8 string, point count as uint16 big-endian, then each point as uint16 big-endian. `kept_number = hex(HMAC-SHA-256(SIGNAL_SALT, message))` through Web Crypto. Points are integers on the wire, so no float rounding rule is needed (the existing `canonicalEncode` rounds to 6 decimals for the same reason, `derive.ts:52-69`).
- Normalisation check: a recipe produced by the client's 2nd-98th percentile scaling (`normalise`, `workers/api/client/make.ts:82-91`) always contains the values 0 and 65535. The server requires `min == 0` and `max == 65535`, otherwise 422 `recipe_not_normalised`. This rejects a raw series sent by mistake, such as integers in beats per minute.
- Sample recognition: SHA-256 over the point bytes only, compared with the generated list in `sample-recipes.ts`. A match sets `source_class='sample'` whatever the client sent. The digest is unsalted because sample series are public synthetic data; no unsalted digest of a visitor's recipe is computed or stored anywhere.
- Columns that store the result (`kept_number`, `number_version`, `salt_version`, `source_class`) belong to `piece_inputs` and `pieces.is_sample` in REL-305. This issue adds no table.
- Client preview number: stays the 32-bit `hash32` value, is always shown with the word 'preview', is never sent to the server (the schema has no field for it) and is not part of any filename.
- The kept number and the preview number of the sentinel fixture are added to the REL-510a scan list. Public ids (piece, order, certificate) are random and never derived from either number.

**Migration** None. No schema change; the result columns are created by REL-305. The maker-database tables `derivations` and `signal_imports` from migration `0021` are not used by the consumer path and are not edited.

**Rollback** Revert the module and the client label change. Because no data is stored by this issue alone, nothing needs restoring. Once REL-305 stores numbers, a change to the message format or the salt is made by adding a new `NUMBER_VERSION` or `SALT_VERSION` and keeping the old secret available, never by rewriting stored numbers.

**Acceptance tests**

- Unit test: `deriveKeptNumber` with a missing salt or a 31-character salt throws `salt_unconfigured`; a handler-level fixture test (with the REL-305 route, or a harness route until it is merged) shows 503 `derivation_unconfigured` with no D1 row and no R2 object written.
- Unit test with committed known-answer vectors (synthetic recipe, test salt): the same input gives the same 64-hex number twice; changing one point by 1, the style, the engine version, the schema version or the salt each gives a different number; two different synthetic series give different numbers.
- Table-driven schema test: each of `bpm`, `mean`, `min`, `max`, `window_start`, `window_end`, `timestamps`, `unit`, `timezone`, `device`, `features`, `samples`, `preview_number`, `is_sample`, `number` added as an extra key gives 400 `unknown_field`; a generated series of integers between 48 and 171 sent as points gives 422 `recipe_not_normalised`; 601 points give 400 `invalid_recipe`.
- Sample test: every shipped sample recipe sent with `source_class: 'import'` comes back stamped `sample`; a generated non-sample recipe does not; CI runs `gen_sample_digests.mjs` and fails if `sample-recipes.ts` differs from its output.
- Leak test in the REL-510a harness, run once REL-305 is merged: keep the sentinel recipe, then search access logs, analytics datapoints, the mock-mail capture, consent receipts, every URL and header the browser sent, the R2 key listing and the downloaded file name for the kept number (full value and any 8-character substring) and for the preview number. The only permitted hit is the JSON body of the owner's piece responses.
- Playwright: at every step of `/make/` where the client number is visible, the same element contains the word 'preview'; the Download control produces a file named `generatedart-piece.png`. Fails today: the filename is `generatedart-<seed>.png`.
- Import-graph test: fails if any file under `workers/api/src/consumer/` or `workers/api/src/consent/` imports `signals/features` or `signals/derive`, so features in physical units cannot enter the consumer path.
- Integration test, run once REL-305 is merged: for a kept synthetic piece, decrypt the stored recipe, recompute the HMAC and compare with the stored number; they are equal.

**External decisions and dependencies**

- OPS (with REL-002): create `SIGNAL_SALT` in staging and production and record where the backup is held.
- REL-004b (owner): confirm D4, in particular that no features in physical units travel and that the number is shown only to the owner.
- REL-304 supplies the final `engine_version` and style allow-lists; until then the lists hold the current `DATA_STYLES` ids from `workers/api/client/make.ts:47-54`.

**Design** B3: kept, render (preview-number label)

**Evidence** All mechanism facts come from this repository, read directly (grade A): `workers/api/client/make.ts:68,82-91,392,447,585`, `workers/api/src/signals/derive.ts`, `workers/api/src/signals/features.ts`, `workers/api/src/types.ts` (no `SIGNAL_SALT`), journey audit section 2 and backend audit section 4. Web Crypto HMAC being available in Workers: Cloudflare documentation (plan grade A, read as search excerpts). The statements that a salted or truncated hash is still personal data and must not be used as a public id come from the privacy research and are grade C (legal sources not fetched); the design treats them as true to stay on the safe side.

**Notes** 1) The plan lists API as the only owner, but labelling the client number and renaming the download touch `workers/api/client/make.ts` and `make/index.html`; a WEB reviewer should take that part, or REL-106 should absorb it. 2) The plan's formula has no capture time, so two captures of one recipe at different capture times share one kept number. If the owner wants one number per capture, add `capture_t_ms` to the message under a new `NUMBER_VERSION`; this spec does not do that. 3) The on-screen form of the kept number (the design kit shows `GA-EXAMPLE-K-0001`) is a REL-306 decision; whatever the form, it is derived from this value and shown to the owner only. 4) Sample recognition is an exact match. It stops client bugs and stale drafts from passing a sample as own data; it does not stop someone who deliberately alters a sample by one point, and that case does no harm because the result is still synthetic. 5) The normalisation check assumes REL-304 keeps percentile clipping to the full range; if the engine changes that, the check must change with it. 6) The minimum salt length here is 32 characters; the existing maker-lane check is 16 (`derive.ts:93`). 7) Comments in `derive.ts` and migration `0021` still describe the seed as public and mintable. They belong to the unused maker-lane code and are left alone here; REL-611 should remove or correct them.

### REL-305 · Pieces: kept artwork records with encrypted recipe storage

**Priority** P0 · **Owners** API · **Depends on** REL-102, REL-303, REL-304

Nothing can be kept today: `/make/` captures are PNG data URLs in tab memory, `derivations` stores only a seed and a digest for a wallet user, the capture upload is project-keyed and its read route is public with a 30-day cache (`workers/api/src/projects/studio.ts:238-351`), and no account-delete or object-delete path exists (backend audit sections 6 and 8). Done means `pieces` and `piece_inputs` tables in the consumer database with no window times, the routes `POST` and `GET /v1/pieces` and `GET` and `DELETE /v1/pieces/:id`, the recipe stored AES-GCM encrypted in the private EU R2 bucket, and every read checked against the owner. Another account gets 404, delete removes the rows and the objects, and a piece stamped as a sample is refused by the guard that proof, quote, order and paid-claim code must call.

**Routes**

- /make/ (Keep calls `POST /v1/pieces`; saving, failed and offline states)
- /pieces/view/ (reads `GET /v1/pieces/:id`; page built by REL-306)
- /pieces/ (reads `GET /v1/pieces`; page built by REL-306)

**Files and components**

- workers/api/src/consumer/pieces/handlers.ts (new: create, list, get, preview, delete)
- workers/api/src/consumer/pieces/crypto.ts (new: `encryptRecipe`, `decryptRecipe` with Web Crypto AES-256-GCM)
- workers/api/src/consumer/pieces/png.ts (new: PNG signature and IHDR check, chunk allow-list that drops text, time and EXIF chunks)
- workers/api/src/consumer/pieces/guard.ts (new: `assertOrderable(db, pieceId, accountId)` throwing `sample_not_orderable`)
- workers/api/src/consumer/pieces/delete.ts (new: `deletePiece`, `deleteAllPiecesForAccount`; called by this route, by REL-302 withdrawal and later by REL-309)
- workers/api/src/db/consumer/pieces.ts (new)
- workers/api/src/consumer/merge.ts (register `pieces` in the REL-103 merge list)
- Reuse: the owner-checked private proxy pattern of `getDatasetItemFileHandler` (`workers/api/src/datasets/handlers.ts:512-533`); the replay-returns-original pattern of render jobs (`workers/api/src/render/handlers.ts:487-490`); the UNIQUE-key claim with race fallback of `applyLedgerEntry` (`workers/api/src/db/tokens.ts:153-245`); `checkRateLimit` (`workers/api/src/lib/rateLimit.ts`)
- REL-303 modules `consumer/recipe.ts`, `consumer/number.ts`, `consumer/samples.ts`; REL-302 `consent/gate.ts`; REL-604a emitter for `piece_kept` and `piece_deleted`
- workers/api/src/index.ts (mount routes), workers/api/src/types.ts and workers/api/wrangler.toml (`PIECE_KEY_V1`, `CONSUMER_KEEP_ENABLED`, the private bucket binding from REL-002, called `CONSUMER_BUCKET` here)
- workers/api/migrations-consumer/<next>_pieces.sql and .down.sql (new)
- workers/api/test/consumer.pieces.test.mjs and workers/api/test/sample-guard.callsites.test.mjs (new); workers/api/scripts/smoke_api.mjs (add piece cases)

**API contract**

- POST /v1/pieces — auth: `requireConsumer` (guest or member); Origin check; `requireConsent('make_artwork')` and `requireConsent('keep_recipe')` — header `Idempotency-Key: <uuid>`; request (limit 3 MB, checked on Content-Length before parsing) `{schema_version, engine_version, style_id, capture_t_ms, recipe:{points_q16}, provenance:{source_class, signal_kind, duration_band, coverage_band}, preview:{png_base64, width, height}, draft_id?}` validated by the REL-303 strict schema — 201 `{piece:{id, status:'kept', is_sample, style_id, engine_version, kept_number, provenance, kept_at, preview_url}}` with `Cache-Control: no-store`; a replay with the same key returns 200 and the same piece; on success the account's `drafts` row is deleted — errors: 400 `unknown_field`, `invalid_recipe`, `unknown_style`, `unsupported_engine`, `unsupported_schema`, `invalid_preview`, `idempotency_key_required`; 401 `unauthenticated`; 403 `consent_required`, `origin_forbidden`; 409 `idempotency_conflict` (same key, different derived number), `piece_limit`; 413 `body_too_large`; 422 `recipe_not_normalised`; 429 `rate_limited`; 503 `derivation_unconfigured`, `storage_unconfigured`, `keep_unavailable`
- GET /v1/pieces — auth: `requireConsumer` — query `?cursor=` — 200 `{pieces:[{id, is_sample, orderable, style_id, engine_version, kept_at, preview_url}], next_cursor}`; only the caller's pieces with status `kept`; `Cache-Control: no-store` — errors: 401 `unauthenticated`
- GET /v1/pieces/:id — auth: `requireConsumer` and owner — no body — 200 `{piece:{id, is_sample, orderable, style_id, engine_version, schema_version, capture_t_ms, kept_number, provenance, kept_at, recipe:{points_q16}, preview_url}}` with `Cache-Control: no-store` — errors: 401 `unauthenticated`; 404 `not_found`, with the same body for an unknown id, another account's piece, and a piece in `saving` or `deleting`
- GET /v1/pieces/:id/preview — auth: `requireConsumer` and owner — no body — 200 `image/png` stream with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff` — errors: 401 `unauthenticated`, 404 `not_found`
- DELETE /v1/pieces/:id — auth: `requireConsumer` and owner; Origin check — no body — 204; a second call returns 404 — errors: 401 `unauthenticated`, 403 `origin_forbidden`, 404 `not_found`; later issues add 409 `live_order` per D13 (REL-406, REL-309)
- Guard contract for later routes: `assertOrderable` returns for an own-data piece and throws `sample_not_orderable` (HTTP 422) for `is_sample = 1`. It must be called at proof creation (REL-308), quote (REL-402), order creation (REL-403) and the paid claim (REL-404, where a failure becomes `paid_unfulfillable` and a refund).

**Data contract**

- Consumer D1: `pieces(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT, status TEXT NOT NULL CHECK (status IN ('saving','kept','deleting')), is_sample INTEGER NOT NULL CHECK (is_sample IN (0,1)), style_id TEXT NOT NULL, engine_version TEXT NOT NULL, schema_version INTEGER NOT NULL, preview_key TEXT NULL, preview_sha256 TEXT NULL, preview_w INTEGER NULL, preview_h INTEGER NULL, idempotency_key TEXT NOT NULL, created_at INTEGER NOT NULL, kept_at INTEGER NULL, updated_at INTEGER NOT NULL, UNIQUE(account_id, idempotency_key))`; index `(account_id, status, created_at DESC)`. `id` is a server-made random UUID, never derived from data. `is_sample` is set only from the REL-303 stamp.
- Consumer D1: `piece_inputs(piece_id TEXT PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE, source_class TEXT NOT NULL CHECK (source_class IN ('import','connect','sample')), signal_kind TEXT NOT NULL, duration_band TEXT NOT NULL, coverage_band TEXT NOT NULL, point_count INTEGER NOT NULL, kept_number TEXT NOT NULL, number_version INTEGER NOT NULL, salt_version INTEGER NOT NULL, recipe_key TEXT NOT NULL, ciphertext_sha256 TEXT NOT NULL, key_version INTEGER NOT NULL, created_at INTEGER NOT NULL)`. `signal_kind`, `duration_band` and `coverage_band` carry CHECK constraints on the enumerations fixed by REL-301; none is free text. There is no window start, window end, date, zone, device or provider column.
- Private EU R2 (binding from REL-002): `recipes/{piece_id}.bin` and `previews/{piece_id}.png`. Keys contain only the random piece id. The prefix `masters/draft/{piece_id}/` is reserved for REL-307 and is removed by `deletePiece`.
- Recipe object layout: 1 byte format version, 1 byte key version, 12 random bytes IV, then AES-256-GCM ciphertext and tag. Plaintext is JSON `{schema_version, engine_version, style_id, capture_t_ms, points_q16}`. Additional authenticated data is `ga-recipe-v1|{piece_id}`, so an object copied to another piece id fails to decrypt.
- Secret `PIECE_KEY_V1`: 32 random bytes, base64, per environment; a later rotation adds `PIECE_KEY_V2` and keeps V1 for reads. Var `CONSUMER_KEEP_ENABLED`.
- Write order for Keep (D1 and R2 are not one transaction): (1) one D1 batch inserts `pieces` with status `saving` and `piece_inputs`, claiming the idempotency key; (2) put the recipe object; (3) put the preview object; (4) update status to `kept` and delete the `drafts` row. A retry with the same key resumes from the first missing step; R2 puts to the same key overwrite.
- Write order for delete: (1) status `deleting`, after which every read returns 404; (2) delete the R2 objects; (3) one D1 batch deletes `piece_inputs` and `pieces`. A crash between steps is finished by a repeated DELETE or by the retention job.
- Preview rules: PNG only, at most 2 MB decoded and 1600 px on the long side; the server keeps only the IHDR, PLTE, tRNS, sRGB, gAMA, iCCP, IDAT and IEND chunks.
- Proposed limits, open to the owner: 20 keeps per hour per account through `checkRateLimit` key `rl:keep:{account_id}`; 50 kept pieces per account.
- Never logged or emitted: recipe points, the kept number, preview bytes, request bodies. `piece_kept` and `piece_deleted` events carry no piece id.

**Migration** New consumer-database migration `workers/api/migrations-consumer/<next>_pieces.sql` creating `pieces`, `piece_inputs` and the index. Down path: `DROP TABLE piece_inputs; DROP TABLE pieces;`, to be run only after every object under `recipes/` and `previews/` has been deleted, because R2 has no versioning and the rows are the only index to those objects. Take a Time Travel bookmark before applying.

**Rollback** Set `CONSUMER_KEEP_ENABLED=0`: `POST /v1/pieces` returns 503 `keep_unavailable` while list, read and delete keep working, so people can still see and remove what they kept. Revert the deploy. Drop the tables only in staging, or in production after the stored objects have been deleted and the owner has accepted the loss of kept pieces. A Time Travel restore brings rows back but not deleted R2 objects, so after any restore run a check that every `kept` row still has both objects.

**Acceptance tests**

- API fixture test: account A keeps a synthetic piece. Account B's `GET /v1/pieces/:id`, `GET …/preview` and `DELETE` each return 404 with a body byte-identical to the 404 for a random id; B's list does not contain it; a call with no cookie returns 401.
- Storage test against local R2 and D1: after keeping the REL-510a sentinel recipe, the bytes of `recipes/{id}.bin` contain neither the points as JSON nor the sentinel sequence; decrypting with the test key and the piece's AAD returns the submitted recipe; decrypting with another piece id as AAD fails; a D1 dump contains no points array; a schema test finds no column in `pieces` or `piece_inputs` whose name contains `window`, `start`, `end`, `zone` or `device`.
- Delete test: `DELETE` returns 204; both rows are gone; R2 listings for `recipes/{id}` and `previews/{id}` are empty; `GET` returns 404. With one injected R2 delete failure the row stays in `deleting`, `GET` still returns 404, and a repeated DELETE completes.
- Idempotency test: two concurrent POSTs with one `Idempotency-Key` produce one row and one recipe object and both responses carry the same piece id; a POST aborted by fault injection after the D1 insert, then retried, ends with one `kept` piece and no `saving` row.
- Consent test: without a live `keep_recipe` event the POST returns 403 `consent_required` and writes no row and no object.
- Sample test: a shipped sample recipe posted with `provenance.source_class: 'import'` is stored with `is_sample = 1` and `orderable: false`; the same request with an added `is_sample: false` returns 400 `unknown_field`; `assertOrderable` throws `sample_not_orderable` for it. `sample-guard.callsites.test.mjs` fails if a proof, quote, order or payment-webhook handler file exists without importing the guard, and REL-308, REL-402, REL-403 and REL-404 each repeat the refusal at their own route.
- Preview test: a PNG carrying a `tEXt` chunk with the sentinel device label and an `eXIf` chunk is stored without either (byte search of the stored object); a JPEG and a 6000 px PNG both return 400 `invalid_preview`.
- Fail-closed test: without `PIECE_KEY_V1`, or without the bucket binding, the POST returns 503 `storage_unconfigured` and writes nothing.

**External decisions and dependencies**

- REL-002 (OPS): the EU consumer D1 and the private EU R2 bucket must exist with the jurisdiction declared in the binding; jurisdiction cannot be changed after creation.
- OPS: create `PIECE_KEY_V1` in staging and production and record where the backup is held; losing it makes every kept recipe unreadable.
- REL-004b (owner): D4 and D12; whether a guest may keep without an email address and how long such a piece lives (see notes); the per-account limits.
- REL-304 fixes `engine_version` and the style ids; REL-301 fixes the `signal_kind`, duration-band and coverage-band enumerations.

**Design** B3: saving (saving, failed, offline), kept, delete (confirm, deleted); B1: example

**Evidence** Problem statement and reusable patterns: this repository, read directly (grade A): backend audit sections 5, 6 and 8, `workers/api/src/datasets/handlers.ts:512-533`, `workers/api/src/projects/studio.ts:238-351`, `workers/api/src/db/tokens.ts:153-245`. Web Crypto AES-GCM in Workers, D1 `batch()` running as one transaction, R2 having no object versioning, and R2 and D1 jurisdiction being fixed at creation: Cloudflare documentation, grade A in the plan (read as documentation-search excerpts). The advice to encrypt per record with a random IV and a per-environment key is a recommendation from the Cloudflare research, not a documented requirement. Retention and erasure obligations behind the delete contract are grade C (legal, not fetched).

**Notes** 1) Sample pieces: the plan has REL-303 stamp a sample and has this issue refuse a sample piece at proof, quote, order and paid claim, which means a sample can exist as a piece. The design brief's B1 `example` screen instead says `POST /v1/pieces` refuses a sample. This spec follows the plan (a sample can be kept, is labelled, and can never be ordered) and REL-106 does not offer Keep on the example path. The owner should confirm which reading is intended; refusing at Keep is a one-line change returning 422 `sample_not_keepable`. 2) Guest pieces: the dependency list (REL-102, not REL-103) and the 'guest keep prompt' on B1 mean a guest can keep without an email address. D12 keeps a recipe 'until the user deletes', but a guest who loses the cookie can never delete. I believe the plan needs an explicit rule here; the proposal is that a guest's pieces are deleted by REL-309's retention job when the guest session expires, and the Keep prompt says so. 3) The plan row names only the recipe object. The stored preview is added because REL-306's acceptance compares against 'the stored preview' and the B3 saving screen lists 'preview stored'. 4) The acceptance 'refused at proof, quote, order and paid claim' can be fully met only when those four routes exist; this issue ships the guard, its unit test and the call-site test. 5) No user-written title is stored, so no free text can travel to mail or the supplier. 6) The text description required by REL-602 is derived from the style at read time and is not a stored column. 7) The window label proposed by one critic (kept inside the encrypted blob) is not stored, because D4 says no times. 8) Binding and directory names (`CONSUMER_DB`, `CONSUMER_BUCKET`, `workers/api/migrations-consumer/`) are placeholders until REL-002 fixes them.

### REL-109 · Account pages

**Priority** P0 · **Owners** WEB · **Depends on** REL-103, REL-302

No `/account/` route exists; the header 'Sign in' opens the wallet page `/connect/` (`_includes/ga/nav.html:23`), after sign-in the header points to the maker dashboard (`workers/api/client/chrome.ts:39-44`), and `/privacy/` handles export and deletion through two `mailto:` links (`privacy/index.html:39-41`). Done means `/account/` offers email sign-in with the code field and, once signed in, a home listing pieces, orders, connections and privacy; `/account/privacy/` lists consents with their receipts, withdraws one in a single action and holds the delete-account control with its consequences; and `/privacy/` links to these pages instead of `mailto:`. Both pages work by keyboard at 320 px and never load the wallet bundle.

**Routes**

- /account/ (new: sign-in, code entry, home, empty state, other-device notice)
- /account/privacy/ (new: consent list, receipt view, withdraw, clear this device, sign out, delete account)
- /privacy/ (edited: the two `mailto:` buttons are replaced by links to `/account/privacy/`)

**Files and components**

- account/index.html (new; `layout: ga`, `noindex`, the consumer-page switch from REL-607a so `ga-auth.js` is not loaded)
- account/privacy/index.html (new; same front matter)
- workers/api/client/account.ts (new entry module; output `assets/js/ga-account.js`)
- workers/api/package.json (add `build:account` and append it to `build:all`)
- workers/api/client/consumer/code-entry.ts (from REL-103), workers/api/client/consumer/consent-receipt.ts and consent.ts (from REL-302), workers/api/client/consumer/other-device.ts and draft-store.ts (from REL-102): reused, not copied
- privacy/index.html (remove the anchors at lines 39-41; add links to `/account/privacy/` and one sentence for export requests pointing to `/contact/`)
- _data/ga_release.yml (new: flags `account_delete`, `orders`, `connections`, all false at first)
- assets/css/ga-ui.css (only if an account-specific rule is needed; reuse `ga-cells`, `ga-notice`, `ga-btn`)
- Playwright spec in the REL-003 harness; the Jekyll build and link crawl cover the new routes

**API contract**

- No new endpoint. The pages call endpoints owned by other issues, always with `credentials: 'include'` and the API base from `document.body.dataset.gaApiBase`.
- GET /v1/session (REL-102) — decides between the sign-in state and the home state; 401 shows sign-in
- POST /v1/auth/email/start and POST /v1/auth/email/verify (REL-103) — sign-in on `/account/`; the page handles 400 `invalid_code`, 410 `code_expired`, 429 `too_many_attempts` and 429 `rate_limited` as the wrong, expired and locked states
- POST /v1/session/logout (REL-103) — Sign out
- GET /v1/consents, GET /v1/consents/:id/receipt, POST /v1/consents/:id/withdraw (REL-302) — consent list, receipt, withdraw
- GET /v1/pieces (REL-305) — 'Your pieces' on the home; an empty list or a 404 route shows the empty state
- GET /v1/drafts/current and DELETE /v1/drafts/current (REL-102) — other-device notice and 'Clear this device'
- DELETE /v1/account (REL-309, P1) — the page expects 204 (deleted and signed out), 409 `live_order` with the affected orders, and treats 404 or 501 as not open; the control is hidden behind `account_delete` until REL-309 ships
- GET /v1/orders (REL-403 and REL-504) and the connections endpoints (REL-207) are not called until their flags are on

**Data contract**

- No server data and no migration.
- Browser: `sessionStorage` key `ga.signin` (challenge id and start time, set by the REL-103 component); nothing else is stored by these pages.
- `_data/ga_release.yml` flags read at build time: `account_delete`, `orders`, `connections`. A false flag renders a dashed 'NOT OPEN YET' block with one sentence saying why.
- `?return_to=` on `/account/` is honoured only for same-site paths starting with `/make/`, `/pieces/`, `/orders/`, `/checkout/` or `/account/`; any other value is ignored. No id, email address or token is ever written to the URL of these pages.
- Page state rules: one `<main>` and one `<h1 tabindex="-1">` per state, focus moves to the heading on each state change, results are announced in `role=status` and errors in `role=alert`, targets are at least 44 px high, and the layout is single column at 390 and 320 px.
- Delete-account consequence text states: pieces, recipes and previews are deleted at once; backups hold deleted rows for up to 30 days and logs for up to 7 days; consent records are kept under a random id (D12); an order in production is finished first (D13).

**Migration** None.

**Rollback** Revert the two pages, the bundle, the build script entry and `_data/ga_release.yml`, and in the same revert restore the two `mailto:` anchors in `privacy/index.html`, so a deletion and export route exists again. No data is affected.

**Acceptance tests**

- Jekyll build and link crawl (REL-003): `/account/` and `/account/privacy/` are built, carry `noindex`, and every link on them resolves; the built `privacy/index.html` contains no `mailto:` (grep test) and links to `/account/privacy/`. Fails today on all three points.
- Playwright keyboard-only at 1440, 390 and 320 px in Chromium and WebKit, against `wrangler dev` with the mock mail transport: open `/account/`, enter `visitor@example.com`, read the code from the mock mailbox and paste it into the single field; the home state appears with focus on its h1. During the run no request for `ga-auth.js` is made and `window.ethereum` is never read.
- Playwright with a seeded member holding three given consents: `/account/privacy/` lists three rows with date and policy version; activating Withdraw on `keep_recipe` sends exactly one `POST /v1/consents/:id/withdraw`, the status region announces the result, the row reads 'Withdrawn' and focus is on the status; the state survives a reload.
- Playwright: 'View receipt' shows purposes, recipients by role, storage place, retention, how to withdraw and the receipt id; the page text contains none of the REL-510a sentinel values and no kept or preview number.
- Playwright with the `account_delete` flag off: the section shows 'NOT OPEN YET' with its reason and no destructive button. With the flag on and the API mocked: the confirm step lists the consequences; a mocked 409 `live_order` shows the live-order text; a mocked 204 signs the visitor out and lands on `/` with a status message.
- Playwright: a signed-out visit to `/account/privacy/` shows the sign-in state and makes no data request except `GET /v1/session`; after sign-in the visitor is back on `/account/privacy/`; `/account/?return_to=https://example.org/` leaves the visitor on `/account/`.
- Playwright with a new member who has no pieces: the home shows the empty state with one action, 'Make a piece', linking to `/make/`.

**External decisions and dependencies**

- REL-309 (P1) supplies `DELETE /v1/account`; until it ships, the delete control stays behind the `account_delete` flag.
- REL-004b (owner): the support contact route named on `/privacy/` for export requests.
- REL-004c (counsel): the consequence text for withdrawal and deletion, including the backup and log periods.
- REL-607a supplies the page switch that keeps the wallet bundle off consumer pages and sets the CSP and `Referrer-Policy: no-referrer`.

**Design** B1: account (default, empty), privacy (default, withdrawn, deleteconfirm, liveorder), code, otherdevice; B2: receipt

**Evidence** Problem statement: this repository, read directly (grade A): `_includes/ga/nav.html:23`, `_includes/ga/scripts.html:21-23`, `privacy/index.html:39-41`, `workers/api/client/chrome.ts:39-44`, routes audit rows for `/privacy/` and `/connect/`. Backup and log periods in the consequence text: D1 Time Travel keeps 30 days on the paid plan and Workers Logs keep at most 7 days, both marked as verified against Cloudflare documentation in the privacy research (grade A). Pasteable code field (WCAG 2.2 SC 3.3.8): grade B. Erasure and access obligations that make a self-serve route necessary: grade C, for counsel to confirm.

**Notes** 1) The plan puts 'delete account' on this P0 page, but its endpoint is REL-309, which is P1 and depends on this issue. The page is therefore built with the control behind a flag and tested against a mocked API. During Slice A a member can delete each piece and withdraw each consent, but cannot remove the account and email identity until REL-309. 2) The plan says `/privacy/` loses its `mailto:` paths. Self-serve export is REL-310 (P2), so after this change there is no self-serve export before public release. I believe that is a gap in the plan: this spec keeps one sentence on `/privacy/` sending export requests to `/contact/`, which still shows an email address; the owner or counsel should confirm that this is enough or pull REL-310 forward. 3) Changing the header 'Sign in' link to `/account/` is REL-107, not this issue; until then `/account/` is reached from the Keep prompt and from `/privacy/`. 4) The 'Orders' and 'Connections' entries on the home are 'NOT OPEN YET' blocks until REL-403/REL-504 and REL-207 turn their flags on. 5) Rewriting the 'Held today' rows of `/privacy/` is REL-202; this issue changes only the two request buttons. 6) The B1 `code` and `otherdevice` screens are routed to `/account/` in the design brief; this page mounts the components delivered by REL-103 and REL-102.

## Wave 3

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-106 | P0 | `/make/` entry: connect, import and example as three separate paths; no default example; "Example" label through every step; voice tab hidden; token balance removed; step 4 offers catalogue variants only; capture at any time | REL-102, REL-305, REL-401, REL-602 | WEB | B1: entry, example. Also touches B3: render (capture at any time) and B4: option (the catalogue variant shown at step 4). |
| REL-107 | P0 | Header split: "Sign in" opens `/account/`; makers keep wallet sign-in at `/connect/`; signed-in consumers see "Your pieces" and "Orders" | REL-109 | WEB | B1: makers; B1: account (the header states that lead to it) |
| REL-206 | P0 | Accessible window selection: a list of windows with text summaries, keyboard range trim, coverage in words and the time zone shown; works at 320 px; one component used by import and connect | REL-301, REL-602 | WEB | B2: windows (variants default, nodevice, empty, partial, stale, timezone) |
| REL-208 | P0 | Import hardening: parsing in a Web Worker with progress and cancel; quoted CSV; column chooser; stated size limits with a lower one on phones; recoverable errors | REL-206 | WEB | B2: import (variants default, progress, columns, unreadable, toolarge, nosignal). The variant applelarge belongs to REL-209b. |
| REL-306 | P0 | Library: `/pieces/` and the piece page; save progress, retry and offline notice at Keep; provenance panel; delete with consequence text | REL-305 | WEB | B3: saving (saving, failed, offline); kept; library (default, empty); piece (default, mismatch); delete (confirm, liveorder, deleted) |

### REL-106 · `/make/` entry: connect, import and example as three separate paths; no default example; "Example" label through every step; voice tab hidden; token balance removed; step 4 offers catalogue variants only; capture at any time

**Priority** P0 · **Owners** WEB · **Depends on** REL-102, REL-305, REL-401, REL-602

Today `/make/` opens with the example window `marathon` already selected and a button reading "Continue with the race" (`workers/api/client/make.ts:205`, `make/index.html:107`). The three entry tabs share one window list, examples lose their label after step 3, a capture stores only `{src, seed, at, clock}` (`make.ts:207,448`), the step bar shows a maker token balance fetched from `GET /v1/tokens/account` (`make.ts:568`), step 4 paints seven forms with client price constants (`make.ts:56-65`), and capture is locked for 18-60 s (`make.ts:411-421`). Done means: three separate entry cards with nothing preselected; an example carries a visible "Example" label on every step and capture and cannot be kept or ordered; the voice code is removed from the bundle; no token call; step 4 lists only what `GET /v1/catalog` returns; capture works from the first frame in live and reduced-motion modes.

**Routes**

- /make/ (rewritten: four steps 01 Bring, 02 Style, 03 Render and keep, 04 Print option)
- /make/?style= (now preselects an engine style only; it never selects a window or an example)
- /account/ (link target for sign-in at Keep; page built by REL-109)
- /pieces/proof/ (link target from step 4; not built until REL-308, so step 4 shows a NOT OPEN YET block until then)

**Files and components**

- make/index.html: replace the `role="tablist"` block (lines 41-60) with three cards (Connect a wearable, tagged INVITE-ONLY PREVIEW; Import a file; Try an example); delete the voice panel (71-89), the five vendor chips (92-98), the balance span (29), the `data-balance-short` span (120), step 5 with the edition switch (175-204); add a persistent example band element and a status live region
- workers/api/client/make.ts: stays the esbuild entry (`npm run build:make`); state and views move into new modules below; delete `wireVoice` (288-349), `loadBalance` (564-576), `FORM_DEFS` prices and `GOLD_SURCHARGE` (56-65), `blockedReason` (476-481), `ready()` capture lock (411), `EXAMPLE_WINDOWS` default at line 205 and the `generatedart-<seed>.png` filename (585)
- workers/api/client/make/state.ts (new): typed state `{ path: null | 'connect' | 'import' | 'example', windowId: string | null, style, step, captures[] }` and a pure reducer; switching path clears the other path's window selection
- workers/api/client/make/entry.ts (new): the three cards as real buttons with `aria-pressed`, one panel per path, focus moved to the panel heading on choice (REL-602 pattern)
- workers/api/client/make/captures.ts (new): capture record with provenance; example captures are labelled and excluded from Keep and print
- workers/api/client/make/print-step.ts (new): step 4 rendered from `GET /v1/catalog` only
- assets/css/ga-make.css: remove `.gk-voice`, `.gk-consent`, `.gk-toggle`, `.gk-rec-head`, `.gk-level`, `.gk-balance` (lines 10-11, 20-25); add the example band using the existing `.ga-example` hatch from `assets/css/ga-ui.css:142-144`
- assets/js/ga-make.js and its map: rebuilt output
- workers/api/tsconfig.client.json: add the new modules to `files` so the strict client typecheck covers them
- workers/api/test/make.state.test.mjs (new, `node --test`)
- Playwright spec `make-entry.spec.ts` in the e2e folder REL-003 creates
- Reuse: `prefersStill()` in `workers/api/client/art/mount.ts:12-17`; the REL-304 engine for both example and own data (the bespoke `Moments.R` renderers stay on `/moments/` only); the REL-102 draft module for the server draft and the IndexedDB draft; the REL-604a emitter for `entry_path_chosen`

**API contract**

- GET /v1/catalog — public (owned by REL-401) — no body — products and variants with id, name, size label, price in minor units, currency, availability — on network error or 5xx step 4 shows "Print options are not available right now" with Retry and no price; no price or variant is ever taken from client code
- POST /v1/session/guest and the draft write (owned by REL-102; path names set there) — guest — the draft carries only `path` (`connect|import|example`), `style` and `step` — draft id — on Turnstile failure or 429 the visitor can still import and render locally; Keep is disabled with the reason written beside it
- POST /v1/pieces (owned by REL-305) — consumer session with `keep_recipe` consent — called only on the import and connect paths; the example path never calls it — piece — the server refusal for a sample recipe (code set by REL-305) is shown as the example guard, never as a generic error
- Event `entry_path_chosen` through the REL-604a emitter — payload `{ path }` only — no response used — a failed emit is ignored and never blocks the flow
- Removed call: GET /v1/tokens/account (`make.ts:568`). After this issue `/make/` makes no maker-API request

**Data contract**

- No server table, KV key, R2 key or secret is added by this issue
- Server draft (table owned by REL-102): this issue writes `path` with the enum `connect|import|example`, plus `style` and `step`. Nothing health-derived
- IndexedDB draft (store owned by REL-102): capture record fields fixed here: `capture_id` (random, not derived from data), `source_class` (`sample|file_import|oauth_api`), `is_example` (boolean), `style`, `engine_version`, `t_ms`, `png` (Blob). The 32-bit preview number is shown as text labelled "preview" and is not stored in a filename or URL
- Download filename is the constant `generatedart-piece.png`; no number in it
- Never sent or logged from this page: file name, column names, sample values, window times, the preview number, a capture image

**Migration** None. This issue changes static pages and one client bundle. The IndexedDB record shape is versioned by the REL-102 store (`draft_version`); an unknown version is discarded, not migrated.

**Rollback** Revert the site commit and redeploy the previous `_site` build and `assets/js/ga-make.js`. The previous bundle has no IndexedDB code, so it ignores any drafts the new version wrote; those expire after 30 days under D12. No server state needs undoing.

**Acceptance tests**

- Playwright, fresh context on `/make/`: exactly three entry cards exist, none has `aria-pressed="true"`, no window is selected, and Continue is disabled with a visible reason. Fails today because `marathon` is preselected.
- Playwright, example path: the band "EXAMPLE · NOT REAL DATA" is visible on steps 1 to 4 and on every capture thumbnail; Keep and "Make a print" are disabled with the text "An example cannot be kept or ordered"; activating "Use your own data" returns to the entry cards with focus on the step heading.
- Playwright, mixed captures: capture an example, then import a generated CSV fixture and capture it. The example capture still shows the label and cannot be chosen for Keep or print; the own capture can. Fails today because captures carry no provenance.
- Playwright network capture plus a build grep: no request to `/v1/tokens/account` from `/make/`; no `[data-balance]` element; `assets/js/ga-make.js` contains neither `getUserMedia` nor `data-entry="voice"`.
- Playwright with a mocked `GET /v1/catalog` returning one variant: step 4 shows exactly that variant and its server price; changing the mock changes the page; a 503 mock shows the not-available state with Retry and no price. A grep test fails if `workers/api/client/make.ts` or `workers/api/client/make/*.ts` contains a numeric price constant or the string `CHF`.
- Playwright in live and in `?motion=still` modes: the capture button is enabled within 1 second of step 3 starting, and a capture taken at once in still mode is a finished frame (non-blank pixel check on the synthetic series).
- Unit (`node --test`, `make.state.test.mjs`): the reducer starts with `path: null` and `windowId: null`; choosing a path clears the other path's window; `?style=` with an unknown value is ignored; `?style=` with a known style sets `style` and leaves `path` null.
- Playwright keyboard-only at 320 px wide in Chromium and WebKit with touch: Tab reaches the three cards in order, Enter selects, focus lands on the panel heading, the page has no horizontal scroll, and the Connect card states it is an invite-only preview with the action "Import a file instead".

**External decisions and dependencies**

- D15 (voice hidden), D1 (connect labelled invite-only) and D6 (one print variant) are signed in REL-004b. If the owner reverses D15, voice returns only as a separate issue with its own consent class.
- Owner decision from the privacy critique: Apple Watch owners are import-only at release and the copy says Health app exports are not supported until REL-209b ships. This issue removes the "Apple Health" and "Google Fit" chips either way.
- Open point for the REL-305 owner: whether `POST /v1/pieces` refuses a sample recipe (board B1 `example`) or stores it stamped `sample` (plan row REL-305). See notes.
- Counsel review (REL-004c) covers the example-guard and entry copy before release; it does not gate the start.

**Design** B1: entry, example. Also touches B3: render (capture at any time) and B4: option (the catalogue variant shown at step 4).

**Evidence** Journey audit sections 1, 2, 4, 5 and 7 and the routes audit row for `/make/`: read from source at HEAD (PR #16), grade A for the code facts; nothing was rendered in a browser. Critic findings: coverage 10 (voice, token balance, forms, capture lock), commerce 14 (sample guard must not rely on a client flag), privacy 0 (what may be stored before Keep), privacy 8 (invite-only label) and privacy 9 (remove the Apple and Google Fit chips). No vendor claim is relied on. The Safari 7-day cap on script-writable storage (identity research, source 4) affects how long a draft survives; it is not on the plan's grade-A list, so treat it as grade B until REL-004a re-reads it.

**Notes** 1. Conflict to settle in REL-305: board B1 `example` says `POST /v1/pieces` refuses a sample, while the plan row for REL-305 says a sample piece is refused at proof, quote, order and paid claim, and board B3 `library` draws one example piece. This spec makes the client never offer Keep on the example path, and the tests accept either server behaviour. 2. The plan says "step 4 offers catalogue variants only" and is silent on today's step 5. I read it as: step 5 leaves `/make/` (checkout lives at `/checkout/` under REL-402 and REL-403) and the edition switch is removed, because the copy rules keep wallets out of the buying path. 3. REL-401 also says "Remove both client price tables". Whichever of REL-401 and REL-106 lands first deletes the `FORM_DEFS` prices; the grep test here guards both. 4. `make.ts` is also changed by REL-102, REL-206, REL-208, REL-304, REL-306 and REL-602. Land the module split in this issue first to avoid six-way conflicts. 5. Browser Back still leaves `/make/` because steps are `hidden` toggles (`make.ts:553`). No plan row assigns step history; the smallest fit is here or in REL-102. 6. The CSP from REL-607a must allow what this page loads; REL-607a is not a listed dependency.

### REL-107 · Header split: "Sign in" opens `/account/`; makers keep wallet sign-in at `/connect/`; signed-in consumers see "Your pieces" and "Orders"

**Priority** P0 · **Owners** WEB · **Depends on** REL-109

Today the only header sign-in link goes to the wallet page (`_includes/ga/nav.html:23`, `index.html:40`), and after sign-in the slot becomes "@handle Dashboard →", the maker dashboard (`workers/api/client/chrome.ts:37-45`). A visitor without a wallet hits "no_wallet_detected". Done means: on consumer and shared pages "Sign in" opens `/account/`; a signed-in member sees "Your pieces" and "Orders"; maker pages keep a wallet entry labelled "Maker sign-in" to `/connect/`; and the header works on consumer pages without the wallet bundle `ga-auth.js`.

**Routes**

- Every page using `_layouts/ga.html` (header include)
- / (landing HUD nav, `index.html:35-41`)
- /account/ (target of "Sign in"; built by REL-109)
- /pieces/ and /orders/ (targets of the member links; `/pieces/` is built by REL-306, `/orders/` exists as a static page today and becomes live in REL-504)
- /connect/ (maker sign-in; gains the pointer heading from board B1 `makers`)

**Files and components**

- _includes/ga/nav.html: line 23 becomes `<a href="/account/" data-ga-account>Sign in</a>` on consumer and shared pages and `<a href="/connect/" data-ga-account>Maker sign-in</a>` on maker pages; add `data-ga-section="consumer|maker|shared"` on `<header>`; add an empty member-links container in the header and in the drawer nav (lines 27-36)
- _data/ga_nav.yml: add `audience: makers` to the "For makers" item; add `maker_paths` (`/briefs/`, `/feed/`, `/mint/`, `/embed/`, `/galleries/new/`, `/galleries/edit/`, `/connect/`, `/admin/`) and `consumer_paths` (`/make/`, `/account/`, `/pieces/`, `/orders/`, `/checkout/`); add an `account` block with the labels and URLs for Sign in, Maker sign-in, Your pieces, Orders, Account
- index.html: line 40, the HUD nav link, points to `/account/`
- workers/api/client/chrome.ts: rewrite `account()` around a pure function `accountSlotState({ section, consumer, maker })`; on consumer pages it calls only the consumer session read and never waits for `window.GAAuth` (today it polls for up to 4 s, `chrome.ts:16-23`); on maker pages it keeps the existing `GAAuth.me` path and the "@handle Dashboard →" slot
- assets/js/ga-chrome.js and its map: rebuilt by `npm run build:chrome`
- assets/css/ga-ui.css: styles for the member links beside `.ga-account` (lines 184-199); at 600 px and below the links live in the drawer only; all targets at least 44 px high
- connect/index.html: heading and one sentence per board B1 `makers` ("Making generative projects? Maker sign-in uses a wallet."). The localhost API default on this page is fixed by REL-001, not here
- workers/api/test/chrome.slot.test.mjs (new, `node --test`)
- Playwright spec `header-split.spec.ts` and a link-crawl rule in the Jekyll build check from REL-003
- Not changed: the in-page "Connect wallet" walls on maker pages (`dashboard/index.html:26`, `datasets/index.html:71`, `wallet/index.html:65`, `studio/index.html:76` and the rest) keep linking to `/connect/`

**API contract**

- GET /v1/session — consumer cookie `__Host-ga_c` (endpoint owned by REL-101; the name is assumed here, see notes) — no body — 200 `{ kind: 'guest' | 'member' }` — 401 or a network error leaves the static "Sign in" link in place; a guest is shown "Sign in", only a member gets "Your pieces" and "Orders"
- GET /v1/me — maker cookie `ga_session` (existing, `workers/api/src/auth/me.ts:13`) — no body — maker profile — called on maker and shared pages only, never on consumer pages; 401 keeps the signed-out label
- No endpoint is added by this issue

**Data contract**

- No table, KV key, R2 key or secret
- No browser storage: the header reads the session on each page load and caches nothing, so a sign-out elsewhere cannot leave stale member links
- The sign-in link carries `?next=` with the current pathname only (no query string, no fragment); `/account/` validates it against a same-origin path allow-list (REL-109)

**Migration** None. Static include, nav data, one stylesheet block and the `ga-chrome` bundle.

**Rollback** Revert `_includes/ga/nav.html`, `_data/ga_nav.yml`, `index.html`, `connect/index.html`, `assets/css/ga-ui.css` and `workers/api/client/chrome.ts`, rebuild `ga-chrome.js` and redeploy the site. No server state is involved. If only the member links misbehave, hiding the container in CSS restores a plain "Sign in" link without a code change.

**Acceptance tests**

- Build test on the Jekyll output: in `_site/make/index.html` and `_site/index.html` the account link has `href="/account/"` and the text "Sign in"; in `_site/models/index.html` it has `href="/connect/"` and the text "Maker sign-in". Fails today because every page links `/connect/`.
- Link crawl over the consumer set (`/`, `/moments/`, `/make/`, `/make/how/`, `/objects/`, `/orders/`, `/verify/`, `/privacy/`, `/account/`, `/pieces/`): no `href` to `/connect/` exists outside the footer column "For makers" and the single maker pointer on `/account/`.
- Playwright with a mocked member session (`GET /v1/session` returns `kind: member`): on `/make/` at 1440 the header shows "Your pieces" linking `/pieces/` and "Orders" linking `/orders/`; at 390 and 320 the same two links are in the drawer and reachable by keyboard after opening Menu; no horizontal scroll at 320.
- Playwright with a mocked guest session and with a 401: the header shows "Sign in" and no member links in both cases.
- Playwright network capture on `/make/`: no request to `/v1/me` and none for `/assets/js/ga-auth.js` is needed for the header to settle; the slot reaches its final state in under 1 second with `ga-auth.js` blocked. Fails today because `chrome.ts` waits on `window.GAAuth`.
- Playwright with a mocked maker session only (`GET /v1/me` 200 with a synthetic handle): `/dashboard/` still shows "@handle Dashboard →" exactly as before, and `/make/` shows "Sign in" for the consumer side.
- Unit (`node --test`, `chrome.slot.test.mjs`): `accountSlotState` returns the expected labels and URLs for all twelve combinations of section (consumer, maker, shared), consumer state (none, guest, member) and maker state (none, signed in) where each applies; a pathname with a query string yields a `next` value without it.

**External decisions and dependencies**

- D5 (consumer identity separate from the maker `users` table and wallet sign-in) signed in REL-004b. No external approval gates this issue.
- Owner choice on wording only: the maker label ("Maker sign-in") and whether the member slot also shows an "Account" link.

**Design** B1: makers; B1: account (the header states that lead to it)

**Evidence** Routes audit finding (a), "Consumer pushed into wallet and creator flows", and journey audit section 6: read from source (`_includes/ga/nav.html:23`, `index.html:40`, `workers/api/client/chrome.ts:39-44`, `workers/api/client/auth.ts:111-113`), grade A for the code facts. Critic findings: coverage 7 and ordering 3 (no row built `/account/`, now REL-109) and coverage 12 (the 151 KB wallet bundle must not load on consumer pages, now REL-607a). No vendor claim is relied on.

**Notes** 1. The consumer session read is not named in the plan. I assume `GET /v1/session`, the natural pair of `POST /v1/session/guest` in REL-102; if REL-101 names it differently only one constant in `chrome.ts` changes. 2. REL-607a (Wave 1) stops loading `ga-auth.js` on consumer pages by editing `_includes/ga/scripts.html`. This issue does not depend on it in the plan, so `chrome.ts` must work whether or not that bundle is present. The bell bundle `ga-feed.js` also calls `/v1/me` on every page (`workers/api/client/feed.ts:309,317`); keeping it off consumer pages belongs to REL-607a. 3. On shared pages a person holding both sessions sees the member links first and the maker slot second. 4. `/orders/` is a static "No orders" page with an example until REL-504; the link is correct but the page is not yet personal. 5. `sandbox/index.html:33` ("Keep it — sign in") stays a maker link; it is listed as a dead end in the routes audit and belongs to REL-601.

### REL-206 · Accessible window selection: a list of windows with text summaries, keyboard range trim, coverage in words and the time zone shown; works at 320 px; one component used by import and connect

**Priority** P0 · **Owners** WEB · **Depends on** REL-301, REL-602

Today an imported file becomes a single window with id `file` that a second import replaces (`workers/api/client/make.ts:255,278`); there is no sub-range, no time zone and no coverage, and the list is a `role="listbox"` of buttons with no arrow keys (`make.ts:236`). At 640 px and below the signals column is hidden (`assets/css/ga-make.css:34`). Done means one picker component that takes schema v1 signals (REL-301) from the import parser or the connect adapter, lists candidate windows with a full text summary each, lets the person trim start and end by keyboard, states coverage in words and the zone and UTC offset, and works with touch at 320 px. Window times stay in the browser.

**Routes**

- /make/ (step 01, after a file is parsed or a provider window list is read)

**Files and components**

- workers/api/client/make/window-picker.ts (new): renders the picker; input `{ source_class, candidates, status }`, output `{ candidate_id, trim_start_s, trim_end_s }`
- workers/api/client/make/window-segment.ts (new, pure): `segmentWindows(signal)` returns candidates; `summarise(candidate, locale)` returns the text parts; `coverageWords(coverage, gapSeconds)`; `durationWords(seconds)`
- workers/api/client/make/window-recipe.ts (new, pure): `trimToRecipe(signal, selection)` returns at most 600 unitless points with no times; moves `normalise` out of `make.ts:82-91` unchanged in behaviour
- workers/api/client/make/window-types.ts (new): `WindowCandidate` and `WindowSelection` types built on the REL-301 schema v1 types; import the shared types from `workers/api/src/signals/shapes.ts` (pure module, no Worker bindings) rather than redefining them
- make/index.html: replace the `data-windows` listbox (line 104) with a `<fieldset>` and `<legend>` "Choose the window", a `<ul>` of items each holding a native radio input and its label, a detail region for the selected item, and a `role="status"` region
- assets/css/ga-make.css: replace the `.gk-win` rules (lines 27-34); at 640 px and below the summary wraps instead of hiding a column; range inputs are full width; every target at least 44 px high
- workers/api/client/make.ts: delete `renderWindows`, `showNoSignal`, `addOwn` (232-260) and wire the new component
- workers/api/tsconfig.client.json: add the four modules
- workers/api/test/window.segment.test.mjs and workers/api/test/window.recipe.test.mjs (new, `node --test`)
- Playwright spec `window-picker.spec.ts`
- Reuse: REL-602 focus and live-region helpers; the REL-604a emitter; the fixture generator from REL-003 and the sentinel fixtures from REL-510a

**API contract**

- No endpoint is added or called by the picker
- Event `window_selected` through the REL-604a emitter — payload exactly `{ source_class, coverage_band }` — no response used — never a time, duration in seconds, value, file name, column name, device label or id

**Data contract**

- No server table, KV key, R2 key or secret
- `WindowCandidate` (memory only): `id` (index-based, not derived from data), `label` ("Night", "Workout" or "Segment n"), `signal_kind`, `start_s`, `end_s` (seconds epoch per REL-301), `utc_offset_start_min`, `utc_offset_end_min`, `zone` (IANA name or null), `sample_count`, `coverage` (0 to 1 per REL-301), `gap_seconds_total`, `quality`, `state` (`ok|partial|stale|empty`)
- Candidate rule for imports (proposed defaults, to tune against the generated fixtures): split a time series where the gap between consecutive samples exceeds the larger of 10 times the median sample interval and 15 minutes; drop runs with fewer than 8 finite samples (the existing floor at `make.ts:106`) and report how many were dropped; add a "Whole file" candidate when more than one run exists. Interval series give one candidate per contiguous session
- Text summary per item, in this order: label; weekday and date in the window's own zone; local time range with UTC offset and zone name, for example "23:10 to 06:48, UTC+01:00, Europe/Zurich"; duration in words; coverage in words; quality in words. When the file gives no zone the item says "Time zone not given in the file. Shown in this device's time zone" and names it. When the offset changes inside the window both offsets are shown
- Coverage words map to the stored coverage band of D4. Proposed bands, to be fixed with REL-305's enum: 95 % and above "full coverage"; 80 to 95 % "mostly complete"; 50 to 80 % "partial" followed by the total gap in words; under 50 % "sparse"
- Trim controls: two labelled `<input type="range">` ("Start" and "End") with a one-minute step, `aria-valuetext` giving the local time and the distance from the window edge, plus buttons "Trim start" and "Trim end" that step by one minute for people who cannot drag; End cannot come closer to Start than the 8-sample floor; each change updates the duration and coverage text in the status region (debounced so a held key does not flood it)
- Persistence: candidates and window times are held in memory only. After Continue the IndexedDB draft (REL-102) holds the recipe plus `source_class`, `signal_kind`, `duration_band` and `coverage_band`; it holds no window time, zone or file name. After a reload the step shows the chosen bands and says the file is needed again to choose a different window
- States the component must render from its `status` input, each with exactly one next action: `nodevice`, `empty`, `partial`, `stale` (last sync shown; "Sync the device app, then refresh"), `timezone`. They are built and tested here with mock input and wired to the provider by REL-204 and REL-205

**Migration** None. Client code and one page fragment; no stored format changes.

**Rollback** Revert the commit and redeploy the previous site build. Picker state is memory only, so nothing persisted needs conversion. Drafts written after this change hold a recipe the older bundle does not read and are ignored.

**Acceptance tests**

- Playwright keyboard-only on `/make/`: import a generated CSV fixture with three runs separated by two gaps. The list shows three segment items and "Whole file"; arrow keys move the selection; each item's accessible name contains a date, a time range with a UTC offset, a duration and a coverage phrase. Fails today: one window, no arrow keys.
- Playwright: focus the Start range and press ArrowRight five times. The status region reports the new start time and the new duration; End cannot be moved within the minimum distance of Start; Continue stays disabled, with its reason shown, until a selectable window is chosen.
- Unit (`window.recipe.test.mjs`): `trimToRecipe` returns at most 600 numbers between 0 and 1 for a generated 100,000-sample series; the same selection gives the same output twice; a trimmed selection gives a different output from the untrimmed one; the output object has no time, unit or offset field.
- Unit (`window.segment.test.mjs`): a generated series whose UTC offset changes from +01:00 to +02:00 inside one run yields a candidate with different start and end offsets and a summary naming both; a series with no zone yields the "not given in the file" sentence; a table of coverage values maps to the agreed words and bands.
- Playwright at 320 px wide with touch in Chromium and WebKit: `document.documentElement.scrollWidth` does not exceed the viewport; every radio label, range input and trim button has a bounding box at least 44 px high; the signal name stays visible.
- Playwright network capture using the REL-510a sentinel fixture, from import through window choice and style choice: no request URL or body contains the sentinel sample values, the sentinel window epoch or the file name; the `window_selected` payload has exactly the keys `source_class` and `coverage_band`.
- Playwright component test with mock input: an `empty` candidate has no radio, shows its reason and is skipped by arrow keys; `nodevice`, `empty` and `stale` statuses each render one heading, one sentence and one action, and focus lands on the heading.
- Playwright with the axe rules from REL-003: the picker has no `role="listbox"` or `role="option"`; the group has a legend; the trace canvas is `aria-hidden` and the same information is in the text summary.

**External decisions and dependencies**

- D4 (stored provenance is limited to source class, signal kind, a duration band and a coverage band) and D14 (no route geometry) signed in REL-004b.
- The band edges and the candidate split rule are proposals from this spec; WEB and API agree them when REL-301 and REL-305 fix their enums. No external approval gates this issue.

**Design** B2: windows (variants default, nodevice, empty, partial, stale, timezone)

**Evidence** Journey audit section 1 ("File: the whole file becomes one window … no sub-range selection and no column choice") and section 5 (incomplete listbox pattern, focus destroyed on re-render, no live regions, hidden signals column on narrow phones): read from source, grade A for the code facts. Critic findings: privacy 4 (window times must not reach the server; `signal_imports.window_start` is NOT NULL in migration 0021, which is why nothing here is stored), privacy 13 (descriptions and summaries must not carry values into other sinks), coverage 11 (phone and touch runs). No vendor claim is relied on.

**Notes** 1. REL-301's field names for offset, zone, coverage and quality are not in the plan text; the names above are assumptions and follow whatever REL-301 ships. 2. The connect states (`nodevice`, `stale`, `partial`, `timezone`) can only be exercised with mock input until REL-204 and REL-205 (both P1) exist. 3. Showing the file's own zone can differ from the device zone; the summary always names which one is shown so a person travelling is not misled. 4. The split rule and band edges are my proposals, not measured values.

### REL-208 · Import hardening: parsing in a Web Worker with progress and cancel; quoted CSV; column chooser; stated size limits with a lower one on phones; recoverable errors

**Priority** P0 · **Owners** WEB · **Depends on** REL-206

Today a file up to 60 MB is read with `f.text()` and parsed synchronously on the main thread (`workers/api/client/make.ts:116,139,162,187-194`); CSV is split on separators so a quoted comma breaks the row (`make.ts:118-123`); the column is picked automatically (`make.ts:105-114`); any thrown error leaves "Reading … in this tab…" on screen for good (`make.ts:271-279`); unknown extensions fall through to the CSV parser. Done means parsing runs in a Web Worker with visible progress and a working Cancel, CSV follows quoting rules, the person confirms which column is the signal, the size limit is written on the page with a lower one on phones, and every failure returns to a usable import state. Plan acceptance: a 60 MB synthetic file parses without blocking input.

**Routes**

- /make/ (step 01, Import path)

**Files and components**

- workers/api/client/import/worker.ts (new): Web Worker entry; message protocol below; built as a classic script to `assets/js/ga-import-worker.js` by a new `build:import-worker` script (esbuild `--format=iife`) added to `build:all` in `workers/api/package.json`
- workers/api/client/import/csv.ts (new, pure): streaming CSV state machine: quoted fields, doubled quotes, separators inside quotes, line breaks inside quotes, `,` `;` and tab separators, decimal comma when the separator is `;`, byte-order mark, CRLF; header row detected (non-numeric first row) or columns named "Column n"
- workers/api/client/import/xml.ts (new, pure): streaming tag scanner for GPX `trkpt` and TCX `Trackpoint`; reads time, heart rate and cadence; never reads `lat`, `lon` or position elements into a result (D14)
- workers/api/client/import/json.ts (new): the existing longest-array rule from `make.ts:160-186`, run inside the worker
- workers/api/client/import/time.ts (new, pure): timestamp parsing to seconds epoch with offset: ISO 8601 with offset, ISO without offset (kept as written, zone null), epoch seconds, epoch milliseconds (converted)
- workers/api/client/import/limits.ts (new): size and row limits and the phone test in one place
- workers/api/client/import/client.ts (new): main-thread wrapper: starts the worker, relays progress, `cancel()` terminates the worker and starts a fresh one, maps worker errors to typed codes
- workers/api/client/make/import-panel.ts (new): the drop zone, progress, column chooser and error states; hands a schema v1 signal to the REL-206 picker
- make/index.html: Import panel markup (lines 62-69): stated accepted types and limit, `role="status"` for progress, `role="alert"` for errors
- assets/css/ga-make.css: progress and chooser styles; chooser stays readable at 320 px
- workers/api/client/make.ts: delete `parseCSV`, `parseXML`, `parseJSON`, `parseFile` and `take` (115-194, 271-279)
- workers/api/tsconfig.client.json: add the modules; add the `WebWorker` lib for the worker entry
- workers/api/test/import.csv.test.mjs, import.xml.test.mjs, import.time.test.mjs (new, `node --test`)
- Playwright spec `import-hardening.spec.ts`; the 60 MB file is generated at test time by the REL-003 generator and never committed
- Reuse: the `PREFERRED` column-name pattern and scoring in `make.ts:95,105-114` for the suggested column only; `workers/api/client/lib/clientErrors.ts` for worker crashes, sending codes only

**API contract**

- No endpoint is added or called. Parsing is local to the browser
- Worker message protocol (same-origin script, not HTTP): main to worker `{ type: 'scan', file }`, `{ type: 'read', file, valueColumn, timeColumn }`; worker to main `{ type: 'progress', bytes, total, rows }` at most ten per second, `{ type: 'columns', columns: [{ name, numericCount, varies }], suggestedValue, suggestedTime }`, `{ type: 'signal', buffers }` with the time and value arrays as transferable ArrayBuffers, `{ type: 'error', code, row? }`
- Error codes (typed, no free text from the file): `too_large`, `too_many_rows`, `unsupported_type`, `health_export_unsupported`, `not_csv`, `csv_unterminated_quote`, `not_xml`, `not_json`, `no_numeric_column`, `constant_column`, `no_track_points`, `cancelled`, `worker_failed`

**Data contract**

- No server table, KV key, R2 key or secret
- Two passes over the file so memory stays bounded. Pass 1 (`scan`) streams the file with `file.stream()` and a text decoder and keeps only per-column running statistics (count of finite numbers, whether it varies), then posts `columns`. Pass 2 (`read`) streams again and keeps only the chosen value column and the time column in typed arrays
- Limits in `limits.ts` (proposed values, not yet measured on devices): CSV, GPX and TCX 60 MB on a computer (today's limit at `make.ts:188`) and 20 MB on a phone; JSON 25 MB on a computer and 8 MB on a phone, because JSON is parsed whole; 5 million rows. The page states the limit that applies to this device before a file is chosen
- Phone test: `(pointer: coarse)` together with a viewport width of 820 px or less, or `navigator.deviceMemory` of 4 or less where that property exists
- Accepted types: `.csv`, `.json`, `.gpx`, `.tcx`. Any other extension returns `unsupported_type` with the accepted list. A `.zip`, or an XML file whose root element is `HealthData`, returns `health_export_unsupported` with the sentence that Health app exports are not supported yet (REL-209b)
- Never sent to the server, written to an error report or put in an analytics event: the file name, column names, cell values, timestamps, row contents. Error reports carry the code and the row number only
- CSP: the worker script is same-origin; the `/make/` policy from REL-607a must include `worker-src 'self'`

**Migration** None. New client modules and one extra static asset (`assets/js/ga-import-worker.js`).

**Rollback** Revert the commit and redeploy the previous site build; the previous `ga-make.js` parses on the main thread and does not request the worker asset. Nothing is persisted by the importer, so there is no data to convert.

**Acceptance tests**

- Playwright in Chromium, plan acceptance: generate a 60 MB synthetic CSV at test time and import it. While it parses, a `PerformanceObserver` on the page records no long task over 200 ms, text typed into a field appears within 100 ms, at least five progress updates are shown, and the column chooser appears at the end. Fails today because parsing blocks the main thread.
- Playwright: press Cancel at about 30 % progress. Within 1 second the panel is back in its default state with focus on the drop zone, the status region says the import was cancelled and nothing was read, and a second import of a small fixture succeeds.
- Unit (`import.csv.test.mjs`): rows with a quoted separator, a doubled quote, a line break inside quotes, a `;` separator with decimal commas, a byte-order mark and CRLF all parse to the expected cells; feeding the same input one byte per chunk gives the same result as one chunk. Fails today: `"a,b",1` is split into three cells.
- Playwright: import a generated CSV with three numeric columns. The chooser lists the three by name with their value counts, preselects the suggested one, and choosing another changes the signal handed to the window picker; at 320 px the chosen column name is visible.
- Playwright, one case per error code with generated files (unterminated quote, no numeric column, constant column, malformed XML, a `.zip`, a file over the limit): each ends in the import default state with an alert that names the problem and one next action, and the "Reading" text is gone. The over-limit message states the limit in MB.
- Playwright in WebKit at 390×844 with touch: the page states the phone limit before a file is chosen, and a generated file just over it is refused with `too_large` without being read. Manual, recorded for gate G4: one import of a generated file just under the phone limit on a current iPhone and a current Android phone completes without the tab reloading.
- Unit (`import.xml.test.mjs`): a generated GPX with heart rate, cadence, `lat` and `lon` yields heart-rate and cadence columns and no latitude, longitude or position value anywhere in the result object.
- Playwright with the REL-510a sentinel fixture: force a parse error and a worker crash. The request to `/v1/internal/client-error` and every other request contain no file name, column name, cell value or sentinel timestamp, only an error code and a row number.

**External decisions and dependencies**

- D14 (GPX and TCX use the non-spatial channels only) and D2 (Apple Health is a local import, parser deferred to REL-209b after the REL-209a structure check) signed in REL-004b.
- WEB and OWNER confirm the phone and JSON limits after the manual device runs for gate G4; the values in this spec are proposals.
- Owner or counsel decision: whether elevation from GPX and TCX counts as a non-spatial channel under D14. This spec leaves it out until that is answered.
- No external approval gates this issue.

**Design** B2: import (variants default, progress, columns, unreadable, toolarge, nosignal). The variant applelarge belongs to REL-209b.

**Evidence** Journey audit section 2 ("Where parsing runs: on the main thread", naive CSV split, no error handling around `take()`, extension fall-through, Apple Health XML and `.zip` unsupported) and section 5 ("Large-file progress or cancel: the main thread freezes"): read from source, grade A for the code facts. Critic findings: coverage 11 (state a lower limit on phones and bound memory), privacy 9 (Apple exports are produced on the phone and reported at 0.7 to 5+ GB, a claim the verifier could not confirm from an Apple page: grade C), privacy 12 (the client-error sink records page data, so file details must stay out of it). Web-platform assumptions made here are model recall only, grade C, and must be proven by the Chromium and WebKit runs in CI before they are relied on: that `DOMParser` is not available inside a Web Worker (the reason for the hand-written XML scanner), that `File.stream()` and streaming text decoding exist in current Safari, and that `navigator.deviceMemory` is absent in Safari.

**Notes** 1. The plan lists only REL-206 as a dependency. In practice this issue also needs the CSP from REL-607a to allow the worker script, the fixture generator from REL-003 and the sentinel fixtures from REL-510a; all are in earlier waves. 2. The limits and the phone test are proposals. Device memory cannot be measured in emulation, so the real bound comes from the two manual runs. 3. Elevation is read today (`make.ts:148`); I left it out pending the D14 question, which narrows what a GPX without heart rate can produce. If the owner allows it, it is one column in `xml.ts`. 4. A classic (non-module) worker is specified so the feature does not depend on module-worker support, which I could not verify. 5. The JSON path still parses the whole file in memory inside the worker; that is why its limit is lower.

### REL-306 · Library: `/pieces/` and the piece page; save progress, retry and offline notice at Keep; provenance panel; delete with consequence text

**Priority** P0 · **Owners** WEB · **Depends on** REL-305

Today nothing can be kept: all `/make/` state is one in-memory object, a reload loses it, and the only way to keep anything is a screen-resolution PNG download at step 5 (`workers/api/client/make.ts:201-213,583-586`). No `/pieces/` route exists. Done means: Keep on `/make/` shows its progress in words and recovers from failure and from being offline without losing the piece; `/pieces/` lists a member's kept pieces; the piece page shows the artwork, a text description, a provenance panel limited to what D4 allows, and a delete action that states its consequences. Plan acceptance: a kept piece opened on another device matches the stored preview within the threshold.

**Routes**

- /make/ (step 03: the save-progress, failed and offline states of Keep)
- /pieces/ (new: library grid; signed-out visitors get a sign-in notice linking `/account/?next=/pieces/`)
- /pieces/view/?id={piece_id} (new: piece page; also the kept confirmation straight after Keep, and the delete confirmation)
- /pieces/proof/ (link target of "Make a print"; not built until REL-308, shown as NOT OPEN YET until then)

**Files and components**

- pieces/index.html (new): `layout: ga`, `robots: noindex, nofollow` as in `feed/index.html:7`, styles `/assets/css/ga-pieces.css`, scripts `/assets/js/ga-pieces.js`; static shell with loading, empty, error and signed-out blocks
- pieces/view/index.html (new): same front matter; artwork, description, provenance panel, actions, delete panel
- workers/api/client/pieces.ts (new esbuild entry): library and piece page; add `build:pieces` to `workers/api/package.json` and to `build:all`
- workers/api/client/make/keep.ts (new): the save-progress view in step 03 of `/make/`: an ordered list of four steps (consent recorded, recipe encrypted, number issued, preview stored) with a text status each and one `role="status"` region; Retry; offline notice
- workers/api/client/lib/consumerApi.ts (new, or reuse the helper REL-102 adds): `fetch` with `credentials: "include"`, a 30-second abort, typed error codes and an offline check
- workers/api/client/art/preview-match.ts (new): renders a recipe at the stored preview's pixel size with the REL-304 engine at the piece's `engine_version` and capture time, and compares it with the stored preview using the measure and threshold REL-005 decides
- assets/css/ga-pieces.css (new): grid with the existing 1 px cell pattern, single column at 600 px and below, targets at least 44 px
- workers/api/tsconfig.client.json: add the new modules
- workers/api/test/pieces.view.test.mjs (new, `node --test`: error mapping, provenance field list)
- Playwright spec `library.spec.ts`
- Reuse: `prefersStill()` in `workers/api/client/art/mount.ts:12-17`; REL-602 focus and live-region helpers; the REL-604a emitter for `piece_kept` and `piece_deleted`; the REL-102 draft module to clear the IndexedDB draft after a successful Keep; the REL-110 mock mail transport for sign-in in tests. Server side, REL-305 should serve the preview with the owner-checked private proxy pattern in `workers/api/src/datasets/handlers.ts:512-533`, not the public capture read in `workers/api/src/projects/studio.ts:328`

**API contract**

- All endpoints are owned by REL-305 or REL-302; this issue adds none and only consumes them
- POST /v1/pieces — consumer session `__Host-ga_c` with live `keep_recipe` consent — header `Idempotency-Key` (see data) and a body with recipe, style, engine version and capture time, no field in physical units — the piece with id and kept number — 401 shows "Sign in again" linking `/account/?next=/make/`; 403 (Keep without `keep_recipe`, per the plan) returns focus to the consent checkbox; a sample refusal shows the example guard; 429 shows the wait time; 5xx, 503 and timeouts show the failed state with Retry
- GET /v1/pieces — member session — optional `cursor` — list of pieces with id, style, engine version, capture time, `is_sample`, source class, signal kind, duration band, coverage band, description, and a next cursor — 401 shows the sign-in notice; a network error shows the offline notice with Retry
- GET /v1/pieces/:id — member session, owner only — no body — one piece including the kept number and what deleting will do — 404 for a missing piece and for another account's piece, shown as one not-found state with no piece detail
- GET /v1/pieces/:id/recipe (assumed sub-resource, see notes) — owner only — no body — the decrypted recipe, at most 600 unitless points, `Cache-Control: no-store` — 404; on failure the page shows the stored preview only
- GET /v1/pieces/:id/preview (assumed sub-resource) — owner only — no body — the stored preview image, `Cache-Control: private` — 404
- DELETE /v1/pieces/:id — owner only — no body — 204 — 404; any refusal tied to a live order comes later with REL-309 and is shown with the reason and next step
- POST /v1/consents (REL-302) — the first step of the progress list; called by the keep prompt, not by this issue

**Data contract**

- No server table, R2 key, KV key or secret is added by this issue. It reads what REL-305 stores: `pieces` and `piece_inputs` rows (no window times) and the private R2 recipe and preview objects
- Idempotency: when Keep is first pressed the client creates a random `keep_key` (UUID), stores it in the IndexedDB draft, and sends it as `Idempotency-Key` on every attempt for that draft. REL-305 should scope it per account (`keep:{account_id}:{keep_key}`) and replay the original piece, following the existing pattern in `workers/api/src/render/handlers.ts:482-499`. The key is deleted with the draft after a 2xx
- State transitions of the save view: idle → saving → kept; saving → failed → saving (Retry, same key); saving → offline → saving (Retry is enabled when the browser reports it is online; no automatic resend); saving → needs sign-in or needs consent → idle. The Keep button is disabled with its reason while saving. The IndexedDB draft is cleared only on kept
- Provenance panel shows exactly: source class, signal kind, duration band, coverage band, style, engine version, capture time, and the sentence "No dates or measured values are stored."
- Text description: taken from the piece as stored; under the REL-602 rule it describes visual form from style and palette only. It is the visible caption and the `alt` text of thumbnails
- Numbers: the kept number appears as page text only. It is never put in a URL, `href`, `download` attribute, filename, `document.title` or analytics event. The client preview number shown before Keep is labelled "preview, not your kept number"
- Piece page rendering: the stored preview is shown first. If the client holds the piece's `engine_version` the page re-renders from the recipe (one finished frame under reduced motion), runs the match check and sets `data-preview-match` to `ok` or `mismatch`. On mismatch or an unknown engine version the stored preview stays and a notice says "This piece renders with engine {version}". The recipe fetched on another device is held in memory only
- Browser storage: a `sessionStorage` flag `ga_just_kept` (piece id, this tab only) shows the kept confirmation once; nothing else is stored by the library
- Delete: an inline panel, not `confirm()`. Default text: deleting removes the recipe, the stored preview and the kept number from the servers now; backups are purged within 30 days and logs within 7 days (D12); it cannot be undone. When the piece reports a live order the text follows D13: before production the order is cancelled and refunded; in production the print is finished and sent, and the print file and recipe are deleted after the reprint window
- Never logged or sent to analytics: piece id, kept number, recipe bytes, description text. `piece_kept` and `piece_deleted` carry no id

**Migration** None. Two new static pages, one new bundle and one stylesheet. No stored format is introduced beyond the `keep_key` field in the REL-102 draft record.

**Rollback** Remove `pieces/index.html`, `pieces/view/index.html` and the `ga-pieces` assets and revert `workers/api/client/make/keep.ts`, then redeploy the site; `/pieces/` returns the 404 page again. Pieces already kept stay in the consumer database and R2 and remain readable through the REL-305 API, so re-enabling needs no data work. To withdraw Keep itself as well, disable the Keep button in the same revert; drafts stay on the device.

**Acceptance tests**

- Playwright, plan acceptance, two browser contexts: context A (Chromium, 1440 wide, device scale 1) imports a generated series, keeps it with a synthetic address and the code read from the mock mail transport. Context B (WebKit, 390×844, device scale 3, empty storage) signs in with the same address and opens `/pieces/view/?id=…`. The page reaches `data-preview-match="ok"`, the measured difference is at or below the REL-005 threshold, and context B's IndexedDB holds no draft. Fails today: no route and no stored piece.
- Playwright control for the same check: intercept the recipe read and return a different generated recipe. The page keeps the stored preview, sets `data-preview-match="mismatch"` and shows the engine-version notice.
- Playwright: make `POST /v1/pieces` fail once with 503, then succeed. The failed state says nothing was lost and offers Retry; the retry carries the same `Idempotency-Key`; `GET /v1/pieces` then lists exactly one piece; the IndexedDB draft exists after the failure and is gone after success.
- Playwright with the context set offline before Keep: the offline notice appears in a `role="status"` region and the draft is intact; after going online Retry completes the save. With the context offline on `/pieces/`, the page shows the offline notice with Retry, not an empty grid.
- Playwright: a second synthetic account opening the first account's piece URL sees the not-found state with no title, image, description or number; a signed-out visitor on `/pieces/` sees the sign-in notice linking `/account/?next=/pieces/`.
- Playwright with the REL-510a sentinel fixture: the provenance panel shows exactly the seven fields and the no-dates sentence; the sentinel window epoch, device label and sample values appear nowhere in the DOM, in any request URL or in `document.title`; the kept number is absent from `location.href`, every `href` and every `download` attribute.
- Playwright keyboard-only: open Delete; the consequence text is present and focus is on the panel heading; Cancel returns focus to the Delete button; confirming sends `DELETE`, lands on `/pieces/` with "Piece deleted" announced, and a direct visit to the old URL shows not found. With a mocked piece that reports a live order, the D13 text is shown instead.
- Playwright at 1440, 390 and 320 with touch in Chromium and WebKit: `/pieces/` has no horizontal scroll; every thumbnail has `alt` text equal to its description; the empty state shows one action, "Make a piece"; under reduced motion the piece page draws one finished frame and no animation loop runs.

**External decisions and dependencies**

- REL-005 decides D10 and the reproducibility contract: the comparison measure and the numeric threshold used by the first two tests come from that spike and are recorded with the engine in REL-304. This issue cannot be accepted before that number exists.
- D12 (retention tails stated in the delete text) and D13 (what delete does during an order) signed in REL-004b; counsel reviews the consequence text in REL-004c, which gates release, not start.
- Open point for the REL-305 owner: sample pieces refused at Keep or stored stamped `sample` (see notes).

**Design** B3: saving (saving, failed, offline); kept; library (default, empty); piece (default, mismatch); delete (confirm, liveorder, deleted)

**Evidence** Journey audit sections 1, 2 and 7 item 7 (memory-only state, screen-resolution PNG, download only at step 5) and backend audit section 6 (the capture read is public and project-keyed, so unsuitable; the owner-checked proxy in `datasets/handlers.ts:512-533` is the right model): read from source, grade A for the code facts. Critic findings: coverage 11 and ordering 7 (exact image-hash equality across devices is not established for canvas output, so acceptance is a threshold against the stored preview; this is reasoning, not a measurement, and REL-005 settles it), privacy 4 (provenance limited to bands; no window times), privacy 12 (piece ids in query strings reach logs and Referer unless REL-607a's headers and reporter changes are in place), privacy 13 (descriptions must not be generated from the signal), commerce 6 (delete against a live order). Cloudflare research: a client-rendered upload cannot be verified by the server and suits previews only; Cloudflare docs are on the plan's grade-A list. The Safari 7-day cap on script-writable storage (identity research, source 4) is why the offline and failed states tell the person the piece is still in this browser rather than promising it will stay; treat as grade B.

**Notes** 1. The plan lists only REL-305 as a dependency. The acceptance test also needs sign-in on a second device (REL-103 and REL-109, Wave 2) and the Keep action hosted in `/make/` (REL-106, same wave). Schedule this issue after REL-106; the ordering critique made the same point. 2. Recipe and preview reads: the plan says only "owner-checked reads". I assume two sub-resources, `/recipe` and `/preview`; if REL-305 returns them another way, only `consumerApi.ts` changes. The refusal codes and the field that tells the page what delete will do are also REL-305's to name. 3. Sample pieces: board B1 says a sample cannot be kept, board B3 `library` draws one example piece, and the plan row for REL-305 implies a stored sample piece can exist. The library therefore labels any row with `is_sample` as Example and hides "Make a print" for it, whichever way REL-305 decides. If samples are refused at Keep, the example card on B3 should be dropped or redrawn as a static illustration. 4. The site Worker has observability enabled (`wrangler.toml`, `[observability] enabled = true`), so a piece id in `?id=` can appear in static-asset request logs even with `Referrer-Policy: no-referrer`. A URL fragment (`/pieces/view/#id`) would keep the id out of requests entirely; I kept `?id=` to match the audit's route naming and flag the alternative for REL-607a's owner. 5. No analytics event exists for a preview mismatch and the plan's event list is closed; a mismatch is reported through the client-error reporter with the engine version and no piece id. 6. "Make a print" has no target until REL-308 (Wave 4); it renders as a NOT OPEN YET block with one sentence until then. 7. The live-order delete text can only be tested against a mocked piece until REL-400 and REL-309 exist.

## Wave 4

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-307 | P0 | Print master per proof: one stored, verified file per piece, variant and crop | REL-005, REL-304, REL-305, REL-401 | API | B4: proof (queued, ready, failed) |
| REL-308 | P0 | Proofs: versioned rows per piece and variant, explicit approval that is never mutated | REL-307 | WEB, API | B4: placement; proof (queued, ready, failed, changed). The `option` screen on the same page belongs to REL-401. |
| REL-502a | P0 | Supplier client: mock and sandbox, SKU and availability check, quote call, API version on record | REL-401, REL-004a | API | none |
| REL-408 | P0 | Sale terms, returns, shipping and duties pages; tax registrations; shippable country list | REL-004b | OWNER, WEB | B4: details (default, unshippable), quote (the terms links and the duties note). The three policy pages are plain text pages with no drawn screen. |
| REL-402 | P0 | Quote: POST /v1/quotes prices an approved proof and a full address from server tables; single use; fails closed | REL-308, REL-502a, REL-408 | API | B4: details (default, errors, unshippable), quote (default, expired) |
| REL-400 | P0 | Order schema and state machine: orders, immutable snapshots, events, checkout attempts, production jobs, webhook inbox, refunds | REL-101, REL-401, REL-402 | API | none (the diagram is this issue's deliverable; its states are drawn on B4 returned and B5 order) |
| REL-403 | P0 | Checkout: POST /v1/orders opens one hosted payment session per attempt; order read; return page driven by server state | REL-400, REL-103 | API, WEB | B4: details (default, errors, unshippable), quote (default, expired), handoff, returned (paid, pending, declined, expired, abandoned). The details and quote screens are built here and call REL-402. |
| REL-404 | P0 | Payment webhooks: verify, re-fetch, claim once; a paid session that cannot claim is refunded | REL-403 | API | B4: returned (paid, pending). No screen of its own. |
| REL-410 | P0 | Refunds and disputes: refund rows keyed refund:{row}, sum never above captured, pending and failed visible, disputes block refunds and unsubmitted jobs | REL-404 | API | B5: order (refundpending, refunded, refundfailed). Related, built in REL-509: B6 queues. |

### REL-307 · Print master per proof: one stored, verified file per piece, variant and crop

**Priority** P0 · **Owners** API · **Depends on** REL-005, REL-304, REL-305, REL-401

Today the only output is a screen-resolution PNG drawn in the tab (`workers/api/client/make.ts`; the journey audit estimates about 1700x1120 on desktop and 580x800 on a phone), and no server render, private master storage or render quota exists. Done means: a kept, non-sample piece can request one print master per (piece, variant, crop, engine version). It is rendered once in the reference renderer chosen by REL-005, stored privately under `masters/draft/`, checked by a streaming verifier (3600x4800, 8-bit, sRGB embedded, every other metadata chunk absent) and recorded with its sha256, under per-account and global quotas with a visible queued state. The file is never re-rendered for an order: a paid order gets a hash-verified copy under `masters/ordered/{order_id}/`.

**Routes**

- /pieces/proof/ (proof screen shows queued, ready and failed from this issue's status endpoint; the page itself is built in REL-308)
- /render/print/ (new, `noindex`, not linked from navigation; the page the reference renderer loads; holds no secret)

**Files and components**

- workers/api/src/masters/handlers.ts (new)
- workers/api/src/masters/service.ts (new: `requestMasterRender`, `getMaster`, `copyMasterToOrdered`)
- workers/api/src/masters/workflow.ts (new: `MasterRenderWorkflow`, one instance per master id)
- workers/api/src/masters/verify.ts (new: streaming chunk check and sha256 with `crypto.DigestStream`; never decodes pixels)
- workers/api/src/masters/mock.ts (new: deterministic mock renderer writing a valid 3600x4800 PNG through `CompressionStream`)
- workers/api/src/db/masters.ts (new)
- workers/api/src/index.ts (mount routes; add dispatch and reap calls to the `* * * * *` branch of `scheduled`, same shape as `dispatchQueuedTrainingJobs` and `pollTrainingJobs` in `workers/api/src/ai/training.ts:100-195`)
- workers/api/src/types.ts (Env additions)
- workers/api/wrangler.toml (browser binding, workflow binding, vars, per environment)
- workers/api/migrations-consumer/NNNN_master_renders.sql (new; next free number)
- workers/api/client/render-print.ts (new; bundles the REL-304 engine from `workers/api/client/art/bioart.ts`) -> assets/js/ga-render-print.js
- render/print/index.html (new)
- workers/api/package.json (`build:render-print`, added to `build:all`)
- workers/api/test/masters.test.mjs, workers/api/test/masters.verify.test.mjs (new)
- .github/workflows/worker-api.yml (step that fails when `MASTER_RENDER_MOCK` is set under `env.production`)
- REL-305 piece delete handler: extended to delete every object under `masters/draft/{piece_id}/`

**API contract**

- POST /v1/pieces/:id/masters — auth: consumer session cookie `__Host-ga_c` through `requireConsumer` (guest or member), Origin check — request `{variant_id, crop:{x,y,scale}}`, integers in thousandths of the sheet, `scale >= 1000`; no size, price or key accepted — response 202 `{master:{id, state:'queued'|'rendering', poll_after_s}}`; 200 with the existing row when (piece, variant, crop_hash, engine_version) already exists; a `failed` row is re-queued — errors: 400 `invalid_crop`; 401 `unauthenticated`; 403 `consent_required` (no live `keep_recipe` consent); 404 `not_found` (also for another account's piece); 409 `sample_not_printable`; 409 `variant_unavailable`; 429 `render_quota` with `retry_after_s`; 503 `render_unconfigured`
- GET /v1/pieces/:id/masters/:mid — auth: owner session — request none — response `{id, state:'queued'|'rendering'|'ready'|'failed'|'expired', width_px, height_px, format, renderer_version, error_code, queued_ahead}`, `Cache-Control: no-store` — errors: 401, 404
- GET /v1/pieces/:id/masters/:mid/preview — auth: owner session — request none — response: image of at most 1200 px on the long edge derived from the stored master (not from the client canvas), `Cache-Control: private, no-store`, no metadata; handler follows the owner-checked private proxy `getDatasetItemFileHandler` in `workers/api/src/datasets/handlers.ts:512-533` — errors: 404; 409 `not_ready`
- GET /v1/render/input — auth: single-use render token in `Authorization: Bearer`, no cookie, CORS limited to `SITE_ORIGIN` — request none — response `{recipe, style, engine_version, capture_time, crop, width_px, height_px, format, upload:{master_url, preview_url}}`, `Cache-Control: no-store` — errors: 401 `invalid_or_used_token`; 410 `token_expired`
- Internal (no route): `copyMasterToOrdered(env, {masterId, orderId})` copies to `masters/ordered/{order_id}/`, re-computes sha256 over the copy and returns `{key, sha256}`; throws `master_unavailable` when the source is missing or the hash differs. Called by REL-503.

**Data contract**

- Location: consumer D1 and private consumer R2 bucket from REL-002 (D11). Binding and directory names are fixed by REL-002; written here as `CONSUMER_DB`, `CONSUMER_BUCKET`, `workers/api/migrations-consumer/`.
- Table `master_renders`: `id TEXT PRIMARY KEY` (random 128-bit), `piece_id TEXT NOT NULL REFERENCES pieces(id) ON DELETE CASCADE`, `account_id TEXT NOT NULL`, `variant_id TEXT NOT NULL`, `crop_json TEXT NOT NULL`, `crop_hash TEXT NOT NULL` (sha256 of the canonical crop), `engine_version TEXT NOT NULL`, `width_px INTEGER NOT NULL`, `height_px INTEGER NOT NULL`, `format TEXT NOT NULL CHECK (format IN ('png','jpeg'))`, `state TEXT NOT NULL CHECK (state IN ('queued','rendering','ready','failed','expired'))`, `attempts INTEGER NOT NULL DEFAULT 0`, `render_token_hash TEXT`, `token_used_at INTEGER`, `r2_key TEXT`, `preview_key TEXT`, `sha256 TEXT`, `bytes INTEGER`, `renderer_version TEXT`, `error_code TEXT`, `created_at`, `started_at`, `finished_at`.
- Constraints and indexes: `UNIQUE(piece_id, variant_id, crop_hash, engine_version)`; index `(state, created_at)` for the dispatcher; index `(account_id, created_at)` for quotas.
- State transitions: queued -> rendering (dispatcher, conditional `UPDATE ... WHERE state='queued'`); rendering -> ready (verifier passed); rendering -> queued (attempt failed, attempts < 3); rendering -> failed (attempts exhausted, or reaper after 15 minutes); failed -> queued (owner requests the same crop again); ready -> expired (cleanup of an unreferenced draft).
- R2 keys: `masters/draft/{piece_id}/{master_id}.{png|jpg}`, `masters/draft/{piece_id}/{master_id}.preview.jpg`, `masters/ordered/{order_id}/{master_id}.{png|jpg}`. Keys hold random ids only: no kept number, preview number, title or date. `masters/draft/` has no lock and is deleted with the piece; `masters/ordered/` is written only by `copyMasterToOrdered` (the reprint-window lock is REL-605).
- File contract: 3600x4800 px read from the catalogue variant's master size (REL-401) and asserted equal to 3600x4800 for the D6 variant; 8 bits per channel; sRGB signalled in the file (PNG `sRGB` or `iCCP` chunk, or JPEG ICC segment); no `tEXt`, `iTXt`, `zTXt`, `eXIf`, `tIME` or other ancillary metadata; artwork runs to the trim edge with no baked bleed; `safe_inset_px = 60` (5 mm at 300 dpi) is exposed to REL-308 for the safe-area guide.
- Quotas (vars): `MASTER_RENDER_PER_ACCOUNT_HOUR` (default 6), one in-flight render per account, `MASTER_RENDER_MAX_CONCURRENT` global (default 4). The in-flight and global checks are D1 counts inside the claiming statement, because `checkRateLimit` in `workers/api/src/lib/rateLimit.ts:15` is a non-atomic KV get-then-put and is used only for the hourly throttle.
- Bindings and secrets: Browser Run binding `BROWSER`; Workflow binding `MASTER_RENDER`; secret `RENDER_TOKEN_SECRET` (HMAC for the render token, 10-minute expiry, bound to the master id, claimed once by conditional UPDATE in D1); R2 S3 credentials for presigned PUT only if REL-005 picks that upload path; vars `SITE_ORIGIN`, `MASTER_RENDER_MOCK`, `PROOFS_ENABLED`.
- Workflow contract: instance id = master id; params `{master_id}` only; step results hold ids, R2 keys, byte counts and hashes only. Recipe and image bytes never enter Workflow state (step results cap at 1 MiB and are retained 7 to 30 days).
- Never logged or put in errors: recipe bytes, render token, upload URLs, kept number. The render token travels in the URL fragment of `/render/print/`, not in a query string.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_master_renders.sql` creating `master_renders` and its indexes. Down path: `DROP TABLE master_renders`, then a one-off script deletes `masters/draft/`. Applied in staging first with a Time Travel bookmark taken before the apply (REL-002 procedure). Migrations 0001-0021 in `workers/api/migrations/` are not touched.

**Rollback** Set `PROOFS_ENABLED=0`: the four routes return 503 `proofs_closed` and the dispatcher stops. Queued rows stay queued and are safe to resume. Removing the Workflow and browser bindings and running the down migration is safe while no proof row references a master (before REL-308 ships) and while no order exists.

**Acceptance tests**

- Integration (`wrangler dev`, `MASTER_RENDER_MOCK=1`, synthetic recipe fixture): `POST /v1/pieces/:id/masters` twice with the same variant and crop returns the same `master_id` and leaves one row; a different crop creates a second row.
- Unit and integration: after a mock render reaches `ready`, `verify.ts` over the R2 object reports 3600x4800, bit depth 8, an `sRGB` or `iCCP` chunk and none of `tEXt`, `iTXt`, `zTXt`, `eXIf`, `tIME`; `master_renders.sha256` equals the digest of the stored object; the key starts with `masters/draft/`. A fixture PNG with a `tEXt` chunk or with size 3543x4724 is rejected and the row ends `failed`.
- Integration: an account with one render in flight gets 429 `render_quota` for a second crop; with `MASTER_RENDER_MAX_CONCURRENT=1` and two accounts, the second row stays `queued`, reports `queued_ahead=1`, and becomes `rendering` on the next dispatch tick after the first finishes.
- Integration: a piece stamped `sample` by the server returns 409 `sample_not_printable`; another account's piece returns 404 with the same body as an unknown id; an account whose `keep_recipe` consent is withdrawn gets 403.
- Fault injection (mock scripted to crash, then to upload a truncated file): after three attempts the row is `failed` with an `error_code`, no object remains under its key, and a new POST for the same crop re-queues it.
- Unit: `copyMasterToOrdered` writes `masters/ordered/{order_id}/...` and returns the same sha256; with one byte of the source changed in the test bucket it throws `master_unavailable` and writes nothing.
- Leak scan (REL-510a harness, sentinel fixture): Workflow params and step results, access log lines, R2 keys and the master and preview files contain no sentinel value, no recipe bytes, no kept or preview number; a used render token is refused on a second `GET /v1/render/input`.
- Staging (real reference renderer, synthetic recipe; manual or scheduled job): a full-size render completes and passes the verifier, and a Playwright Chromium preview of the same recipe differs from the downscaled master by less than the pixel threshold set by REL-005. CI check: a config with `MASTER_RENDER_MOCK=1` under `env.production` fails the workflow.

**External decisions and dependencies**

- REL-005 decides D10: Browser Run or Containers as the reference renderer, the upload path (a presigned PUT against the EU-jurisdiction bucket is not yet shown to work), PNG or JPEG, how the preview is produced, and the pixel threshold. This issue cannot start before that result.
- REL-004a must read the supplier file spec for the D6 SKU directly: accepted formats, whether the supplier adds bleed itself, and the expected colour profile. All three are grade B today. If the supplier does not add bleed, 'no baked bleed' and the master size change.
- REL-004b: D6 (one variant) and D10 signed.
- REL-004c (counsel): whether storing a master before an order needs the `print_and_send_to_printer` consent instead of `keep_recipe`. Default here is `keep_recipe`; the print consent is required at `POST /v1/orders` (REL-403).

**Design** B4: proof (queued, ready, failed)

**Evidence** Grade A (Cloudflare docs read in this project's research): 128 MB per Worker isolate, so a 3600x4800 RGBA buffer (about 69 MB) is not decoded in the Worker; Workflow step results cap at 1 MiB; presigned PUT works only on the S3 domain and up to 5 GiB; R2 lifecycle rules are by prefix and age; Browser Run concurrency and browser-hour limits. Not established until REL-005: that a full-size canvas renders in Browser Run without crashing; that re-renders are byte-identical (Chromium is not pinned; inference). Grade B (search excerpts): the supplier accepts JPG, PNG or PDF and adds bleed itself; the sRGB advice is first-party for a different supplier only. Computed: 12x16 in at 300 dpi = 3600x4800; 30x40 cm = 3543x4724; 5 mm = 59 px. Grade A (this repository): private proxy and cron dispatch patterns named above.

**Notes** The plan fixes 3600x4800; the critic asked for the size to come from the catalogue. This spec reads it from the variant and asserts 3600x4800, so a later size (REL-412) needs no code change here. The 5 mm safe area is our own margin, not a supplier figure. `POST /v1/pieces/:id/masters` is called by the server side of REL-308; the web client only calls the proofs endpoints, so the masters POST may be kept internal if both issues ship together. Table and column names from REL-101, REL-305 and REL-401 (`accounts`, `pieces`, `variants`) are assumed as the plan writes them.

### REL-308 · Proofs: versioned rows per piece and variant, explicit approval that is never mutated

**Priority** P0 · **Owners** WEB, API · **Depends on** REL-307

Today nothing records what the buyer checked before paying: there is no proof, crop or approval anywhere in `workers/api/src`, and `/make/` step 4 shows hard-coded forms. Done means: each (piece, variant, crop) has a numbered proof row tied to one master from REL-307; the buyer places the artwork on the 3:4 sheet with trim and safe-area guides, requests the proof, sees an image derived from the stored master, and approves it with an explicit acknowledgement. An approved row can never be updated, and any change of crop produces a new, unapproved proof.

**Routes**

- /pieces/proof/ (new page: screens option, placement, proof; `option` content comes from REL-401)
- /pieces/view/ (REL-306 page: its 'Make a print' action links here)

**Files and components**

- workers/api/src/proofs/handlers.ts (new)
- workers/api/src/db/proofs.ts (new)
- workers/api/src/index.ts (mount routes)
- workers/api/migrations-consumer/NNNN_proofs.sql (new)
- pieces/proof/index.html (new; `layout: ga`, no wallet bundle per REL-607a)
- workers/api/client/proof.ts (new) -> assets/js/ga-proof.js
- assets/css/ga-proof.css (new)
- workers/api/package.json (`build:proof`, added to `build:all`)
- workers/api/test/proofs.test.mjs (new: handler and SQL trigger tests)
- Playwright spec for the proof screens in the suite created by REL-003

**API contract**

- POST /v1/pieces/:id/proofs — auth: consumer session (`requireConsumer`), Origin check — request `{variant_id, crop:{x,y,scale}}` (same units as REL-307; the crop must cover the whole print area) — response 201 `{proof:{id, version, state:'rendering', variant_id, crop}}`; 200 with the existing proof when the same crop was already requested — errors: 400 `invalid_crop`; 401; 403 `consent_required`; 404 `not_found`; 409 `sample_not_printable`; 409 `variant_unavailable`; 429 `render_quota`; 503 `proofs_closed`
- GET /v1/pieces/:id/proofs — auth: owner — response `{proofs:[{id, version, state, variant_id, approved_at}]}` newest first, `no-store` — errors: 401, 404
- GET /v1/pieces/:id/proofs/:pid — auth: owner — response `{proof:{id, version, state:'rendering'|'ready'|'failed'|'approved', crop, variant:{id, size_label}, master:{width_px, height_px, renderer_version}, safe_inset_px, preview_url, approved_at, failure:{code, retryable}}}` — errors: 401, 404
- GET /v1/pieces/:id/proofs/:pid/preview — auth: owner — response: the REL-307 preview image of this proof's master, `Cache-Control: private, no-store`; guides are drawn by the page, not baked into the image — errors: 404; 409 `not_ready`
- POST /v1/pieces/:id/proofs/:pid/approve — auth: owner, Origin check — request `{acknowledged:true}` — response 200 `{proof}` with `approved_at`; a repeat call returns the same `approved_at` — errors: 409 `proof_not_ready`; 409 `proof_failed`; 422 `ack_required`; 404

**Data contract**

- Table `proofs` (consumer D1): `id TEXT PRIMARY KEY`, `piece_id TEXT NOT NULL REFERENCES pieces(id) ON DELETE CASCADE`, `account_id TEXT NOT NULL`, `variant_id TEXT NOT NULL`, `version INTEGER NOT NULL`, `crop_json TEXT NOT NULL`, `crop_hash TEXT NOT NULL`, `engine_version TEXT NOT NULL`, `master_id TEXT NOT NULL REFERENCES master_renders(id)`, `master_key TEXT`, `master_sha256 TEXT`, `renderer_version TEXT`, `ack_text_version TEXT`, `approved_at INTEGER`, `created_at INTEGER NOT NULL`.
- Constraints: `UNIQUE(piece_id, variant_id, version)`; `UNIQUE(piece_id, variant_id, crop_hash, engine_version)`; `UNIQUE(master_id)`. `version` is assigned as `COALESCE(MAX(version),0)+1` inside the INSERT; a conflict on the first unique index is retried once.
- Approval: one conditional statement copies `master_key`, `master_sha256` and `renderer_version` from the `ready` master row and sets `approved_at` and `ack_text_version` `WHERE approved_at IS NULL`. It matches zero rows when the master is not `ready`.
- Triggers: `proofs_no_update_after_approval` (`BEFORE UPDATE ... WHEN OLD.approved_at IS NOT NULL` raises `proof_immutable`); `proofs_frozen_columns` (`BEFORE UPDATE OF piece_id, variant_id, version, crop_json, crop_hash, engine_version, master_id` always raises). Precedent for triggers in D1: `workers/api/migrations/0012_fts_triggers_display_name_and_explore_indexes.sql`. Deletes are allowed so that piece deletion (REL-305) cascades; an order keeps its own copy of the proof facts in `order_snapshots` (REL-400).
- Displayed state is derived: `rendering` while the master is queued or rendering, `ready`, `failed`, `approved` once `approved_at` is set.
- Client state: the working crop lives in page memory and `sessionStorage` under `ga.proof.{piece_id}`; arrow keys move by 5 thousandths (20 with Shift), plus and minus scale by 10; values are quantised so equal placements hash equally.
- Analytics: `proof_approved` through the REL-604a emitter, with no piece, proof or account id.
- No new R2 key or secret: proofs point at REL-307 keys.

**Migration** New consumer migration `NNNN_proofs.sql` creating `proofs`, its unique indexes and the two triggers. Down path: drop the triggers, then `DROP TABLE proofs`. Applied in staging first with a Time Travel bookmark.

**Rollback** `PROOFS_ENABLED=0` closes the endpoints and the page shows the not-open-yet block. The down migration is allowed only while no `quotes` or `order_snapshots` row references a proof; after that, fix forward.

**Acceptance tests**

- Integration (`wrangler dev`, mock renderer, synthetic piece): create a proof with crop A and approve it, then POST crop B: a new row with `version=2` and `approved_at` null is created, and a full-row read of proof 1 is identical before and after.
- SQL test (`node:sqlite` applying the consumer migrations): `UPDATE proofs SET crop_json=...` on any row fails; any UPDATE on an approved row fails with `proof_immutable`; a second approve call returns the first `approved_at`.
- Integration: approve before the master is ready returns 409 `proof_not_ready`; approve without `acknowledged:true` returns 422; approve after a failed render returns 409 `proof_failed`; after approval `proofs.master_sha256` equals `master_renders.sha256` and the digest of the R2 object.
- Integration: all five routes return 404 for another account's piece or proof and for unknown ids, with identical bodies; a sample piece returns 409 at creation.
- Integration: the preview response comes from the stored master (the mock master carries a known pixel pattern that appears in the preview), is `private, no-store` and has no metadata chunk.
- Playwright (Chromium and WebKit; 1440, 390 and 320 px with touch; keyboard only): move and scale the artwork with arrow and plus/minus keys and see the text readout change; request a proof; hear 'queued' then 'ready' from a `role=status` region; tick 'I have checked the crop and edges' and approve; then change the crop and see 'needs a new proof' with the continue button disabled and its reason written beside it. No horizontal scroll at 320; focus lands on the screen heading after each step.
- Unit (REL-604a allow-list test): `proof_approved` is emitted once per approval and carries only allow-listed fields.

**External decisions and dependencies**

- REL-004b: D6 (one 3:4 variant). A second aspect ratio (REL-412) needs its own proof per variant, which this schema already allows.
- REL-004c (counsel): wording of the approval acknowledgement; it is versioned in `ack_text_version`.
- REL-005: the preview-versus-master pixel threshold shown to the buyer as 'this is the file we print'.

**Design** B4: placement; proof (queued, ready, failed, changed). The `option` screen on the same page belongs to REL-401.

**Evidence** Grade A (this repository): no proof, crop or approval code exists; D1 trigger and partial-index precedents in migrations 0007 and 0012. Grade A (Cloudflare docs): D1 `batch()` is one transaction. The rule that the proof image must derive from the master file and that approval binds a variant comes from the commerce critic findings (design reasoning, not vendor fact). Grade B: supplier default sizing centres and crops, which is why the crop is fixed on our side before the file is made.

**Notes** An older approved proof stays valid after a newer one is created; the quote (REL-402) names the exact proof it prices, and the page always quotes the proof on screen. The plan lists owners WEB then API; the endpoints are API work and the page is WEB work. Piece ids travel in the query string of `/pieces/proof/`; REL-607a supplies `Referrer-Policy: no-referrer` and query stripping in the error reporter for this path.

### REL-502a · Supplier client: mock and sandbox, SKU and availability check, quote call, API version on record

**Priority** P0 · **Owners** API · **Depends on** REL-401, REL-004a

Today no supplier code exists (backend audit: supplier and print jobs absent), and the research could not show that one supplier API version has a sandbox, a quote call, idempotency and callbacks together. Done means: a `SupplierClient` seam with a scriptable mock for CI and one real adapter for the supplier chosen under D7, pointed at its sandbox in staging; it can check that the D6 SKU exists and is available per region and return tracked shipping quotes; the chosen API version and its verified behaviour are written down, and that record gates REL-502b.

**Routes**

- None. `GET /v1/catalog` (REL-401) reads the availability this issue records, which drives the B4 `option/unavailable` state.

**Files and components**

- workers/api/src/suppliers/types.ts (new: `SupplierClient`, `SupplierQuote`, `SupplierError`)
- workers/api/src/suppliers/index.ts (new: `getSupplierClient(env)`; fails closed)
- workers/api/src/suppliers/mock.ts (new: scriptable mock; later scripts the order timeline for REL-502b and REL-608a)
- workers/api/src/suppliers/prodigi.ts (new, provisional name: one adapter for the supplier chosen under D7; field mapping written only after REL-004a reads the reference directly)
- workers/api/src/suppliers/availability.ts (new: `refreshSupplierAvailability`, called from the `0 4 * * *` branch of `scheduled` in `workers/api/src/index.ts`)
- workers/api/src/db/suppliers.ts (new)
- workers/api/src/types.ts and workers/api/wrangler.toml (vars and secret names per environment)
- workers/api/migrations-consumer/NNNN_supplier_sku_checks.sql (new)
- workers/api/test/supplier.client.test.mjs (new: one contract suite run against the mock, and against the sandbox when a key is present)
- docs/release/supplier-api-version.md (new: the version record)
- .github/workflows/worker-api.yml (guard: `SUPPLIER=mock` under `env.production` fails)

**API contract**

- Internal `getProduct(sku)` — auth: supplier API key from secret — returns `{sku, exists, print_area_px, attributes}` — errors: `SupplierError{code:'unconfigured'|'auth'|'not_found'|'rate_limited'|'unavailable'|'bad_response'}`
- Internal `checkAvailability({sku, country})` — returns `{available, reason}` — same errors
- Internal `quote({sku, copies:1, destination:{country, postal_code, region}, currency})` — returns `SupplierQuote[]`, one per shipping method: `{method, tracked, items_minor, shipping_minor, tax_minor, currency, delivery_days_min, delivery_days_max}`; untracked methods are filtered out (D7) — same errors; 8 s timeout, one retry on network error or 5xx, none on 4xx
- No HTTP route is added. The interface is extended by REL-502b with `findOrderByReference`, `createOrder`, `getOrder`, `cancelOrder`; none of those is implemented here.

**Data contract**

- Table `supplier_sku_checks` (consumer D1): `supplier TEXT`, `api_version TEXT`, `sku TEXT`, `region TEXT`, `sku_exists INTEGER NOT NULL`, `available INTEGER NOT NULL`, `detail_code TEXT`, `checked_at INTEGER NOT NULL`, `PRIMARY KEY (supplier, sku, region)`. REL-401's catalogue read treats a variant region as unavailable when the latest check says the SKU is missing; a check older than 48 h raises an alert through REL-604a and does not block sales.
- Vars: `SUPPLIER` (`mock` or the adapter name), `SUPPLIER_API_BASE` (the sandbox host in staging), `SUPPLIER_API_VERSION`. Secret: `SUPPLIER_API_KEY`, set per environment with `wrangler secret put`. `getSupplierClient` throws `supplier_unconfigured` when any is missing, and refuses `mock` in production, following the `RENDER_MOCK` convention in `workers/api/src/types.ts:97`.
- Outbound quote payload contains only: SKU, copies, destination country, postal code and region where the supplier requires them, shipping method, currency. Never: name, street, email, phone, artwork, piece or order id.
- Never logged: the API key, postal code, full request or response bodies. Logged: supplier name, API version, operation, HTTP status, duration, error code.
- `docs/release/supplier-api-version.md` records, each with its evidence grade after REL-004a: supplier, API version, base URLs, auth header, idempotency mechanism or lookup-by-reference, callback mechanism and whether it is signed, whether the sandbox advances orders and fires shipment callbacks, the SKU for the D6 variant per region and its size label, bleed behaviour, accepted file formats, rate limit.

**Migration** New consumer migration `NNNN_supplier_sku_checks.sql`. Down path: `DROP TABLE supplier_sku_checks`. No change to REL-401 tables.

**Rollback** Set `SUPPLIER=mock` in staging. Nothing in production depends on the supplier until REL-402 ships, and REL-402 can still price from table rates when the supplier call is unavailable. Removing the daily availability call leaves the last recorded rows in place.

**Acceptance tests**

- Unit (`node --test`, mock client): `quote()` for the D6 SKU to a shippable country returns at least one method with `tracked=true`, integer minor units and a currency; a scripted untracked-only response returns an empty list.
- Unit: `getSupplierClient(env)` throws `supplier_unconfigured` with `SUPPLIER` unset or the key missing, and throws for `SUPPLIER=mock` when the environment is production; the CI guard step fails on that configuration.
- Unit (stubbed `fetch`): the adapter sends the configured auth header and versioned path; a 5xx followed by 200 makes exactly two calls; a 4xx makes one call and raises a typed `SupplierError`; a hung request aborts at 8 s; captured log output contains neither the API key nor the postal code.
- Contract suite: the same test file passes against the mock in CI and, in the staging job with the sandbox key, against the supplier sandbox: `getProduct` finds the D6 SKU for each region in the catalogue seed, `checkAvailability` answers for every shippable country, `quote` returns a tracked method. The staging run writes `supplier_sku_checks` rows.
- Integration (`wrangler dev --test-scheduled`, mock scripted 'SKU missing'): the daily run sets `sku_exists=0`, and `GET /v1/catalog` then reports the variant unavailable for that region.
- Unit: `SUPPLIER_API_VERSION` in `workers/api/wrangler.toml`, the adapter constant and the version in `docs/release/supplier-api-version.md` are equal; the doc has a non-empty entry for idempotency or lookup-by-reference.
- Leak scan (REL-510a harness): captured outbound quote requests made from the sentinel fixtures contain only the fields listed under data.

**External decisions and dependencies**

- REL-004a: direct read of the supplier reference and a sandbox call. It fixes the API version, the quote fields, the SKU codes for 30x40 cm and 12x16 in, and whether the sandbox progresses orders. This issue's adapter cannot be written before it.
- REL-004b: D7 signed and a supplier sandbox account opened. D7 rule: if the chosen version has neither working idempotency nor lookup-by-reference, the supplier changes to the runner-up and the adapter is written for that one instead.
- Owner: tracked shipping only at launch (D7); which regions are sold from (affects the SKU list).

**Design** none

**Evidence** Every supplier fact is grade B (search excerpts) or C (reviewer recollection): sandbox host and `X-API-Key` for v4; an idempotency header cited for v5 only and callbacks for v4 only; the existence of v5 itself rests on one blog excerpt; the SKU codes for the D6 size are unverified; untracked budget shipping is grade B. The research review refuted the claim that one version has all four features, so no field name from the research is used in this spec. Grade A (this repository): the mock-flag convention and the cron dispatch pattern.

**Notes** The adapter file name follows the provisional D7 choice and changes with it. The mock records every call so later tests can assert counts; it must also be able to answer 'already exists' and 'found by reference', which REL-502b needs.

### REL-408 · Sale terms, returns, shipping and duties pages; tax registrations; shippable country list

**Priority** P0 · **Owners** OWNER, WEB · **Depends on** REL-004b

Today the site has no sale terms, returns or shipping page (routes audit: 'support, returns, terms' missing), `make/index.html:199` says 'VAT included' with no registration behind it, and `orders/index.html` promises insured, tracked delivery with a signature. Done means: `/terms/`, `/returns/` and `/shipping/` are published from owner-signed values, each with a version and text hash that orders record; the shippable country list exists once and matches the server list used by quotes; and the tax registrations that make 'tax included' true are recorded and set up in the payment sandbox.

**Routes**

- /terms/ (new)
- /returns/ (new)
- /shipping/ (new: countries, tracked delivery, delivery windows, duties and import taxes)
- /checkout/ (links to the three pages from the details, quote and hand-off screens; built in REL-403)
- Footer on every `ga` layout page (three new links)

**Files and components**

- terms/index.html, returns/index.html, shipping/index.html (new; `layout: ga`; main policy text inside `<main data-policy>`)
- _data/commerce.yml (new: seller legal name and contact, launch currency, `shippable_countries` with ISO 3166-1 alpha-2 codes and a duties note key per country, returns window in days, damage-claim window in days, `owner_pending` flags)
- _data/policies.yml (new: kind, version, effective date, text sha256 for `sale_terms`, `returns`, `shipping`)
- _data/ga_nav.yml (footer links)
- workers/api/migrations-consumer/NNNN_commerce_seed.sql (new: seeds the REL-401 shippable-country rows and registers the three policy versions)
- scripts/check_commerce_data.mjs (new: compares `_data/commerce.yml` with the migration seed, checks policy hashes, fails on `owner_pending` in a release build)
- docs/release/tax-registrations.md (new: jurisdiction, registered yes or no, effective date, who watches thresholds; no secrets)
- make/index.html and orders/index.html (remove 'VAT included', 'insured, tracked' and signature-on-delivery claims unless the signed decisions make them true; the REL-202 retired-phrase test is extended)

**API contract**

- None. No endpoint is added. `GET /v1/catalog` (REL-401) serves the seeded country list, and `POST /v1/quotes` (REL-402) and `POST /v1/orders` (REL-403) read the current policy versions.

**Data contract**

- `_data/commerce.yml` is the owner-signed source for the pages; the consumer D1 country table from REL-401 is the source for pricing. The check script fails CI when the two differ.
- Policy versions: kinds `sale_terms`, `returns`, `shipping` registered through the policy-version store introduced by REL-302 (assumed shape `policy_versions(kind, version, text_sha256, effective_at)`, `UNIQUE(kind, version)`). Rows are append-only; a correction is a new version.
- Orders record `terms_version` and `terms_text_sha256` in `order_snapshots` (REL-400).
- Page content that must be present. `/terms/`: seller identity and contact; what is sold (made-to-order print, D6); price and tax statement; payment through the payment provider's hosted page; when the contract forms; the hold window in which cancelling is free (D16); production and delivery estimate; the 18+ condition; governing law. `/returns/`: cancellation before production (D13); no change-of-mind return for made-to-order goods if counsel confirms; damage or defect claim with photos inside the signed window, resolved by reprint or refund; refunds go to the original payment method. `/shipping/`: the country list as a real list; tracked delivery only (D7); prints ship rolled; who pays duties and import taxes per country group; no pickup and no physical venue.
- Copy rules from the design brief apply: partners are named by role ('our payment provider', 'our print partner (named here at launch)'); no placeholder amounts on a release build.

**Migration** New consumer seed migration `NNNN_commerce_seed.sql` inserting the country rows and the three policy versions. Down path: delete exactly those seeded rows (by code and by kind plus version). No schema change.

**Rollback** Revert the commit that adds the pages and footer links; `/checkout/` then has no terms to link, so `CHECKOUT_ENABLED` must be 0 while they are absent. Policy versions referenced by any order are never deleted; a wrong text is superseded by a new version.

**Acceptance tests**

- Build and link crawl (REL-003 job): `/terms/`, `/returns/` and `/shipping/` build, are linked from the footer, each has one `<h1>` and passes the 4.5:1 text contrast check; the crawl finds no dead link to them.
- CI script test: the ISO codes in `_data/commerce.yml` equal the country rows after all consumer migrations are applied to an empty database; adding a country to one side only fails the job.
- CI script test: the sha256 of each page's `<main data-policy>` text equals the registered `text_sha256` of its current version; editing the copy without adding a version fails.
- Grep test (extends the REL-202 test): the three pages, `/make/`, `/orders/` and `/checkout/` contain none of 'insured', 'signature on delivery', 'free returns', 'TBD', 'Lorem', 'CHF 000'; 'VAT included' or 'tax included' appears only when `docs/release/tax-registrations.md` lists at least one registration; a release build fails while any `owner_pending: true` remains.
- Playwright (1440, 390, 320 px): `/shipping/` shows exactly the countries in the data file as list items, readable without horizontal scroll at 320; each policy page is reachable from the `/checkout/` details and quote screens and returns focus to the link on Back.
- Manual, recorded, payment sandbox only: a tax registration exists in the sandbox for each jurisdiction marked registered; a test-card checkout to a registered country shows tax greater than zero inside an unchanged total, and to a listed unregistered country shows the same total with zero tax. The record names the sandbox, the date and the session ids.
- Document check: REL-004b's decision record has signed entries for legal entity and account country, shippable countries, refund and damage policy, duties stance and launch currency; the check script fails when one is missing.

**External decisions and dependencies**

- REL-004b (owner; gates start): legal entity and payment account country; launch currency; tax registrations and who watches thresholds; shippable countries; who bears duties; refund and damage policy and its windows; support mailbox.
- REL-004c (counsel; gates release at G2, not start): the consumer-law position on made-to-order goods and withdrawal rights, governing law, required pre-contract information, and the wording of all three pages. Every legal statement in the drafts is grade C until this review.
- REL-004a: direct read of the supplier's terms for its reprint and damage window (the research found 14 days in the terms and 30 days in the help centre) before our own claim window is fixed.
- Owner: the customer claim window should be shorter than the supplier's so a reprint can still be claimed upstream.

**Design** B4: details (default, unshippable), quote (the terms links and the duties note). The three policy pages are plain text pages with no drawn screen.

**Evidence** Grade A (this repository): no terms, returns or shipping page exists; the current claims are at `make/index.html:179,199` and `orders/index.html`. Grade B (search excerpts): the payment provider's tax product calculates only where a registration is active and returns zero elsewhere; it does not calculate customs duties; an IOSS registration covers consignments up to 150 EUR; supplier reprint windows; prints above A4 ship rolled; budget shipping is typically untracked. Grade C (model recall): every legal claim, including the made-to-order exemption. None of the B or C items is settled; the acceptance tests check our own data and a sandbox run, not the vendor claims.

**Notes** The plan lists 'tax registrations' as part of this issue; the registrations themselves are an owner action outside the repository, so the deliverable here is the record, the sandbox configuration and the copy that depends on them. The plan gives REL-408 only REL-004b as a dependency; the pages also reuse the policy-version store from REL-302 (Wave 2), which is earlier in the plan and so not a new ordering problem.

### REL-402 · Quote: POST /v1/quotes prices an approved proof and a full address from server tables; single use; fails closed

**Priority** P0 · **Owners** API · **Depends on** REL-308, REL-502a, REL-408

Today prices are client constants in two tables that disagree (`workers/api/client/make.ts:56-65`, `workers/api/client/objects.ts:10-29`), delivery is hard-coded 'CHF 0' and no server computes a total. Done means: `POST /v1/quotes` takes an approved proof and the full delivery address and returns a final total (item, shipping, tax-inclusive, delivery window, expiry) derived only from the REL-401 catalogue and, where available, the supplier quote from REL-502a. A quote can be redeemed by one order only, and no quote is issued when neither a supplier quote nor a table rate exists.

**Routes**

- /checkout/ (details and quote screens call this endpoint; the page is built in REL-403)

**Files and components**

- workers/api/src/quotes/handlers.ts (new)
- workers/api/src/quotes/price.ts (new: pure pricing function over catalogue rows; unit-tested)
- workers/api/src/quotes/address.ts (new: validation and normalisation)
- workers/api/src/db/quotes.ts (new; exports the `redeemQuote` statement used inside the REL-403 order batch)
- workers/api/src/index.ts (mount routes; add the PII purge to the `0 4 * * *` branch of `scheduled`)
- workers/api/migrations-consumer/NNNN_quotes.sql (new)
- workers/api/test/quotes.test.mjs, workers/api/test/quotes.price.test.mjs (new)

**API contract**

- POST /v1/quotes — auth: consumer session (`requireConsumer`, guest or member), Origin check, optional `Idempotency-Key` header, rate limit 10 per minute per account through `checkRateLimit` (`workers/api/src/lib/rateLimit.ts:15`) — request `{proof_id, ship_to:{name, line1, line2, city, region, postal_code, country}}`; the schema is strict and any other field (variant, price, amount, currency, shipping) is rejected — response 201 `{quote:{id, expires_at, currency, items:[{variant_id, title, size_label, qty:1, unit_minor}], shipping:{label, tracked:true, amount_minor, delivery_days_min, delivery_days_max}, tax:{behavior:'inclusive', included_minor:null}, total_minor, destination:{country, postal_code_masked}, duties_note_key, terms_version}}`; 200 with the same quote on an idempotent replay — errors: 400 `unknown_field` or `invalid_request`; 401; 404 `not_found` (unknown proof or another account's); 409 `proof_not_approved`; 409 `sample_not_printable`; 409 `variant_unavailable`; 409 `no_shipping_rate`; 422 `invalid_address` with `fields:[{field, code}]`; 422 `unshippable_country`; 429; 503 `checkout_closed`
- GET /v1/quotes/:id — auth: owner — response the same body plus `state:'open'|'redeemed'|'expired'|'superseded'`, `no-store` — errors: 401, 404

**Data contract**

- Table `quotes` (consumer D1): `id TEXT PRIMARY KEY`, `account_id TEXT NOT NULL`, `proof_id TEXT NOT NULL`, `piece_id TEXT NOT NULL`, `variant_id TEXT NOT NULL`, `region TEXT NOT NULL`, `supplier_sku TEXT NOT NULL`, `size_label TEXT NOT NULL`, `currency TEXT NOT NULL`, `item_minor INTEGER NOT NULL`, `shipping_minor INTEGER NOT NULL`, `shipping_method TEXT NOT NULL`, `shipping_source TEXT NOT NULL CHECK (shipping_source IN ('table','supplier'))`, `tax_behavior TEXT NOT NULL`, `total_minor INTEGER NOT NULL`, `delivery_days_min INTEGER`, `delivery_days_max INTEGER`, `supplier_quote_status TEXT NOT NULL CHECK (supplier_quote_status IN ('ok','unavailable'))`, `supplier_cost_json TEXT`, `ship_to_json TEXT`, `country TEXT NOT NULL`, `terms_version TEXT NOT NULL`, `state TEXT NOT NULL CHECK (state IN ('open','redeemed','expired','superseded'))`, `idempotency_key TEXT UNIQUE` (stored as `quote:{account_id}:{client key}`), `created_at`, `expires_at`, `redeemed_at`, `redeemed_order_id TEXT`.
- Indexes: partial unique `quotes_one_open ON quotes(account_id, proof_id) WHERE state='open'` (partial-index precedent: `workers/api/migrations/0007_frozen_versions.sql`); index `(state, expires_at)`.
- Pricing rules, all server-side: variant comes from the proof, never from the request; item price and currency from the catalogue variant; country must be in the shippable list (REL-408 seed); region and SKU from `variant_regions` with `available=1`; shipping charge is the `shipping_rates` table rate for the country when a row exists, otherwise the supplier's cheapest tracked method only if it is quoted in the catalogue currency; if neither exists the answer is 409 `no_shipping_rate`. An explicit supplier 'cannot ship' or 'SKU unavailable' fails the quote even when a table rate exists; a supplier timeout with a table rate proceeds with `supplier_quote_status='unavailable'`.
- `total_minor = item_minor + shipping_minor`, final and tax-inclusive (D8). The amount of tax inside the total is recorded at the paid claim (REL-404), so `included_minor` is null here.
- `supplier_cost_json` stores the supplier, API version, item and shipping cost, currency and time, for the later cost comparison at submission (REL-503).
- Single use: `redeemQuote` is `UPDATE quotes SET state='redeemed', redeemed_at=?, redeemed_order_id=? WHERE id=? AND state='open' AND expires_at > ?`; `orders.quote_id` is UNIQUE (REL-400). Creating a new quote for the same account and proof first sets the earlier open one to `superseded` in the same batch.
- Expiry: `QUOTE_TTL_MIN` (default 30). State is read as `expired` when `expires_at` has passed; the daily job sets it and nulls `ship_to_json` on quotes that were never redeemed and are older than 24 h.
- Address rules: NFC-normalised, trimmed, control characters rejected; `name` 1-70, `line1` 1-100, `line2` 0-100, `city` 1-60, `country` uppercase alpha-2, `postal_code` matched against a per-country pattern for listed countries, `region` required where the seed marks it required. No phone number is collected in v1.
- Never logged or sent to analytics: any `ship_to` field, the idempotency key. Logged: quote id, country, variant id, totals, `supplier_quote_status`. Outbound to the supplier: SKU, country, postal code and region only.

**Migration** New consumer migration `NNNN_quotes.sql` creating `quotes` and its indexes. Down path: `DROP TABLE quotes`. Applied in staging first with a Time Travel bookmark.

**Rollback** `CHECKOUT_ENABLED=0` makes both routes return 503 `checkout_closed` and the checkout page shows the not-open-yet block. The down migration is allowed only before any `orders.quote_id` exists.

**Acceptance tests**

- Integration (`wrangler dev`, mock supplier, seeded catalogue, synthetic piece with an approved proof): a valid request returns 201; the row's `item_minor`, `shipping_minor` and `total_minor` equal the values computed by `price.ts` from the seed; `expires_at` is 30 minutes ahead.
- Tamper test (integration plus a 200-case mutation run): bodies that add `variant_id`, `unit_minor`, `total_minor`, `currency` or `shipping` get 400 `unknown_field` and create no row; another account's `proof_id` gets 404; an unapproved proof gets 409; an unlisted country gets 422. For every 2xx in the run, the stored amounts equal the catalogue-derived amounts.
- Fail-closed test (mock supplier scripted): 'SKU unavailable' returns 409 `variant_unavailable`; timeout with a table rate returns 201 with `supplier_quote_status='unavailable'`; timeout with no table rate returns 409 `no_shipping_rate`; a supplier quote in a different currency with no table rate returns 409. No response carries a zero or client-supplied shipping amount.
- SQL and integration: two concurrent `redeemQuote` statements for one quote change one row in total; an expired quote (injected clock) redeems zero rows; `GET /v1/quotes/:id` then reports `redeemed` or `expired`.
- Integration: a second POST for the same proof with a different address sets the first quote to `superseded`, and redeeming the first changes zero rows; a POST replayed with the same `Idempotency-Key` returns the same quote id.
- Integration: a piece stamped `sample` by the server returns 409 `sample_not_printable`; a US address returns the inch size label and a CH address the centimetre label from the seed fixture.
- Unit (`address.ts`): missing fields, over-long fields, control characters and a postal code that does not match the country pattern each produce one `{field, code}` entry; a valid address round-trips unchanged after normalisation.
- Leak scan (REL-510a harness, sentinel name, street and postal code): access log lines and analytics rows contain none of them; the captured supplier quote request contains country, postal code and region only; after the purge job an unredeemed quote older than 24 h has `ship_to_json` null.

**External decisions and dependencies**

- REL-004b: launch currency; whether customer shipping is a table rate (default here) or supplier cost passed through; shippable countries (through REL-408).
- REL-004a: the supplier quote's fields, validity and currency; the supplier's address field limits. Grade B until read directly.
- REL-004a and counsel: whether the tax amount must be shown before payment. If it must, a tax-calculation call against the payment provider has to be verified first; no such call was read in this project's research, so this spec shows 'tax included' with a final total and records the amount at payment.
- REL-408: the country list and the terms version must exist before a quote can be issued.

**Design** B4: details (default, errors, unshippable), quote (default, expired)

**Evidence** Grade A (this repository): two client price tables that disagree; no server price. Grade A (Cloudflare docs): D1 `batch()` is one transaction, which the supersede-and-insert pair relies on. Grade B: the supplier quote returns one quote per shipping method; the supplier sizes US and AU orders in inches and elsewhere in centimetres; the hosted payment page cannot change shipping by address, which is why the full address is taken before the quote (D8). Design rule from the commerce critic: fail closed when neither a supplier quote nor a table rate exists.

**Notes** The plan writes the request as `{proof, address}`; the email is not part of the quote because REL-403 uses the verified email of the account. The plan's response lists 'tax'; with inclusive prices the total is exact without a pre-computed tax amount, and this spec returns the behaviour and a null amount rather than an unverified estimate. The plan gives this issue to API only; the `/checkout/` details and quote screens that call it are listed under REL-403, which has a WEB owner.

### REL-400 · Order schema and state machine: orders, immutable snapshots, events, checkout attempts, production jobs, webhook inbox, refunds

**Priority** P0 · **Owners** API · **Depends on** REL-101, REL-401, REL-402

Today there is no order, payment, webhook or refund table and no state machine; the only payment path is an on-chain token purchase whose claim and credit are two separate writes (`workers/api/src/tokens/handlers.ts:175-188`). Done means: the consumer database holds `orders`, `order_snapshots` written at creation and sealed at payment, append-only `order_events`, `checkout_attempts` with at most one open per order, `production_jobs(order, seq, kind)` with at most one active job, `webhook_events` and `refunds`; every status change goes through one explicit transition table enforced by a trigger; and the state diagram is published and generated from the same table.

**Routes**

- None. This issue adds no page and no HTTP route.

**Files and components**

- workers/api/migrations-consumer/NNNN_orders.sql (new: tables, indexes, triggers, `order_transitions` seed)
- workers/api/src/orders/state.ts (new: `ORDER_STATUSES`, `TRANSITIONS`, `FULFILMENT_RANK`, `transitionStatements(db, {orderId, from, to, version, actor, detail})` returning the guarded UPDATE and the event INSERT for use inside a caller's batch)
- workers/api/src/db/orders.ts (new: typed row readers and the insert statement builders used by REL-403 and REL-404)
- workers/api/scripts/gen_order_state_doc.mjs (new: writes the diagram and table from `state.ts`)
- docs/release/order-state-machine.md (new, generated: Mermaid `stateDiagram-v2` plus the transition table with triggers)
- workers/api/test/orders.schema.test.mjs, workers/api/test/orders.state.test.mjs (new; `node:sqlite` applying the consumer migrations)

**API contract**

- None. Internal only: `transitionStatements(...)` is the single way to change `orders.status`; callers add its two statements to their own `db.batch`. Later issues own the routes (REL-403 `POST /v1/orders`, REL-404 `POST /v1/webhooks/payments`).

**Data contract**

- All tables live in the consumer D1 (D11); no foreign key or batch crosses into the maker database. Ids are random 128-bit text; nothing is derived from the recipe or the kept number.
- `orders`: `id TEXT PRIMARY KEY`, `public_number TEXT NOT NULL UNIQUE` (random, non-sequential, shown to the customer), `account_id TEXT NOT NULL REFERENCES accounts(id)`, `piece_id TEXT` and `proof_id TEXT` (set NULL when the piece is deleted; never cascade), `quote_id TEXT NOT NULL UNIQUE`, `status TEXT NOT NULL CHECK (status IN (the 15 states below))`, `resume_status TEXT`, `currency TEXT NOT NULL`, `total_minor INTEGER NOT NULL`, `captured_minor INTEGER NOT NULL DEFAULT 0`, `refunded_minor INTEGER NOT NULL DEFAULT 0`, `payment_intent_id TEXT UNIQUE`, `current_attempt_no INTEGER NOT NULL DEFAULT 0`, `client_idempotency_key TEXT NOT NULL`, `hold_until INTEGER`, `paid_at`, `cancelled_at`, `shipped_at`, `delivered_at`, `dispute_outcome TEXT`, `version INTEGER NOT NULL DEFAULT 0`, `created_at`, `updated_at`. `UNIQUE(account_id, client_idempotency_key)`; indexes `(account_id, created_at)` and `(status, updated_at)`.
- `order_snapshots` (one per order, written in the same batch as the order): `order_id TEXT PRIMARY KEY REFERENCES orders(id)`, `variant_id`, `product_title`, `size_label`, `supplier`, `supplier_sku`, `region`, `currency`, `item_minor`, `shipping_minor`, `shipping_method`, `tax_behavior`, `total_minor`, `delivery_days_min`, `delivery_days_max`, `proof_id`, `proof_version`, `crop_json`, `master_id`, `master_key`, `ordered_master_key`, `master_sha256`, `master_width_px`, `master_height_px`, `master_format`, `renderer_version`, `engine_version`, `ship_to_json`, `contact_email`, `terms_version`, `terms_text_sha256`, `print_consent_event_id`, `supplier_cost_json`, `created_at`; payment facts written once at the paid claim: `sealed_at`, `checkout_session_id`, `payment_intent_id`, `amount_paid_minor`, `tax_included_minor`. It holds the master hash and print spec, never the recipe, the image, a window time or a number derived from data.
- Snapshot triggers: `BEFORE UPDATE OF` any creation column raises `snapshot_immutable`; `BEFORE UPDATE ... WHEN OLD.sealed_at IS NOT NULL` raises; `BEFORE DELETE` raises while the order is not terminal (retention after terminal is REL-309).
- `order_addresses` (append-only corrections; row 1 copies the snapshot): `order_id`, `seq`, `ship_to_json`, `reason`, `actor`, `created_at`, `UNIQUE(order_id, seq)`. Used by REL-506a 'fix address and resubmit'.
- `order_events` (append-only): `id INTEGER PRIMARY KEY AUTOINCREMENT`, `order_id`, `seq INTEGER NOT NULL` (equals the order `version` after the change), `kind` (`status_changed`, `attempt_opened`, `attempt_closed`, `payment_event`, `job_state`, `refund_state`, `dispute`, `address_changed`, `note`), `from_status`, `to_status`, `actor_kind` (`customer`, `payment_webhook`, `workflow`, `sweeper`, `supplier`, `ops`, `system`), `actor_ref`, `detail_json` (codes and ids only, no personal data), `created_at`; `UNIQUE(order_id, seq)`; triggers raise on UPDATE and DELETE.
- `checkout_attempts`: `id TEXT PRIMARY KEY`, `order_id`, `attempt_no INTEGER NOT NULL`, `provider`, `session_id TEXT UNIQUE`, `idempotency_key TEXT NOT NULL UNIQUE` (always `checkout:{order_id}:{attempt_no}`), `status TEXT NOT NULL CHECK (status IN ('creating','open','complete','expired','failed'))`, `expires_at`, `created_at`, `closed_at`; `UNIQUE(order_id, attempt_no)`; partial unique index `ON checkout_attempts(order_id) WHERE status IN ('creating','open')`.
- `production_jobs`: `id TEXT PRIMARY KEY` (also the supplier idempotency key and reference in REL-502b), `order_id`, `seq INTEGER NOT NULL`, `kind TEXT NOT NULL CHECK (kind IN ('original','reprint'))`, `state TEXT NOT NULL CHECK (state IN ('queued','held','submitting','submitted','in_production','shipped','delivered','cancel_requested','cancelled','failed'))`, `attempt INTEGER NOT NULL DEFAULT 0`, `supplier`, `supplier_order_id`, `address_seq INTEGER NOT NULL DEFAULT 1`, `artwork_token_hash`, `tracking_json` (carrier, number, URL, ship date: also the dispute evidence fields), `last_error_code`, `created_by`, `action_idempotency_key TEXT UNIQUE`, timestamps; `UNIQUE(order_id, seq)`; partial unique index `ON production_jobs(order_id) WHERE state NOT IN ('delivered','cancelled','failed')` so one job is active per order and a reprint is job `seq+1`.
- `webhook_events`: `provider TEXT`, `event_id TEXT`, `PRIMARY KEY (provider, event_id)`, `type`, `object_id`, `order_id`, `received_at`, `processed_at`, `outcome` (`claimed`, `duplicate`, `ignored`, `unfulfillable`, `deferred`, `error`). No payload is stored; handlers re-fetch the object.
- `refunds`: `id TEXT PRIMARY KEY`, `order_id`, `payment_intent_id TEXT NOT NULL`, `payment_captured_minor INTEGER NOT NULL`, `amount_minor INTEGER NOT NULL CHECK (amount_minor > 0)`, `currency`, `reason TEXT NOT NULL CHECK (reason IN ('unfulfillable','duplicate_payment','cancelled','supplier_failure','attention_timeout','ops'))`, `state TEXT NOT NULL CHECK (state IN ('created','pending','succeeded','failed','cancelled'))`, `provider_refund_id TEXT UNIQUE`, `idempotency_key TEXT NOT NULL UNIQUE` (always `refund:{id}`), `dedupe_key TEXT UNIQUE` (`auto:{payment_intent_id}` for automatic refunds, the action key for ops refunds), `requested_by`, `failure_code`, timestamps. Trigger `refunds_sum_guard` (`BEFORE INSERT`) raises `refund_exceeds_captured` when the sum of `amount_minor` over rows of the same `payment_intent_id` in `created`, `pending` or `succeeded`, plus the new amount, exceeds `payment_captured_minor`.
- `order_transitions(from_status, to_status, PRIMARY KEY(from_status, to_status))`, seeded from the list below. Trigger `orders_status_guard` (`BEFORE UPDATE OF status ON orders`) raises `illegal_transition` when the pair is not in the table. Application code changes status only with `UPDATE orders SET status=?, version=version+1 WHERE id=? AND status=? AND version=?` plus an `order_events` insert guarded on the new version, in one batch. Pattern reused: the single-batch guarded mutation in `applyLedgerEntry` (`workers/api/src/db/tokens.ts:153-245`) and the UNIQUE claim row in `claimPurchase` (`:340-378`).
- General rules: a status changes only for a full refund; partial refunds are visible through `refunds` rows. Fulfilment rank is in_hold 1, submitting 2, in_production 3, shipped 4, delivered 5; a supplier update never lowers it. An unpaid order is never cancelled on a local timer alone.
- State `awaiting_payment` (order and snapshot created by REL-403). -> `paid`: the claim batch in `fulfilCheckout` (REL-404), reached from the payment webhook, the return-page refresh (REL-403) or the sweeper (REL-407a). -> `paid_unfulfillable`: the same function, when a verified paid session fails a claim guard (sample piece, master row missing, amount or currency mismatch). -> `cancelled`: the customer cancels the unpaid order or deletes the piece, after the open session is expired through the provider API and read back; or the sweeper after the payable window once the provider confirms every attempt is expired.
- State `paid` (claimed, job 1 queued, workflow not yet started). -> `in_hold`: order workflow start (REL-503) or sweeper re-drive (REL-407a); sets `hold_until` (D16). -> `cancel_requested`: customer or operator cancel (REL-406). -> `disputed`: dispute opened (REL-410).
- State `paid_unfulfillable` (money captured, order cannot be made). -> `refund_pending`: the automatic refund row is executed (REL-404, REL-410). -> `disputed`.
- State `in_hold` (paid, job queued, not yet sent to the supplier; cancel is clean). -> `submitting`: the workflow after `hold_until`, in the same batch as the job's `queued -> submitting` (REL-502b, REL-503). -> `cancel_requested`: customer or operator cancel with the job's `queued -> cancel_requested` (REL-406). -> `needs_attention`: the workflow finds the ordered master missing or its hash different (`master_unavailable`). -> `disputed`.
- State `submitting` (supplier create in flight). -> `in_production`: the workflow once the supplier order is confirmed or found by reference lookup (REL-502b). -> `needs_attention`: the supplier rejects the order, creates it with issues, or retries are exhausted (REL-506a). -> `cancel_requested`: a cancel arrives; the supplier cancel is attempted once the create outcome is known (REL-406). -> `disputed`.
- State `in_production` (supplier accepted). -> `shipped`: supplier poke followed by a re-fetch (REL-502b) or the polling fallback (REL-503). -> `needs_attention`: supplier issue or hold (REL-506a). -> `cancel_requested`: customer or operator cancel; the supplier cancel is called (REL-406). -> `cancelled`: the supplier reports the order cancelled on its side (terminal supplier failure; REL-406 then refunds). -> `disputed`.
- State `shipped`. -> `delivered`: carrier status from a supplier re-fetch, or the workflow at the labelled estimate, with the source recorded in the event (REL-503, REL-504). -> `needs_attention`: the customer reports a problem (REL-504), the parcel returns to sender, or an operator opens an issue. -> `disputed`.
- State `delivered`. -> `needs_attention`: a customer problem report inside the claim window, or an operator. -> `disputed`. Otherwise terminal.
- State `needs_attention` (operator queue). -> `in_hold`: an operator resubmits after an address fix or creates reprint job `seq+1` (REL-506a; workbench in REL-509). -> `in_production`, `shipped` or `delivered`: a supplier re-fetch shows the issue cleared, or an operator closes a report with no action and the order returns to the fulfilment state on record. -> `cancel_requested`: cancel while a live supplier order exists. -> `refund_pending`: operator refund, or the automatic refund after the REL-506a time limit, when no live supplier order exists. -> `disputed`.
- State `cancel_requested`. -> `cancelled`: the job was cancelled before submission (same batch), or the supplier confirms the cancel (REL-406). -> `in_production`: the supplier refuses the cancel; the customer is told why. -> `needs_attention`: the cancel outcome is still unknown past the sweeper limit (REL-407a). -> `disputed`.
- State `cancelled`. -> `refund_pending`: automatic full refund when `captured_minor > 0` (REL-406, REL-410). -> `paid_unfulfillable`: a paid session arrives for an order cancelled while unpaid (REL-404). -> `disputed`: only when money was captured. Terminal when nothing was captured.
- State `refund_pending` (full refund created at the provider). -> `refunded`: refund events confirm success and the succeeded sum equals the captured amount (REL-410). -> `refund_failed`: a failed-refund event, or the sweeper's pending limit (REL-410, REL-407a). -> `disputed`.
- State `refunded`. Terminal, except -> `disputed`.
- State `refund_failed` (operator task). -> `refund_pending`: an operator retries with a new refund row. -> `refunded`: an operator records a refund made by another route, with an audit entry (REL-509). -> `disputed`.
- State `disputed` (entered from any state with `captured_minor > 0` by a dispute-opened event, REL-410; `resume_status` stores the state it came from, and supplier updates advance `resume_status` under the rank rule while the dispute is open). -> `in_production`, `shipped`, `delivered` or `refunded`: the dispute closes in our favour and fulfilment had already been submitted; the order returns to `resume_status`. -> `needs_attention`: it closes in our favour while the job was held; an operator releases or refunds. Lost: the order stays `disputed` with `dispute_outcome='lost'` and is terminal.

**Migration** New consumer migration `NNNN_orders.sql`: the eight tables, the `order_transitions` seed, indexes and triggers. Down path: drop triggers, then tables in reverse dependency order (`refunds`, `webhook_events`, `production_jobs`, `checkout_attempts`, `order_events`, `order_addresses`, `order_snapshots`, `orders`, `order_transitions`). Rehearsed on a staging copy with a Time Travel bookmark before the apply. Migrations 0001-0021 are not edited.

**Rollback** All tables are new, so the down migration is safe while they are empty. Once any order row exists in an environment the down path is forbidden there: fix forward with a new migration, or restore to the bookmark only together with the REL-605 restore procedure. A change to the transition list is a new migration that inserts or deletes `order_transitions` rows and regenerates the document.

**Acceptance tests**

- SQL test (`node:sqlite`): the consumer migrations apply in order to an empty database; `PRAGMA foreign_key_check` returns nothing; the down script leaves no table, index or trigger from this issue.
- SQL test: for all 225 ordered pairs of the 15 states, an UPDATE of `orders.status` succeeds exactly for the pairs in `order_transitions` and raises `illegal_transition` for the rest; each allowed change made through `transitionStatements` writes exactly one `order_events` row with matching `seq`, and a stale `version` changes nothing and writes no event.
- SQL test: updating any creation column of `order_snapshots` fails; the five payment-fact columns can be set once; after `sealed_at` every UPDATE fails; UPDATE and DELETE on `order_events` fail.
- SQL test: a second `creating` or `open` attempt for one order violates the partial unique index; after the first is `expired` the second inserts; `idempotency_key` equals `checkout:{order_id}:{attempt_no}`; two orders cannot share a `quote_id`.
- SQL test: a second non-terminal `production_jobs` row for one order is rejected; after job 1 is `delivered`, a `reprint` row with `seq=2` inserts; `(order_id, seq)` is unique.
- SQL test: with `payment_captured_minor=10000`, refunds of 6000 and 4000 insert and a further 1 raises `refund_exceeds_captured`; a `failed` row does not count toward the sum; a second row with the same `dedupe_key` is rejected; inserting the same `(provider, event_id)` into `webhook_events` with `ON CONFLICT DO NOTHING` changes zero rows.
- Unit: `docs/release/order-state-machine.md` equals the generator output from `state.ts`, lists all 15 states and names a trigger for every transition; a random walk of 1,000 legal steps never leaves the state set, and the fulfilment rank never decreases on a supplier-driven step.
- Leak scan (REL-510a harness): no column created here can hold a recipe, a kept or preview number or a window time (schema allow-list test), and a D1 dump taken after inserting an order built from the sentinel piece contains no sentinel value.

**External decisions and dependencies**

- REL-004b: D9 (D1 as the source of truth with an explicit state machine), D13 (cancel and refund before production; finish when in production) and D16 (hold window) signed; they fix the `in_hold` and `cancel_requested` rules.
- Owner: the payable window for an unpaid order (default 24 h, `ORDER_PAYABLE_HOURS`) and the hold length inside 30-60 minutes (`HOLD_MINUTES`, default 45).
- REL-004c (counsel): how long `order_snapshots` and `order_addresses` are kept after an order is terminal (statutory period, D12); the redaction job is REL-309.

**Design** none (the diagram is this issue's deliverable; its states are drawn on B4 returned and B5 order)

**Evidence** Grade A (this repository): no order, payment, webhook or refund code exists; the ledger and claim patterns named above; partial unique index and trigger precedents in migrations 0007 and 0012. Grade A (Cloudflare docs): D1 `batch()` runs as one transaction and rolls back fully; no interactive transactions; each database is single-threaded, which is what makes the trigger-based sum guard safe. Grade B: payment events can arrive more than once and out of order, which is why the inbox key and the version check exist. The state list and the per-job reprint rule come from the commerce critic findings and the approved plan.

**Notes** The plan's table list has no `order_addresses` and no `order_transitions`; both are added because REL-506a needs an address correction that does not touch the immutable snapshot, and the plan asks for an explicit transition table. The refund sum guard is per payment intent, not per order, so that a surplus second payment can be refunded in full without breaking 'sum never above captured'. `disputes` is created in REL-410. The plan lists REL-402 as a dependency, so `orders.quote_id` can reference `quotes`. Names of REL-101 and REL-401 tables are assumed as the plan writes them.

### REL-403 · Checkout: POST /v1/orders opens one hosted payment session per attempt; order read; return page driven by server state

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-400, REL-103

Today checkout is a disabled button ('Checkout opens at launch', `make/index.html:198`) and there is no order route, payment client or return page. Done means: `POST /v1/orders` with a client idempotency key redeems one quote, writes the order and its snapshot, and opens one hosted payment session keyed `checkout:{order}:{attempt}`; a new attempt first expires the old session and reads its status back; `GET /v1/orders/:id` serves the owner only; `/checkout/` collects contact and address, shows the quote and hands off; `/checkout/return/` shows paid, pending, declined, expired or abandoned from server state and nothing from the URL alone.

**Routes**

- /checkout/ (new: screens details, quote, handoff)
- /checkout/return/ (new: paid, pending, declined, expired, abandoned)
- /orders/view/ (new, minimal: order number, status in words, item, masked destination; the timeline is REL-504)
- /orders/ (existing static page: its 'No orders' notice gains a link to the signed-in order view; the list itself is REL-504)

**Files and components**

- workers/api/src/orders/handlers.ts (new: create, resume, read)
- workers/api/src/payments/types.ts (new: `PaymentClient` with `createCheckoutSession`, `retrieveSession`, `expireSession`)
- workers/api/src/payments/stripe.ts (new: adapter; exact SDK version pinned in `workers/api/package.json`; `apiVersion`, `maxNetworkRetries` and `timeout` set explicitly)
- workers/api/src/payments/fake.ts (new: scriptable fake for CI; refused in production)
- workers/api/src/payments/index.ts (new: `getPaymentClient(env)`; fails closed)
- workers/api/src/index.ts, workers/api/src/types.ts, workers/api/wrangler.toml (routes, Env, vars per environment)
- checkout/index.html, checkout/return/index.html, orders/view/index.html (new; `layout: ga`; no wallet bundle per REL-607a)
- workers/api/client/checkout.ts -> assets/js/ga-checkout.js; workers/api/client/order-status.ts -> assets/js/ga-order-status.js (new)
- assets/css/ga-checkout.css (new)
- workers/api/package.json (`build:checkout`, `build:order-status`, added to `build:all`; payment SDK dependency)
- workers/api/test/orders.create.test.mjs, workers/api/test/checkout.attempts.test.mjs (new)
- Playwright specs for the checkout and return screens in the REL-003 suite
- .github/workflows/worker-api.yml (guard: `PAYMENT_PROVIDER=fake` under `env.production` fails)
- docs/release/payment-config.md (new: pinned API version, webhook endpoint version, payment-method configuration id, adaptive pricing off; no secrets)

**API contract**

- POST /v1/orders — auth: consumer session whose account has a verified email identity (REL-103), Origin check, required `Idempotency-Key` header (16-64 characters) — request `{quote_id, confirm_duplicate}`; nothing else is accepted — response 201 `{order:{id, public_number, status:'awaiting_payment', total_minor, currency}, checkout:{url, expires_at}}`; 200 with the same order (and the same URL while the attempt is open) on a replay of the key — errors: 400 `idempotency_key_required`; 401; 403 `email_verification_required`; 403 `consent_required` (no live `print_and_send_to_printer` consent); 404 `not_found`; 409 `quote_expired`; 409 `quote_already_used`; 409 `open_order_exists` with `order_id` (an unpaid order for the same proof: resume it); 409 `paid_order_exists` unless `confirm_duplicate:true`; 409 `sample_not_printable`; 409 `master_unavailable`; 502 `payment_provider_unavailable` with `order_id` (the order exists; retry through the next route); 503 `checkout_closed`
- POST /v1/orders/:id/checkout — auth: owner, Origin check — request none — response 200 `{checkout:{url, expires_at}}`: the same URL when the current attempt is open; otherwise the old session is expired and read back, and attempt n+1 is opened — errors: 404; 409 `already_paid` (the read-back showed a completed session; the claim function ran); 409 `not_payable` (status is not `awaiting_payment` or the payable window has passed); 502 `payment_provider_unavailable`
- GET /v1/orders/:id — auth: owner session only — request optional `refresh=1` (reads the current session from the provider, at most once per 5 s per order, and runs the REL-404 claim function when it is complete and paid) — response `{order:{id, public_number, status, display_state:'paid'|'pending'|'declined'|'expired'|'abandoned'|null, total_minor, currency, created_at, items:[{title, size_label, qty, unit_minor}], shipping_minor, destination_masked, attempt:{state, expires_at}, can_resume}}`, `Cache-Control: no-store` — errors: 404 with one fixed body for unknown ids, other accounts and missing sessions (never 403)

**Data contract**

- No new table: uses `orders`, `order_snapshots`, `order_addresses`, `order_events`, `checkout_attempts` (REL-400) and `quotes` (REL-402).
- Create batch (one `db.batch`, every statement self-guarded): `redeemQuote`; insert `orders` (`awaiting_payment`, `current_attempt_no=1`); insert `order_snapshots` copied from the quote, the approved proof, the `ready` master row, the current terms version and the print consent event; insert `order_addresses` row 1; insert `checkout_attempts` (`creating`, key `checkout:{order_id}:1`); insert the `order_events` row. A lost race fails on `orders.quote_id UNIQUE` and returns the winner's order to the same account.
- Idempotency scopes: order creation `UNIQUE(account_id, client_idempotency_key)`; quote `orders.quote_id UNIQUE`; payment session provider key `checkout:{order_id}:{attempt_no}`, reused unchanged when the create outcome is unknown; one `creating` or `open` attempt per order by the partial unique index.
- New attempt rule: call `expireSession` on attempt n, then `retrieveSession`; if it is complete, run the claim function and stop; if expired, mark attempt n `expired`, insert attempt n+1 and create the session with the new key.
- Session parameters, all from the snapshot: payment mode on the hosted page; `client_reference_id` = order id; metadata `order_id` and `attempt_no`; one line item with `price_data` (currency, `unit_amount`, `tax_behavior` inclusive, `product_data` name = product title and size label, tax code under `product_data`); exactly one shipping option built from the snapshot; shipping address collection limited to the snapshot country; `customer_email` = the verified account email; adaptive pricing disabled; automatic tax enabled; the payment-method configuration id for cards and wallets; `expires_at` = now + `CHECKOUT_SESSION_TTL_MIN` (default 30); success and cancel URLs `{SITE_ORIGIN}/checkout/return/?o={order_id}`. Never in the payload: artwork image, piece title, piece or proof id, kept or preview number.
- Display state on the return page: `paid` when status is past `awaiting_payment` and not unfulfillable; `pending` when the provider read shows the session complete but the claim is not recorded yet; `declined` when the session is open and the provider read reports a failed payment attempt; `expired` when the current attempt is expired and the order is still payable; `abandoned` when the attempt is open and unpaid.
- Client storage: one `Idempotency-Key` per quote in `sessionStorage` under `ga.checkout.key.{quote_id}`, so a double click or reload reuses it; the `o` parameter is removed with `history.replaceState` after the first read.
- Vars: `PAYMENT_PROVIDER`, `STRIPE_API_VERSION`, `PAYMENT_METHOD_CONFIG_ID`, `SITE_ORIGIN`, `CHECKOUT_SESSION_TTL_MIN`, `ORDER_PAYABLE_HOURS`, `CHECKOUT_ENABLED`. Secret: `STRIPE_SECRET_KEY` per environment (a sandbox key in staging).
- Never logged: the session URL, email, any address field, the secret key, provider response bodies. Logged: order id, attempt number, provider status code, error code.
- Analytics through REL-604a: `checkout_started` (sku, currency) and `payment_result` (result); no order or account id.

**Migration** None. The schema comes from REL-400 and REL-402.

**Rollback** `CHECKOUT_ENABLED=0`: the three routes that create or resume return 503 `checkout_closed`, `GET /v1/orders/:id` keeps working, and `/checkout/` shows the not-open-yet block. Open sessions are then expired through the provider API by a one-off script that reads `checkout_attempts` in `open` and marks them from the read-back; orders stay `awaiting_payment`. Pages are removed by reverting the commit.

**Acceptance tests**

- Integration (`wrangler dev`, fake payment client, synthetic piece with an approved proof and an open quote): two concurrent `POST /v1/orders` with the same `Idempotency-Key` produce one `orders` row and one `checkout_attempts` row in `open`; every create call seen by the fake carries the key `checkout:{order}:1`; both responses return the same order id and URL.
- Integration: the same quote posted with two different keys (two tabs) produces one order; the second caller receives that order or 409 `quote_already_used`; a second quote for the same proof while the first order is unpaid returns 409 `open_order_exists`.
- Integration (fake scripted): with attempt 1 open, `POST /v1/orders/:id/checkout` after the fake expires it calls expire, then retrieve, then create with key `checkout:{order}:2`, in that order; when the read-back says complete, no attempt 2 exists and the response is 409 `already_paid`.
- Payload capture (fake): the session request carries the snapshot amount and currency, the single country, one shipping option, adaptive pricing off, the verified email and the order id; it contains no piece title, image URL, piece id or sentinel value. After a new proof with a different crop is created for the same piece, the order snapshot and a resumed session are unchanged.
- Integration and Playwright: `GET /v1/orders/:id` with no session, with another account's session and with a random id returns the same 404 body; opening `/checkout/return/?o=<another order id>` shows the generic 'We could not find that order' state, makes no further API call, and the `o` parameter is gone from the address bar.
- Playwright (fake scripted; Chromium and WebKit; 1440, 390, 320 px; keyboard only): each of paid, pending, declined, expired and abandoned shows its own text and one next action; pending says 'You do not need to pay again', shows no pay button, and changes to paid after the scripted claim; focus lands on the page heading and status text is in a `role=status` region.
- Integration: a guest without a verified email gets 403 `email_verification_required`; an account without the print consent gets 403 `consent_required`; a sample piece gets 409; an expired quote gets 409 `quote_expired`.
- Playwright on `/checkout/`: the address form has a label for every field, inline errors tied with `aria-describedby`, an unlisted country shows the `unshippable` state, an expired quote shows the `expired` state with a 'Get a new quote' action, and the hand-off screen names the amount before leaving. Staging, payment sandbox (automated only if REL-004a allows it, otherwise a recorded manual run): after two tabs, retry after a decline, and back-and-requote, the sandbox API shows exactly one successful payment for the order.

**External decisions and dependencies**

- REL-004b: D8 signed; legal entity and payment account country; a payment sandbox account opened; the payment-method configuration limited to cards and wallets; adaptive pricing off in the dashboard as well as per session.
- REL-004a: whether the hosted page may be automated in a sandbox (decides whether the G3a payment step is automated or a recorded manual run); which session or payment fields signal a declined attempt (until confirmed, `declined` falls back to `abandoned`); whether a pre-collected address can be passed to the hosted page so the buyer does not type it twice; the return-URL session placeholder is not used because it was not found in the SDK or the specification.
- REL-408: the terms version recorded in the snapshot must exist.
- REL-004c (counsel): the acceptance sentence on the hand-off screen and the print consent text (REL-302).

**Design** B4: details (default, errors, unshippable), quote (default, expired), handoff, returned (paid, pending, declined, expired, abandoned). The details and quote screens are built here and call REL-402.

**Evidence** Grade A (payment SDK source and OpenAPI specification read in this project's research): hosted page mode and its name; session expiry between 30 minutes and 24 hours; at most five shipping options; a per-session adaptive pricing flag; the tax code sits under product data and tax behaviour under price data; the per-request idempotency key option; the payment-method-types parameter was removed from the SDK, so a configuration id is used; SDK defaults are 2 retries and an 80 s timeout, so both are set explicitly; a session can be expired only while open. Grade B (search excerpts): idempotency keys are kept about 24 hours and must not be switched after an unknown outcome; the hosted page cannot change shipping by address; calling the fulfilment function from both the webhook and the return page is the documented pattern; tax is calculated only where registered. Unverified: browser automation of the hosted page. Grade A (this repository): no order or payment code; `SameSite=Lax` cookies with no Origin check today, so the Origin check comes from REL-101.

**Notes** The plan names `GET /v1/orders/:id` and a minimal status page only; the order list is REL-504. `POST /v1/orders/:id/checkout` is the concrete form of the plan's 'a new attempt first expires and reads back the old one'. The plan gives REL-402 to API only, so the `/checkout/` details and quote screens are specified here. The session keeps address collection limited to one country; if the address typed on the hosted page differs from the snapshot, REL-404 sends the order to `needs_attention` rather than shipping to an unchecked address. Until REL-404 ships, the `refresh=1` path only reports `pending`.

### REL-404 · Payment webhooks: verify, re-fetch, claim once; a paid session that cannot claim is refunded

**Priority** P0 · **Owners** API · **Depends on** REL-403

Today the Worker has no inbound webhook route, no signature check and no inbox (infra audit, section 3), so a completed payment would never become an order. Done means: `POST /v1/webhooks/payments` verifies the signature over the raw body, re-fetches the session, requires paid status and matching mode, order, attempt, currency and amount, and in one D1 batch records the event, marks the order paid, seals the snapshot and inserts job 1. Duplicate, out-of-order, concurrent and late-expired deliveries end in exactly one paid order and one job, and a paid session that cannot claim ends in `paid_unfulfillable` with one refund.

**Routes**

- /checkout/return/ (REL-403 page: `pending` turns to `paid` once this claim is recorded)
- /orders/view/ (shows the paid status)

**Files and components**

- workers/api/src/payments/webhook.ts (new: route handler; reads `c.req.text()` before any parsing)
- workers/api/src/payments/fulfil.ts (new: `fulfilCheckout(env, sessionId, source)`, safe to call many times and concurrently; used by the webhook, by `GET /v1/orders/:id?refresh=1` and by the REL-407a sweeper)
- workers/api/src/payments/refunds.ts (new, minimal: `executeRefund(env, refundId)` creating the provider refund with key `refund:{id}`; REL-410 extends it)
- workers/api/src/payments/types.ts, stripe.ts, fake.ts (add `constructEvent`, `createRefund`; the fake builds signed test events)
- workers/api/src/index.ts (mount the route outside the consumer-session and Origin middleware; keep `accessMiddleware`)
- workers/api/src/middleware/access.ts (the webhook path logs event id, type and outcome only)
- workers/api/wrangler.toml, workers/api/src/types.ts (secret names)
- workers/api/test/webhook.payments.test.mjs, workers/api/test/fulfil.test.mjs (new: signed fixtures against the stubbed client)
- workers/api/test/fixtures/payments/*.json (new: synthetic events and sessions, no real ids)
- docs/release/payment-config.md (webhook endpoint URL per environment, endpoint API version, subscribed event types)

**API contract**

- POST /v1/webhooks/payments — auth: provider signature over the raw request body, verified asynchronously with a 300 s tolerance against `STRIPE_WEBHOOK_SECRET` (and `STRIPE_WEBHOOK_SECRET_PREV` during rotation); no cookie, no CORS, no Origin check — request: the provider event, at most 256 KB — response 200 `{received:true}` only after the D1 batch commits; also 200 for duplicates, ignored types and unknown sessions — errors: 400 `invalid_signature` (nothing stored, body not echoed); 400 `mode_mismatch` (event mode differs from the environment; alert); 413 `too_large`; 500 `storage_error` so the provider retries
- Event types handled: session completed and async payment succeeded -> `fulfilCheckout`; session expired -> mark that attempt `expired` after a re-fetch confirms it, never changing the order status; async payment failed -> recorded and alerted (cards and wallets only, so it should not occur); refund and dispute types -> recorded and passed to the REL-410 handlers, or stored with outcome `deferred` and an alert until REL-410 ships; every other type -> recorded as `ignored`
- Internal `fulfilCheckout(env, sessionId, source)` — returns `{outcome:'claimed'|'duplicate'|'not_paid'|'unfulfillable'|'surplus_refunded'|'ignored_unknown_session'}`

**Data contract**

- Uses `webhook_events`, `orders`, `order_snapshots`, `checkout_attempts`, `production_jobs`, `order_events`, `refunds` (REL-400). No new table. Optional index `checkout_attempts(session_id)` is already covered by its UNIQUE constraint.
- Verification, in order: signature on the raw body; re-fetch the session through `PaymentClient.retrieveSession` (the event body is not trusted for amounts); find the attempt by `session_id`, or by `(order_id, attempt_no)` from the session metadata when the attempt row is still `creating` with no session id; then require payment status paid, mode equal to the environment, `client_reference_id` = the attempt's order, metadata attempt number = the order's `current_attempt_no`, currency = snapshot currency, total = snapshot `total_minor`.
- Claim batch (one `db.batch`): (1) `INSERT INTO webhook_events ... ON CONFLICT DO NOTHING`; (2) `UPDATE orders SET status='paid', paid_at, payment_intent_id, captured_minor, version=version+1 WHERE id=? AND status='awaiting_payment' AND version=?`, also guarded on the piece not being a sample and on the snapshot's master row being `ready` with the same sha256; (3) `UPDATE order_snapshots SET sealed_at, checkout_session_id, payment_intent_id, amount_paid_minor, tax_included_minor WHERE order_id=? AND sealed_at IS NULL`, guarded on the order being paid at the new version; (4) attempt -> `complete`; (5) `INSERT INTO production_jobs (id, order_id, seq, kind, state) ... 1, 'original', 'queued' ... ON CONFLICT DO NOTHING`, same guard; (6) the `order_events` row. Statements are self-guarded because a D1 batch cannot branch.
- After the batch, read back: order paid with this payment intent means `claimed`, or `duplicate` when it already was. Otherwise the session is paid but did not claim.
- Cannot-claim branch (second batch): if the order is `awaiting_payment` or `cancelled`, set `paid_unfulfillable` with `captured_minor` and `payment_intent_id`, insert one `refunds` row (reason `unfulfillable`, full amount, `dedupe_key='auto:{payment_intent_id}'`) and the event; then `executeRefund` moves the order to `refund_pending`. If the order is already paid by a different payment intent, or the paid session belongs to a non-current attempt, the order is left unchanged and one `refunds` row with reason `duplicate_payment` and the same `dedupe_key` form refunds the surplus payment. An alert is raised in both cases.
- If the shipping address collected on the hosted page differs from `order_snapshots.ship_to_json` beyond case and spacing, the claim proceeds and an `order_events` note with code `address_mismatch` is written; REL-503 holds the job and sets `needs_attention` instead of submitting.
- Secrets: `STRIPE_WEBHOOK_SECRET`, `STRIPE_WEBHOOK_SECRET_PREV` per environment. The endpoint's API version is fixed at creation to the SDK's pinned version and written in `docs/release/payment-config.md`.
- Never logged or stored: the raw body, the signature header, email, address, card details, the secrets. `webhook_events` holds ids, type, outcome and times only.
- Analytics through REL-604a: `payment_result` (result) with no id.

**Migration** None. Uses the REL-400 schema.

**Rollback** Disable the webhook endpoint at the payment provider and redeploy the previous Worker version; events are retried by the provider and claims are idempotent, so re-enabling replays them safely. While disabled, paid sessions are picked up by `GET /v1/orders/:id?refresh=1` and, once it exists, the REL-407a sweeper, both through `fulfilCheckout`. No data rollback is needed.

**Acceptance tests**

- Signed fixture (stubbed payment client, `wrangler dev`): the same completed-session event delivered five times yields one order in `paid`, one `production_jobs` row (`seq=1`, `queued`), one `webhook_events` row and five 200 responses; a second event id for the same session (async payment succeeded) adds no job.
- Signed fixture, concurrent: 20 parallel deliveries of the event produce exactly one `awaiting_payment -> paid` row in `order_events` and one job.
- Signed fixture, out of order and late: a session-expired event for attempt 1 delivered after the completed event for attempt 2 leaves the order paid; a completed event that arrives while the attempt row is still `creating` with no session id claims through the metadata; a session-expired event for a paid order changes nothing.
- Signed fixture, refusals: a wrong signature and a body altered after signing return 400 and store nothing; a body with reordered keys and extra whitespace that was signed as sent verifies (proves the handler does not re-serialise); payment status unpaid makes no claim and raises the alert metric.
- Signed fixture, mismatches with money captured (stub says paid): wrong amount, wrong currency, wrong `client_reference_id` or a sample piece each end with the order in `paid_unfulfillable`, exactly one `refunds` row for the full captured amount, no job, and the fake client seeing one refund call with key `refund:{row id}`; redelivery creates no second row.
- Signed fixture: a paid session for an order already `cancelled` ends in `paid_unfulfillable` then `refund_pending`; a second paid payment for an already paid order leaves the order unchanged and creates one `duplicate_payment` refund. In every case the result is one paid order or one refund, never neither and never both.
- SQL assertion after a claim: `order_snapshots.sealed_at`, session id, payment intent and tax amount are set; all creation columns are byte-identical to before; a further UPDATE raises. Captured logs for the whole suite contain no email, address or signature header.
- Staging, payment sandbox (recorded for G3a): one test-card payment produces one paid order and one job through the real endpoint, and the provider's event log shows 200 for every delivery.

**External decisions and dependencies**

- REL-004b: payment sandbox account and webhook endpoint per environment; cards and wallets only, so no delayed payment method is enabled.
- REL-004a: re-grade the webhook prose (retry windows, duplicate and ordering behaviour) and confirm the event type names subscribed in the dashboard match the pinned API version.
- OPS: where the two alerts (`mode_mismatch`, paid-but-not-claimed) are delivered; plumbing comes from REL-604a and the drills from REL-604b.

**Design** B4: returned (paid, pending). No screen of its own.

**Evidence** Grade A (payment SDK source and OpenAPI specification): asynchronous event construction with a 300 s default tolerance and a Web Crypto provider; test header generation for signed fixtures; the raw body must be passed exactly as received; payment status values; the SDK's pinned API version. Grade A (Cloudflare docs): D1 `batch()` is one transaction with full rollback; no branching inside a batch. Grade B (search excerpts): the same event can arrive more than once, two event objects can describe one change, ordering is not guaranteed, live retries last up to three days and sandbox retries three times, the endpoint API version is fixed at creation, a CLI trigger creates its own objects (so unknown sessions must be tolerated). Grade A (this repository): no webhook route exists; the token purchase flow shows the failure to avoid, a claim and a credit written separately (`workers/api/src/tokens/handlers.ts:175-188`).

**Notes** A minimal `executeRefund` ships here because the plan requires this issue to refund an unfulfillable payment while REL-410 (which owns refunds) depends on it. A paid session on a non-current attempt is refunded rather than claimed: the plan requires the attempt to match, and the expire-and-read-back rule in REL-403 makes this case rare; it costs the buyer a second payment, so the alert should be reviewed after the first staging runs. Starting the order workflow after the claim is REL-503; this issue stops at job 1 in `queued`, and the REL-407a sweeper is what closes the gap if the Worker dies after the commit.

### REL-410 · Refunds and disputes: refund rows keyed refund:{row}, sum never above captured, pending and failed visible, disputes block refunds and unsubmitted jobs

**Priority** P0 · **Owners** API · **Depends on** REL-404

Today no code can return money or react to a dispute; REL-404 adds only a minimal automatic refund. Done means: every refund is a `refunds` row executed with the provider key `refund:{row id}`, the sum per payment can never exceed what was captured, refund events move rows through pending, succeeded or failed and the order through `refund_pending`, `refunded` or `refund_failed`, all visible on the order page; a dispute event sets the order to `disputed`, refuses any refund while it is open and holds every job that has not been sent to the supplier.

**Routes**

- /orders/view/ (refund pending, done and failed shown from `GET /v1/orders/:id`; a neutral 'payment under review' notice while disputed)
- /admin/orders/ (refund-failed and dispute queues read these rows; the page is REL-509)

**Files and components**

- workers/api/src/payments/refunds.ts (extend: `requestRefund`, `executeRefund` with lookup-before-create after 24 h, `applyRefundEvent`)
- workers/api/src/payments/disputes.ts (new: `applyDisputeEvent`)
- workers/api/src/payments/webhook.ts (dispatch refund and dispute event types to the two handlers)
- workers/api/src/payments/types.ts, stripe.ts, fake.ts (add `retrieveRefund`, `listRefunds`, `retrieveDispute`; the fake can drop the response after creating a refund)
- workers/api/src/orders/handlers.ts (`GET /v1/orders/:id` gains `refunds` and `under_review`)
- workers/api/src/db/refunds.ts, workers/api/src/db/disputes.ts (new)
- workers/api/migrations-consumer/NNNN_disputes.sql (new)
- workers/api/client/order-status.ts (render the three refund states and the notice)
- workers/api/test/refunds.test.mjs, workers/api/test/disputes.test.mjs, workers/api/test/fixtures/payments/ (new signed fixtures)

**API contract**

- POST /v1/webhooks/payments (extends REL-404) — auth: provider signature — additional types: refund created, updated and failed, charge refunded -> re-fetch the refund and call `applyRefundEvent`; dispute created, updated, funds withdrawn, funds reinstated, closed -> re-fetch the dispute and call `applyDisputeEvent` — response and errors as in REL-404
- GET /v1/orders/:id (extends REL-403) — auth: owner — response adds `refunds:[{amount_minor, state:'pending'|'done'|'failed', created_at}]` and `under_review:boolean`; no provider id, reason code or dispute detail is exposed — errors unchanged
- Internal `requestRefund(env, {orderId, paymentIntentId, amountMinor, reason, requestedBy, dedupeKey})` — returns the refund row; throws `dispute_open`, `refund_exceeds_captured` or `nothing_captured` before any provider call. Callers: REL-404 (unfulfillable, duplicate payment), REL-406 (cancel, supplier failure), REL-506a (time limit), REL-509 (operator action)
- Internal `executeRefund(env, refundId)` — creates the provider refund with idempotency key `refund:{refundId}` and metadata `order_id`, `refund_id`; stores `provider_refund_id` and state

**Data contract**

- `refunds` (REL-400) is the ledger. Row states: `created` (row written, provider not yet called or outcome unknown) -> `pending` -> `succeeded` or `failed`; `created` -> `cancelled` when a dispute opens before execution. State only moves forward; events are applied after a re-fetch, so delivery order does not matter.
- Idempotency scope: one provider call per row, key `refund:{row id}`. After an unknown outcome the same key is reused. When the row is older than 24 h and still `created`, `executeRefund` first lists the payment's refunds at the provider and matches on metadata `refund_id` before creating.
- Invariant: trigger `refunds_sum_guard` (REL-400) plus the same check inside the guarded INSERT in `requestRefund`; `orders.refunded_minor` is recomputed as the sum of `succeeded` rows in the event batch.
- Order status: a request for the full captured amount moves the order to `refund_pending` (from `paid_unfulfillable`, `cancelled` or `needs_attention`); `refund_pending -> refunded` when the succeeded sum equals `captured_minor`; `refund_pending -> refund_failed` when that row fails. Partial refunds change rows only.
- A refund found at the provider with no row (made in the provider dashboard) is inserted with `requested_by='provider_dashboard'` when the sum guard allows it; otherwise an `order_events` note with code `refund_ledger_mismatch` is written and an alert raised for the REL-407b ledger match.
- New table `disputes` (consumer D1): `id TEXT PRIMARY KEY` (provider dispute id), `order_id TEXT NOT NULL`, `payment_intent_id TEXT NOT NULL`, `amount_minor INTEGER NOT NULL`, `currency TEXT NOT NULL`, `reason_code TEXT`, `status TEXT NOT NULL`, `due_by INTEGER`, `outcome TEXT CHECK (outcome IN ('won','lost','warning_closed'))`, `opened_at`, `closed_at`, `updated_at`; index `(order_id, closed_at)`. No cardholder data, email or address.
- Dispute opened (one batch): upsert `disputes`; `orders.status -> disputed` with `resume_status` = previous status; `UPDATE production_jobs SET state='held' WHERE order_id=? AND state='queued'`; `UPDATE refunds SET state='cancelled' WHERE order_id=? AND state='created'`; event row. The workflow's `queued -> submitting` claim then matches zero rows.
- Refund block: trigger `refunds_block_on_dispute` (`BEFORE INSERT ON refunds`) raises `dispute_open` when a `disputes` row for the order has `closed_at IS NULL`; `requestRefund` checks the same before inserting.
- Dispute closed: `won` or `warning_closed` -> the order returns to `resume_status` when fulfilment was already submitted, or to `needs_attention` with the job still `held` for an operator to release or refund; `lost` -> the order stays `disputed`, `dispute_outcome='lost'`, held jobs become `cancelled`, no refund is created. Both raise an alert.
- Evidence for a response is already stored per order: `production_jobs.tracking_json` (carrier, number, ship date) and the snapshot address. Submitting evidence is done by an operator in the provider dashboard in this release; `due_by` is shown in the REL-509 queue.
- Never logged: provider response bodies, email, address. Logged: refund id, dispute id, order id, state, codes. Analytics: `order_issue` (type `refund_failed` or `dispute`) with no id.
- Var: `REFUNDS_ENABLED`. No new secret.

**Migration** New consumer migration `NNNN_disputes.sql`: table `disputes`, its index and trigger `refunds_block_on_dispute`. Down path: drop the trigger, then `DROP TABLE disputes`. `refunds` and the `held` job state already exist from REL-400.

**Rollback** `REFUNDS_ENABLED=0`: refund and dispute events are stored with outcome `deferred` and alerted, rows stay `created`, and no provider refund call is made; refunds owed in that period are made in the provider dashboard and reconciled when the flag returns (the handler inserts the matching rows on replay). The down migration is allowed only while `disputes` is empty.

**Acceptance tests**

- Unit and integration (fake payment client): `executeRefund` sends the idempotency key `refund:{row id}`; with the fake dropping the response after creating the refund, a second `executeRefund` on the same row leaves exactly one refund at the fake and the row ends `pending` with its provider id.
- Integration: on an order with 10000 captured, partial refunds of 6000 and 4000 succeed; a third request of 1 throws `refund_exceeds_captured` and the fake sees no call; a `failed` row does not count toward the sum.
- Signed fixtures (stubbed client): refund updated to pending, then to succeeded, gives row `succeeded`, order `refund_pending -> refunded`, and `GET /v1/orders/:id` shows the refund as done; the same two events delivered in reverse order, and each delivered three times, end in the same state with one transition recorded.
- Signed fixture: a failed-refund event sets the row `failed` and the order `refund_failed`, raises the alert, and the order page shows the failed state with its next step; an operator retry through `requestRefund` creates a new row with a new key and leaves the failed row unchanged.
- Signed fixture, dispute before shipment: order `in_hold` with job `queued`; the dispute-opened event sets the order `disputed` and the job `held`; the workflow claim statement `queued -> submitting` changes zero rows; a `created` refund row becomes `cancelled`.
- Signed fixture, dispute after shipment: order `shipped` becomes `disputed` with `resume_status='shipped'`; a supplier delivered update advances `resume_status` to `delivered`; dispute closed won returns the order to `delivered`; closed lost leaves `disputed` with `dispute_outcome='lost'` and no refund row.
- Integration: while a dispute is open, `requestRefund` from each caller path (unfulfillable, cancel, supplier failure, operator) throws `dispute_open`, a direct INSERT raises the trigger, and the fake sees no refund call; duplicate and concurrent dispute events leave one `disputes` row and one transition.
- Leak and log check: captured logs for both suites contain ids and codes only; the `disputes` table and the order response hold no cardholder data, email, address or reason text; `order_issue` analytics rows carry no id (REL-604a allow-list test).

**External decisions and dependencies**

- REL-004b: refund and damage policy (through REL-408); who owns dispute responses and how long evidence is kept.
- REL-004a: re-grade the refund and dispute prose (pending refunds when the balance is short, the failed-refund event, the 7-21 day response window, fees) before any customer-facing time is promised. No number of days is shown to the customer until then.
- OWNER or OPS: who receives refund-failed and dispute alerts before the REL-509 workbench exists; in this slice the only handling is the alert and the provider dashboard.

**Design** B5: order (refundpending, refunded, refundfailed). Related, built in REL-509: B6 queues.

**Evidence** Grade A (payment OpenAPI specification): dispute statuses include won, lost and warning_closed; the evidence object has shipping carrier, tracking number, date and address fields; the due-by field can be zero when no response is allowed; a refund can be cancelled through the API only when it requires action, so a card refund in progress cannot be withdrawn by us. Grade B (search excerpts): refunds can be partial up to the charge amount, can go pending and can fail; idempotency keys are kept about 24 hours; the disputed amount and a fee are debited when a dispute opens and the response window is 7 to 21 days. Grade A (this repository): idempotent refund keys already exist as a pattern (`training:{id}:refund` in `workers/api/src/ai/training.ts:230-248`; namespaced keys in `workers/api/src/render/handlers.ts:482-499`). The per-row key, the sum guard and the dispute block come from the commerce critic findings.

**Notes** The plan maps this issue to board B5 and lists it under B6 `queues` as well; the queues are built in REL-509 (P1), so in the P0 slice a failed refund or a dispute is an alert plus the provider dashboard. B5 has no drawn 'disputed' state; the order page shows a neutral notice, and the design handoff should add one. Customer mail about refund states is not in this row; REL-505 (P1) covers notices beyond receipt and shipped. If counsel requires a refund confirmation mail at release, add it to REL-505 rather than here.

## Wave 5

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-502b | P0 | Supplier order: write-ahead job states; look up by reference before any create; key = job id; artwork served by a per-job token route; callbacks are a poke followed by a re-fetch | REL-400, REL-502a, REL-307 | API | B5: order (variants production, shipped). No screen of its own; it supplies the job and shipment data those variants show. |
| REL-503 | P0 | Order workflow: hold window, master copy, supplier job, wait with polling fallback, notify; monotonic status guard | REL-404, REL-502b | API | B5: order (variants hold, production, shipped, delivered). No screen of its own. |
| REL-407a | P0 | Sweeper every 5 minutes: paid sessions without a claim, paid orders without a started job, jobs stuck submitting, refunds pending too long | REL-404, REL-502b | API | none |
| REL-405 | P0 | Receipt page and mail with a status link; the link token is exchanged for a session by POST and stripped from the URL | REL-404, REL-110 | API, WEB | B4: receipt. The link arrival state has no board of its own; it resolves into this screen. |
| REL-406 | P0 | Cancellation and fail-safe refund: cancel and submit race on one conditional job transition; after submission, refund only once the supplier confirms cancel; terminal supplier failure refunds automatically | REL-502b, REL-410 | API | B5: cancel (variants confirm, refused); order (variants hold, cancelled, refundpending). |
| REL-506a | P0 | Minimal exception path: supplier issue or hold leads to `needs_attention`, then fix address and resubmit, reprint as job 2, or refund; automatic refund after a time limit | REL-503, REL-410 | API | B5: order (variants attention, reprint, refundpending, refunded). |
| REL-504 | P0 | Order page and timeline: placed, paid, in production, shipped with carrier link, delivered (carrier status or labelled estimate), issue; 'Report a problem' | REL-503, REL-405 | WEB, API | B5: orders (variants default, empty); order (variants hold, production, shipped, delivered, attention, reprint, cancelled, refundpending, refunded, refundfailed); cancel (variants confirm, refused); problem. |
| REL-608a | P0 | Slice A acceptance in staging with synthetic signals: state-by-method matrix; fake payment and supplier clients for CI plus a smaller real-sandbox suite; runs at 1440, 390 and 320 with touch in Chromium and WebKit | REL-001, REL-609, REL-002, REL-003, REL-004a, REL-004b, REL-201, REL-005, REL-209a, REL-212, REL-101, REL-110, REL-301, REL-304, REL-401, REL-202, REL-602, REL-607a, REL-510a, REL-604a, REL-102, REL-103, REL-302, REL-303, REL-305, REL-109, REL-106, REL-107, REL-206, REL-208, REL-306, REL-307, REL-308, REL-502a, REL-408, REL-402, REL-400, REL-403, REL-404, REL-410, REL-502b, REL-503, REL-407a, REL-405, REL-406, REL-506a, REL-504 | API, WEB | none (the runs follow Release Boards A at 1440, Boards B at 390 and 320, and Boards C for the recovery states) |

### REL-502b · Supplier order: write-ahead job states; look up by reference before any create; key = job id; artwork served by a per-job token route; callbacks are a poke followed by a re-fetch

**Priority** P0 · **Owners** API · **Depends on** REL-400, REL-502a, REL-307

Today no supplier code exists: the backend audit lists supplier jobs, inbound webhooks and private artwork delivery as absent, and the only async pattern is the training cron in `workers/api/src/ai/training.ts:100-195`. The critic found that 'exactly one supplier order' was asserted but not provable, because the real gap is a create that succeeds at the supplier and a Worker that dies before the supplier order id is stored. Done means: a production job is submitted through a write-ahead state (`queued` to `submitting` to `submitted`), every attempt looks the job up at the supplier by reference before it creates, the supplier fetches the master through a per-job token route, and a callback only triggers a re-fetch. A repeated create and a kill between response and persist both leave one supplier order in the supplier sandbox.

**Routes**

- none (no page of its own; the results appear on `/orders/view/` through REL-504)

**Files and components**

- workers/api/src/supplier/submit.ts (new): `submitJob(env, jobId)`, the only code path that may call the supplier's create
- workers/api/src/supplier/refresh.ts (new): `refreshJob(env, jobId, source)`, the only code path that writes supplier-observed progress
- workers/api/src/supplier/payload.ts (new): `buildOrderPayload(job, snapshot, address)` with a closed key allow-list
- workers/api/src/supplier/assets.ts (new): token derivation, `assetUrlFor(env, job)`, `supplierAssetHandler`; the R2 streaming follows the owner-checked proxy in `workers/api/src/datasets/handlers.ts:512-533` (`getDatasetItemFileHandler`), with the token check in place of the owner check
- workers/api/src/supplier/callbacks.ts (new): `supplierCallbackHandler`
- workers/api/src/supplier/client.ts (from REL-502a): the `SupplierClient` seam gains `findOrdersByReference(ref)`, `createOrder(payload, {idempotencyKey})`, `getOrder(supplierOrderId)`; the mock gains a `dedupe: false` mode (it must not dedupe by construction) and keeps a list of orders per reference; the sandbox implementation is written against the API version REL-502a recorded
- workers/api/src/supplier/mapping.ts (new): supplier status and shipment fields mapped to our stages; filled in after REL-004a reads the supplier reference directly
- workers/api/src/db/consumer/supplier.ts (new): queries on `env.CONSUMER_DB` only
- workers/api/src/lib/faults.ts (new, shared with REL-608a): `faultPoint(env, name)`, a no-op unless `FAULT_INJECT` is set and `ENVIRONMENT` is not `production`
- workers/api/src/index.ts: mount the two routes outside `requireConsumer` and outside the Origin check (the callers are the supplier's servers); rate limit with `checkRateLimit` from `workers/api/src/lib/rateLimit.ts:15-36`
- workers/api/src/lib/surface.ts: add `/v1/supplier` and `/v1/webhooks/supplier` to `CONSUMER_API_PREFIXES` so the access line uses the route template and the consumer field rules from REL-510a
- workers/api/src/types.ts and workers/api/wrangler.toml: `SUPPLIER_MODE`, `SUPPLIER_BASE_URL`, `SUPPLIER_SUBMIT_ENABLED`, `PUBLIC_API_BASE`, `FAULT_INJECT`, secrets `SUPPLIER_API_KEY`, `SUPPLIER_TOKEN_KEY`, declared per environment
- workers/api/scripts/check_prod_config.mjs (from REL-110 and REL-604a): also fail when production vars contain `SUPPLIER_MODE = mock` or any `FAULT_INJECT`
- workers/api/scripts/sandbox_supplier_check.mjs (new): the staging check against the real supplier sandbox; writes its result to docs/release/supplier-sandbox.md
- workers/api/migrations-consumer/<next>_supplier_jobs.sql and down/<next>_supplier_jobs.down.sql (new)
- workers/api/test/supplier.submit.test.mjs, supplier.payload.test.mjs, supplier.assets.test.mjs, supplier.callbacks.test.mjs (new); leak-scan registry entries in workers/api/test/leak/registry.mjs for the outbound supplier payload (`http_out`), the asset URL (`url`) and the fixed download filename (`filename`)

**API contract**

- GET /v1/supplier/assets/:token (HEAD also allowed) — auth: the per-job asset token in the path; no cookie is read and no Origin check applies — request: no body — response: 200 stream of the ordered master from the private EU bucket with the object's `Content-Type` and `Content-Length`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment; filename=print-file` plus the file extension (a fixed name, never an id or number) — errors: 404 `not_found` with one identical body for an unknown token, a job in a terminal state, a missing object and a stored hash that differs from `supplier_jobs.master_sha256` (the last also raises alert `master_hash_mismatch`); 429 `rate_limited` (60 a minute per token); 503 `storage_unconfigured`
- POST /v1/webhooks/supplier/:callback_token — auth: the per-job callback token in the path; no signature is assumed because callback signing is unconfirmed (grade B and C) — request: any body up to 64 KB; it is read and discarded, never parsed for state and never stored — response: 200 `{ok:true}` after `refreshJob(env, jobId, 'callback')` ran, or was skipped by a 30-second per-job throttle — errors: 404 `not_found` (unknown token), 413 `payload_too_large`, 429 `rate_limited`, 502 `supplier_unavailable` when the re-fetch fails, so the supplier retries and polling covers the rest
- INTERNAL submitJob(env, jobId) — callers: REL-503 workflow step, REL-407a sweeper — steps: (1) read the job; `submitted` or later returns the stored result; `cancel_requested` or `cancelled` returns `{state:'cancelled'}` with no supplier call; (2) from `queued`, run the single conditional statement `UPDATE production_jobs SET state='submitting' WHERE id=? AND state='queued'`; zero changed rows means another actor won, so re-read and follow step 1; (3) always call `findOrdersByReference(job_id)` before any create; one result is persisted as `submitted`; more than one raises alert `supplier_duplicate_order` and stops; (4) none found: `createOrder(payload, {idempotencyKey: job_id})`, where an 'already exists' outcome is treated as found; (5) persist in one D1 batch: `production_jobs.state='submitted' WHERE state='submitting'` and `supplier_jobs.supplier_order_id`, `submitted_at` — returns `{state:'submitted', supplier_order_id}`, `{state:'cancelled'}` or `{state:'on_hold'|'failed', failure_class}` — errors: throws `supplier_unavailable` (timeout or 5xx; state stays `submitting`, the next attempt starts at step 3), `master_unavailable` (no object under `masters/ordered/{order_id}/` or hash mismatch; no supplier call), `supplier_submit_disabled` (kill switch)
- INTERNAL refreshJob(env, jobId, source) — callers: the callback route, REL-503 polling, REL-407a — calls `getOrder(supplier_order_id)`, maps the result through `mapping.ts`, inserts `supplier_events` rows (primary key dedupes), upserts `shipments`, and raises `supplier_jobs.stage` only with `WHERE stage_rank < ?` — returns `{stage, changed, shipments, supplier_cancelled, has_issue}` — errors: throws `supplier_unavailable`; a job without `supplier_order_id` returns `{changed:false}`
- INTERNAL assetUrlFor(env, job) and callbackUrlFor(env, job) — token = base64url(HMAC-SHA-256(`SUPPLIER_TOKEN_KEY`, purpose + ':' + job_id + ':' + token_version)); deterministic, so a retried create sends the same URLs and no token is stored in plain text; raising `token_version` revokes it

**Data contract**

- Consumer D1 (`CONSUMER_DB`). States of `production_jobs.state` this issue needs in the REL-400 transition table: `queued`, `submitting`, `submitted`, `on_hold`, `cancel_requested`, `cancelled`, `failed`, `complete`. Active means `queued`, `submitting`, `submitted`, `on_hold` or `cancel_requested`; REL-400's partial unique index allows one active job per order
- `supplier_jobs`: `job_id TEXT PRIMARY KEY REFERENCES production_jobs(id)`, `supplier TEXT NOT NULL`, `api_version TEXT NOT NULL` (the value REL-502a recorded), `reference TEXT NOT NULL UNIQUE` (equals `job_id`), `supplier_order_id TEXT UNIQUE` (null until submitted), `submit_attempts INTEGER NOT NULL DEFAULT 0`, `submitting_at INTEGER`, `submitted_at INTEGER`, `master_key TEXT NOT NULL`, `master_sha256 TEXT NOT NULL`, `token_version INTEGER NOT NULL DEFAULT 1`, `asset_token_hash TEXT NOT NULL UNIQUE`, `callback_token_hash TEXT NOT NULL UNIQUE` (SHA-256 of each token, used only for lookup), `stage TEXT NOT NULL DEFAULT 'none' CHECK (stage IN ('none','accepted','in_production','shipped','delivered'))`, `stage_rank INTEGER NOT NULL DEFAULT 0` (0, 10, 20, 30, 40), `supplier_cancelled INTEGER NOT NULL DEFAULT 0`, `has_issue INTEGER NOT NULL DEFAULT 0`, `failure_class TEXT CHECK (failure_class IN ('address','asset','sku','other'))`, `failure_code TEXT`, `last_refreshed_at INTEGER`, `created_at INTEGER NOT NULL`, `updated_at INTEGER NOT NULL`
- `supplier_events`: `job_id TEXT NOT NULL REFERENCES production_jobs(id)`, `stage TEXT NOT NULL`, `shipment_id TEXT NOT NULL DEFAULT ''`, `source TEXT NOT NULL CHECK (source IN ('submit','callback','poll','sweeper'))`, `observed_at INTEGER NOT NULL`, `applied INTEGER NOT NULL`, `PRIMARY KEY (job_id, stage, shipment_id)`. This is the inbox key the critic asked for, because supplier callbacks carry no event id we can rely on. No callback body is stored
- `shipments`: `id TEXT PRIMARY KEY`, `job_id TEXT NOT NULL REFERENCES production_jobs(id)`, `supplier_shipment_id TEXT NOT NULL`, `carrier TEXT`, `tracking_number TEXT`, `tracking_url TEXT`, `shipped_at INTEGER`, `delivered_at INTEGER`, `created_at INTEGER NOT NULL`, `UNIQUE (job_id, supplier_shipment_id)`. These are also the dispute evidence fields REL-410 reads
- Idempotency scope: supplier idempotency key = supplier reference = `production_jobs.id`, a random id unrelated to the order number, piece id, account id or kept number. One key per job, so a reprint (a new job, REL-506a) is a new supplier order by design
- Outbound payload allow-list, enforced in `payload.ts`: file URL (the asset token route), print spec (the supplier SKU from `variant_regions`, copies = 1, sizing mode), recipient name, address lines, city, region, postal code, country, reference. Not sent: email, phone, order number, piece id, account id, style, kept or preview number, any metadata field, any callback payload beyond the callback URL
- R2 (private EU bucket `CONSUMER_BUCKET`): read-only use of `masters/ordered/{order_id}/...`, the layout REL-307 defines; the object is written by REL-503's copy step. The asset route never serves `masters/draft/`
- Secrets per environment: `SUPPLIER_API_KEY` (sandbox key in staging), `SUPPLIER_TOKEN_KEY` (32 random bytes or more). Vars: `SUPPLIER_MODE` (`mock`|`sandbox`|`live`), `SUPPLIER_BASE_URL`, `SUPPLIER_SUBMIT_ENABLED` (kill switch, default `1`), `PUBLIC_API_BASE`, `FAULT_INJECT` (non-production only)
- Never logged or put in an error report, alert or analytics event: the asset and callback tokens, the asset URL, `SUPPLIER_API_KEY`, recipient name and address, the supplier response body. Log lines carry `job_id`, `state`, `stage`, `failure_class`, `failure_code` and the route template only (REL-510a logs the template, never `c.req.path`)
- Fault points defined here: `after_supplier_create_before_persist`, `supplier_create_timeout`, `supplier_lookup_error`

**Migration** One new consumer migration `workers/api/migrations-consumer/<next>_supplier_jobs.sql`: creates `supplier_jobs`, `supplier_events`, `shipments` with the constraints above and an index on `shipments(job_id)`. No table from REL-400 is altered; supplier detail lives in side tables so the down path stays a plain drop. Apply order local, staging, production, each remote apply through `workers/api/scripts/migrate_with_bookmark.sh` (REL-002). Files 0001-0021 and the maker database are untouched.

**Rollback** Operational rollback first: set `SUPPLIER_SUBMIT_ENABLED = 0` and redeploy; `submitJob` then makes no supplier call and paid jobs wait in `queued` (the REL-407a sweeper alerts on them). Code rollback is a revert; the two routes disappear, so the supplier can no longer fetch files and callbacks return 404, which polling tolerates. Schema rollback: `down/<next>_supplier_jobs.down.sql` drops `shipments`, `supplier_events`, `supplier_jobs`. Run it only when no job is `submitting` or `submitted`, because the rows hold the only copy of the supplier order ids; without them a retry cannot find the existing supplier order. If jobs are live, restore the Time Travel bookmark instead and then run the sweeper.

**Acceptance tests**

- Unit (mock supplier with `dedupe: false`, local D1): two `submitJob` calls for one `queued` job run concurrently; the mock holds exactly one order for the reference, the job is `submitted` and `supplier_jobs.supplier_order_id` is set once.
- Unit with fault injection: `FAULT_INJECT=after_supplier_create_before_persist` makes the first call throw after the mock created the order; the second call finds it by reference and persists it; the mock's create count is 1.
- Manual-triggered staging script against the real supplier sandbox (`workers/api/scripts/sandbox_supplier_check.mjs`, synthetic master, fictitious recipient): the same create is sent twice with key = job id, and separately a kill is injected between response and persist followed by a retry; listing supplier orders by reference returns 1 in both cases. The API version and the raw counts are recorded in docs/release/supplier-sandbox.md.
- Unit: `buildOrderPayload` returns exactly the allow-listed keys; run with the REL-510a sentinel fixtures (email `leak.sentinel@example.com`, sentinel kept number, sentinel recipe) the captured outbound request contains none of them and the leak scan passes with the new registry entries.
- Unit: the asset route returns bytes whose SHA-256 equals `master_sha256` for a valid token; returns 404 after the job becomes `cancelled`, `failed` or `complete`; a token for job A never serves job B's file; replacing the object with different synthetic bytes gives 404 and one `master_hash_mismatch` alert in the mock sink; the token string appears in no captured log line.
- Unit: a callback whose body claims `shipped` while the mock supplier is at `in_production` leaves the stage at `in_production`; after the mock moves to shipped, three identical callbacks produce one `supplier_events` row for (job, shipped, shipment id) and one `shipments` row; a later observation of an earlier stage changes nothing.
- Unit: a job in `cancel_requested` is never moved to `submitting` and the mock's create count stays 0.
- Unit (config): `node workers/api/scripts/check_prod_config.mjs` exits non-zero when `[env.production.vars]` has `SUPPLIER_MODE = mock` or a `FAULT_INJECT` value.

**External decisions and dependencies**

- D7 (REL-004b): the supplier is provisional. REL-004a must record one API version that has working idempotent create or lookup-by-reference; if neither exists, D7 switches to the runner-up and the adapter files are rewritten. This issue cannot close before that record exists.
- REL-004a: whether callbacks are signed, what a callback contains, whether the sandbox advances orders and fires shipment callbacks, and the exact name of the idempotency mechanism in the chosen version.
- Owner (REL-004b): whether the customer's email or phone is passed to the supplier. Default here: not sent. If the supplier requires one, the allow-list and the consent text in REL-302 change together.
- Counsel (REL-004c): a data processing agreement with the supplier before any production order.
- REL-005 and REL-307: master file format and whether the supplier adds bleed itself; this issue serves whatever object REL-307 stored.

**Design** B5: order (variants production, shipped). No screen of its own; it supplies the job and shipment data those variants show.

**Evidence** Commerce critic, blocker 'REL-502, REL-503 acceptance, D7' (write-ahead, lookup before create, key = job id, sandbox proof) and major 'REL-502 tokenised artwork route, callbacks' (token per job, bound to master key and hash, poke then re-fetch, dedupe on job, stage, shipment id). Supplier research is grade B throughout (search excerpts; no page was read directly and the reviewer could re-check none of it): an idempotency header was cited for one API version and callbacks for another, so no single version is shown to have both. The reviewer's recollection of a body field for idempotency and an 'already exists' outcome is grade C. R2 presigned URLs lasting at most 7 days and not working on custom domains, D1 `batch()` running as one transaction and D1 being single-threaded per database are grade A (Cloudflare documentation, read through the docs search tool). Repository facts (training cron pattern, private R2 proxy, rate limiter) are grade A from the backend audit.

**Notes** 1. The Wave 4 specifications were not available when this was written. Table and state names for `production_jobs`, `orders` and `order_snapshots` come from the plan and the critic findings; REL-400 is authoritative and the names here must be aligned to it. 2. Supplier detail is kept in side tables instead of new columns on `production_jobs` so that this issue's down path does not depend on dropping columns in D1 (not verified, grade C). 3. If the chosen API version has idempotent create but no lookup, `findOrdersByReference` is implemented as the idempotent replay of the create and the sandbox count check uses whatever listing the supplier offers; this must be stated in docs/release/supplier-sandbox.md. 4. `SupplierClient` method names are ours; no supplier endpoint or field name is assumed here. 5. The asset route supports GET and HEAD without range requests; if the supplier's fetcher needs ranges, REL-004a will show it. 6. The plan's dependency list has no mail or alert issue; alerts use `alert()` from REL-604a, which is in an earlier wave.

### REL-503 · Order workflow: hold window, master copy, supplier job, wait with polling fallback, notify; monotonic status guard

**Priority** P0 · **Owners** API · **Depends on** REL-404, REL-502b

Today nothing runs after a payment: there is no queue, no Workflow binding and no order state (`workers/api/wrangler.toml:122-132` has the queue commented out; the infra audit lists cron polling only). Done means one Cloudflare Workflow instance drives each production job: it waits out the hold window (D16), copies the approved master to `masters/ordered/{order_id}/` and checks its hash against the order snapshot, calls `submitJob` from REL-502b, waits for supplier updates with a polling fallback, and sends the shipped mail. Order status only moves forward, and the workflow's parameters and step results hold ids and R2 keys only.

**Routes**

- none (no page; `/orders/view/` shows the result through REL-504)

**Files and components**

- workers/api/src/orders/workflow.ts (new): `OrderWorkflow`, the Workflow entrypoint class; exported from the Worker's main module in workers/api/src/index.ts
- workers/api/src/orders/steps.ts (new): plain step functions `stepLoad`, `stepHold`, `stepRecheck`, `stepMasterCopy`, `stepCostCheck`, `stepSubmit`, `stepRefresh`, `stepNotifyShipped`, `stepFinish`; each is idempotent and can be run by an in-process driver in tests
- workers/api/src/orders/driver.inline.ts (new, test and CI only): runs the same steps with a fake clock when no Workflow binding exists
- workers/api/src/orders/start.ts (new): `startOrderWorkflow(env, jobId)`
- workers/api/src/orders/status.ts (new, or the transition helper REL-400 ships): `advanceOrderStatus(env, orderId, to)`
- workers/api/src/mail/templates/order_shipped.ts (new): registered in workers/api/src/mail/templates/registry.ts (REL-110)
- the REL-404 webhook handler (file named by REL-404): after the paid batch commits, `ctx.waitUntil(startOrderWorkflow(env, jobId))`
- workers/api/src/supplier/callbacks.ts (REL-502b): after `refreshJob`, send the `supplier-update` event to the job's instance
- workers/api/src/analytics/emit.ts (REL-604a): `emit('order_shipped')`, `emit('order_delivered')`
- workers/api/wrangler.toml: a `[[workflows]]` entry per environment (binding `ORDER_WORKFLOW`, class `OrderWorkflow`, names `ga-order` and `ga-order-staging`); vars `ORDER_WORKFLOW_ENABLED`, `ORDER_HOLD_MINUTES`, `SUPPLIER_POLL_HOURS`, `DELIVERY_GRACE_DAYS`, `SUPPLIER_COST_ALERT_BP`
- workers/api/src/types.ts: `ORDER_WORKFLOW` and the vars above
- workers/api/package.json: raise `wrangler` and `@cloudflare/workers-types` to versions that know Workflows (the pinned `^3.78.6` and `^4.20240925.0` predate this; exact minimum versions are grade C and are confirmed in REL-002)
- workers/api/migrations-consumer/<next>_job_fulfilment.sql and down/<next>_job_fulfilment.down.sql (new)
- workers/api/test/orders.workflow.test.mjs, orders.status.test.mjs (new); leak-scan registry entries of kind `workflow` (params and step results) and `mail` (`order_shipped`)

**API contract**

- INTERNAL startOrderWorkflow(env, jobId) — callers: REL-404 handler after commit, REL-407a sweeper, REL-506a reprint — inserts `job_fulfilment` with `INSERT OR IGNORE`, then `env.ORDER_WORKFLOW.create({id: instance_id, params: {order_id, job_id}})`; an 'instance already exists' error is success — returns `started` or `exists` — errors: `workflow_unconfigured` when the binding is missing (fails closed; the sweeper alerts), `workflow_disabled` when `ORDER_WORKFLOW_ENABLED = 0`
- WORKFLOW OrderWorkflow, params `{order_id, job_id}` — step 1 `load`: read order and job; end unless the order is `paid` (or `needs_attention` being resubmitted) and the job is `queued` — step 2 `hold`: `sleepUntil(job_fulfilment.hold_until)` where `hold_until = paid_at + ORDER_HOLD_MINUTES` for job 1 and `created_at` for a reprint — step 3 `recheck`: end without any supplier call when the job is `cancel_requested` or `cancelled`, or the order is `disputed` or refunded — step 4 `master-copy`: copy the approved proof's master from `masters/draft/` to `masters/ordered/{order_id}/{master_sha256}` plus extension; skip when the destination exists; the stored hash must equal `order_snapshots.master_sha256`; a missing object or a mismatch records event `master_unavailable`, sets the job `on_hold` with `failure_class='asset'`, raises a page alert and never re-renders — step 5 `cost-check`: compare a live supplier quote with the cost snapshot on the quote row and raise alert `supplier_cost_drift` above `SUPPLIER_COST_ALERT_BP`; never blocks — step 6 `submit`: `submitJob` (REL-502b) with step retries limit 5, exponential backoff from 30 seconds, timeout 2 minutes; `cancelled` ends the instance; `submitted` advances the order to `in_production` — step 7 `wait`: loop of `waitForEvent('supplier-update', timeout SUPPLIER_POLL_HOURS)` followed by `refreshJob`; a timeout is the polling fallback — step 8 `notify`: on the first `shipped` observation advance the order, send `order_shipped` once, emit `order_shipped` — step 9 `finish`: on `delivered` advance the order, set `delivered_basis`, emit `order_delivered`, set the job `complete`; on `supplier_cancelled` without our request set the job `failed` (REL-406 refunds); on `has_issue` set the job `on_hold` (REL-506a)
- EVENT supplier-update — sent by the callback route and by REL-407a with payload `{job_id}` only — the workflow treats it as a poke and re-reads state through `refreshJob`
- INTERNAL advanceOrderStatus(env, orderId, to) — one conditional statement that moves `orders.status` along `paid` to `in_production` to `shipped` to `delivered` and writes an `order_events` row in the same batch; zero changed rows is a recorded no-op — it never moves backwards and never changes an order that is `cancelled`, `disputed` or refunded
- INTERNAL notifyShipped(env, orderId, shipmentId) — `sendMail` (REL-110) with template `order_shipped` and idempotency key `shipped:{order_id}:{shipment_id}`; params are the order number, carrier name, tracking URL and the status link from `statusUrlFor(orderId)` (REL-405)

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `job_fulfilment`: `job_id TEXT PRIMARY KEY REFERENCES production_jobs(id)`, `order_id TEXT NOT NULL REFERENCES orders(id)`, `hold_until INTEGER NOT NULL`, `workflow_instance_id TEXT NOT NULL`, `workflow_started_at INTEGER`, `master_copied_at INTEGER`, `shipped_notified_at INTEGER`, `estimated_delivery_at INTEGER`, `delivered_at INTEGER`, `delivered_basis TEXT CHECK (delivered_basis IN ('carrier','supplier','estimate'))`, `ended_at INTEGER`, `end_reason TEXT`, `updated_at INTEGER NOT NULL`; index on `order_id`
- Workflow instance id = `production_jobs.id` for the first start; a restart after an operator terminates an instance uses `{job_id}-r{n}` and stores it in `workflow_instance_id`, because a custom instance id is unique only within the retention period and `create()` throws on a duplicate (grade A). The instance id is not what guarantees one supplier order: the `production_jobs` row and `submitJob` do
- Workflow params and step results: `order_id`, `job_id`, state names, R2 keys, booleans and timestamps only. Never a name, address, email, recipe, image bytes, token or supplier payload. Workflow state is kept by the platform for days after an instance ends, so it is part of the leak scan
- Fulfilment edges added to the REL-400 transition table: `paid` to `in_production` (job submitted), `in_production` to `shipped` (first shipment), `shipped` to `delivered`, `needs_attention` to `in_production` (resubmitted). Out-of-order supplier observations change nothing
- Delivered rule (D7 and the critic's tracked-shipping decision): `delivered_basis='supplier'` or `'carrier'` when the supplier's order data reports delivery; otherwise at `estimated_delivery_at` (ship date plus `shipping_rates.delivery_days_max`) plus `DELIVERY_GRACE_DAYS` the order becomes `delivered` with `delivered_basis='estimate'`, which REL-504 must label as an estimate
- R2 (private EU bucket): reads `masters/draft/...` (REL-307 layout), writes `masters/ordered/{order_id}/{master_sha256}` plus extension. The key is content-hashed and written once; REL-605 later locks this prefix only
- Mail template `order_shipped` (text and HTML): order number, carrier, tracking link, status link. No artwork image, style name, kept number or any signal wording (REL-110 template rules)
- Vars: `ORDER_HOLD_MINUTES` (D16, 30 to 60 in production, 1 in staging), `SUPPLIER_POLL_HOURS` (proposed 6), `DELIVERY_GRACE_DAYS` (proposed 3), `SUPPLIER_COST_ALERT_BP`, `ORDER_WORKFLOW_ENABLED`. No new secret
- Never logged: recipient name and address, the tracking number, the status link. Log lines carry `order_id`, `job_id`, step name and outcome

**Migration** One new consumer migration `workers/api/migrations-consumer/<next>_job_fulfilment.sql` creating `job_fulfilment` and its index. Configuration that is not a migration: the Workflow binding in each environment of `workers/api/wrangler.toml` and the fulfilment edges in REL-400's transition table (code). Applied through `migrate_with_bookmark.sh` as REL-002 requires.

**Rollback** Set `ORDER_WORKFLOW_ENABLED = 0` and redeploy: no new instance starts, paid jobs stay `queued`, nothing reaches the supplier, and the REL-407a sweeper reports them. Running instances are ended with the Workflows instance controls; this is safe because D1 holds the truth and every step re-reads it. After a fix, instances are started again with a new suffixed instance id. Down file `down/<next>_job_fulfilment.down.sql` drops `job_fulfilment`; run it only with no instance running, since `hold_until` and the instance id live there. Objects already copied to `masters/ordered/` stay; they are removed by the retention job (REL-309), not by rollback.

**Acceptance tests**

- Unit (inline driver, fake clock, mock supplier, mail and analytics mocks): a paid order with a synthetic master goes hold, copy, submit; the mock supplier script then reports in production, shipped and delivered; `orders.status` reads `paid`, `in_production`, `shipped`, `delivered` in that order, the object exists under `masters/ordered/{order_id}/` with the snapshot hash, the mail mock holds one `order_shipped` with a carrier link, and the analytics mock holds `order_shipped` and `order_delivered` once each.
- Unit: supplier observations delivered as shipped, then in production, then shipped again never move the status backwards and produce one shipped mail.
- Unit: with no callback ever sent, the `waitForEvent` timeout path alone brings the order to `shipped` after the mock supplier is advanced (polling fallback).
- Staging (real Workflow binding, mock or sandbox supplier): `startOrderWorkflow` called five times at once for one job leaves one instance in the instance list and one supplier order.
- Unit: a job set to `cancel_requested` during the hold ends the workflow at the recheck step; the mock supplier's create count is 0 and nothing is written under `masters/ordered/`.
- Unit with fault injection: the draft master is replaced by different synthetic bytes; the copy step fails closed, no supplier call is made, an `order_events` row `master_unavailable` exists and one page alert is in the mock sink.
- Unit and staging: the recorded params and step results of a full run (inline driver record; in staging the instance status output) pass the leak scan with sentinel name, address, email and recipe fixtures, and contain only ids, state names and R2 keys.
- Unit: shipped with no delivery signal until the estimate plus grace sets `delivered_basis='estimate'`; with a supplier delivery signal it is `supplier` and the estimate path does nothing.

**External decisions and dependencies**

- D16 (REL-004b): the hold length between 30 and 60 minutes; the code reads `ORDER_HOLD_MINUTES`.
- D9 (REL-004b): one Workflow per order. OPS must confirm the account plan includes Workflows for staging and production.
- REL-004a: whether the chosen supplier reports delivery and whether its sandbox advances orders. Research found no delivered event for the provisional supplier (grade B); if that holds, 'delivered' is an estimate at launch and REL-504's label is mandatory.
- Owner (REL-408): the delivery estimate and grace wording shown to customers.

**Design** B5: order (variants hold, production, shipped, delivered). No screen of its own.

**Evidence** Cloudflare pipeline research, grade A (first-party documentation read through the docs search tool): Workflows are generally available; step defaults are 5 retries with backoff and a 10-minute timeout; `sleep` and `waitForEvent` can last up to 365 days and early events are buffered; step results are capped at 1 MiB; steps can re-run and must be idempotent; a custom instance id is unique only within retention; D1 `batch()` is one transaction. Critic findings: ordering major on D10 ('verify stored master hash instead of rendering'), commerce major on the catalogue (cost comparison at submission without blocking), commerce major on reconciliation (the Workflow start is a separate call after the batch), privacy major on D11 (params and step results carry only ids and R2 keys), commerce major on tracking (delivered from carrier status or a labelled estimate). Supplier delivery and sandbox behaviour are grade B and partly unknown. The local behaviour of Workflows under `wrangler dev`, the instance restart control and the R2 checksum option on `put` are grade C and are not relied on: the steps are plain functions so tests run without them.

**Notes** 1. D9 says one Workflow per order. This spec starts one instance per production job, which is one per order on the normal path and a second only for an audited reprint (REL-506a). The decision is not changed; the reprint case needs its own instance because instance ids cannot be reused within retention. 2. The critic placed the master copy at the paid claim; the plan puts it in the workflow, and this spec follows the plan. Until the copy runs, the draft master must not be deleted: REL-307's lifecycle rule on `masters/draft/` and REL-305's piece delete must skip a master referenced by a paid order. 3. The shipped mail needs the status link from REL-405, which is not a listed dependency. Until REL-405 is merged `statusUrlFor` returns `/orders/`. 4. The hash check on copy needs either a streaming digest or the bucket's checksum-on-write; which one works for a file of this size in a Worker is settled by REL-005 and REL-307. 5. `advanceOrderStatus` may already exist as REL-400's transition helper; if so this issue only adds the fulfilment edges and tests.

### REL-407a · Sweeper every 5 minutes: paid sessions without a claim, paid orders without a started job, jobs stuck submitting, refunds pending too long

**Priority** P0 · **Owners** API · **Depends on** REL-404, REL-502b

Today cron failures only reach `console.error` and nothing detects a stuck order (`workers/api/src/index.ts:347-382`; infra audit section 3). The critic showed three ways an order strands: a paid session whose webhook never claims it, a paid order whose job start was lost after the D1 batch committed, and a job left in `submitting`; sandbox webhooks retry only three times (grade B). Done means a scheduled run every 5 minutes finds each case and repairs it through the same idempotent functions the primary path uses, checks pending refunds, and raises an alert for anything it cannot repair.

**Routes**

- none

**Files and components**

- workers/api/src/orders/sweeper.ts (new): `runSweeper(env)` and one function per check: `sweepUnclaimedSessions`, `sweepUnstartedJobs`, `sweepStuckSubmitting`, `sweepPendingRefunds`; the bounded per-tick loop follows `dispatchQueuedTrainingJobs` and `pollTrainingJobs` in `workers/api/src/ai/training.ts:100-195` (`MAX_JOBS_PER_TICK`)
- workers/api/src/index.ts:347-382 (`scheduled`): add an explicit branch for `*/5 * * * *` and make the daily branch an explicit match on `0 4 * * *`. Today every cron string other than `* * * * *` falls through to the daily jobs, so adding a trigger without this change would run `runFrozenAudit` every 5 minutes. An unknown cron string runs nothing and raises an alert
- workers/api/wrangler.toml: add `*/5 * * * *` to the cron triggers of production (next to lines 221-224), staging and local
- reused, not copied: `claimPaidSession` (REL-404), `submitJob`, `refreshJob` and `findOrdersByReference` (REL-502b), `startOrderWorkflow` (REL-503, when present), `applyRefundStatus` and `createRefund` (REL-410), the `PaymentClient` seam (REL-403 and REL-404), `alert()` in workers/api/src/lib/alerts.ts (REL-604a)
- workers/api/src/types.ts: the threshold vars listed under data
- workers/api/migrations-consumer/<next>_sweeper_runs.sql and down/<next>_sweeper_runs.down.sql (new)
- workers/api/test/orders.sweeper.test.mjs, scheduled.dispatch.test.mjs (new)
- docs/release/runbooks/sweeper.md (new): what each alert means and the manual repair for each

**API contract**

- CRON `*/5 * * * *` — auth: platform scheduler — request: none — response: none; calls `runSweeper(env)` inside `ctx.waitUntil` and writes one `sweeper_runs` row — errors: a thrown check is caught, recorded in `error_code`, raises alert `sweeper_failed` and does not stop the other checks
- INTERNAL runSweeper(env) — returns `{checked, repaired, alerts}` per check — each check reads at most `SWEEP_BATCH` rows, oldest first, and the whole run stops after 60 seconds
- INTERNAL sweepUnclaimedSessions — selects orders in `awaiting_payment` whose open `checkout_attempts` row has a session id and is older than `SWEEP_UNCLAIMED_AFTER_S` — calls `PaymentClient.retrieveSession`; a complete and paid session goes to `claimPaidSession`, the same function and the same checks as the webhook (mode, order, attempt, currency, amount), ending in one paid order and job 1 or in `paid_unfulfillable` and a refund; a session the provider reports expired closes the attempt through REL-403's function; an open session is left alone. The sweeper never expires anything on a local timer
- INTERNAL sweepUnstartedJobs — selects `queued` jobs of `paid` orders whose hold ended more than `SWEEP_UNSTARTED_AFTER_S` ago and whose `job_fulfilment.workflow_started_at` is null or whose instance reports an error state — calls `startOrderWorkflow` ('already exists' is success); also selects `paid` orders with no `production_jobs` row and raises page alert `paid_without_job` with no automatic action
- INTERNAL sweepStuckSubmitting — selects jobs in `submitting` older than `SWEEP_SUBMITTING_AFTER_S` — calls `findOrdersByReference(job_id)`: one result is persisted as `submitted` and a `supplier-update` event is sent; none calls `submitJob` again (which looks up before it creates); more than one raises page alert `supplier_duplicate_order` and takes no automatic action. It also samples up to 20 jobs submitted in the last 24 hours and checks that the count per reference is 1
- INTERNAL sweepPendingRefunds — selects `refunds` in `refund_pending` older than `SWEEP_REFUND_PENDING_AFTER_S` — a row without `provider_refund_id` is re-issued with the same key `refund:{row_id}` after first listing refunds on the payment and matching the row id in metadata; a row with a provider id is read back through `PaymentClient.retrieveRefund` and passed to `applyRefundStatus`; a refund still pending after `REFUND_STUCK_ALERT_H` raises alert `refund_stuck` once a day per row

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `sweeper_runs`: `id TEXT PRIMARY KEY`, `started_at INTEGER NOT NULL`, `finished_at INTEGER`, `unclaimed_checked INTEGER`, `unclaimed_repaired INTEGER`, `unstarted_checked INTEGER`, `unstarted_repaired INTEGER`, `submitting_checked INTEGER`, `submitting_repaired INTEGER`, `refunds_checked INTEGER`, `refunds_repaired INTEGER`, `alerts INTEGER NOT NULL DEFAULT 0`, `error_code TEXT`; rows older than 14 days are pruned by the daily cron. No personal data
- Indexes created with `IF NOT EXISTS` for the four scans, on REL-400 tables: `checkout_attempts(status, created_at)`, `production_jobs(state)`, `refunds(state, created_at)`, `orders(status)`
- Vars with proposed defaults: `SWEEP_BATCH` 20, `SWEEP_UNCLAIMED_AFTER_S` 180, `SWEEP_UNSTARTED_AFTER_S` 600, `SWEEP_SUBMITTING_AFTER_S` 600, `SWEEP_REFUND_PENDING_AFTER_S` 3600, `REFUND_STUCK_ALERT_H` 240. No secret
- Alert keys (REL-604a `alert()`, allow-listed fields `order_id`, `job_id`, `check`): `sweeper_repaired_claim` (warn; each one is a missed webhook), `paid_without_job` (page), `job_not_started` (warn), `supplier_duplicate_order` (page), `refund_stuck` (warn), `sweeper_failed` (page)
- No lock between overlapping runs: every repair is a conditional update or an idempotent call (`claimPaidSession`, `startOrderWorkflow`, `submitJob`, refund key `refund:{row_id}`), so two runs cannot produce a second order, job, supplier order or refund
- Platform limits that bound the design (grade A): a scheduled run may last up to 15 minutes, a trigger change can take up to 15 minutes to propagate and runs can be missed during propagation, and one invocation may issue at most 1,000 D1 queries
- Never logged: session ids from the payment provider, customer email, address. Log lines carry `check`, counts, `order_id`, `job_id`, outcome

**Migration** One new consumer migration `workers/api/migrations-consumer/<next>_sweeper_runs.sql`: creates `sweeper_runs` and the four scan indexes. Configuration: the new cron trigger in each environment of `workers/api/wrangler.toml`. The `scheduled` handler change ships in the same deploy as the trigger, never after it.

**Rollback** Remove the `*/5 * * * *` trigger and redeploy; the explicit branches in `scheduled` stay (they are safe without the trigger). Down file `down/<next>_sweeper_runs.down.sql` drops the four indexes and `sweeper_runs`. Without the sweeper the primary paths still work; the gaps the critic described reopen, so the release gate G3a cannot pass while it is off.

**Acceptance tests**

- Unit (fake payment client, local D1): an order in `awaiting_payment` whose fake session is paid and whose webhook was never delivered becomes `paid` with exactly one job after one sweeper run; a second run changes nothing; the late webhook delivered afterwards still leaves one order, one job and one paid attempt.
- Unit: the same case with a session amount that differs from the order snapshot ends in `paid_unfulfillable` and exactly one refund row, as the webhook path would.
- Unit with fault injection `after_paid_batch_before_workflow_start`: the order is `paid`, job 1 is `queued` and no instance exists; after the hold and threshold a sweeper run starts it; a second run does not start a second instance.
- Unit: a job stuck in `submitting` whose order already exists in the mock supplier becomes `submitted` with zero new create calls; the variant with no supplier order ends with exactly one create.
- Unit: with two mock supplier orders for one reference the run raises `supplier_duplicate_order` in the mock alert sink and performs no cancel and no refund.
- Unit: a refund row pending for two hours without a provider id is re-issued under the same key and the fake payment client shows one refund; a refund the fake client reports as failed becomes `refund_failed` and raises an alert.
- Unit: `scheduled` called with `*/5 * * * *` runs `runSweeper` and does not call `runFrozenAudit`; with `0 4 * * *` it runs the daily jobs; with an unknown string it runs nothing.
- Staging: two consecutive ticks leave two `sweeper_runs` rows no more than 6 minutes apart with `error_code` null.

**External decisions and dependencies**

- Owner (REL-004b): how long a pending refund may sit before it is treated as stuck; the default above is a proposal. Refund timing at the payment provider is grade B.
- OPS: who receives `page` alerts from the sweeper in staging and production (REL-604a routes them; REL-604b drills them).

**Design** none

**Evidence** Commerce critic, major 'REL-407 (daily), REL-503, REL-605, D9': split into a 5-minute sweeper and a daily ledger match, with the four checks used here, the Workflow start driven from the job row, and 'already exists' treated as success; blocker on REL-404: never expire an order on a local timer; blocker on REL-502: supplier orders per job never exceed 1. Cron limits and D1 query limits are grade A (Cloudflare documentation through the docs search tool). Sandbox webhook retry counts and the lifetime of payment idempotency keys (about 24 hours) are grade B (search excerpts), which is why a late re-issue first lists existing refunds. The fall-through defect in `scheduled` is grade A (read in `workers/api/src/index.ts:354-381`).

**Notes** 1. The plan lists REL-404 and REL-502b as dependencies. Two checks also need later or parallel work: the unstarted-job repair calls `startOrderWorkflow` from REL-503, and the refund check calls REL-410 functions. REL-410 is in Wave 4 and exists by then. Until REL-503 is merged, the unstarted-job check only detects and raises `job_not_started`; adding REL-503 as a dependency would make this explicit. 2. The daily two-way ledger match is REL-407b (P1) and is not part of this issue. 3. An alert when no sweeper run has been recorded for 15 minutes belongs to REL-604b; `sweeper_runs` exists so that alert has something to read. 4. A Time Travel restore rewinds `production_jobs`; the stuck-submitting check with lookup by reference is what prevents a second supplier order afterwards, and REL-605's drill must run the sweeper before any workflow is restarted.

### REL-405 · Receipt page and mail with a status link; the link token is exchanged for a session by POST and stripped from the URL

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-404, REL-110

Today there is no receipt, no order mail and no status link: `orders/index.html:12-20` is a static 'No orders' notice with an example, and the backend has no email channel (backend audit section 7). The critic found that tokenised links in query strings would reach access logs, the error reporter and Referer headers. Done means a paid order produces exactly one receipt mail and a durable receipt on `/orders/view/`; the mail's status link carries its token in the URL fragment, the page posts it once to the API in exchange for an order-scoped session cookie and removes it from the address bar, and the token is stored only as a hash.

**Routes**

- /orders/view/ (receipt section; the page file is created by REL-403 as the minimal status page, or here if it does not exist yet)
- /checkout/return/ (REL-403): the paid state links to the receipt

**Files and components**

- orders/view/index.html: `layout: ga`, `<meta name='robots' content='noindex'>`, a receipt section with a `role='status'` region; headers for `/orders/` come from REL-607a (`Referrer-Policy: no-referrer`, CSP)
- workers/api/client/orders.ts (new esbuild entry; add `build:orders` to workers/api/package.json and to `build:all`; output assets/js/ga-orders.js) with workers/api/client/orders/link.ts (read the fragment, remove it with `history.replaceState`, exchange) and workers/api/client/orders/receipt.ts (render, download as text)
- workers/api/src/orders/links.ts (new): `mintStatusLink(env, orderId)`, `statusUrlFor(env, orderId)`, `exchangeLinkHandler`, `endLinkSessionHandler`
- workers/api/src/orders/access.ts (new): `requireOrderAccess`, which accepts a consumer session (`__Host-ga_c`, REL-101) whose account owns the order, or an order-access cookie bound to that order
- workers/api/src/orders/receipt.ts (new): `buildReceipt(env, orderId)`, `receiptHandler`, `sendReceiptMail(env, orderId)`, `drainReceiptMail(env)`
- workers/api/src/mail/templates/order_receipt.ts (new): registered in workers/api/src/mail/templates/registry.ts (REL-110)
- workers/api/src/lib/cookies.ts: `ORDER_ACCESS_COOKIE = '__Host-ga_o'` and its setter (no `Domain`)
- workers/api/src/index.ts: mount the routes; the existing `* * * * *` branch of `scheduled` (lines 354-373) also calls `drainReceiptMail`
- the REL-404 webhook handler: after the paid batch commits, `ctx.waitUntil(sendReceiptMail(env, orderId))`
- the REL-403 order read handler: its auth becomes `requireOrderAccess`
- workers/api/migrations-consumer/<next>_order_links.sql and down/<next>_order_links.down.sql (new)
- workers/api/test/orders.links.test.mjs, orders.receipt.test.mjs (new); e2e/tests/receipt-link.spec.ts (new, REL-003 harness); leak-scan registry entries for the receipt mail (`mail`), the link token sentinel `tok_SENTINEL_...` reserved by REL-510a, and the page URL (`url`)

**API contract**

- POST /v1/orders/link/exchange — auth: the link token in the JSON body; `requireAllowedOrigin`; `Content-Type: application/json`; rate limit 10 a minute per truncated IP and 5 a minute per token hash — request `{token}` (43-character base64url) — response 200 `{order:{id}, access:{expires_at}}` with `Set-Cookie: __Host-ga_o=<random>; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600` and `Cache-Control: no-store` — errors: 400 `invalid_request`; 403 `origin_forbidden`; 404 `link_invalid` with one identical body for an unknown, expired or revoked token; 415 `unsupported_media_type`; 429 `rate_limited`
- DELETE /v1/orders/link/session — auth: the `__Host-ga_o` cookie; `requireAllowedOrigin` — request: no body — response 204, revokes the order-access session and clears the cookie — errors: 403 `origin_forbidden`
- GET /v1/orders/:id/receipt — auth: `requireOrderAccess` — request: optional `?format=text` — response 200 `{receipt:{order:{id, placed_at, paid_at}, seller:{name, address, tax_id}, items:[{name, size_label, quantity, amount_minor}], shipping:{method, amount_minor}, tax:{included:true, amount_minor}, total:{amount_minor, currency}, ship_to:{name, city, postal_code, country}, printer_receives:['image file','print size','name','delivery address'], cancel_until}}`, or `text/plain` with `Content-Disposition: attachment; filename=receipt.txt`; `Cache-Control: no-store` — errors: 401 `unauthenticated`; 404 `not_found` (unknown order and another person's order give the same body); 409 `receipt_unavailable` (order not paid)
- GET /v1/orders/:id (REL-403) — auth changes to `requireOrderAccess` — request and response as REL-403 defines — an order-access session can read only the one order it is bound to and can call no state-changing route except the report route in REL-504
- INTERNAL mintStatusLink(env, orderId) — creates 32 random bytes, stores the SHA-256 hash in `order_links`, returns the URL `{SITE_BASE}/orders/view/#t=<token>`; the plain token exists only in the returned string
- INTERNAL sendReceiptMail(env, orderId) and drainReceiptMail(env) — `sendMail` (REL-110) with template `order_receipt` and idempotency key `receipt:{order_id}`; the drain selects orders paid in the last 7 days that have no `mail_messages` row for that key, or a failed one with fewer than 5 attempts, so a crash after the paid batch cannot lose the receipt

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `order_links`: `id TEXT PRIMARY KEY`, `order_id TEXT NOT NULL REFERENCES orders(id)`, `token_hash TEXT NOT NULL UNIQUE` (hex SHA-256 of the token), `purpose TEXT NOT NULL CHECK (purpose IN ('status'))`, `created_at INTEGER NOT NULL`, `expires_at INTEGER NOT NULL`, `revoked_at INTEGER`, `last_exchanged_at INTEGER`, `exchange_count INTEGER NOT NULL DEFAULT 0`; index on `order_id`
- `order_access_sessions`: `id_hash TEXT PRIMARY KEY` (hex SHA-256 of the cookie value), `order_id TEXT NOT NULL REFERENCES orders(id)`, `link_id TEXT NOT NULL REFERENCES order_links(id)`, `created_at INTEGER NOT NULL`, `expires_at INTEGER NOT NULL`, `revoked_at INTEGER`; index on `expires_at`
- Token rules: random, not derived from the order id or any data; multi-use until `expires_at` so the mail keeps working, and revocable; lifetime `ORDER_LINK_TTL_DAYS` (proposed 120). A mail scanner that opens the link sends no token to any server, because a fragment is never transmitted and the exchange needs a POST from our page with an allowed Origin
- Link flow on the page: read `location.hash`, call `history.replaceState` to remove it before any other request, POST the token once, then address the order the way REL-403's status page does. The order id is an identifier, not a credential
- Cookie `__Host-ga_o`: host-only, HttpOnly, 1 hour, bound to one order; it grants read of that order and its receipt only
- Receipt content is built only from `order_snapshots` and the payment facts sealed at the paid claim (REL-400), never from the live catalogue, so a later price change cannot alter a receipt
- Receipt mail (text and HTML): order number, item name and size label, item, shipping and total amounts with 'tax included', address summary (name, city, postal code, country), the time until which the order can be cancelled, the status link, a link to the sale terms (REL-408). Not included: artwork image, style name, kept or preview number, piece id, signal wording, card details, any promise of a certificate
- Vars: `SITE_BASE`, `ORDER_LINK_TTL_DAYS`, `SELLER_LEGAL_NAME`, `SELLER_ADDRESS`, `SELLER_TAX_ID` (values from REL-004b). No new secret
- Never logged or reported: the token, its hash, the cookie value, the recipient address, the mail body. The exchange route logs the route template and status only

**Migration** One new consumer migration `workers/api/migrations-consumer/<next>_order_links.sql`: creates `order_links` and `order_access_sessions` with their indexes. No REL-400 or REL-110 table is altered; receipt delivery state is read from `mail_messages` by idempotency key.

**Rollback** Revert the code: the mail is no longer sent and the receipt section disappears; links already mailed lead to a page that asks the visitor to sign in, and paid orders are unaffected. To cut off all mailed links at once without a deploy, set `revoked_at` on every `order_links` row. Down file `down/<next>_order_links.down.sql` drops `order_access_sessions`, then `order_links`; after that every mailed link is dead for good, so prefer revocation unless the tables are empty.

**Acceptance tests**

- Signed fixture against the stubbed payment client: one paid claim puts exactly one `order_receipt` message in the mail mock outbox; replaying the claim three times and running the drain twice still leaves one; with the mail transport failing on the first attempt, the next minute tick sends it and the count is one.
- Unit: the mail body contains a link of the form `/orders/view/#t=...` and no token in a query string; a D1 dump holds only the token's SHA-256; with the sentinel token the leak scan passes over logs, the D1 dump and analytics datapoints.
- Playwright (mock stack, Chromium and WebKit): opening the link shows the receipt; afterwards the address bar has no fragment and the history length is unchanged; the network log shows the token in exactly one POST body to `/v1/orders/link/exchange` and in no request URL or Referer header; a reload still shows the order.
- Unit: no route accepts the token in a URL (a GET with the token in a path or query returns 404 and writes nothing); an exchange from an Origin outside `ALLOWED_ORIGINS` is 403; unknown, expired and revoked tokens return byte-identical 404 bodies.
- Unit: an order-access session for order A gets 404 for order B and for B's receipt, and is refused by a state-changing consumer route.
- Unit: after the synthetic catalogue price is changed, the receipt for an existing paid order is unchanged; the text receipt contains none of the leak sentinels.
- Playwright at 320 px with keyboard only: the receipt is readable without horizontal scrolling, focus lands on the page heading after the exchange, and the download control is reachable and labelled.

**External decisions and dependencies**

- Owner (REL-004b): the seller's legal name, address and tax id printed on the receipt; the sending subdomain and support mailbox (also needed by REL-110).
- Counsel (REL-004c, gate G2): receipt wording, the cancellation statement and the sale-terms link; whether a numbered tax invoice document is required in the launch countries. A PDF invoice is not part of this issue.
- Owner: the status link lifetime (`ORDER_LINK_TTL_DAYS`).

**Design** B4: receipt. The link arrival state has no board of its own; it resolves into this screen.

**Evidence** Coverage critic, major on tokenised links ('the link token is exchanged for a session by POST and stripped from the URL'); privacy critic, major on query-string tokens (exchange on first load, `history.replaceState`, tokens random, hashed at rest and revocable; `Referrer-Policy: no-referrer` moved to P0 in REL-607a); coverage critic on receipts not promising a certificate. Identity research is grade B (search summaries): link scanners pre-open single-use links, a random 128-bit token hashed at rest is preferred over a signed URL, and the reference order page pattern uses the mailed link plus a code. The `mail_messages.idempotency_key` design and the example key `receipt:{order_id}` come from the REL-110 specification. Repository facts (static orders page, no mail channel, per-minute cron) are grade A.

**Notes** 1. The token travels in the URL fragment, not the query string. The plan says only that it is stripped from the URL; the fragment was chosen because it never reaches a server log, a Referer header or the static host. 2. The plan says the token is exchanged 'for a session'. This spec makes that an order-scoped, read-mostly session rather than a full account session, because a forwarded mail would otherwise hand over the account. Cancelling and changing an address need the member session (REL-406, REL-506a). 3. Resending a receipt is an operator action in REL-509 (P1); there is no customer resend route here. 4. The board for this issue is B4 in the plan while the route is `/orders/view/`, which B5 also uses; REL-504 extends the same page and bundle. 5. The receipt shows the payment method as 'card' without a card number fragment; adding the last four digits is a later choice.

### REL-406 · Cancellation and fail-safe refund: cancel and submit race on one conditional job transition; after submission, refund only once the supplier confirms cancel; terminal supplier failure refunds automatically

**Priority** P0 · **Owners** API · **Depends on** REL-502b, REL-410

Today no order, cancel or refund code exists. The critic showed that a cancel which reads `paid` while the workflow is creating the supplier order would produce an order that is both refunded and printed. Done means cancel and submit compete on one conditional update of the same job row from `queued`, so exactly one wins; once a job is at the supplier a refund is issued only after the supplier confirms the cancellation; and a job that fails for good at the supplier is refunded automatically, exactly once.

**Routes**

- /orders/view/ (cancel dialog and its states; the page work is listed under REL-504, see notes)

**Files and components**

- workers/api/src/orders/cancel.ts (new): `cancelOrderHandler`, `requestCancel(env, orderId, requestedBy, idempotencyKey)`, `settleCancellation(env, cancellationId)`, `settleOpenCancellations(env)`
- workers/api/src/orders/failsafe.ts (new): `autoRefund(env, orderId, reason, jobId)`, `onJobFailed(env, jobId)`, `sweepFailedJobs(env)`
- workers/api/src/supplier/client.ts (REL-502a, REL-502b): add `cancelOrder(supplierOrderId)` to the `SupplierClient` seam; the mock can be scripted to accept, refuse or time out; the sandbox implementation follows the API version REL-502a recorded
- workers/api/src/supplier/submit.ts and refresh.ts (REL-502b): call `onJobFailed` when they set a job to `failed`; call `settleCancellation` when a job with an open cancellation reaches `submitted` or is seen cancelled at the supplier
- the refund creator from REL-410 (`createRefund`, key `refund:{row_id}`) and its invariant that refunds never exceed the captured amount
- workers/api/src/mail/templates/order_cancelled.ts (new): registered in the REL-110 registry
- workers/api/src/index.ts: mount the route behind `requireConsumer`, `requireMember` and `requireAllowedOrigin` (REL-101); the `*/5 * * * *` branch of `scheduled` calls `settleOpenCancellations` and `sweepFailedJobs`
- the REL-403 order read handler: adds the `actions` and `cancellation` fields
- workers/api/migrations-consumer/<next>_order_cancellations.sql and down/<next>_order_cancellations.down.sql (new)
- workers/api/test/orders.cancel.test.mjs, orders.cancel.race.test.mjs, orders.failsafe.test.mjs (new); leak-scan registry entry for the `order_cancelled` mail

**API contract**

- POST /v1/orders/:id/cancel — auth: member session `__Host-ga_c` whose account owns the order; `requireAllowedOrigin`; header `Idempotency-Key` (a UUID made in the browser) — request `{reason_code?: 'changed_mind'|'mistake'|'other'}` — response 200 `{outcome:'cancelled', refund:{state:'refund_pending', amount_minor, currency}}` when the job had not been submitted; 202 `{outcome:'cancel_pending'}` when the job is `submitting` or the supplier has been asked and has not confirmed; a repeated key returns the stored outcome and creates nothing — errors: 401 `unauthenticated`; 403 `member_required` or `origin_forbidden`; 404 `not_found` (unknown order and another account's order give the same body); 409 `not_paid` (an unpaid order is closed by expiring its payment session through REL-403); 409 `cancel_refused` with `{reason:'in_production'|'shipped'|'delivered'|'supplier_refused'|'dispute_open'|'already_cancelled_or_refunded', next:'report_problem'}`; 429 `rate_limited`
- GET /v1/orders/:id (REL-403) — adds `actions:{can_cancel, cancel_until}` and `cancellation:{state:'requested'|'supplier_cancel_pending'|'confirmed'|'refused', refusal_reason}` — `can_cancel` is true only while the active job is `queued`; `cancel_until` is the job's `hold_until`
- INTERNAL requestCancel(env, orderId, requestedBy, key) — the lock is the single statement `UPDATE production_jobs SET state='cancel_requested' WHERE id=? AND state='queued'`, the mirror of the submit statement in REL-502b; D1 runs statements for one database one at a time, so exactly one of the two changes a row — if it changed a row: one batch sets the job `cancelled`, the order `cancelled`, inserts the cancellation as `confirmed`, the refund row and an `order_events` row, then `createRefund` runs — if the job is `submitting`: insert the cancellation as `requested` and return pending — if the job is `submitted`: call `cancelOrder`, set `supplier_cancel_pending`, then `refreshJob`; only an observed supplier cancellation confirms it — otherwise refuse with the reason. Also called with `requestedBy='system'` by account or piece deletion and consent withdrawal (D13, REL-309, REL-302)
- INTERNAL settleCancellation(env, cancellationId) — for `requested`: wait until the job leaves `submitting`, then follow the `submitted` path; for `supplier_cancel_pending`: `refreshJob`; supplier cancelled means one batch sets the job and order `cancelled` and inserts the refund row; supplier past the point of cancel means `refused` with the reason and no refund; unknown stays pending and is retried by the 5-minute cron
- INTERNAL autoRefund(env, orderId, reason: 'supplier_failure'|'attention_timeout'|'master_unavailable', jobId) — one batch claims the row in `auto_refunds` and inserts the refund row for the captured amount minus earlier refunds; a second caller's batch inserts nothing — refuses and raises alert `auto_refund_blocked` when the order is `disputed` — callers: `onJobFailed`, the REL-503 workflow, `sweepFailedJobs`, REL-506a's deadline

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `order_cancellations`: `id TEXT PRIMARY KEY`, `order_id TEXT NOT NULL REFERENCES orders(id)`, `job_id TEXT NOT NULL REFERENCES production_jobs(id)`, `requested_by TEXT NOT NULL CHECK (requested_by IN ('customer','system','ops'))`, `reason_code TEXT`, `state TEXT NOT NULL CHECK (state IN ('requested','supplier_cancel_pending','confirmed','refused'))`, `refusal_reason TEXT`, `idempotency_key TEXT NOT NULL UNIQUE`, `refund_id TEXT`, `created_at INTEGER NOT NULL`, `resolved_at INTEGER`; partial unique index on `(order_id) WHERE state IN ('requested','supplier_cancel_pending')` so one cancellation is open per order
- `auto_refunds`: `order_id TEXT NOT NULL REFERENCES orders(id)`, `job_id TEXT NOT NULL`, `reason TEXT NOT NULL CHECK (reason IN ('supplier_failure','attention_timeout','master_unavailable'))`, `refund_id TEXT NOT NULL`, `created_at INTEGER NOT NULL`, `PRIMARY KEY (order_id, job_id)`. This claim row is what makes the fail-safe refund single however many callers fire
- Transitions added to the REL-400 table: job `queued` to `cancel_requested` to `cancelled`; job `submitted` to `cancelled` (only on an observed supplier cancellation); order `paid`, `in_production` or `needs_attention` to `cancelled`; job to `failed` on a supplier-side cancellation we did not request or a permanent rejection that is not recoverable
- Idempotency scopes: the customer's `Idempotency-Key` is unique per cancellation request; the refund key is `refund:{refund_row_id}` (REL-410); the mail key is `cancelled:{order_id}`
- Refund amounts: a customer cancel before submission refunds the full captured amount (D13). After submission the amount is the full captured amount once the supplier confirms; any other amount is an owner policy decision
- Rule that must hold in every path: no refund row is created for a cancellation while the supplier holds a live order for that job. The only refund without supplier confirmation is an operator refund in REL-506a with an explicit flag and reason
- Mail template `order_cancelled`: order number, the statement that a refund has been started and how long it can take (wording from REL-408), status link. No artwork or signal wording
- Never logged: the customer's free text (none is accepted), email, address, payment references beyond the internal refund row id. Log lines carry `order_id`, `job_id`, `cancellation_id`, outcome

**Migration** One new consumer migration `workers/api/migrations-consumer/<next>_order_cancellations.sql`: creates `order_cancellations` with its partial unique index and `auto_refunds`. The new job and order transitions are code in REL-400's transition table. No REL-400 or REL-410 table is altered.

**Rollback** Revert the code: the cancel route returns 404 and the order page hides the action because `actions.can_cancel` is no longer sent. Before reverting, let `settleOpenCancellations` finish or resolve open rows by hand, since an open cancellation with a supplier cancel in flight would otherwise be forgotten; the runbook lists the query. Down file `down/<next>_order_cancellations.down.sql` drops `auto_refunds`, then `order_cancellations`; run it only when no cancellation is open. Dropping `auto_refunds` removes the single-refund claim, so the fail-safe code must be off first.

**Acceptance tests**

- Unit, concurrency (local D1, mock supplier with `dedupe: false`, fake payment client): for 100 paid orders one cancel and one submit are fired together; every order ends either (job `cancelled`, order `cancelled`, one refund row, zero supplier orders) or (job `submitted` with the cancel pending or refused); no order has both a refund and a live supplier order.
- Unit: a cancel during the hold returns 200; the fake payment client holds one refund created under key `refund:{row_id}`; repeating the request with the same `Idempotency-Key` returns the same body and still one refund; the mail mock holds one `order_cancelled`.
- Unit: for a submitted job the mock supplier accepts the cancel; no refund row exists until `refreshJob` has observed the supplier cancellation, then exactly one exists. With the mock refusing, the response is 409 `cancel_refused`, there is no refund and the order status is unchanged.
- Unit: the supplier cancel call times out; the cancellation stays `supplier_cancel_pending` with no refund; a later settle pass that observes the cancellation creates exactly one refund.
- Unit, fail-safe: the mock supplier reports the order cancelled on its side without a request from us; the job becomes `failed`; `onJobFailed`, the workflow step and `sweepFailedJobs` each call `autoRefund` and the fake payment client holds exactly one refund.
- Signed fixture (dispute opened, REL-410): a cancel on a `disputed` order is 409 `dispute_open`; `autoRefund` creates nothing and raises `auto_refund_blocked`.
- Unit, authorisation: a guest session, another member, and a request carrying only the order-access cookie from REL-405 are all refused; a request without an allowed Origin is 403; none of them changes a row.

**External decisions and dependencies**

- Owner (REL-408, REL-004b): the refund and cancellation policy, including whether shipping is refunded when the supplier confirms a cancel after submission, and the wording of how long a refund takes.
- D16 and D13 (REL-004b): the hold length that defines the clean cancel window, and the rule for deletion or withdrawal during an order.
- REL-004a: whether the chosen supplier API version has a cancel action and how it fails. Research says a cancel can fail once production has started (grade B).
- Payment provider behaviour for pending and failed refunds is grade B prose; REL-004a re-reads it. The refund object and event names are grade A (SDK source and API specification).

**Design** B5: cancel (variants confirm, refused); order (variants hold, cancelled, refundpending).

**Evidence** Commerce critic, major 'REL-406, REL-509': one conditional transition as the lock, supplier cancel before any refund once submitted, the hold window, and the 100-pair acceptance test; commerce critic, major on reprints: an issue or hold is not a terminal failure, so the automatic refund must be tied to an explicit `failed` state; commerce critic, major on refunds and disputes: refunds are blocked during a dispute. D1 being single-threaded per database and `batch()` being one transaction are grade A (Cloudflare documentation through the docs search tool). Supplier cancel semantics are grade B. Payment refund prose (pending when the balance is short, `refund.failed`, fees not returned) is grade B; that card refunds cannot be cancelled through the API is grade A (API specification read by the payments reviewer).

**Notes** 1. The plan names API as the only owner, but the cancel dialog and its refused state are page work (board B5 `cancel`). The files workers/api/client/orders/cancel.ts and the dialog markup in orders/view/index.html are listed under REL-504, which has a WEB owner; alternatively WEB should be added here. 2. The critic proposed that this issue also depend on REL-503 and REL-404. The plan keeps REL-502b and REL-410; that works because the competing submit statement lives in `submitJob` (REL-502b) and the workflow only calls it. 3. The mail template needs REL-110, which is reached through REL-410's chain, not listed directly. 4. `requestCancel` with `requestedBy='system'` is the hook REL-309 and REL-302's withdrawal use for D13; those issues own the screens that say which rule applies. 5. A partial refund is out of scope here; REL-410's row model allows it and REL-506a's operator refund uses it.

### REL-506a · Minimal exception path: supplier issue or hold leads to `needs_attention`, then fix address and resubmit, reprint as job 2, or refund; automatic refund after a time limit

**Priority** P0 · **Owners** API · **Depends on** REL-503, REL-410

Today there is no order state, no operator action and no audit trail (infra audit: admin is one read-only role and is disabled in production). The critic found that a supplier order created with issues, a failed file download or an order paused for a bad address is not a terminal failure, so the automatic refund in REL-406 would never fire and the order would hang. Done means such an order moves to `needs_attention` with a deadline, and leaves it by one of three recorded resolutions: a corrected address and resubmission, a reprint as job 2, or a refund; if nothing happens before the deadline the order is refunded automatically.

**Routes**

- /orders/view/ (the `attention` and `reprint` states and the address form; page work is listed under REL-504, see notes)

**Files and components**

- workers/api/src/orders/attention.ts (new): `openAttention(env, orderId, jobId, reason, detailCode)`, `resolveAttention`, `expireAttention(env)`
- workers/api/src/orders/address.ts (new): `fixAddressHandler`; reuses the address validator REL-402 ships for `POST /v1/quotes`
- workers/api/src/orders/reprint.ts (new): `createReprintJob(env, orderId, actionId)`
- workers/api/src/orders/ops.ts (new): `requireOpsToken`, `opsAttentionListHandler`, `opsActionHandler`
- workers/api/scripts/ops_order_action.mjs (new): command-line caller for the two operator routes; prints the stored result
- hooks: workers/api/src/supplier/submit.ts and refresh.ts (REL-502b) and workers/api/src/orders/steps.ts (REL-503) call `openAttention` when a job becomes `on_hold` or a master is unavailable
- reused: `autoRefund` and `requestCancel` (REL-406), `createRefund` (REL-410), `startOrderWorkflow` (REL-503), `emit('order_issue')` and `alert()` (REL-604a)
- workers/api/src/index.ts: mount the customer route behind `requireMember` and `requireAllowedOrigin`; mount the operator routes under `/v1/internal/orders/`; the `*/5 * * * *` branch of `scheduled` calls `expireAttention`
- workers/api/src/types.ts and workers/api/wrangler.toml: `ATTENTION_AUTO_REFUND_HOURS`, secret `OPS_ACTION_TOKEN`
- workers/api/migrations-consumer/<next>_order_attention.sql and down/<next>_order_attention.down.sql (new)
- workers/api/test/orders.attention.test.mjs, orders.reprint.test.mjs, orders.ops.test.mjs (new)
- docs/release/runbooks/order-exceptions.md (new): reasons, actions, who may run them, and the manual check before a reprint

**API contract**

- POST /v1/orders/:id/address — auth: member session whose account owns the order; `requireAllowedOrigin`; header `Idempotency-Key` — request `{name, line1, line2?, city, region?, postal_code, country}` — response 200 `{order:{status}, attention:{state:'resolved', resolution:'resubmitted'}}` — errors: 401 `unauthenticated`; 403 `member_required` or `origin_forbidden`; 404 `not_found`; 409 `no_action_needed` (no open attention with reason `address`); 422 `invalid_address` with field errors; 422 `country_change_not_allowed` (shipping and tax were priced for the quoted country, D8); 429 `rate_limited` (3 attempts per attention)
- GET /v1/internal/orders/attention — auth: `Authorization: Bearer` with `OPS_ACTION_TOKEN`, compared in constant time; no cookie — request: none — response 200 `{items:[{order_id, job_id, reason, detail_code, opened_at, deadline_at}]}`, without name, address or email — errors: 401 `unauthorized`; 503 `ops_unconfigured` when the secret is not set (fails closed)
- POST /v1/internal/orders/:id/actions — auth: as above — request `{action:'resubmit'|'reprint'|'refund'|'close_job'|'extend_deadline', reason (10 to 500 characters, required), idempotency_key, operator, params?:{amount_minor?, hours?, without_supplier_cancel?}}` — response 200 `{result, order:{status}, job?:{id, seq, kind}}`; a repeated `idempotency_key` returns the stored result — errors: 400 `invalid_request`; 401 `unauthorized`; 404 `not_found`; 409 `invalid_state` (a reprint while a job is active, a refund on a disputed order, an amount above captured minus refunded, a resubmit with no open attention); 503 `ops_unconfigured`
- INTERNAL openAttention(env, orderId, jobId, reason, detailCode) — one batch moves the order to `needs_attention`, inserts the `order_attention` row with `deadline_at = now + ATTENTION_AUTO_REFUND_HOURS` and an `order_events` row; then `alert('order_needs_attention')` and `emit('order_issue', {type})` with type `address` or `supplier_hold` from the REL-604a list — a second call for an order with an open row changes nothing
- INTERNAL resolution rules — resubmit when the supplier holds no order for the job: write the address revision, move the job `on_hold` to `queued` and start it again under the same job id (lookup before create still applies) — resubmit when the supplier holds a paused order: use the supplier's address update if the recorded API version has one, otherwise cancel that order, wait for confirmation, mark the job `cancelled` and insert a new job with the next `seq` and kind `original`; no refund — reprint: only when no job is active; insert `production_jobs(order_id, seq = max + 1, kind = 'reprint', state = 'queued')` with a new id, so the supplier reference, idempotency key and asset token are new; it reuses the file under `masters/ordered/{order_id}/` and makes no charge — refund: REL-410 `createRefund` for the given amount or the remainder; if a live supplier order exists it is cancelled and confirmed first unless `without_supplier_cancel` is set with a reason
- INTERNAL expireAttention(env) — for each open row past `deadline_at`: if a live supplier order exists, cancel it and wait for confirmation; then `autoRefund(reason 'attention_timeout')` and resolution `auto_refunded`; if the supplier refuses the cancel, no refund is made, the row stays open and page alert `attention_deadline_blocked` is raised; if the job has shipped in the meantime the row is resolved as `cleared`

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `order_attention`: `id TEXT PRIMARY KEY`, `order_id TEXT NOT NULL REFERENCES orders(id)`, `job_id TEXT REFERENCES production_jobs(id)`, `reason TEXT NOT NULL CHECK (reason IN ('address','supplier_hold','asset','master_unavailable','other'))`, `detail_code TEXT`, `opened_at INTEGER NOT NULL`, `deadline_at INTEGER NOT NULL`, `resolved_at INTEGER`, `resolution TEXT CHECK (resolution IN ('resubmitted','reprinted','refunded','auto_refunded','cleared'))`, `action_id TEXT`; partial unique index on `(order_id) WHERE resolved_at IS NULL`
- `order_address_revisions`: `id TEXT PRIMARY KEY`, `order_id TEXT NOT NULL REFERENCES orders(id)`, `seq INTEGER NOT NULL`, `name TEXT NOT NULL`, `line1 TEXT NOT NULL`, `line2 TEXT`, `city TEXT NOT NULL`, `region TEXT`, `postal_code TEXT NOT NULL`, `country TEXT NOT NULL`, `created_by TEXT NOT NULL CHECK (created_by IN ('customer','ops'))`, `idempotency_key TEXT NOT NULL UNIQUE`, `created_at INTEGER NOT NULL`, `UNIQUE (order_id, seq)`. The immutable `order_snapshots` row is never edited; `buildOrderPayload` (REL-502b) uses the latest revision when one exists
- `order_actions`: `id TEXT PRIMARY KEY`, `order_id TEXT NOT NULL REFERENCES orders(id)`, `action TEXT NOT NULL`, `reason TEXT NOT NULL`, `params_json TEXT`, `operator TEXT NOT NULL`, `idempotency_key TEXT NOT NULL UNIQUE`, `result TEXT NOT NULL`, `created_at INTEGER NOT NULL`; triggers `order_actions_no_update` and `order_actions_no_delete` abort any change, the same append-only device REL-302 uses for `consent_events`. This is the P0 record of operator actions until REL-509's `audit_log` replaces it
- Transitions added to the REL-400 table: order `paid` or `in_production` to `needs_attention`; `needs_attention` to `paid` or `in_production` (resubmitted or reprinted), to `cancelled` (refunded in full); job `on_hold` to `queued`; job `on_hold` to `cancelled`; a new job row is allowed only when REL-400's one-active-job index is free
- Idempotency scopes: customer address key per request; operator `idempotency_key` per action, required, unique across all actions; refund key `refund:{row_id}`; reprint uniqueness also rests on `UNIQUE (order_id, seq)` from REL-400
- Var `ATTENTION_AUTO_REFUND_HOURS` (owner decision; proposed 120). Secret `OPS_ACTION_TOKEN` (32 random bytes or more), set in staging; whether it is set in production before REL-509 is an owner decision
- Customer-visible fields added to the REL-403 order read: `attention:{reason, deadline_at}` and `actions.can_fix_address`
- Never logged: the old or new address, the operator reason text, the token. Log lines and alerts carry `order_id`, `job_id`, `reason`, `action`, outcome. Address revisions are deleted with the order record under D12

**Migration** One new consumer migration `workers/api/migrations-consumer/<next>_order_attention.sql`: creates `order_attention` with its partial unique index, `order_address_revisions`, `order_actions` and the two triggers. The new transitions are code in REL-400's table. No REL-400 table is altered.

**Rollback** Unset `OPS_ACTION_TOKEN` to close the operator routes at once (they answer 503). Reverting the code stops `openAttention`; jobs that become `on_hold` then wait and raise the REL-407a alerts, and the automatic refund on deadline stops, so open rows must be resolved by hand first. Down file `down/<next>_order_attention.down.sql` drops the two triggers, then `order_actions`, `order_address_revisions`, `order_attention`. Run it only in staging or when the tables are empty: `order_actions` is the only record of operator refunds and reprints, and a corrected address would be lost.

**Acceptance tests**

- Unit (mock supplier script): the supplier rejects the create with an address error; the job is `on_hold` with `failure_class='address'`, the order is `needs_attention`, one open `order_attention` row has a deadline, the analytics mock holds `order_issue` with type `address`, one alert is in the mock sink and there is no refund.
- Unit: the customer posts a corrected address in the same country; one `order_address_revisions` row exists, the `order_snapshots` row is byte-identical to before, the job is submitted with the new address in the captured payload, the attention is resolved as `resubmitted` and the mock supplier holds exactly one order for the job.
- Unit: an address with a different country returns 422 `country_change_not_allowed` and changes no row.
- Unit: after job 1 is `complete`, the operator action `reprint` creates job seq 2 with kind `reprint` and a new id; the mock supplier holds two orders with different references; the fake payment client shows no new charge; repeating the same `idempotency_key` creates no third job; a reprint while job 1 is active returns 409.
- Unit (fake clock): the deadline passes with no action; a live mock supplier order is cancelled and confirmed, exactly one refund exists for the full captured amount and the attention reads `auto_refunded`; with the mock refusing the cancel there is no refund and one `attention_deadline_blocked` alert.
- Unit: the operator routes return 401 without or with a wrong token and 503 when the secret is unset; each accepted action writes one `order_actions` row with its reason; an UPDATE or DELETE on `order_actions` aborts.
- Signed fixture and unit: an operator refund above captured minus refunded returns 409; an operator refund on an order with an open dispute (REL-410 fixture) returns 409.

**External decisions and dependencies**

- Owner (REL-004b): the time limit before the automatic refund (`ATTENTION_AUTO_REFUND_HOURS`) and who may run operator actions before REL-509 exists.
- Owner (REL-408): the reprint and refund policy the operator follows, including when a reprint is offered instead of a refund.
- REL-004a: whether the chosen supplier API version can update the recipient of a paused order, and how the supplier reports issues and holds. Both are unknown today (grade B at best).
- Counsel (REL-004c): whether changing a delivery address after payment needs any statement in the sale terms.

**Design** B5: order (variants attention, reprint, refundpending, refunded).

**Evidence** Commerce critic, major 'REL-404 production_jobs(order_id UNIQUE), REL-509, REL-506': jobs as `(order_id, seq, kind)` with one active job, a reprint created only by an audited action with its own idempotency key and a new supplier key, and the minimal exception path moved into P0 with an automatic refund after a time limit; commerce critic, major on proofs: a master that is unavailable after payment leads to a reproof or a refund and is never re-rendered; coverage critic, major on the workbench: operator sign-in and roles are undefined before REL-509. Supplier issue and hold behaviour is grade B (search excerpts) and the address-update capability is unknown. The append-only trigger device is taken from the REL-302 specification. Admin being a handle allow-list that is empty in production is grade A (`workers/api/src/auth/admin.ts:10-27`, `workers/api/wrangler.toml:186`).

**Notes** 1. The plan gives this issue to API only and makes the workbench (REL-509) P1, so the P0 operator surface here is two token-protected routes and a script. That is acceptable for staging and Slice A; whether it may be used in production before REL-509 is an owner decision. The operator name in `order_actions` is self-declared until REL-509 binds actions to an identity. 2. The address form and the `attention` and `reprint` states are page work on `/orders/view/`; the files are listed under REL-504, which has a WEB owner. 3. The customer learns about a needed action only on the order page: issue mails are REL-505 (P1). With an automatic refund on a deadline this is a weak spot; either the deadline is generous or the one 'action needed' mail from REL-505 should be pulled forward. This is a plan question, not changed here. 4. Customer reprint and damage claims with photos stay in REL-507. 5. The Wave 4 specifications were not available; names of REL-400 and REL-410 objects are taken from the plan and critic and must be aligned.

### REL-504 · Order page and timeline: placed, paid, in production, shipped with carrier link, delivered (carrier status or labelled estimate), issue; 'Report a problem'

**Priority** P0 · **Owners** WEB, API · **Depends on** REL-503, REL-405

Today `/orders/` is a static page with a 'No orders' notice and an invented example order for a pendant, including the lines 'Nothing about the window is kept' and 'Insured, tracked ... signature on delivery' (`orders/index.html:11-20`); it has no script, no API and no way to report a problem. Done means a signed-in buyer sees their orders, and each order page shows a timeline built from server state: placed, paid, in production, shipped with a carrier link, delivered with the basis stated, plus issue, cancellation and refund states; a buyer can report a problem from the page.

**Routes**

- /orders/ (rewritten: list and empty state)
- /orders/view/ (order page with timeline; also hosts the cancel dialog for REL-406 and the address form for REL-506a)
- /support/ (new: the order-bound 'Report a problem' form; REL-507 extends it later)

**Files and components**

- orders/index.html: remove the example order block and the capability lines at `:11-20`; render the list from the API; keep `layout: ga`
- orders/view/index.html (from REL-403 and REL-405): add the timeline, shipment, destination, artwork description and action areas
- support/index.html (new): reason, description, what happens next; reached from the order page with the order already chosen
- workers/api/client/orders.ts (bundle from REL-405) with new modules workers/api/client/orders/list.ts, timeline.ts, report.ts, cancel.ts (dialog for REL-406), attention.ts (address form for REL-506a)
- workers/api/src/orders/timeline.ts (new): `buildTimeline(order, events, jobs, shipments, attention, refunds, issues)`, a pure function
- workers/api/src/orders/read.ts (the REL-403 read handler): add `listOrdersHandler` and the response fields below
- workers/api/src/orders/issues.ts (new): `reportIssueHandler`, `listIssuesHandler`
- workers/api/src/index.ts: mount the routes; `GET /v1/orders` behind `requireMember`, the per-order routes behind `requireOrderAccess` (REL-405)
- _includes/ga/nav.html: the 'Orders' entry REL-107 adds points at `/orders/`
- the retired-phrase test from REL-202: add the three strings removed from `orders/index.html`
- workers/api/migrations-consumer/<next>_order_issues.sql and down/<next>_order_issues.down.sql (new)
- workers/api/test/orders.timeline.test.mjs, orders.read.test.mjs, orders.issues.test.mjs (new); e2e/tests/orders.spec.ts (new, REL-003 harness); leak-scan registry entries for the order read response and the issue alert

**API contract**

- GET /v1/orders — auth: member session `__Host-ga_c` — request: optional `?cursor=` — response 200 `{orders:[{id, status, status_label, placed_at, item:{name, size_label}, total:{amount_minor, currency}}], next_cursor}` with `Cache-Control: no-store`; only the caller's orders — errors: 401 `unauthenticated`; 403 `member_required`
- GET /v1/orders/:id (REL-403) — auth: `requireOrderAccess` — response adds `timeline:[{key:'placed'|'paid'|'production'|'shipped'|'delivered'|'issue'|'cancelled'|'refund', state:'done'|'current'|'upcoming'|'problem', at, label, detail}]`, `shipments:[{carrier, tracking_url, shipped_at}]`, `delivery:{estimate:{from, to}, delivered_at, basis:'carrier'|'supplier'|'estimate'}`, `destination` (name, city, postal code and country for the owner's member session; city and country only for an order-access session), `artwork:{description, preview_url}` (`preview_url` is null for an order-access session and when the piece was deleted), `actions:{can_cancel, cancel_until, can_fix_address, can_report}`, `refund:{state, amount_minor}` — it never returns a supplier name, supplier order id, job reference, token, kept number or recipe — errors: 401 `unauthenticated`; 404 `not_found` with the same body for an unknown order and another person's order
- POST /v1/orders/:id/issues — auth: `requireOrderAccess` (member session or order-access session); `requireAllowedOrigin`; header `Idempotency-Key` — request `{type:'damage'|'not_received'|'address'|'other', description}` (description 1 to 1000 characters; any other key is rejected) — response 201 `{issue:{id, type, state:'open', created_at}}`; a repeated key returns 200 with the same issue — writes `order_issues` and an `order_events` row, raises `alert('order_issue_reported')` without the description, emits `order_issue {type}` — errors: 401; 403 `origin_forbidden`; 404 `not_found`; 409 `issue_limit` (3 open issues per order); 409 `order_not_paid`; 422 `invalid_request`; 429 `rate_limited` (5 a day per session)
- GET /v1/orders/:id/issues — auth: `requireOrderAccess` — response 200 `{issues:[{id, type, state:'open'|'closed', created_at, closed_at}]}`; the description is returned only to the owner's member session — errors: 401; 404

**Data contract**

- Consumer D1 (`CONSUMER_DB`). `order_issues`: `id TEXT PRIMARY KEY`, `order_id TEXT NOT NULL REFERENCES orders(id)`, `source TEXT NOT NULL CHECK (source IN ('customer'))`, `type TEXT NOT NULL CHECK (type IN ('damage','not_received','address','other'))`, `description TEXT NOT NULL CHECK (length(description) <= 1000)`, `state TEXT NOT NULL CHECK (state IN ('open','closed'))`, `closed_reason TEXT`, `idempotency_key TEXT NOT NULL UNIQUE`, `created_at INTEGER NOT NULL`, `closed_at INTEGER`; index on `(order_id, state)`
- Timeline derivation, all on the server: `placed` from order creation; `paid` from the paid claim; a hold line under `paid` with the time production starts and until when cancel is possible (`job_fulfilment.hold_until`); `production` from the order reaching `in_production`; `shipped` from the first `shipments` row, with carrier and link; `delivered` from `job_fulfilment.delivered_at` with its basis; `issue` from an open `order_attention` row or an open `order_issues` row; `cancelled` and `refund` from REL-406 and REL-410 state. Every entry has a text label; state is never shown by colour alone
- Delivered label rule (D7): basis `carrier` or `supplier` reads 'Delivered'; basis `estimate` reads 'Estimated delivered' with the sentence that this is based on the usual delivery time and not on a scan
- Carrier link rule: `tracking_url` is rendered as a link only when it parses as an `https:` URL; otherwise the carrier name and tracking number are shown as text. The link opens with `rel='noreferrer noopener'`; the page already sends `Referrer-Policy: no-referrer` (REL-607a)
- Copy rules from the design brief: the supplier appears as 'our print partner'; no health wording; ids shown in examples and tests use the `GA-EXAMPLE-` form
- Page behaviour (REL-602 baseline): the timeline is an ordered list with `aria-current='step'` on the current entry; a 'Refresh status' button re-reads the order and announces a change in a `role='status'` region; no automatic polling faster than once a minute; focus moves to the page heading on load and returns to the triggering control after a dialog
- Analytics: `order_issue {type}` only, with the types REL-604a lists. No order id, no description
- The description is free text typed by the customer and may contain anything; it is stored only in the consumer database, kept and deleted with the order record (D12), never logged, never put in an alert, analytics event, mail or supplier payload
- No new secret, R2 key or KV key

**Migration** One new consumer migration `workers/api/migrations-consumer/<next>_order_issues.sql`: creates `order_issues` and its index. Static changes: `orders/index.html` rewritten, `support/index.html` added, both built by Jekyll.

**Rollback** Revert the pages and the bundle: `/orders/` returns to its previous static content, so the revert must be followed at once by restoring a truthful notice, because the old page states things that are no longer true once orders exist (REL-202's retired-phrase test will fail on it by design). The read routes are additive; reverting removes the timeline fields and the page falls back to REL-403's minimal status. Down file `down/<next>_order_issues.down.sql` drops `order_issues`; export open issues first, since they are the only record of what customers reported.

**Acceptance tests**

- Unit (`buildTimeline`, table-driven): for every order status and job stage in the REL-608a matrix the result has exactly one `current` entry and a non-empty text label for each entry; a shipped order carries a carrier and link; a delivery with basis `estimate` has a label containing 'Estimated'.
- Unit (read routes): `GET /v1/orders` returns only the caller's orders and pages by cursor; another member gets 404 for an order; an order-access session gets city and country only and a null `preview_url`; the response for a sentinel order contains no supplier order id, job reference, token, kept number or recipe (leak scan with the new registry entry).
- Playwright (mock stack; Chromium and WebKit at 1440, 390 and 320 with touch): as the mock supplier script advances, 'Refresh status' shows In production, then Shipped with a carrier link that has `rel='noreferrer noopener'`, then Delivered; the timeline is an ordered list, the current entry has `aria-current='step'`, each change is announced in the status region, and there is no horizontal scroll at 320.
- Static check on the built site and Playwright: `_site/orders/index.html` contains none of 'GA-EXAMPLE-0001', 'Nothing about the window is kept' or 'signature on delivery'; a member with no orders sees the empty state with a link to `/make/`.
- Unit: a `tracking_url` with a `javascript:` or `http:` scheme from the mock supplier is returned as text fields only and the page renders no link for it.
- Unit and Playwright: reporting a problem returns 201, writes one `order_issues` row, puts one `order_issue_reported` alert without the description in the mock sink and one `order_issue` datapoint with the type in the analytics mock; the timeline shows 'Problem reported'; a repeat with the same key returns the same id; a fourth open issue is 409.
- Playwright, keyboard only: from `/orders/` open an order, open and cancel the cancel dialog (focus returns to its button), open 'Report a problem', submit, and land with focus on the confirmation heading; with the mock in the `attention` state the address form shows labelled fields and inline errors.
- Playwright: with the mock in hold the page shows until when cancel is possible; after a refused cancel it shows the reason and a link to report a problem; after a cancel it shows 'Cancelled' and 'Refund pending' as text.

**External decisions and dependencies**

- REL-004a: whether the supplier or carrier gives a delivery signal. If not, every delivery at launch is shown as an estimate (grade B: no delivered event was found for the provisional supplier).
- Owner (REL-408): the wording for delivery estimates, the problem-report reasons offered, and the promised response time on the support page.
- Owner (REL-004b): the support mailbox or person who receives `order_issue_reported` alerts.
- Counsel (REL-004c): wording of the issue and refund states (gate G2).

**Design** B5: orders (variants default, empty); order (variants hold, production, shipped, delivered, attention, reprint, cancelled, refundpending, refunded, refundfailed); cancel (variants confirm, refused); problem.

**Evidence** Coverage critic, major on fulfilment items: a P0 'Report a problem' action that creates an `order_issues` row, since the returns policy and the `order_issue` event exist at P0 but no customer route did; ordering critic, major on the order read path: `GET /v1/orders/:id` and the minimal page belong to REL-403 and this issue builds the timeline on top; commerce critic, major on tracking: tracked shipping only, and 'delivered' from carrier status or a labelled estimate; privacy critic, major on query-string tokens and Referer leakage to carrier links. Identity research (grade B): an order view reached by link shows status, tracking and a masked destination, never the full address. Supplier shipment fields and delivery events are grade B. The current `/orders/` page content is grade A (read in `orders/index.html` and the routes and journey audits).

**Notes** 1. The design brief puts the report form on `/support/`, which REL-507 (P1) also owns. This issue creates the page with the order-bound form only; photos, returns and general intake stay in REL-507. 2. The critic's acceptance for the report ('appears in `/admin/orders/` and can be resolved by reprint or refund') needs the workbench, which is P1 (REL-509). In P0 a report raises an alert and an operator resolves it with the REL-506a actions; closing an issue is an operator action that this issue registers with REL-506a's action route (`close_issue`). REL-506a is not a listed dependency; it is earlier in the wave order and should be merged first. 3. The cancel dialog (REL-406) and the address form (REL-506a) are implemented here as page modules because those issues have API owners only; their API contracts stay in their own specifications. 4. An order-access session sees a text description of the artwork and no image. This is a conservative choice for a link that can be forwarded; the owner may relax it. 5. In-production and delivered mails are REL-505 (P1); this issue sends no mail.

### REL-608a · Slice A acceptance in staging with synthetic signals: state-by-method matrix; fake payment and supplier clients for CI plus a smaller real-sandbox suite; runs at 1440, 390 and 320 with touch in Chromium and WebKit

**Priority** P0 · **Owners** API, WEB · **Depends on** REL-001, REL-609, REL-002, REL-003, REL-004a, REL-004b, REL-201, REL-005, REL-209a, REL-212, REL-101, REL-110, REL-301, REL-304, REL-401, REL-202, REL-602, REL-607a, REL-510a, REL-604a, REL-102, REL-103, REL-302, REL-303, REL-305, REL-109, REL-106, REL-107, REL-206, REL-208, REL-306, REL-307, REL-308, REL-502a, REL-408, REL-402, REL-400, REL-403, REL-404, REL-410, REL-502b, REL-503, REL-407a, REL-405, REL-406, REL-506a, REL-504

Today nothing covers the path from a signal to a shipped order: CI runs typecheck, pure unit tests and a dry-run deploy, no browser test is gated, and no mock exists for payment or fulfilment (backend audit section 9; infra audit section 6). The critic found that several order states could not be reached by the stated test method, and that a hosted payment page cannot be completed by API. Done means every state in the REL-400 state machine is mapped to a method that induces it, the guest import journey runs end to end in CI against fake payment and supplier clients at three widths in two browser engines, a smaller suite runs in staging against the real sandboxes, and three consecutive green staging runs are recorded for gate G3a.

**Routes**

- /make/
- /account/
- /pieces/
- /pieces/view/
- /pieces/proof/
- /checkout/
- /checkout/return/
- /orders/
- /orders/view/
- /support/ (all exercised, none created)

**Files and components**

- e2e/playwright.config.ts (from REL-003): six projects, Chromium and WebKit each at 1440x900, 390x844 with touch and 320x568 with touch
- e2e/tests/slice-a/: journey-happy.spec.ts, payment-events.spec.ts, cancel-in-hold.spec.ts, supplier-failure.spec.ts, supplier-kill.spec.ts, exception-path.spec.ts, sample-guard.spec.ts, forged-links.spec.ts, keyboard-only.spec.ts, reduced-motion.spec.ts
- e2e/helpers/: mail reader over `GET /v1/internal/mail-mock` (REL-110), payment driver, supplier script driver, state reader
- workers/api/src/internal/testhooks.ts (new): the test-only routes below, registered only when `ENVIRONMENT` is not `production` and `TEST_HOOKS = 1`
- the fake `PaymentClient` (REL-403 and REL-404) and the mock `SupplierClient` (REL-502a and REL-502b): completed here with the scripting needed by the matrix
- workers/api/src/lib/faults.ts (REL-502b): named fault points read from the `RATE_LIMIT` KV in non-production
- workers/api/test/fixtures/webhooks/ (new): payment event bodies written by hand from the API specification, and workers/api/test/helpers/sign_webhook.mjs (new), which signs them with the SDK's test header generator
- workers/api/test/fixtures/signals/ (REL-003) and workers/api/test/leak/sentinels.mjs (REL-510a): the only signal inputs
- docs/release/slice-a-matrix.md (new): the state-by-method matrix; workers/api/test/matrix.complete.test.mjs (new)
- docs/release/gates.md (new): the G3a record; docs/release/slice-a-manual-pay.md (new): the scripted manual payment step, used only if the hosted page may not be automated
- e2e/artifacts/captures/ (generated, not committed): logs, outbound calls, mail, D1 dump, R2 listing and workflow state from each run, in the capture format of workers/api/test/leak/scan.mjs, for REL-510b
- `.github/workflows/site.yml` (REL-003): job `slice-a` with fakes; `.github/workflows/staging-smoke.yml` (REL-003): job `slice-a-sandbox`, manual and nightly
- workers/api/scripts/check_prod_config.mjs: also refuse `TEST_HOOKS`, `PAYMENT_MODE = fake`, `SUPPLIER_MODE = mock` and `FAULT_INJECT` in production vars

**API contract**

- POST /v1/internal/test/payment/complete — auth: header `X-Test-Key` equal to `TEST_HOOKS_KEY`; registered only outside production with `TEST_HOOKS = 1` and `PAYMENT_MODE = fake` — request `{order_id, attempt_no, outcome:'paid'|'unpaid'|'declined'|'expired'|'amount_mismatch', deliver:{times, order:'normal'|'reversed', concurrent}}` — response 200 `{delivered}`; the fake client records the session result and posts signed fixtures to the real webhook route, so the handler's signature check and re-fetch run as in production — errors: 401 `unauthorized`; 404 `not_found` in every other configuration
- POST /v1/internal/test/supplier/script — auth and registration as above with `SUPPLIER_MODE = mock` — request `{order_id, steps:[{after_ms, event:'accept'|'in_production'|'ship'|'deliver'|'issue_address'|'hold'|'cancel'|'reject'|'refuse_cancel'}]}` — response 200 `{scheduled}` — errors: 401; 404
- POST /v1/internal/test/fault — auth and registration as above — request `{point, count}` where `point` is one of `after_supplier_create_before_persist`, `after_paid_batch_before_workflow_start`, `supplier_create_timeout`, `refund_failed`, `master_missing`, `mail_fail` — response 200 `{armed}`; stored as KV key `fault:{point}` with a 10-minute TTL — errors: 400 `unknown_point`; 401; 404
- POST /v1/internal/test/tick — auth and registration as above — request `{advance_s?}` — runs the sweeper, the receipt drain, cancellation settlement, attention expiry and, when no Workflow binding exists, the inline workflow driver with the clock advanced — response 200 `{ran}` — errors: 401; 404
- GET /v1/internal/test/state?order_id= — auth and registration as above — response 200 `{order:{status}, attempts:[{no, status}], jobs:[{seq, kind, state, stage}], refunds:[{state, amount_minor}], supplier_orders, payments_succeeded, mails:[{template}]}` for assertions — errors: 401; 404
- No production endpoint is added or changed by this issue

**Data contract**

- Matrix rows in docs/release/slice-a-matrix.md, one per state and transition of REL-400 with columns state, method, CI spec, staging spec: awaiting payment (open the checkout); paid and in hold (sandbox test payment method in staging; signed fixture against the stubbed payment client in CI); pending (fixture `completed` with unpaid status); declined (decline test method; fake outcome); expired (session expire call and the expired fixture); abandoned (leave the hosted page); paid but unfulfillable (amount mismatch, pay after cancel, sample piece); duplicate, out-of-order, concurrent and late-expired events (fixture replay); submitting stuck (fault injection); submitted, in production, shipped, delivered (mock supplier script; the supplier sandbox as far as it advances); on hold and needs attention (mock script); failed (mock script, supplier-side cancel); cancel requested, cancelled, cancel refused (API during and after the hold with mock script); refund pending, refunded, refund failed (fake client and signed refund fixtures); disputed (signed dispute fixtures); master unavailable (fault injection); reprint (operator action)
- Signal inputs: only files produced by `workers/api/test/fixtures/signals/generate.mjs` and listed in `MANIFEST.json` with `synthetic: true`, plus the REL-510a sentinel variants. No recorded data, no real account, no provider call
- Payment inputs: the provider's published sandbox test payment methods in staging (grade B); in CI the fake client only. Supplier inputs: a synthetic master and a fictitious recipient; the mock in CI, the supplier sandbox in staging. Mail: the mock transport in CI; in staging `MAIL_ALLOWED_RECIPIENT_DOMAINS` (REL-110) keeps mail away from real people
- Vars and secrets (non-production only): `TEST_HOOKS`, `TEST_HOOKS_KEY`, `PAYMENT_MODE = fake|sandbox`, `SUPPLIER_MODE = mock|sandbox`, `FAULT_INJECT`, `ORDER_HOLD_MINUTES = 1`, `ATTENTION_AUTO_REFUND_HOURS` shortened; staging job variables `STAGING_API_BASE`, `STAGING_SITE_BASE` from REL-003
- KV (non-production `RATE_LIMIT`): `fault:{point}` with a 10-minute TTL. No D1 table is added
- Gate record in docs/release/gates.md: date, commit, run ids of three consecutive green `slice-a-sandbox` runs, the manual payment recording if one was needed, and the furthest stage the supplier sandbox reached
- Journeys covered: guest, import a generated file, select a window, render, keep with an email code read from the mail mock, proof, contact and address, quote, order, pay, receipt mail and status link exchange, hold, submit, in production, shipped mail, delivered; plus cancel in hold, supplier failure, payment event replays, kill between supplier response and persist, needs attention with address fix, reprint and deadline refund, sample guard at proof, quote and order, forged return URL and invalid link token

**Migration** None. This issue adds tests, fixtures, test-only routes, documents and CI jobs. The test-only routes are compiled into the Worker but registered only outside production; `check_prod_config.mjs` and a boot-time assertion both prevent them and the fake clients from being enabled in production.

**Rollback** Revert the tests, hooks and workflow jobs. A flaky project is first made non-required with the reason recorded in docs/release/gates.md, as REL-003 prescribes, never deleted silently. If a test hook is suspected of misbehaving in staging, unset `TEST_HOOKS` there; all hook routes then answer 404. Gate G3a cannot be claimed while any Slice A spec is skipped.

**Acceptance tests**

- Playwright in CI (fake payment client, mock supplier, mail mock): `journey-happy.spec.ts` passes in all six projects from the import of a generated fixture on `/make/` to a delivered order; the state reader shows one order, one paid attempt, one job, one supplier order and one successful payment, and the mail mock holds the code, consent receipt, order receipt and shipped messages.
- Signed fixtures against the stubbed payment client in CI (`payment-events.spec.ts`): a paid event delivered three times, events delivered in reverse order, ten concurrent deliveries and a late expired event after payment each end with exactly one paid order, one job and one successful payment in the fake ledger; pay after cancel ends with one refund and no job.
- Playwright and fault injection in CI: cancel in hold ends with one refund and zero supplier orders; a supplier-side failure ends with exactly one refund; a kill between the supplier response and the persist ends with one supplier order.
- Unit (`matrix.complete.test.mjs`): the test reads the exported REL-400 transition table and docs/release/slice-a-matrix.md and fails if any state or transition has no method row, or a row names a spec file that does not exist.
- Staging, real sandboxes (`slice-a-sandbox`, synthetic master, sandbox test payment method): the journey runs as far as the supplier sandbox advances; the payment sandbox API shows exactly one successful payment for the order and a supplier lookup by reference shows exactly one supplier order per job. If the hosted payment page may not be automated, the payment step is the recorded manual run in docs/release/slice-a-manual-pay.md and the suite resumes at the webhook.
- Manual record: docs/release/gates.md lists three consecutive green staging runs for one commit; a red run in between resets the count.
- Playwright (Chromium 1440): the happy path passes using the keyboard only, with focus on the step heading after each step; with `prefers-reduced-motion: reduce` the capture step works on a still frame and no animation runs.
- Unit and smoke: `check_prod_config.mjs` exits non-zero for each of `TEST_HOOKS`, `PAYMENT_MODE = fake`, `SUPPLIER_MODE = mock`, `FAULT_INJECT` in production vars; a local boot with `ENVIRONMENT = production` answers 404 on every `/v1/internal/test/` route; `scripts/check_fixtures.mjs` confirms every signal fixture is in the manifest as synthetic.

**External decisions and dependencies**

- REL-004a: whether the hosted payment page may be automated in a sandbox. Research found no statement either way (unverified). If it may not, gate G3a's payment step is a recorded manual run, as the plan already allows.
- REL-004a: whether the supplier sandbox advances orders and fires shipment callbacks (unknown, grade B). If it does not, the staging suite stops at 'submitted' and the mock script covers the later stages in CI.
- REL-004b: payment and supplier sandbox accounts and their keys in staging secrets; REL-002: the staging environment itself.
- Owner: who performs and signs the manual runs on a current iPhone and Android phone that gate G4 requires; they are outside this automated suite.

**Design** none (the runs follow Release Boards A at 1440, Boards B at 390 and 320, and Boards C for the recovery states)

**Evidence** Commerce critic, major 'REL-608, G3, REL-404 acceptance': the state-by-method matrix, the `PaymentClient` and `SupplierClient` seams with fakes for CI and a smaller real-sandbox suite, and the manual fallback for the hosted page; commerce critic, blocker on double charges: assert one successful payment per order through the payment sandbox API, not only one database row; coverage critic, major on mobile: runs at 390 and 320 with touch in Chromium and WebKit; ordering critic: the split of acceptance into 608a (Slice A) and 608b (connect). Payments research: signing synthetic payloads with the SDK's test header generator is grade A (SDK source); the provider CLI's trigger creating its own objects, sandbox retry counts and test payment methods are grade B; hosted page automation is unverified. Supplier sandbox progression is unknown (grade B). Local Workflow support under `wrangler dev` is grade C, which is why the workflow steps can also run under an inline driver. Repository facts (no browser tests, no payment or supplier mocks, existing mock flags) are grade A from the audits.

**Notes** 1. The plan's dependency is 'all P0'. The list above is every P0 issue; REL-201, REL-209a and REL-212 are P0 documents and decisions that this suite does not exercise, and REL-004c is P1 and therefore not listed. 2. The connect journey is not part of this issue; it is REL-608b against the mock provider. 3. The final leak scan over the journey is REL-510b (P1); this issue only produces the captures in the format that scan reads and keeps each issue's own registry entries passing. 4. The test-only routes are the largest new risk in this issue. They are guarded three ways: not registered in production, a shared key, and a config check that blocks a production deploy; a reviewer should still treat any change to `testhooks.ts` as security-relevant. 5. Hold and deadline lengths are shortened in staging through vars; no test changes production defaults. 6. The Wave 4 specifications were not available when this was written; the fake payment client and the transition-table export are assumed to exist under the names REL-400, REL-403 and REL-404 give them.

## P1

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-203 | P1 | Connection framework, one-shot (D3): start, callback with state and PKCE, single token hand-off, mock provider | REL-101, REL-302, REL-607a | API | B2: leaving; returning (endpoints only, the screens belong to REL-205) |
| REL-204 | P1 | Google adapter: browser lists nights and workouts and reads one window through aggregated calls | REL-203, REL-301, REL-212 | API, WEB | B2: windows (default, nodevice, empty, partial, stale, timezone); returning (partial, expired) |
| REL-205 | P1 | Connect experience: consent, invite-only notice, leaving notice, return states, data states and reconnect | REL-203, REL-106, REL-206, REL-109 | WEB | B2: consent (default, declined), invite, leaving, returning (granted, partial, denied, error, expired), windows (nodevice, empty, partial, stale, timezone), connections (reconnect); B1: entry (Connect card) |
| REL-207 | P1 | Disconnect: revoke call, explicit keep-or-delete choice for kept pieces, recorded as a consent event | REL-203, REL-305 | API, WEB | B2: connections (connected, reconnect, disconnect, disconnected) |
| REL-608b | P1 | Slice B acceptance on the mock provider, plus one recorded live run on a consenting staff account | REL-204, REL-205, REL-207 | API, WEB, OWNER | none |
| REL-209b | P1 | Apple export parser built to the observed structure, bounded memory on iOS Safari, honest "too large for this phone" state | REL-209a, REL-208 | WEB | B2: import (default, progress, unreadable, nosignal, applelarge) |
| REL-509 | P1 | Operations workbench: role-gated order queue, order page, audited actions and append-only audit log | REL-400, REL-506a | API, WEB | B6: queue, order, action, audit, queues, denied |
| REL-309 | P1 | Account deletion and retention jobs per D12 and D13 | REL-305, REL-502b, REL-109 | API, OPS, WEB | B1: privacy (deleteconfirm, liveorder); also B3: delete (liveorder) |
| REL-105 | P1 | Order lookup without an account: order number and email, uniform response, emailed code, masked destination | REL-405 | API, WEB | B5: lookup |
| REL-407b | P1 | Daily ledger match of charges, refunds, disputes and supplier orders, in both directions | REL-407a | API, OPS | B6: queues |
| REL-605 | P1 | Backups and restore drill: nightly D1 export, lock on `masters/ordered/` only, restore to mid-order and re-run the sweeper | REL-002, REL-407a | OPS | none |
| REL-604b | P1 | Alerts for webhook failures, stuck orders and refund failures, proven by staging drills | REL-604a, REL-404 | OPS | none |
| REL-510b | P1 | Final leak scan over the whole journey: outbound payment, supplier and mail captures, D1 dump, R2 listing, workflow state, logs and analytics | REL-608a | API | none |
| REL-411 | P1 | Physical sample: order one print from a synthetic master, record trim and colour, owner approves | REL-307, REL-502a | OWNER, OPS | none |
| REL-505 | P1 | Order notices beyond receipt and shipped: in production, delivered or delivery check, and issue | REL-503 | API | B5: order (production, delivered, attention, reprint) — the screens the notices link to; the mail templates have no board |
| REL-507 | P1 | Returns, damage report with photos, and support intake at `/support/` | REL-504, REL-408 | WEB, API | B5: problem (entered from order) |
| REL-508 | P1 | Certificate registry and privacy-safe lookup: no dates, values, numbers or device names | REL-400 | API, WEB | B5: certificate |
| REL-213 | P1 | Provider verification approved (external) | REL-212, REL-205, REL-207 | OWNER | none |

### REL-203 · Connection framework, one-shot (D3): start, callback with state and PKCE, single token hand-off, mock provider

**Priority** P1 · **Owners** API · **Depends on** REL-101, REL-302, REL-607a

Today no wearable authorisation code exists: `workers/api/src/index.ts` has no `/v1/connect` route, 0021 `data_sources` has no code that reads it, and `make/index.html:92-99` shows five disabled chips. This issue adds a provider-neutral, one-shot authorisation flow in the Worker: start, callback with state and PKCE, and one endpoint that hands the short-lived access token to the browser exactly once. No refresh token is requested, and no code, verifier or token is written to any table, KV key or log. Done means the full flow runs against a built-in mock provider in `wrangler dev` and CI, a real provider with no client configured returns 503, and state mismatch, replay and expiry are all rejected.

**Routes**

- none created by this issue (API only)
- /make/ and /account/connections/ are the two fixed return targets of the callback redirect; their pages are built in REL-205 and REL-207

**Files and components**

- workers/api/src/connect/handlers.ts (new): start, callback, token, list and invite handlers
- workers/api/src/connect/state.ts (new): state and PKCE S256 generation, AES-GCM seal and unseal of the flow cookie, constant-time compare
- workers/api/src/connect/providers/index.ts (new): registry and the server `ProviderAdapter` interface {key, scopes[{key,label}], access, deleteOnRevoke, isConfigured(env), authorizeUrl(), exchangeCode(code, verifier), revoke(token)}
- workers/api/src/connect/providers/mock.ts (new): mock provider, authorise page, synthetic window API, revoke; active only when CONNECT_MOCK is exactly "1" (same opt-in convention as RENDER_MOCK in workers/api/src/ai/inference.ts:73-79)
- workers/api/src/db/connect.ts (new): conditional-UPDATE transitions for connect_attempts; follows the guarded single-statement and UNIQUE-claim patterns in workers/api/src/db/tokens.ts:153-245 and :340-378
- workers/api/src/index.ts: mount the /v1/connect routes behind requireConsumer (REL-101)
- workers/api/src/types.ts: Env additions (CONNECT_STATE_KEY, CONNECT_MOCK, CONNECT_RETURN_ORIGIN, CONNECT_CALLBACK_BASE)
- workers/api/wrangler.toml: vars per environment; a comment that CONNECT_MOCK must never be set under [env.production.vars]
- workers/api/src/lib/rateLimit.ts: reuse checkRateLimit for throttling only (it is a non-atomic KV get-then-put, so it is not used for single-use guarantees)
- workers/api/src/middleware/access.ts and workers/api/src/lib/log.ts: confirm the access line keeps logging the route pattern only, never the query string; add /v1/connect fields to the REL-510a allow-list
- workers/api/src/lib/sentry.ts: strip the query string from any request URL under /v1/connect/
- workers/api/scripts/connect_invite.sh (new): OPS script that inserts an invite code hash; modelled on workers/api/scripts/grant_curator.sh but always passes --env (the audit found that script resolves the placeholder database)
- workers/api/test/connect.framework.test.mjs (new) and additions to workers/api/scripts/smoke_api.mjs
- consumer database migration file (directory set by REL-002): connect_attempts, connect_invites

**API contract**

- GET /v1/connect — requireConsumer (guest or member, cookie __Host-ga_c) — no body — 200 {providers:[{key, configured, access:"invite_only"|"open", invited, scopes:[{key,label}], delete_on_revoke, connection:{state:"none"|"pending"|"live"|"ended"|"disconnected", attempt_id|null}}]} with Cache-Control: no-store; `mock` is listed only when CONNECT_MOCK=1 — 401 unauthenticated
- GET /v1/connect/:provider/start?return=make|connections — top-level navigation; requireConsumer; rejected when Sec-Fetch-Site is present and equals cross-site; requires a live `make_artwork` consent with the 18+ declaration (REL-302) and, in invite_only mode, a redeemed invite — creates one connect_attempts row (expires in 600 s; any earlier open attempt for the same account and provider is set to expired in the same batch), sets cookie __Host-ga_cx (sealed {attempt_id, state, code_verifier}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600), responds 302 to the provider authorise URL with response_type=code, client_id, exact redirect_uri, the provider's minimum scopes, state (32 random bytes), code_challenge and code_challenge_method=S256; never sends access_type=offline and never requests openid, email or profile — 400 invalid_return; 401 unauthenticated; 403 forbidden_origin | consent_required | connect_invite_required; 404 unknown_provider; 429 rate_limited (10 per hour per account, 30 per hour per IP); 503 connect_unconfigured | connect_misconfigured. A request with Sec-Fetch-Mode: navigate gets a 303 to the return page with ?connect=error instead of a JSON body
- GET /v1/connect/:provider/callback?code&state or ?error&state — reached by the provider redirect; authenticated by __Host-ga_c, __Host-ga_cx and the state value — compares state in constant time with the cookie and with connect_attempts.state_hash; one conditional UPDATE started→returned (or →denied when error=access_denied, →error otherwise, →expired past expires_at); on success re-seals the cookie as {attempt_id, code, code_verifier} with Max-Age=120 — always 303 to {CONNECT_RETURN_ORIGIN}/make/ or /account/connections/ with ?connect=returned|denied|error|expired, plus Cache-Control: no-store and Referrer-Policy: no-referrer; the Location never contains the code, the state or any provider text — no JSON errors; a callback without a matching cookie changes no row; a repeated callback never triggers a second exchange
- POST /v1/connect/:provider/token — requireConsumer, Origin check from REL-101, cookie __Host-ga_cx, same session that started the attempt — body {} — conditional UPDATE returned→exchanging (single use), re-check live consent, exchange code and verifier at the provider token endpoint with the client secret, UPDATE exchanging→granted with scopes_granted and token_expires_at, clear the cookie; 200 {access_token, token_type:"Bearer", expires_in, scopes_granted[], scopes_missing[], api_base, attempt_id} with Cache-Control: no-store and Pragma: no-cache — 401 unauthenticated; 403 forbidden_origin | consent_required; 404 unknown_provider; 409 connect_not_returned | connect_denied | connect_error | connect_expired | connect_already_used; 429 rate_limited (10 per hour per account); 502 provider_exchange_failed | provider_misconfigured (the provider answered with a refresh_token: the Worker revokes the grant, returns no token and stores nothing); 503 connect_unconfigured
- POST /v1/connect/:provider/invite — requireConsumer and Origin check — {code} — 200 {invited:true}; binds one code to one account — 403 invite_invalid (same body for unknown, used and revoked codes); 404 unknown_provider; 429 rate_limited (5 per hour per account and per IP)
- GET /v1/connect/mock/provider/authorize?scenario=granted|partial|denied|error|slow|not_listed — mock only, never in production — returns a plain page with one button per scenario, or redirects at once when scenario is given; `slow` waits past expiry; `not_listed` shows a dead-end page and never returns — 404 unknown_provider when CONNECT_MOCK is not "1"
- GET /v1/connect/mock/provider/windows and GET /v1/connect/mock/provider/windows/:id — Authorization: Bearer mock token (a signed string naming the attempt; validity is read from connect_attempts.status, so the token itself is never stored) — synthetic generated windows, selectable data scenarios no_device, empty, partial_data, stale, timezone, revoked_401, rate_limited — 401 when the attempt is revoked or expired; 400 with a not-linked code for no_device
- POST /v1/connect/mock/provider/revoke — mock token in the body — 200; later mock data calls with that token return 401

**Data contract**

- Consumer D1 (EU, binding from REL-002) table connect_attempts: id TEXT PRIMARY KEY (random 128-bit, not derived from anything); account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE; session_id_hash TEXT NOT NULL; provider TEXT NOT NULL; state_hash TEXT NOT NULL UNIQUE (SHA-256 of the state); status TEXT NOT NULL CHECK (status IN ('started','returned','exchanging','granted','denied','error','expired','revoked')); return_to TEXT NOT NULL CHECK (return_to IN ('make','connections')); scopes_requested TEXT NOT NULL (JSON array of scope keys); scopes_granted TEXT; error_code TEXT (our enumerated codes only); consent_event_id TEXT NOT NULL (the REL-302 event in force at start); created_at, expires_at INTEGER NOT NULL; returned_at, granted_at, token_expires_at, revoked_at INTEGER; revoke_reason TEXT
- connect_attempts indexes: UNIQUE(state_hash); partial UNIQUE (account_id, provider) WHERE status IN ('started','returned','exchanging') so one attempt is open per account and provider; INDEX (account_id, provider, created_at DESC)
- connect_attempts has no column for the authorisation code, PKCE verifier, access token, refresh token, id token, provider user id, email address or device name
- Allowed transitions, each one conditional UPDATE … WHERE id=? AND status=? with changes=1 required: started→returned|denied|error|expired; returned→exchanging|expired|error; exchanging→granted|error; granted→revoked (written by REL-207). A granted row whose token_expires_at has passed is reported as `ended` by GET /v1/connect without a write
- Consumer D1 table connect_invites: id TEXT PRIMARY KEY; provider TEXT NOT NULL; code_hash TEXT NOT NULL UNIQUE (HMAC-SHA-256 of the code under CONNECT_STATE_KEY with an `invite:` prefix); account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL; redeemed_at, revoked_at INTEGER; created_at INTEGER NOT NULL; partial UNIQUE (provider, account_id) WHERE account_id IS NOT NULL
- Cookie __Host-ga_cx: AES-GCM sealed JSON, at most 600 s before the callback and 120 s after it; holds the state and verifier, then the code and verifier; cleared by the token endpoint and by every terminal state
- Secrets and vars: CONNECT_STATE_KEY (secret, 32 random bytes, one per environment); CONNECT_MOCK (var, "1" only in local and CI); CONNECT_RETURN_ORIGIN (var, must also be in ALLOWED_ORIGINS); CONNECT_CALLBACK_BASE (var, the API origin used to build the exact redirect_uri)
- KV RATE_LIMIT keys rl:connect_start:{account}, rl:connect_start_ip:{ip}, rl:connect_token:{account}, rl:connect_invite:{account} through checkRateLimit
- Never logged, stored or sent to analytics or Sentry: code, state, code_verifier, access_token, refresh_token, id_token, the provider's error_description, the raw callback query string, Authorization headers, cookie values, invite codes. Allowed log fields: attempt id, provider key, status, error_code, scope keys, upstream HTTP status, latency
- Analytics (REL-604a emitter): provider_auth_result with result granted|partial|denied|error|expired only

**Migration** One new migration in the consumer database (not in workers/api/migrations 0001-0021, which stay untouched): CREATE TABLE connect_attempts and connect_invites with the indexes above. The 0021 tables data_sources and consent_records in the maker database are not used and not altered. Down path: DROP TABLE connect_invites; DROP TABLE connect_attempts. Dropping is safe because the tables hold no token and no health-derived value, and open attempts expire within 10 minutes.

**Rollback** Unset the provider client id so every /v1/connect/:provider route returns 503 connect_unconfigured, which makes the Connect card show its not-open state. Revert the Worker deploy to remove the routes. Rotating CONNECT_STATE_KEY invalidates every in-flight cookie at once. No token exists server-side, so there is nothing to purge.

**Acceptance tests**

- Smoke against `wrangler dev` with CONNECT_MOCK=1 (all tests fail today because no /v1/connect route exists): start returns 302 whose URL has state, code_challenge and code_challenge_method=S256 and has no access_type=offline; callback returns 303 to /make/?connect=returned; POST token returns 200 with Cache-Control: no-store and a token; a second POST token returns 409 connect_already_used
- State mismatch (unit with a fake provider): a callback with an altered state leaves the row out of `returned`, redirects with ?connect=error, the fake token endpoint receives zero calls, and POST token returns 409 connect_error
- Replay (unit): replaying the original callback URL after a successful one, with and without the cookie, causes no second code exchange and no second token; the fake token endpoint call count stays at 1
- Expiry (unit, fake clock): a callback 601 s after start sets `expired` and POST token returns 409 connect_expired; a POST token 121 s after the callback is refused the same way
- Session binding and consent (unit): callback and token presented with another consumer session are refused with no exchange; start without a live make_artwork consent returns 403 consent_required and creates no row; consent withdrawn between callback and token gives 403 and no exchange
- Leak scan (REL-510a harness, mock issuing sentinel code, state and token values): after the tests above, no sentinel appears in the wrangler dev log, in any consumer D1 table dump, in any KV namespace, in the fake Sentry transport or in analytics events, and no callback Location header contains a code or a token
- Configuration (unit): a real provider key with no client id or secret returns 503 connect_unconfigured from start and token; `mock` with CONNECT_MOCK unset returns 404 unknown_provider; SENTRY_ENVIRONMENT=production together with CONNECT_MOCK=1 returns 503 connect_misconfigured on every /v1/connect route; a CI check fails if CONNECT_MOCK appears under [env.production.vars] in workers/api/wrangler.toml
- Refresh-token guard and invite gate (unit): a fake token endpoint that returns a refresh_token yields 502 provider_misconfigured, one revoke call and no stored value; in invite_only mode start returns 403 connect_invite_required until a valid code is redeemed, and a wrong code returns the uniform 403 invite_invalid

**External decisions and dependencies**

- D3 (REL-004b): one-shot grant with no offline access, no refresh token and nothing stored
- Open with the provider (REL-212, re-checked in REL-004a): whether a restricted-scope access token issued to a confidential web client may be handed to the page. Unverified in this project's research. If refused, the fallback is a stateless proxy in the Worker, which changes D3 and the connect copy
- Owner choice: invite gate by code on our side (specified here) or a notice shown to everyone before leaving. The first needs OPS to issue codes under the REL-212 test-user runbook

**Design** B2: leaving; returning (endpoints only, the screens belong to REL-205)

**Evidence** Grade A: Google's authorisation server supports the authorisation-code grant, client_secret_post and S256 PKCE, with endpoints accounts.google.com/o/oauth2/v2/auth and oauth2.googleapis.com/token (OpenID configuration read live); health.googleapis.com accepts a browser preflight carrying an Authorization header. Grade B: access tokens last about one hour; exact redirect URI match. Grade C: no refresh token is issued when offline access is not requested; whether PKCE is honoured for this API specifically. Unverified: whether Google permits this token hand-off for restricted scopes. The design rests on critic findings privacy 1, coverage 12 and ordering 8.

**Notes** Mechanism choice: the plan says no token in any table, so the code is not exchanged at the callback. It waits in the sealed HttpOnly cookie for at most 120 s and is exchanged inside POST token, which is the only moment a token exists in the Worker. Additions the plan row does not name: GET /v1/connect (needed by REL-205 and REL-207 to render provider state and the scope list) and the invite gate (from critic finding privacy 8, which left the choice open). If the owner prefers notice-only, drop connect_invites and POST invite. A crash between the provider exchange and the response loses the token; the visitor reconnects. The provider revoke() method is defined here and first called by REL-207.

### REL-204 · Google adapter: browser lists nights and workouts and reads one window through aggregated calls

**Priority** P1 · **Owners** API, WEB · **Depends on** REL-203, REL-301, REL-212

No provider adapter exists today; the only inputs /make/ can read are files and the microphone (`workers/api/client/make.ts:187-194`). This issue registers the Google Health API as provider `google_health` in the REL-203 framework and adds a browser adapter that lists recent nights and workouts and reads one chosen window with roll-up calls, straight from the provider with the in-memory token. The result is mapped to signal schema v1 in the browser, and a 401 always leads to re-consent, never to a refresh. Done means the adapter passes fixtures hand-built from the v4 discovery schema and a network capture shows no provider payload reaching our API.

**Routes**

- /make/ (connect path: window list and window read)

**Files and components**

- workers/api/src/connect/providers/googleHealth.ts (new): server descriptor with authorise and token endpoints, the three scopes, access mode, deleteOnRevoke flag, exchangeCode and revoke
- workers/api/src/connect/providers/index.ts: register google_health
- workers/api/src/types.ts and workers/api/wrangler.toml: GOOGLE_HEALTH_CLIENT_ID and CONNECT_GOOGLE_HEALTH_MODE per environment; GOOGLE_HEALTH_CLIENT_SECRET as a secret
- workers/api/client/connect/adapter.ts (new, shared with REL-205): browser interface {listWindows(token), readWindow(token, window, signal), abort()} and the typed error set (reauth, no_device, scope_missing, rate_limited, provider_error)
- workers/api/client/connect/googleHealth.ts (new): the browser adapter; the token is a function argument and a module variable only
- workers/api/client/connect/mapV1.ts (new): mapping to schema v1 time_series and interval_series; validated in tests with parseSignal from workers/api/src/signals/shapes.ts as revised by REL-301
- workers/api/client/make.ts: feed adapter windows into the REL-206 picker and the chosen series into the existing normalisation (make.ts:82-91, at most 600 points)
- REL-607a CSP configuration: add https://health.googleapis.com to connect-src for /make/ only
- workers/api/test/fixtures/google-health/ (new): pinned copy of the v4 discovery document plus hand-built responses; workers/api/scripts/gen_google_health_fixtures.mjs (new) fills them from the REL-003 synthetic generator
- workers/api/test/connect.google.test.mjs (new) and a Playwright spec in the REL-003 project

**API contract**

- GET /v1/connect/google_health/start — as REL-203 — builds the Google authorise URL with exactly three scopes: https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly, …googlehealth.sleep.readonly, …googlehealth.activity_and_fitness.readonly; never googlehealth.location.readonly (D14) — errors as REL-203, 503 connect_unconfigured until REL-212 supplies a client
- POST /v1/connect/google_health/token — as REL-203 — response adds api_base https://health.googleapis.com/v4 and scopes_missing computed from the scope string of the provider's token response — errors as REL-203
- Provider call made by the browser, not by our API: users.dataTypes.dataPoints.list for data type sleep — Bearer token — page size at most 25, filter on sleep.interval.civil_end_time, results arrive newest first — sleep sessions with stage segments — 401 → reauth; 400 FAILED_PRECONDITION → no_device; 403 → scope_missing; 429 → backoff
- Provider call made by the browser: users.dataTypes.dataPoints.list for the exercise data type — Bearer token — page size at most 25 — workout sessions with their interval; the has-GPS flag is ignored — same error mapping
- Provider call made by the browser: users.dataTypes.dataPoints.rollUp for heart-rate — Bearer token — the chosen window's range and a windowSize chosen as clamp(floor(duration_s / 1200), 5, 60) seconds so the reply fits one page — average, minimum and maximum beats per minute per roll-up window; the adapter keeps the average and treats empty windows as gaps — same error mapping
- Never called: raw heart-rate list, exportExerciseTcx, getIdentity, any write method, any subscriber or webhook method
- No new endpoint on our API. The exact URL templates are taken from the pinned discovery document when the fixtures are built

**Data contract**

- No D1, KV or R2 change. Nothing this adapter reads is stored or sent to our server; the recipe leaves the browser only at Keep (REL-303, REL-305)
- Secret GOOGLE_HEALTH_CLIENT_SECRET per environment (wrangler secret put, staging and production Google Cloud projects are separate per REL-212); vars GOOGLE_HEALTH_CLIENT_ID and CONNECT_GOOGLE_HEALTH_MODE (invite_only until REL-213)
- Schema v1 mapping, all in the browser: a night or a workout of heart rate becomes a time_series with kind heart_rate, unit count/min, epoch seconds from the physical time, utc_offset_s parsed from the provider's offset string, zone null because the API gives civil time without a zone name, gaps for empty roll-up windows, duplicates across page boundaries removed, coverage as the share of windows with a value, schema_version 1
- Sleep stages become an interval_series with states from the stage enum AWAKE, LIGHT, DEEP, REM, ASLEEP, RESTLESS; a CLASSIC sleep has only AWAKE, RESTLESS and ASLEEP; a session whose metadata says stages were rejected is offered as heart rate only with a quality flag
- Browser memory only: the access token and the raw responses; cleared on window read, on abort, on a 401 and on pagehide. Not written to localStorage, sessionStorage, IndexedDB or a cookie
- Request budget per window read: at most 6 provider requests; on 429 at most 3 retries with exponential backoff, then the error state

**Migration** None. No schema change.

**Rollback** Unset GOOGLE_HEALTH_CLIENT_ID in the affected environment: start and token return 503 connect_unconfigured and the Connect card shows its not-open state while import keeps working. Revert the ga-make bundle to remove the adapter. Remove health.googleapis.com from connect-src.

**Acceptance tests**

- Fixture conformance (unit, fails today because no adapter or fixture exists): every file in test/fixtures/google-health validates against the schemas in the pinned v4 discovery document, and every numeric series in them comes from the synthetic generator with its fixed seed
- Mapping (unit): a STAGES sleep maps to an interval_series with four states and a CLASSIC sleep to three; a stages-rejected session maps to heart rate only with the quality flag; newest-first pages are returned in ascending time with no duplicate at a page boundary; an offset string such as -14400s becomes -14400; a window that crosses an offset change records both offsets; every mapped object passes parseSignal
- Authorise URL (unit with a fake env): exactly the three read-only scopes, code_challenge_method=S256, no access_type=offline, no location scope, no openid, email or profile
- Network capture (Playwright, health.googleapis.com routed to fixtures that carry the REL-510a sentinel values, window time and device label): from Connect to a rendered piece, no request to the API origin contains a sentinel in its URL, headers or body; the only request that carries the provider token to our API is the revoke call defined in REL-207
- Re-consent (Playwright with a fixture that answers 401 in the middle of a read): the page shows the expired state with Reconnect, the in-memory token is cleared, the failed call is not retried with the same token, and no request with grant_type=refresh_token reaches the fake token endpoint
- Aggregated calls only (Playwright request log against the stub): heart rate is fetched only through rollUp, no list call is made for heart-rate, a window read uses at most 6 requests, and a 429 is retried at most 3 times before the error state
- Account and scope errors (Playwright): a 400 FAILED_PRECONDITION on the first list shows the no-device state; a 403 on the sleep type with the other two scopes granted shows the partial state and still lists workouts
- Refresh guard (unit): a stubbed Google token response that includes refresh_token makes POST token return 502 provider_misconfigured with one revoke call and nothing stored

**External decisions and dependencies**

- D1 and D14 (REL-004b): Google Health API first; signals are overnight heart rate, sleep-stage segments and workout heart rate; three read-only scopes; no location scope
- REL-212 gates the start of live use: a direct read of the Health API policy and terms, Google's written position on a paid print for the same user and on sending the image to a printer, and the staging and production Cloud projects with their client ids
- Open with Google (REL-212, REL-004a): whether the browser may hold a restricted-scope access token issued to a confidential client; if not, the adapter moves behind a stateless Worker proxy and D3 and the copy change
- Staleness threshold (owner or design): after how many hours without new data the stale state is shown; 36 hours is the proposed default

**Design** B2: windows (default, nodevice, empty, partial, stale, timezone); returning (partial, expired)

**Evidence** Grade A (v4 discovery document and live endpoint read in this project): the API is live at health.googleapis.com/v4; the scope names exist as written; sleep is a session with stage segments and the six-value stage enum, with CLASSIC and STAGES types and a stages status in metadata; page size is at most 25 for sleep and exercise and results are newest first; rollUp on heart-rate returns average, minimum and maximum per window with a window size of at least 1 second and a 14-day maximum range; each point has physical time, a UTC offset and civil time; the TCX export needs the location scope; CORS preflight is accepted. Grade B: the mapping of heart-rate to the health-metrics scope; the ACCOUNT_NOT_LINKED error; the 300 requests per minute per user limit and 429 RESOURCE_EXHAUSTED; partial scope grants; no sandbox or sample data. Grade C or unverified: heart-rate sample cadence; all terms and Limited Use claims; whether the token pattern is permitted. Rests on critic findings privacy 10, privacy 11 and coverage 2.

**Notes** A 401 cannot tell token expiry from a revocation made in the visitor's Google account, so the adapter treats both as re-consent, as the critic asked. The research found no field that reports the device's last sync time; the stale state is therefore derived from the end time of the newest data point and worded as "Newest data", which differs from the design brief's "last sync shown". The roll-up window (5 to 60 seconds) is the finest resolution the artwork can use; raw per-second samples are never downloaded. Respiration is not a series in this API (grade A) and must not appear in connect copy. The critic wanted a direct dependency on the CSP work; it holds through REL-203, which depends on REL-607a. There is no provider sandbox (grade B), so CI never calls Google; the one live check is the recorded run in REL-608b.

### REL-205 · Connect experience: consent, invite-only notice, leaving notice, return states, data states and reconnect

**Priority** P1 · **Owners** WEB · **Depends on** REL-203, REL-106, REL-206, REL-109

Today the connect tab on /make/ is five disabled chips and one "not open yet" sentence (`make/index.html:92-99`), and nothing handles a return from a provider. This issue builds the whole connect path in the browser against the mock provider: plain consent, invite-only notice, leaving notice, the five return states, the five data states and reconnect. Every state has one next action, announces itself, and returns focus to the control that began the flow. Done means each state is reachable by a mock scenario and passes keyboard, 390 px and 320 px runs.

**Routes**

- /make/ (connect path of step 1, including the return from the provider)
- /account/connections/ (the Reconnect action reuses this flow; the page itself is built in REL-207)

**Files and components**

- make/index.html: connect panel markup in the entry structure REL-106 creates; replaces the block at lines 92-99 and removes the vendor chips
- workers/api/client/connect/flow.ts (new): the state machine below; exports startConnect(origin, returnTo) for reuse by REL-207
- workers/api/client/connect/mockAdapter.ts (new): browser adapter for the REL-203 mock provider, implementing workers/api/client/connect/adapter.ts
- workers/api/client/make.ts: wire the flow into step 1 and hand windows to the REL-206 picker
- assets/css/ga-make.css: notice, state and narrow-phone styles using the existing ga-ui tokens
- assets/js/ga-make.js: rebuilt bundle (npm run build:make in workers/api/package.json)
- Playwright specs in the REL-003 project: connect-states, connect-keyboard, connect-narrow

**API contract**

- No new endpoint. Consumes GET /v1/connect — REL-203 — to decide between the not-open, invite and leaving screens and to list exactly the scopes on the leaving screen
- POST /v1/consents — REL-302 — records make_artwork with the 18+ declaration before any navigation to the provider
- POST /v1/connect/:provider/invite — REL-203 — redeems an invitation code from the invite screen
- GET /v1/connect/:provider/start?return=make — REL-203 — a real navigation started by the Continue link on the leaving screen
- POST /v1/connect/:provider/token — REL-203 — called once after the page loads with ?connect=…; the page takes the outcome from this response, never from the query value, then removes the query with history.replaceState

**Data contract**

- No server data. The provider token lives in a module variable only and is lost on reload by design
- sessionStorage key ga.connect.origin: the id of the control that began the flow (make-connect-card or connections-reconnect). It holds no health-derived value and is removed when the flow ends
- Step and path survive the round trip through the REL-102 server draft (path, style and step only)
- Analytics through the REL-604a emitter: entry_path_chosen and provider_auth_result with an enumerated result; no values, times, device names or ids
- State table (state — trigger — next action — where focus goes): consent — Connect card chosen without a live consent — Agree and continue, or Not now — heading, then back to the Connect card on Not now
- invite — GET /v1/connect says invite_only and not invited — enter a code, or Import a file instead — heading; on leaving the screen, the Connect card or the Import card
- leaving — consent live and invited or open — Continue to the provider, or Stay here — heading; Stay here returns to the Connect card
- returning/granted — token 200 with no missing scope — automatic move to the window list — window list heading
- returning/partial — token 200 with scopes_missing — Continue with what was granted (sleep missing: workouts only; activity missing: nights only; heart-rate measurements missing: sleep stages only), or Connect again — heading
- returning/denied — 409 connect_denied — Import a file instead, or Try again — heading, then Connect card
- returning/error — 409 connect_error or 502 — Try again — heading, then Connect card
- returning/expired — 409 connect_expired, a reload after grant, or a 401 during a read — Reconnect — heading, then Connect card
- abandoned — page opened while an attempt is still `started` (for example the provider stopped an account that is not on its list) — the invite-only explanation with Import a file instead — heading
- windows/nodevice, empty, partial, stale, timezone — adapter results — respectively: how to link a device account plus Import a file; Choose another source; coverage in words plus Use this window anyway; Refresh after syncing the device app; both offsets shown plus Use this window — the picker heading

**Migration** None. No schema change.

**Rollback** Revert make/index.html and the ga-make bundle; the Connect card returns to the not-open block that REL-106 and REL-202 define. No server state needs cleaning: open attempts expire in 10 minutes.

**Acceptance tests**

- Granted path, keyboard only (Playwright, `wrangler dev` with CONNECT_MOCK=1; fails today because the connect panel is a disabled stub): Connect card → consent → leaving → mock provider granted → window list; after the return, focus is on the state heading, the status is announced in a role=status element, and the address bar has no connect parameter
- Failure states (Playwright, mock scenarios denied, error, slow and partial): each screen shows one primary action and a status or alert text; after Import a file instead or Try again, document.activeElement is the Import card or the Connect card
- Invite-only (Playwright): an account without an invite sees the invite screen and no request to /start is made; with the mock scenario not_listed the provider never returns, and reopening /make/ shows the abandoned notice with Import a file instead
- Data states (Playwright, mock scenarios no_device, empty, partial_data, stale, timezone): each shows its text and next action; the timezone state shows both UTC offsets; the stale state names the newest data day and offers Refresh
- Token handling (Playwright; the mock token is a known sentinel): after a grant, localStorage, sessionStorage, IndexedDB and document.cookie contain no sentinel; a reload shows the expired state with Reconnect
- Narrow phones (Playwright, Chromium and WebKit with touch at 390 and 320 px): every state renders in one column with no horizontal scroll and every control is at least 44 px high
- Copy (Jekyll build test plus Playwright): the REL-202 retired-phrase test passes on /make/; the leaving screen lists exactly the scope labels returned by GET /v1/connect; the connect screens contain the sentence "We ask for read access to one window. Your browser reads it directly; we do not store a token or the data."
- Consent declined (Playwright): choosing Not now makes no call to /start, creates no connect_attempts row and returns focus to the Connect card

**External decisions and dependencies**

- D1: connect ships as an invite-only preview until REL-213; the entry card carries the INVITE-ONLY PREVIEW tag
- Owner choice shared with REL-203: invitation by code, or a notice shown to everyone
- Wording of the provider name on the leaving screen follows the design brief ("Fitbit or Pixel Watch (signs in with Google)"); any use of provider brand assets waits for the branding rules read in REL-212 (not verified in research)
- G2: counsel sign-off on consent and connect copy (REL-004c)

**Design** B2: consent (default, declined), invite, leaving, returning (granted, partial, denied, error, expired), windows (nodevice, empty, partial, stale, timezone), connections (reconnect); B1: entry (Connect card)

**Evidence** Grade B: in Google's Testing status only listed accounts can authorise, the reported cap is 100 users, and an unlisted account is stopped on Google's own page and does not return to our callback; listed users see an unverified-app warning. Grade C: all claims about the provider's consent screen behaviour. The state list comes from the approved plan row, the design brief (B2) and critic findings privacy 8, privacy 11, ordering 8 and coverage 2. Focus and live-region gaps are from the journey audit section 5 (read from source).

**Notes** Built and accepted against the mock provider only, so it does not wait for REL-204 or REL-212. The plan row does not list REL-302 as a dependency although the first state is the REL-302 consent screen; it is reached through REL-203. The reconnect state is delivered here as a reusable function; its button on /account/connections/ arrives with REL-207. The design brief's stale variant says "last sync shown"; no sync-time field was found in research, so the text uses the newest data day (see REL-204). An unlisted Google account cannot be detected by our server; the abandoned state is the recovery for it.

### REL-207 · Disconnect: revoke call, explicit keep-or-delete choice for kept pieces, recorded as a consent event

**Priority** P1 · **Owners** API, WEB · **Depends on** REL-203, REL-305

Today nothing can end a connection: there is no revoke code, no connections page, and `privacy/index.html:39-41` routes deletion through mailto. This issue adds `DELETE /v1/connect/:provider`, which relays one revoke call to the provider while the browser still holds the token, marks the grant revoked, and applies an explicit keep-or-delete choice to kept pieces made through connect. A provider setting forces deletion where its terms require it, and each user disconnect is recorded as one consent event. Done means both choices, the forced case, a replay and a provider-side 401 are covered by tests on the mock provider, and the token is never stored or logged.

**Routes**

- /account/connections/ (new page: connected, reconnect, disconnect, disconnected)
- /make/ (automatic revoke after a window is read, and on leaving the page)

**Files and components**

- workers/api/src/connect/disconnect.ts (new): the DELETE handler
- workers/api/src/connect/providers/index.ts, mock.ts and googleHealth.ts: implement revoke(token) and the deleteOnRevoke flag
- workers/api/src/db/connect.ts: granted→revoked transition and the disconnect columns
- REL-305 piece deletion service (the function behind DELETE /v1/pieces/:id): called once per piece; no second deletion path is written
- REL-302 consent event writer: one event of type connection_revoked
- workers/api/src/index.ts: mount the route behind requireConsumer and the Origin check
- account/connections/index.html (new, ga layout, linked from the account home built in REL-109)
- workers/api/client/connections.ts (new) built to assets/js/ga-connections.js; add build:connections to workers/api/package.json and to build:all
- workers/api/client/connect/flow.ts: call the endpoint with reason after_import when a window has been read, and with fetch keepalive on pagehide
- workers/api/test/connect.disconnect.test.mjs (new) and a Playwright spec
- consumer database migration: two columns on connect_attempts

**API contract**

- DELETE /v1/connect/:provider — requireConsumer and the REL-101 Origin check — JSON body {reason:"user_disconnect"|"after_import"|"provider_401", pieces?:"keep"|"delete", access_token?:string}; pieces is required for user_disconnect unless the provider forces deletion — order of work: (1) if a token is supplied, one revoke call to the provider with the token in the request body; (2) one D1 batch that sets the latest attempt to revoked with revoke_reason and, for user_disconnect, sets disconnected_at and pieces_choice only if disconnected_at IS NULL and writes the consent event; (3) for delete, the REL-305 deletion service for every kept piece of the account whose stored source class is connect and whose created_at is not later than disconnected_at — 200 {provider, provider_revoked:true|false, provider_action:null|"manual", choice_applied:"keep"|"delete"|null, overridden:boolean, pieces:{deleted, deferred_live_order, kept, failed}, consent_event_id|null, already_disconnected:boolean} with Cache-Control: no-store — 400 invalid_request; 401 unauthenticated; 403 forbidden_origin; 404 unknown_provider | no_connection (also returned for another account's connection); 429 rate_limited; 503 connect_unconfigured
- Replay rule: a repeated user_disconnect writes no second consent event, returns already_disconnected:true and finishes any piece deletion left over from an interrupted first call
- Provider revoke failure or no token supplied: the local state still changes and the response says provider_revoked:false with provider_action "manual"; the token is not kept for a retry
- GET /v1/connect — REL-203 — the page reads connection.state (live, ended, disconnected) and delete_on_revoke from it
- GET /v1/pieces — REL-305 — the dialog counts the kept pieces that the choice would affect

**Data contract**

- connect_attempts gains disconnected_at INTEGER and pieces_choice TEXT (values keep or delete, checked in code); revoked_at and revoke_reason from REL-203 are written here with reasons after_import, user_disconnect, provider_401, consent_withdrawn
- Consent event (REL-302 table): type connection_revoked with detail {provider, choice, overridden, reason}; no measured value, no window time, no device name, no token
- Provider setting deleteOnRevoke per provider descriptor: when true the choice is not offered and delete is applied; the value for google_health is filled from the terms read in REL-212 and stays false, with the explicit choice shown, until then
- Pieces are selected by the source class stored in piece_inputs (REL-305, D4); no provider key is stored on a piece
- R2: deleting a piece removes its recipe, preview and draft masters through the REL-305 service; this issue adds no key shape
- Never stored or logged: the access_token field of the request body; request bodies of this route are excluded from logs and from Sentry
- Analytics: connection_revoked with the reason only

**Migration** One consumer-database migration: ALTER TABLE connect_attempts ADD COLUMN disconnected_at INTEGER; ALTER TABLE connect_attempts ADD COLUMN pieces_choice TEXT. Down path: ALTER TABLE connect_attempts DROP COLUMN pieces_choice; ALTER TABLE connect_attempts DROP COLUMN disconnected_at (neither column is indexed or constrained, so the drop is allowed). If REL-302 constrains its event type with a CHECK, the same migration adds connection_revoked to that list and the down path is valid only while no such event exists.

**Rollback** Remove the route and the page link; grants then end only by token expiry (about one hour, grade B) and pieces can still be deleted one by one through DELETE /v1/pieces/:id. Deleted pieces cannot be restored except from the 30-day backup tail (D12), which is not used to undo a user's delete choice. Consent events already written stay.

**Acceptance tests**

- Revoke with a token (smoke against `wrangler dev` with the mock provider; fails today because the route does not exist): after a mock grant, DELETE with the token makes exactly one call to the mock revoke endpoint, a later mock data call with that token returns 401, the attempt row is revoked and the response has provider_revoked:true
- Keep (smoke, synthetic pieces): with two kept pieces of source class connect and one of class import, user_disconnect with pieces keep leaves all three, and writes one connection_revoked consent event with choice keep and no measured value
- Delete (smoke): the same setup with pieces delete removes both connect pieces (GET /v1/pieces/:id returns 404 and the R2 listing under each piece is empty) and leaves the import piece
- Forced deletion (unit, mock provider configured with deleteOnRevoke true): a request with pieces keep deletes the connect pieces and returns overridden:true; the page shows a statement instead of a choice
- Replay and interruption (unit with fault injection after the D1 batch): repeating the same DELETE writes no second consent event, returns already_disconnected:true and deletes the pieces the first call did not reach
- Access control (smoke): another account's session gets 404 no_connection; a request without an allowed Origin gets 403; a guest that never connected gets 404
- Provider-side loss of access (Playwright, mock scenario revoked_401): a data call returns 401, the page shows Reconnect, the row becomes revoked with reason provider_401, no piece is deleted and no keep-or-delete dialog opens
- Page and leak check (Playwright keyboard-only at 1440 and 320 px, then the REL-510a scan): the dialog has no preselected option and the confirm button is disabled with its reason written beside it until one is chosen; after confirming, focus is on the page heading and the result is announced; the mock token sentinel appears in no log, table, KV key or analytics event

**External decisions and dependencies**

- REL-212: whether Google's terms require deleting kept pieces on disconnect, which sets deleteOnRevoke for google_health; and Google's position on keeping pieces after revocation
- D12 and D13 (REL-004b): what happens to a piece with a paid order; this issue reports such pieces as deferred and leaves the rule to the deletion service
- REL-004a: how the provider's revoke endpoint takes the token and whether a browser can call it directly
- Owner: the wording and link for removing access in the visitor's own provider account when we hold no token

**Design** B2: connections (connected, reconnect, disconnect, disconnected)

**Evidence** Grade B: Google's guidance says an app should revoke the token on unlink and ask whether previously synced data is kept or permanently deleted, and must honour deletion requests. Grade C: Strava, Oura, WHOOP and Garmin terms require deletion on deauthorisation; the literal Google revoke URL and its request format; that the revoke endpoint cannot be read from a browser fetch. Grade A: a revocation endpoint is part of Google's published OAuth configuration. Rests on critic findings privacy 14 and privacy 1.

**Notes** The token is sent back to the Worker for the revoke call because a direct browser call to the provider's revoke endpoint is not known to work (grade C); the Worker relays it and keeps nothing. After a one-shot import the grant is normally already revoked, so the connections page mostly shows ended connections; when we hold no token we cannot revoke at the provider and the page says so. The plan lists dependencies 203 and 305 only: the consent event comes from REL-302 (reached through REL-203), and the paid-order case needs REL-400 and REL-309, so its test belongs to REL-608b and REL-309. A second provider (REL-211) will need a provider key on the piece, which D4 does not allow today. A 401 is treated as expiry, not as proof of revocation, so forced deletion applies only to disconnects made through our page.

### REL-608b · Slice B acceptance on the mock provider, plus one recorded live run on a consenting staff account

**Priority** P1 · **Owners** API, WEB, OWNER · **Depends on** REL-204, REL-205, REL-207

Today no test covers a connect journey, and REL-608a covers the import path only. This issue adds the Slice B acceptance suite: guest, consent, connect on the mock provider, window, render, keep, proof, sandbox payment and order, plus disconnect in mid-flow, at 1440, 390 and 320 px in Chromium and WebKit. It also delivers one live run against the real provider on a consenting staff member's own account, recorded without any value, date or device name. Done means gate G3b is met: the suite is green on the mock provider and the live-run record exists with consent and deletion entries.

**Routes**

- /make/ (connect path)
- /account/ and /account/connections/
- /pieces/, /pieces/proof/, /checkout/, /checkout/return/, /orders/view/ (reused from Slice A after Keep)

**Files and components**

- Playwright suite slice-b in the project REL-003 creates: journey, state sweep, disconnect mid-flow, keyboard and reduced motion, narrow phones
- State-by-method matrix (document plus a JSON manifest read by a test): every connect_attempts status and every B2 screen variant mapped to a mock scenario, a Google fixture on a stubbed host, or a fault injection
- REL-510a leak-scan harness: add the connect outputs (logs of /v1/connect routes, connect_attempts and connect_invites dumps, consent events, analytics events)
- Fake payment and supplier clients from REL-608a: reused unchanged for the steps after Keep
- docs/release/slice-b-live-run.md (new): the runbook and the record template
- workers/api/scripts/check_live_run_record.mjs (new): lint for the record

**API contract**

- No new endpoint. The suite exercises GET /v1/connect, GET /v1/connect/:provider/start, GET /v1/connect/:provider/callback, POST /v1/connect/:provider/token, POST /v1/connect/:provider/invite and DELETE /v1/connect/:provider (REL-203, REL-207), the mock provider routes, and the Slice A endpoints from POST /v1/pieces onward

**Data contract**

- No schema change. CI and local runs set CONNECT_MOCK=1; staging keeps it unset and uses the staging Google Cloud client from REL-212 only for the live run
- Test accounts are synthetic guests and members created per run and removed afterwards; every series comes from the REL-003 generator
- Live-run record fields: date of the run, environment, commit, the staff member's role (no name in the repository), consent event id and the reference of the signed staff consent held by the owner, each step with pass or fail, number of provider requests, confirmation that the browser capture showed no provider payload sent to our API, confirmation that the capture file was destroyed, piece deleted (time), grant revoked (time), browser storage cleared
- The record must not contain measured values, window dates or times, a device model, an email address or a token; the lint enforces this

**Migration** None. No schema change.

**Rollback** Not applicable to code: the issue adds tests and documents. If the suite proves flaky it is quarantined with a named owner and G3b stays open. Synthetic accounts and pieces left in staging by a failed run are removed by the suite's cleanup step.

**Acceptance tests**

- Journey (Playwright, mock provider, fake payment and supplier clients; fails today because the connect path does not exist): guest → consent → leaving → granted → window chosen → render → keep with email code → proof approved → sandbox payment → order placed, at 1440, 390 and 320 px with touch, in Chromium and WebKit; the kept piece's provenance says source class connect and the image differs from the Example piece beyond the REL-304 pixel threshold
- Matrix completeness (unit): the test reads the manifest and fails if any connect_attempts status or any B2 screen variant has no test tagged with it
- State sweep (Playwright): denied, error, expired, partial grant, not listed, no device, empty, partial data, stale, timezone, 401 during a read and 429 each end on a screen with a next action, and afterwards no attempt row for the test account is left in started, returned or exchanging past its expiry
- Disconnect in mid-flow (Playwright): with a live mock token on the window list, the visitor disconnects; the mock revoke endpoint is called once, the read is aborted, /make/ returns to the entry step with focus on the Connect card, and no piece exists for the account
- Privacy capture over the whole journey (Playwright with Google fixtures on a stubbed health.googleapis.com, then the REL-510a scan): no request to the API origin carries a sentinel value, window time or device label; the D1 dump, R2 listing, logs and analytics contain no sentinel, no provider token sentinel and no authorisation code
- Keyboard and reduced motion (Playwright at 1440): the granted path completes with the keyboard only and with prefers-reduced-motion set; focus lands where the Boards C focus-return table says after the return from the provider and after window selection
- Fail-closed configuration (smoke): with the Google client unset, start returns 503 and the Connect card shows its not-open block while the import journey still passes; with CONNECT_MOCK=1 and the production environment name, every connect route returns 503
- Live-run record (manual, OWNER, outside this phase; the check itself uses no health data): docs/release/slice-b-live-run.md has every field filled and check_live_run_record.mjs passes; this closes G9a

**External decisions and dependencies**

- Owner decision (critic finding privacy 10): one live run on a consenting staff member's own device account is permitted. It is real health data, sits outside this phase, and needs a consent record before and a deletion record after
- REL-212 must have delivered the staging Google Cloud project in Testing status, with the staff account on its test-user list, before the live run
- REL-004a result on whether the hosted payment page may be automated in the sandbox; if not, the payment step of the journey is a recorded manual run, as in G3a

**Design** none

**Evidence** Grade B: the Google Health API has no sandbox and no sample data, and vitals cannot be written through the API, so a test account cannot be filled with synthetic heart rate; this is why the automated suite uses the mock provider and stubbed fixtures and why one live run on a real account is needed. Grade B: only accounts on the Testing list can authorise. Rests on critic findings ordering 3, privacy 10, coverage 11 and commerce 12, and on gates G3b and G9a of the approved plan.

**Notes** The plan's gate G3b says green on the mock provider; applying the three-consecutive-runs rule of G3a is recommended but is not in the plan. The live run cannot be an automated test and must never produce a fixture: recordings of real responses are real health data. The paid-order case of disconnect with delete (see REL-207) is tested here only if REL-309 is complete; otherwise it is listed as not covered in the matrix. Playwright WebKit is not iOS Safari; the manual phone runs of gate G4 remain separate.

### REL-209b · Apple export parser built to the observed structure, bounded memory on iOS Safari, honest "too large for this phone" state

**Priority** P1 · **Owners** WEB · **Depends on** REL-209a, REL-208

Today the import page cannot read an export from the Health app: `workers/api/client/make.ts:139-141` reads only `trkpt` and `Trackpoint` elements with DOMParser on the main thread, `.zip` is not accepted, and `parseFile` loads the whole file as text with a 60 MB cap (`make.ts:187-189`), while `make/index.html:99` tells visitors to export and import. This issue adds a streaming parser for the export archive, written to the structure recorded in REL-209a, that runs in the REL-208 import Worker, lists nights and workouts, and extracts one chosen window. Memory stays bounded whatever the file size, and when a phone cannot finish, the page says so and offers a next step. Done means a 1.5 GB synthetic export parses within the memory budget and the too-large state is shown instead of a crash or an endless spinner.

**Routes**

- /make/ (import path)

**Files and components**

- workers/api/client/import/apple/structure.ts (new): entry names, element and attribute names, type strings and the time format copied from the REL-209a structure record; the parser and the fixture generator both read it
- workers/api/client/import/apple/zip.ts (new): reads the end-of-central-directory and central directory through Blob.slice, with ZIP64 records; locates the main export entry; inflates it as a stream
- workers/api/client/import/apple/scan.ts (new): tolerant streaming tokenizer that reads start tags and attributes only and skips the DOCTYPE block; no DOMParser
- workers/api/client/import/apple/index.ts (new): pass 1 builds the window index; pass 2 extracts one window; progress and cancel through the REL-208 Worker protocol
- workers/api/client/import/apple/map.ts (new): mapping to schema v1 time_series and interval_series
- workers/api/client/make.ts: route .zip and Health-app .xml files to the Apple parser inside the REL-208 Worker; the existing parseXML path stays for GPX and TCX
- make/index.html: accept .zip in the file input; copy "Import an export from the Health app"
- workers/api/scripts/gen_apple_export_fixture.mjs (new): seeded synthetic export generator that can stream a file of any size without storing it
- workers/api/test/apple.export.test.mjs (new) and a Playwright spec

**API contract**

- No endpoint. The parser makes no network request; the file never leaves the device

**Data contract**

- No server data and no schema change
- Reading rule: the File is read only through Blob.slice and stream(); File.text(), arrayBuffer() on the whole file, FileReader.readAsText and DOMParser are banned in workers/api/client/import/apple/
- Entries read: only the main export XML entry named in the REL-209a record. Not read: the clinical-document XML entry, the workout route files (D14: no route geometry) and the electrocardiogram files
- Pass 1 index, memory proportional to the number of nights and workouts, not to the number of samples: sleep-analysis records grouped into nights, workout elements, and a per-hour heart-rate sample count used for coverage in words
- Pass 2: a second stream over the same entry that keeps only the records of the chosen kind inside the chosen window, capped at 200,000 samples before the existing normalisation to at most 600 points (make.ts:82-91)
- Memory budget for the Worker: 96 MB peak heap; chunks of at most 4 MB with back-pressure; decoded text is never accumulated
- Mapping: heart-rate records to a time_series with unit count/min; sleep-analysis records to an interval_series whose states cover in bed, awake, core, deep, REM, unspecified and the older plain asleep value; workouts give window boundaries; each timestamp keeps the offset written in the file
- Size limits: constants APPLE_EXPORT_MAX_BYTES_PHONE and APPLE_EXPORT_MAX_BYTES_DESKTOP, set from the sizes recorded in REL-209a and one test on a current iPhone; the limits are shown on the import screen (REL-208)
- sessionStorage key ga.import.inflight {kind, size, started_at}: written when parsing starts and removed on finish, cancel or error; if the page loads and the key is present, the previous run was killed and the too-large state is shown
- Too-large triggers: file above the phone limit; the in-flight marker found on load; a Worker error or allocation failure; no progress for 30 seconds

**Migration** None. No schema change.

**Rollback** Remove .zip from the file input and restore the REL-202 sentence that says exports from the Health app are not supported yet; revert the ga-make bundle. No stored data is affected.

**Acceptance tests**

- Parser (node:test on a small synthetic export built from structure.ts; fails today because the format is unreadable): the index lists the generated nights and workouts with the right boundaries and offsets; the extracted heart-rate window equals the generator's series; sleep states map correctly, including the unspecified and older asleep values; a variant with a malformed inline DTD still parses
- Bounded memory (Playwright Chromium, heap of the Worker read through the DevTools protocol): a 1.5 GB synthetic export streamed from the generator is indexed with peak Worker heap under 96 MB; a button click on the page is handled within 100 ms during the parse; Cancel stops reading within 1 second
- Static rule (unit): a source scan fails if File.text, whole-file arrayBuffer, FileReader.readAsText or DOMParser appears under workers/api/client/import/apple/
- Too large (Playwright with a phone viewport and user agent): a file above the phone limit shows the applelarge state at once with its text, its next actions and focus on the heading; terminating the Worker mid-parse and reloading with the in-flight marker present shows the same state
- Archive handling (unit with a Blob.slice spy): for an archive with ZIP64 records, the clinical XML, route files and electrocardiogram files, only the byte ranges of the directory and of the main export entry are read
- No network (Playwright): from choosing the file to a rendered piece the import Worker makes no request, and no request from the page carries a REL-510a sentinel value or window time
- Recoverable errors (Playwright): an archive without the main entry and a truncated archive show the unreadable state; an export with no heart-rate and no sleep records shows the nosignal state; each has a next action
- WebKit and phone (Playwright WebKit at 390 and 320 px with touch for the parser, too-large and error tests; plus one manual run on a current iPhone with the 1.5 GB synthetic file, recorded for gate G4)

**External decisions and dependencies**

- REL-209a is a hard gate: no parser code is written before the owner's structure record exists (entry names, sizes, element and attribute names, time format, how old workout heart rate appears)
- D2 (REL-004b): Apple Watch owners are import-only at release; the owner may promote this issue to P0
- Whether the Shortcuts single-window route checked in REL-209a is offered as the next step on the too-large screen
- Copy rule: refer to "the Health app"; never "Apple Health data", no badge and no button styled as an official connection

**Design** B2: import (default, progress, unreadable, nosignal, applelarge)

**Evidence** Grade A (Apple developer pages read in this project): HealthKit has no web or server API; the sleep-analysis values include in bed, awake, core, deep, REM, unspecified and a deprecated asleep value; heart rate uses count/time units; older workout heart-rate samples may be condensed; the trademark page forbids the phrase "Apple Health data" and limits the badge to approved apps. Grade B: the Health app offers an export in XML format. Grade C (third-party reports, Apple publishes no schema): the archive layout and entry names, the record and attribute names, the timestamp format, sizes from 0.7 to over 5 GB, a malformed inline DTD in some versions, and whether offsets reflect recording time or export time. Grade C: streaming decompression support in iOS Safari, so the code feature-detects and carries a bundled streaming inflate fallback. Rests on critic findings privacy 9 and coverage 11.

**Notes** Every structural name in this spec is deliberately indirect ("the main export entry", "sleep-analysis records") because the real names are not confirmed; structure.ts is filled from REL-209a. Records in the export are not known to be time-ordered, so pass 2 scans the whole entry again; on a multi-gigabyte file this is slow and the progress screen must say so. Playwright WebKit does not reproduce iOS memory limits, so the phone limit is set from a manual device test and the automated heap check runs in Chromium. The plan row depends on REL-208 for the Worker, progress and cancel protocol and reaches the REL-206 picker through it.

### REL-509 · Operations workbench: role-gated order queue, order page, audited actions and append-only audit log

**Priority** P1 · **Owners** API, WEB · **Depends on** REL-400, REL-506a

Today there is no operations surface: admin is a wallet-handle allow-list that is empty in production (`workers/api/wrangler.toml:186`, `workers/api/src/auth/admin.ts:10-27`), every `/v1/internal` route is read-only, handles are user-editable, and no audit trail exists. Done means an operator signs in through Cloudflare Access with an email identity, holds a `roles` row keyed to an account id, works a queue at `/admin/orders/`, and can resend mail, cancel, refund, reprint, resubmit and handle issues only through audited actions that call the existing order functions. Every action writes an append-only `audit_log` row in the same D1 batch as its state change. A support role cannot move money, a person without a role gets a plain not-found, and no screen or response shows artwork inputs.

**Routes**

- /admin/ (new; plain not-found for anyone without a role)
- /admin/orders/ (new; queue with tabs needs attention, issues, refund failed, disputes, stuck, reconciliation)
- /admin/orders/view/ (new; one order: snapshot, events, payment, supplier jobs, issues, actions)
- /admin/audit/ (new; audit log, admin role only)
- /admin/stats/ (existing maker metrics page; not changed, keeps `requireAdmin`)

**Files and components**

- workers/api/src/admin/access.ts (new: verify the Access token, map its email claim to `identities(type='email')`, load active roles; exports `requireOperator(...allowedRoles)`)
- workers/api/src/admin/handlers.ts (new: queue, order detail, actions, audit list, role grant and revoke)
- workers/api/src/admin/permissions.ts (new: one table action -> roles; the only place a permission is decided)
- workers/api/src/db/audit.ts (new: `auditStatement()` returns the INSERT to put in the caller's D1 batch; no standalone write helper)
- workers/api/src/db/roles.ts (new)
- workers/api/src/index.ts (mount `/v1/admin/*` behind `requireOperator`; leave `/v1/internal/*` as is)
- workers/api/src/types.ts (Env: `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `ADMIN_WORKBENCH_ENABLED`)
- workers/api/scripts/grant_role.sh (new: first grant; requires an explicit `--env`; one D1 batch writes the role row and its audit row. Do not copy `scripts/grant_curator.sh:56`, which omits `--env` and resolves the placeholder database)
- workers/api/client/admin.ts (new) -> assets/js/ga-admin.js; add `build:admin` to `workers/api/package.json` and to `build:all`
- admin/index.html, admin/orders/index.html, admin/orders/view/index.html, admin/audit/index.html (new; `noindex`; use the consumer-page flag from REL-607a so the wallet bundle in `_includes/ga/scripts.html:21-23` is not loaded)
- Reused order functions, called not re-implemented: cancel (REL-406), refund (REL-410), reprint and fix-address-and-resubmit (REL-506a), resend mail (REL-405 with the REL-110 adapter), the transition helper and `order_events` (REL-400)
- Reused patterns: replay returns the first result (`workers/api/src/render/handlers.ts:487-490`); guarded single-batch mutation (`workers/api/src/db/tokens.ts:153-245`); private no-store responses (`workers/api/src/datasets/handlers.ts:512-533`)

**API contract**

- GET /v1/admin/me — valid Cloudflare Access token whose email maps to an account with an active role — no body — 200 {account_id, roles[], allowed_actions[]} — 404 not_found with one identical body for: no or invalid Access token, email without an identity, no active role, workbench disabled
- GET /v1/admin/orders — role support or admin — query: queue=needs_attention|issues|refund_failed|disputed|stuck|reconciliation|all, cursor, limit<=50 — 200 {items:[{order_ref, status, queue, age_minutes, country, recipient_masked, flags[], dispute_due_by?}], next_cursor}; `Cache-Control: no-store` — 404 not_found; 400 invalid_query; 429 rate_limited
- GET /v1/admin/orders/:id — role support or admin — no body — 200 {order_ref, status, snapshot:{product, size_label, amounts_minor, currency, master_state: present|missing|deleted}, events[], payment:{captured_minor, refunded_minor, refunds[], dispute:{status, due_by}?}, jobs:[{seq, kind, state, supplier_ref, tracking?}], issues[], contact (full for admin; masked for support), allowed_actions[]}. Built from `orders`, `order_snapshots`, `order_events`, `refunds`, `production_jobs`, `order_issues` only; never reads `pieces`, `piece_inputs`, the recipe or an image — 404 not_found
- POST /v1/admin/orders/:id/actions — role per action (support: resend_mail, note, open_issue; admin: also cancel, refund, reprint, resubmit, resolve_issue); Origin check — {action, reason (10 to 500 characters), idempotency_key, params?: {amount_minor? for refund, address? for resubmit, mail_kind? for resend_mail}} — 200 {audit_id, result, order_status}; a replay with the same key returns the first result — 404 not_found; 403 role_forbidden (role exists but may not do this; a `denied` audit row is written); 409 invalid_state | dispute_open | already_submitted | cancel_refused; 422 reason_required | invalid_params; 502 provider_error (the write-ahead row stays pending and shows in the queue)
- GET /v1/admin/audit — role admin — query: target_id?, actor?, action?, cursor, limit<=100 — 200 {items:[{at, actor_account_id, actor_role, action, target_kind, target_id, reason, before, after, outcome}], next_cursor} — 404 not_found; 403 role_forbidden for support
- POST /v1/admin/roles — role admin; Origin check — {email, role: admin|support, op: grant|revoke, reason, idempotency_key} — 200 {audit_id, role_id, state: active|revoked} — 404 not_found; 403 role_forbidden; 409 unknown_identity (no verified email identity for that address) | last_admin (revoking the only active admin); 422 reason_required

**Data contract**

- Consumer D1 (EU, D11). Binding name is written here as `CONSUMER_DB`; REL-002 fixes the real name.
- `roles`(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), role TEXT NOT NULL CHECK (role IN ('admin','support')), granted_by TEXT NOT NULL /* account id or 'bootstrap' */, granted_at INTEGER NOT NULL, grant_audit_id TEXT NOT NULL, revoked_at INTEGER, revoked_by TEXT, revoke_audit_id TEXT). Unique partial index on (account_id, role) WHERE revoked_at IS NULL. Roles are read from D1 on every request; nothing is cached across requests, so a revoke applies to the next request.
- `audit_log`(id TEXT PRIMARY KEY /* random */, at INTEGER NOT NULL, actor_account_id TEXT /* NULL only for 'bootstrap' */, actor_role TEXT NOT NULL, action TEXT NOT NULL, target_kind TEXT NOT NULL CHECK (target_kind IN ('order','refund','production_job','issue','role','certificate','reconciliation','support_request')), target_id TEXT NOT NULL, reason TEXT NOT NULL, before_json TEXT, after_json TEXT, outcome TEXT NOT NULL CHECK (outcome IN ('requested','applied','denied','failed')), idempotency_key TEXT UNIQUE, request_id TEXT). Indexes on (target_kind, target_id, at) and (actor_account_id, at).
- Append-only guard: triggers `audit_log_no_update` (BEFORE UPDATE) and `audit_log_no_delete` (BEFORE DELETE) that RAISE(ABORT). An outcome is a second row, never an edit.
- `before_json` and `after_json` hold status values, amounts, job ids and the names of changed fields only. They never hold an email, a name, an address line, a phone number or free text typed by a customer. An address fix records `{address_changed:true, fields:[...]}`.
- Idempotency key scope: `admin:{action}:{order_id}:{client_key}` stored in `audit_log.idempotency_key`. A reprint is created only by this action (REL-506a job seq 2, kind reprint). A refund uses the REL-410 refund row and its provider key `refund:{refund_row_id}`.
- Vars: `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `ADMIN_WORKBENCH_ENABLED` (unset means every `/v1/admin/*` route returns 404). No new secret.
- Never logged: Access token, customer email, name, address, the reason text. Access lines for `/v1/admin/*` carry the operator account id, the route template and the status only (field allow-list from REL-510a).

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_ops_roles_audit.sql` (directory name is a placeholder until REL-002): creates `roles`, `audit_log`, their indexes and the two append-only triggers. Down script `…/down/NNNN_ops_roles_audit.down.sql` drops triggers, indexes and both tables; before the drop it must export `audit_log` to the private bucket under `ops/audit-export/`. Migrations 0001-0021 and the maker database are not touched.

**Rollback** Unset `ADMIN_WORKBENCH_ENABLED`: all `/v1/admin/*` routes return 404 and the pages show not-found; orders keep running because the workbench only calls functions the P0 issues own. Run the down script only if no audited action exists yet; once a real action is recorded the tables stay and rollback is the flag alone. Removing the Access application closes the surface as well.

**Acceptance tests**

- Integration (wrangler dev, test Access signer with a local key set): `GET /v1/admin/orders` with no token, with a token for an email that has no identity, and with a token for a member without a role each return 404 with byte-identical bodies. Fails today: the route does not exist.
- Integration with the fake payment client: a support operator posts action `refund` on a synthetic paid order and gets 403 role_forbidden; the `refunds` row count is unchanged, the fake payment client recorded zero calls, and `audit_log` has one row with outcome `denied`.
- Integration with the fake payment client: an admin posts `refund` with a reason and an idempotency key twice in parallel; exactly one `refunds` row and one provider refund call exist, both responses carry the same `audit_id`, and the audit row and the refund row were written in one D1 batch (the test makes the batch fail once and asserts neither row exists).
- Unit (node:test on a local D1): `UPDATE audit_log …` and `DELETE FROM audit_log …` both abort; a grant made by `scripts/grant_role.sh` leaves a `roles` row whose `grant_audit_id` points at an existing audit row; no `roles` row exists without one.
- Integration: after `POST /v1/admin/roles` with op `revoke`, the revoked operator's next request returns 404; revoking the only active admin returns 409 last_admin.
- Integration with the mock supplier: action `reprint` on a delivered synthetic order with an open issue, submitted twice, leaves exactly one `production_jobs` row with seq 2 and kind reprint and one supplier create; a refund attempted while the order is `disputed` returns 409 dispute_open.
- Leak test (REL-510a harness, sentinel fixtures): crawl every `/v1/admin/*` response and every rendered admin page for a sentinel order; no sentinel sample value, window time, device label, recipe byte, kept number or preview number appears, and no response contains an image URL.
- Playwright, keyboard only, at 1440 and 390: open the queue, open an order, open the action dialog, submit without a reason (error announced in `role=alert`), submit with a reason; focus returns to the button that opened the dialog; the support account sees the refund control disabled with the reason written beside it (B6 `action/forbidden`).

**External decisions and dependencies**

- Owner names who holds the admin and support roles and who may grant them (not in D1-D16; raised by the plan critique).
- OPS sets up Cloudflare Access in front of `/admin/*` and `/v1/admin/*` with a second factor at the identity provider. Access was not part of this project's research, so token header name, key endpoint, audience tag and plan limits are grade C and are re-read in REL-004a before build.
- REL-212 answer on staff viewing artwork. Until Google's position is in writing, the workbench shows no artwork image at all.
- Refund and cancellation policy from REL-408 decides which actions the dialog offers by state.

**Design** B6: queue, order, action, audit, queues, denied

**Evidence** Codebase audit (read from source, not executed): admin is read-only and closed in production; handles are user-editable; `grant_curator.sh` resolves the wrong database; no audit trail exists. Plan critique: operator identity, role grant, not-found for no role, revoke on next request, reprint only by audited action, refund-failed and dispute queues. D1 `batch()` is one transaction: grade A (Cloudflare docs, read through the docs search tool). Cloudflare Access behaviour: grade C (model recall only).

**Notes** 1) The plan lists dependencies 400 and 506a only. The actions also call REL-405 (resend), REL-406 (cancel) and REL-410 (refund), all P0, so order is not affected. The reconciliation tab reads `ledger_mismatches` from REL-407b (P1) and stays empty until that ships. 2) Two roles are specified because the plan and its critique name only admin and support; a separate production role can be split out later without a schema change (add a value to the CHECK). 3) Open point to settle in staging before build: the admin pages are served from `generatedart.com` and the API from `api.generatedart.com`, and how the Access session reaches the API host on a cross-origin fetch is unverified (grade C). Options: one Access application covering both hostnames, or serving the admin pages from the API host. 4) Names used across these eleven specs (`CONSUMER_DB`, `CONSUMER_BUCKET`, `workers/api/migrations-consumer/`) are placeholders until REL-002 and REL-101 fix them.

### REL-309 · Account deletion and retention jobs per D12 and D13

**Priority** P1 · **Owners** API, OPS, WEB · **Depends on** REL-305, REL-502b, REL-109

Today no account-delete route and no retention job exist: `privacy/index.html:39-41` sends export and deletion to a `mailto:` link, and the only prunes are view events and metrics. Done means `DELETE /v1/account` removes recipe, drafts, draft masters, previews and sign-in identities at once; an order that is not yet in production is cancelled and refunded; an order in production finishes, and its snapshot, ordered master, delivery contact and email stay until the order is terminal plus the reprint window, then a daily job removes them. The confirmation screen lists what goes now, what stays, why and until when, and states the 30-day backup tail and the 7-day log tail. Consent events survive under a random principal id, and every deletion is written to a ledger that a restore replays.

**Routes**

- /account/privacy/ (page built by REL-109; this issue wires delete account and its consequence text)
- /pieces/view/ (piece delete with a live order: consequence text; route owned by REL-306)
- /privacy/ (existing; the table of what deletion reaches is updated to the rules below)

**Files and components**

- workers/api/src/account/deletion.ts (new: preview, immediate phase, idempotent step runner)
- workers/api/src/jobs/retention.ts (new: `runRetention(env, now)`; deferred phase, guest purge, expired-row purge)
- workers/api/src/db/deletion.ts (new: `deletion_requests`, `deletion_ledger`)
- workers/api/src/index.ts (routes; call `runRetention` from the daily branch of `scheduled()` at lines 375-381, next to `pruneOldViewEvents`; wrap it so a failure raises an alert instead of only `console.error`)
- workers/api/src/pieces/handlers.ts (REL-305 file, path as that issue defines it: `DELETE /v1/pieces/:id` first expires an open checkout attempt and returns the kept list when an order is live)
- workers/api/client/account.ts (REL-109 client, path as that issue defines it: delete flow, preview rendering, focus handling)
- account/privacy/index.html, privacy/index.html
- docs/release/retention-schedule.md (new: one row per data class with period, trigger, job and evidence)
- Reused: cancel and refund path (REL-406, REL-410); private bucket access module from REL-305 as the only code that deletes consumer objects; daily cron trigger `0 4 * * *` (`workers/api/wrangler.toml:221-224`)

**API contract**

- GET /v1/account/deletion-preview — consumer session (member or guest) — no body — 200 {deleted_now:[recipes, previews, draft_masters, drafts, sign_in_identities, sessions], orders:[{order_ref, effect: cancel_and_refund | finish_then_delete | already_terminal, kept:[snapshot, ordered_master, delivery_contact, email], kept_until: ISO date or null when the order is not yet terminal}], kept_always:[consent_events (random id), order_and_tax_records (no artwork inputs)], tails:{backups_days:30, logs_days:7}}; `Cache-Control: no-store` — 401 unauthenticated
- DELETE /v1/account — member session whose email code was verified in the last 10 minutes (guest sessions need no code); Origin check — {confirm:'DELETE', idempotency_key} — 202 {deletion_ref, state: completed | deferred, deleted_now[], orders[] as in the preview}; clears cookie `__Host-ga_c`; sends one confirmation mail through the REL-110 adapter before the identity is removed — 401 unauthenticated; 403 reauth_required; 409 deletion_in_progress (returns the same deletion_ref); 400 invalid_confirm
- DELETE /v1/pieces/:id (REL-305 route, changed here) — owner session; Origin check — no body — 200 {deleted:true, kept:[…], kept_until} when the piece has a non-terminal order; an open checkout attempt is expired at the payment provider and read back before the piece is removed — 404 not_found for a non-owner; 409 payment_in_progress when the expired session reads back as complete (the paid claim runs instead)
- No HTTP route for the retention job. It runs from the daily cron; `RETENTION_DRY_RUN=1` makes it count and log without deleting.

**Data contract**

- `deletion_requests`(id TEXT PRIMARY KEY /* random; also the public deletion_ref */, account_ref TEXT NOT NULL /* the account id; a random id with no meaning after the row is gone */, requested_at INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('requested','immediate_done','deferred','completed','failed')), step INTEGER NOT NULL DEFAULT 0, deferred_until INTEGER, completed_at INTEGER, last_error TEXT, idempotency_key TEXT UNIQUE). Unique partial index on (account_ref) WHERE state != 'completed'.
- `deletion_ledger`(id TEXT PRIMARY KEY, request_id TEXT, subject_kind TEXT NOT NULL CHECK (subject_kind IN ('account','identity','piece','draft','order_contact','r2_object','support_photo')), subject_id TEXT NOT NULL, deleted_at INTEGER NOT NULL, UNIQUE(subject_kind, subject_id)). Ids and object keys only; no email, no content.
- R2 copy of the ledger, because a D1 restore rewinds the table: private consumer bucket, key `ops/deletion-ledger/{yyyy}/{mm}/{dd}/{ledger_id}.json` holding {subject_kind, subject_id, deleted_at}. REL-605 replays these after any restore or Time Travel.
- `retention_runs`(id TEXT PRIMARY KEY, started_at, finished_at, dry_run INTEGER NOT NULL, scanned INTEGER, deleted INTEGER, errors INTEGER, detail_json TEXT /* counts per rule */).
- Columns added: `accounts.deletion_state` TEXT CHECK (IN ('active','requested','pending_orders')) DEFAULT 'active'; `sessions.reauth_at` INTEGER (set by `POST /v1/auth/email/verify`); `orders.contact_erase_after` INTEGER and `orders.contact_erased_at` INTEGER.
- Immediate phase, each step idempotent and resumable from `deletion_requests.step`: 1 mark the account requested and revoke all `sessions`; 2 per order: job still `queued` or order not yet paid -> cancel through REL-406 (expire the open `checkout_attempts` row first, refund through REL-410); job `submitting` or later and not terminal -> keep; 3 delete every piece's recipe object, previews, `masters/draft/{piece}/…`, unapproved `proofs`, `piece_inputs`, and the `pieces` row unless a kept order references it; 4 delete server `drafts`; 5 delete `identities`; 6 delete the `accounts` row when no order is kept, else set `deletion_state='pending_orders'`; 7 write ledger rows and objects; 8 send the confirmation mail.
- Deferred phase (daily): for an order that is terminal and past `terminal_at + REPRINT_WINDOW_DAYS` and whose account is deleted or whose piece was deleted: delete `masters/ordered/{order_id}/…`, null the delivery contact and email, stamp `contact_erased_at`, unlink the account id, then delete the `accounts` row. `order_snapshots` keeps the master sha256, print spec and amounts. If the object is still under the REL-605 bucket lock the delete is retried the next day.
- Other daily rules: guest accounts idle more than 30 days with no order and no open checkout attempt are deleted with their drafts and sessions; expired `sessions`, email codes, order link tokens and `order_lookups` rows are purged; orphan `support_photos` are purged (REL-507).
- Never deleted by this issue: `consent_events` (stored under a random principal id with no foreign key to `accounts`, D12), `order_snapshots`, `order_events`, `refunds`, `audit_log`, tax fields.
- Vars: `REPRINT_WINDOW_DAYS` (no default; when unset the deferred phase deletes nothing and raises an alert), `RETENTION_DRY_RUN`, `RETENTION_ENABLED`.
- Not stored anywhere, so nothing to delete: provider tokens (D3, one-shot grant).
- Never logged: email, order contact, object bodies. Job logs carry rule name and counts.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_deletion_retention.sql`: creates `deletion_requests`, `deletion_ledger`, `retention_runs` and adds the four columns listed. Down script drops the three tables and the columns (table rebuild where SQLite cannot drop a column in place); it must copy `deletion_ledger` to `ops/deletion-ledger/` first. OPS adds an R2 lifecycle rule on `masters/draft/` (age set with REL-307's quota rules) and confirms no lock covers `masters/draft/`, `recipes/` or `previews/` (checked by the REL-605 storage-rules script).

**Rollback** Deletion cannot be undone by design. To stop the feature: unset `RETENTION_ENABLED` (the daily job exits) and disable `DELETE /v1/account`; `/account/privacy/` then shows the request-by-email fallback. A wrong deletion is repaired by the REL-605 restore procedure followed by a replay of the R2 ledger so that correct deletions stay deleted. First staging and first production runs use `RETENTION_DRY_RUN=1` and the counts are reviewed before the flag is removed.

**Acceptance tests**

- Integration (wrangler dev, local D1 and R2, mock mail): a member with two kept synthetic pieces and no order calls `DELETE /v1/account`; afterwards no row for that account exists in `accounts`, `identities`, `sessions`, `pieces`, `piece_inputs`, `proofs` or `drafts`; an R2 listing of the recipe, preview and `masters/draft/` prefixes for those piece ids is empty; the `consent_events` rows remain; `deletion_ledger` and the R2 ledger prefix hold one entry per deleted subject. Fails today: the route does not exist.
- Integration with the mock supplier script holding a job at `submitted`: delete the account mid-production. Recipe and draft masters are gone at once; `masters/ordered/{order}/` still exists and the mock supplier can still fetch the file through the per-job token route; the script advances the order to shipped and delivered; the emailed status link from REL-405 still opens the order page; `POST /v1/auth/email/start` for that address gives the same uniform response as an unknown address.
- Integration with an injected clock: move past `terminal_at + REPRINT_WINDOW_DAYS` and run `runRetention`; the ordered master is deleted, the order contact and email are null, an R2 listing for every id of that account returns nothing, and `order_snapshots` still holds the master sha256, the print spec and the amounts.
- Integration with fake payment and supplier clients: delete an account whose order is paid and inside the D16 hold window (job `queued`); the order ends cancelled, the fake payment client shows exactly one refund, the fake supplier client shows zero creates.
- Signed fixture: delete a piece that has an open checkout attempt; the fake payment client records a session expire before the piece row is removed; a late paid event for that attempt ends in `paid_unfulfillable` with one refund and no production job.
- Unit plus integration: three stale guest accounts (no order; open checkout attempt; paid order) exist; the guest purge removes only the first.
- Fault injection: stop the immediate phase after step 3; the next daily run completes it; a second run changes nothing and the ledger has no duplicate (UNIQUE holds).
- Playwright, keyboard only, at 1440, 390 and 320: on `/account/privacy/` the delete dialog shows the list from `deletion-preview`; with a synthetic order in production it shows the `liveorder` variant naming what is kept and until when; after confirming, focus moves to the confirmation heading and the page states the 30-day backup tail and the 7-day log tail.

**External decisions and dependencies**

- D12 and D13 signed in REL-004b. The reprint window length is not fixed by D12; owner sets `REPRINT_WINDOW_DAYS` (the privacy research suggests 60 to 90 days as a design default, not a sourced figure).
- Counsel (REL-004c): which order fields are tax records and their statutory period; wording of the consequence text; whether deletion within one month and notice to recipients is the applicable standard (legal claims are grade C).
- Supplier copy: the only evidence is a search excerpt of the Prodigi DPA (artwork deleted 45 days after dispatch), grade B and not re-checked. Until REL-004a reads it, the screen says the print partner keeps its copy under its contract and OPS logs a manual erasure request per deleted account with a past order.
- Payment provider records are outside this deletion (partly an independent controller: grade C); counsel confirms the sentence shown to the user.

**Design** B1: privacy (deleteconfirm, liveorder); also B3: delete (liveorder)

**Evidence** Codebase audit: no delete or export endpoint, cascades exist but R2 objects would be orphaned, `mailto:` paths on `/privacy/`. Plan critique (commerce and privacy findings): split master prefixes, live-order rule, purge skips accounts with orders or open attempts, consent events without cascade, deletion ledger replayed after restore. Time Travel keeps 30 days of restorable history on the paid plan and Workers Logs keep 7 days: grade A (Cloudflare docs through the docs search tool). All legal statements: grade C.

**Notes** 1) D13 says that for an order in production the master and recipe are deleted after the reprint window; the plan row for REL-309 says the recipe goes at once and only the ordered master waits. This spec follows the REL-309 row, because a reprint uses the stored ordered master and never re-renders (REL-307). The owner should confirm the wording of D13. 2) D12 speaks of unkept pieces. This spec reads that as pieces whose `keep_recipe` consent was withdrawn or whose guest account never verified an email; if the owner means something else the deferred rule changes, not the mechanism. 3) Requirement on REL-400: delivery contact and email must sit in mutable columns or a separate row, not inside the immutable `order_snapshots`, or they cannot be erased without breaking the immutability guard. 4) The plan lists dependencies 305, 502b and 109. The job also calls REL-406 and REL-410 (P0) and is replayed by REL-605 (P1). 5) An order that failed at the supplier after the master copy keeps its locked ordered master until the REL-605 lock lapses; `kept_until` in the preview must use the later of the two dates.

### REL-105 · Order lookup without an account: order number and email, uniform response, emailed code, masked destination

**Priority** P1 · **Owners** API, WEB · **Depends on** REL-405

Today `/orders/` is a static page with no lookup, no auth and no order id (`orders/index.html:12-20`), and a guest who loses the receipt mail has no way back to the order. Done means `/orders/lookup/` takes an order number and an email, always answers the same way, and mails a 6-digit code only when the pair matches; entering the code opens the order page with a masked destination. No response, timing, log line or URL shows whether an order or an address exists.

**Routes**

- /orders/lookup/ (new; `noindex`; `Cache-Control: no-store`; `Referrer-Policy: no-referrer` through the REL-607a rule for `/orders/`)
- /orders/view/ (existing order page from REL-403 and REL-504; opened after the code is accepted, with no token in the URL)
- /orders/ (existing; gains a link to the lookup)

**Files and components**

- workers/api/src/orders/lookup.ts (new: start and verify handlers, constant-work path for non-matches)
- workers/api/src/orders/mask.ts (new: `maskDestination()` returns recipient initials, city and country; `maskEmail()`; shared with REL-504 and REL-509)
- workers/api/src/db/orderLookups.ts (new)
- workers/api/src/index.ts (two routes; Origin check from REL-101)
- Mail template `order_lookup_code` (text and HTML) in the REL-110 template directory: the code and its lifetime only; no order detail, no artwork
- workers/api/client/order-lookup.ts (new) -> assets/js/ga-order-lookup.js; `build:order-lookup` in `workers/api/package.json`
- orders/lookup/index.html (new), orders/index.html (link)
- Reused: code generation, HMAC-at-rest, 10-minute lifetime and 5-try limit from REL-103; order-scoped grant issued by REL-405 for the status link; Turnstile verification from REL-102; throttle helper `workers/api/src/lib/rateLimit.ts:15-36` for the per-IP limit only (it is a non-atomic KV get-then-put, so the strict per-order and per-address caps are D1 counts)

**API contract**

- POST /v1/orders/lookup — public; Turnstile token with action `order_lookup`; Origin check — {order_number, email, turnstile_token} — always 202 {status:'sent_if_match', lookup_id}; a row is written for match and non-match alike; a code is mailed only on a match; the non-match path does the same HMAC work and waits for the same mail-enqueue step against a no-op transport — 400 invalid_input (format only, same for any value); 403 turnstile_failed; 429 rate_limited. There is no 404.
- POST /v1/orders/lookup/verify — public; Origin check — {lookup_id, code} — 200 {ok:true}; attaches an order-scoped grant (same grant as the REL-405 status link) to the current consumer session, creating a guest session if none exists; the client then opens `/orders/view/` — 400 invalid_or_expired (wrong code, expired, unknown lookup_id, or a lookup that had no match: one body for all); 429 locked after 5 tries on any lookup_id
- GET /v1/orders/:id (REL-403 route, unchanged contract) — with a lookup grant it returns status, timeline, carrier link, masked destination and masked email; never street, full postcode, phone, payment reference or other orders

**Data contract**

- `order_lookups`(id TEXT PRIMARY KEY /* random 128-bit; the lookup_id */, order_id TEXT /* NULL when nothing matched */, email_hmac TEXT NOT NULL /* HMAC of the normalised address with the REL-103 server key; used for rate limits only */, code_hmac TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, consumed_at INTEGER, ip_trunc TEXT). Indexes on (email_hmac, created_at) and (order_id, created_at). Rows are purged after 24 hours by the REL-309 retention job.
- Order-scoped grant: the table REL-405 creates for the status link; this issue adds the source value `lookup`. Grant lifetime follows REL-405.
- Limits (defaults proposed here; OPS may tune): per IP 5 starts per 10 minutes (KV throttle); per order number 3 starts per hour and per email_hmac 3 starts per hour (D1 counts over `order_lookups`); code lifetime 10 minutes; 5 tries; single use.
- Order number input is normalised (upper case, spaces and dashes removed). Order numbers are non-sequential as issued by REL-400.
- Secrets: none new. Uses the REL-103 code HMAC key and the REL-102 Turnstile secret.
- Never logged or sent to analytics or error reports: email, order number, code, lookup_id, grant id. The page URL never carries any of them. Added to the REL-510a field allow-list scan.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_order_lookups.sql`: creates `order_lookups` with its two indexes and extends the grant source CHECK from REL-405 with `lookup`. Down script drops `order_lookups` and restores the previous CHECK.

**Rollback** Unset `ORDER_LOOKUP_ENABLED`: both routes return 404 and `/orders/lookup/` shows a notice pointing to the receipt mail. The status link from REL-405 keeps working, so guests still reach their order. Then run the down script.

**Acceptance tests**

- Integration (wrangler dev, mock mail, mock Turnstile): one matching and one non-matching (order number, email) pair, 200 requests each; status, body keys and headers are identical; median and 95th-percentile latency of the two sets differ by less than the stated tolerance; the mock transport holds exactly one message per matching request and none for the others. Fails today: the route does not exist.
- Integration: the correct code attaches a grant; `GET /v1/orders/:id` then returns a destination with initials, city and country only. The synthetic order uses the address `7 Sentinel Street, 8000 Example City`; the response contains no street, no full postcode, no full email, no phone and no payment reference.
- Integration: five wrong codes lock the lookup; the correct code then fails with the same body; the behaviour is identical for a lookup_id whose pair did not match.
- Unit with an injected clock: a code is rejected after 10 minutes and after one successful use.
- Integration: the fourth start for the same order number within an hour returns 429 whatever email is sent, and the mock transport shows at most three messages; a missing or invalid Turnstile token returns 403 and writes no row.
- Integration: a lookup grant for synthetic order A reads order B as 404.
- Playwright, keyboard only, at 1440, 390 and 320 in Chromium and WebKit: default -> sent -> code -> order page. The code field is one input that accepts a pasted `123 456`; each step change moves focus to the heading and announces status in `role=status`; the address bar never contains a token, code, email or order number; the carrier link is followed with an empty referrer.
- Leak test (REL-510a harness): logs, analytics rows and client error reports from the run contain no email, order number, code or lookup_id.

**External decisions and dependencies**

- Sending domain and mail provider from REL-110 (owner decision; Cloudflare Email Sending is still labelled Beta: grade B).
- OPS creates the Turnstile widget and adds `/orders/lookup/` to its hostnames; the CSP for this page must allow the Turnstile script only here.
- Owner confirms the rate limits and the masked-destination format.

**Design** B5: lookup

**Evidence** Codebase audit: `/orders/` is static with no lookup or auth. Identity research section 4: order number plus verified email is an established pattern (Shopify help pages, grade B); uniform response, random token hashed at rest, no-store and no-referrer are that report's design recommendations, in line with OWASP guidance it cites (grade B, search summaries). Plan critique: tokens must not travel in URLs; the link token is exchanged by POST. Turnstile token lifetime of 300 s and single use: grade A (Cloudflare docs through the docs search tool).

**Notes** The lookup grant gives the same rights as the REL-405 status-link grant. If REL-405 lets that grant cancel inside the hold window or report a problem, the lookup grant does too; an address change needs a fresh code, as the identity research recommends.

### REL-407b · Daily ledger match of charges, refunds, disputes and supplier orders, in both directions

**Priority** P1 · **Owners** API, OPS · **Depends on** REL-407a

The 5-minute sweeper (REL-407a) repairs stuck states it can see in D1, but nothing compares D1 with what the payment provider and the supplier actually hold: a charge with no order, a refund that failed after it was recorded, a dispute that never flagged the order, or a second supplier order for one job would go unnoticed. Done means a daily job lists provider objects for a moving window and D1 rows for the same window, checks each side against the other, and writes every difference to `ledger_mismatches` with an alert. The job is read-only against money and production: it never refunds, cancels or creates anything.

**Routes**

- /admin/orders/ (REL-509 queue page; the reconciliation tab lists open mismatches)

**Files and components**

- workers/api/src/jobs/ledgerMatch.ts (new: `runLedgerMatch(env, now)`; window, paging, compare, write)
- workers/api/src/jobs/ledgerRules.ts (new: one pure function per mismatch kind, unit-testable on plain objects)
- workers/api/src/db/ledger.ts (new: `ledger_runs`, `ledger_mismatches`)
- workers/api/src/index.ts (call from the daily branch of `scheduled()`, lines 375-381, wrapped so a failure raises an alert)
- `PaymentClient` and `SupplierClient` seams from REL-608a: add read-only list methods `listPayments`, `listRefunds`, `listDisputes`, `listSupplierOrders`, with fakes for CI
- workers/api/src/admin/handlers.ts (REL-509 file: list, acknowledge and resolve mismatches, each audited)
- docs/release/reconciliation-runbook.md (new: what each mismatch kind means and which workbench action fixes it)
- Reused: cron dispatch and poll pattern (`workers/api/src/ai/training.ts:100-195`); alert emitter from REL-604a; sweeper from REL-407a for repairs

**API contract**

- No public endpoint. The job runs from the daily cron `0 4 * * *` (`workers/api/wrangler.toml:221-224`).
- GET /v1/admin/reconciliation — operator with role support or admin (REL-509 `requireOperator`) — query: state=open|acknowledged|resolved, kind?, cursor — 200 {items:[{id, kind, severity, provider, order_ref?, job_seq?, expected, actual, first_seen_at, last_seen_at, state}], last_run:{finished_at, state, window_start, window_end}} — 404 not_found
- POST /v1/admin/reconciliation/:id/resolve — role admin; Origin check — {state: acknowledged|resolved, reason, idempotency_key} — 200 {audit_id, state} — 404 not_found; 403 role_forbidden; 422 reason_required
- POST /v1/admin/reconciliation/run — role admin; Origin check — {window_start?, window_end?} — 202 {run_id} — 409 run_in_progress; 404 not_found

**Data contract**

- `ledger_runs`(id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, finished_at INTEGER, window_start INTEGER NOT NULL, window_end INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('running','ok','partial','failed')), cursor_json TEXT, payment_objects INTEGER, supplier_objects INTEGER, opened INTEGER, cleared INTEGER, supplier_reverse TEXT CHECK (supplier_reverse IN ('ok','not_supported','failed')), error TEXT). Unique partial index allowing one row WHERE state='running'.
- `ledger_mismatches`(id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE /* {kind}:{provider}:{provider reference, else order id or job id} */, run_id TEXT NOT NULL, kind TEXT NOT NULL, severity TEXT NOT NULL CHECK (severity IN ('critical','warn')), provider TEXT NOT NULL CHECK (provider IN ('payment','supplier')), order_id TEXT, job_id TEXT, provider_ref TEXT, expected_json TEXT, actual_json TEXT, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('open','acknowledged','resolved')), resolved_reason TEXT, resolve_audit_id TEXT). A repeat detection updates `last_seen_at` only. A mismatch no longer seen in a later run is set to resolved with reason `cleared`.
- Window: from the previous successful `window_end` minus 72 hours (objects change after creation, for example a refund that fails later) to now minus 10 minutes. The first run starts at the first order's creation time.
- Checks from our side: every order with a recorded payment, every `refunds` row with a provider id, every recorded dispute and every `production_jobs` row with a supplier order id in the window is fetched and compared on amount, currency, status and mode (live or sandbox must match the environment).
- Checks from their side: every succeeded payment, refund and dispute the payment provider lists in the window must map to exactly one D1 row; every supplier order must map to exactly one job by its reference, which is the job id (REL-502b).
- Mismatch kinds. Critical: orphan_charge, duplicate_charge (two succeeded payments for one order), amount_or_currency_mismatch, orphan_refund, refund_state_mismatch, refund_sum_exceeds_captured, dispute_unflagged, duplicate_supplier_order, orphan_supplier_order, missing_supplier_order (job `submitted` with no supplier order), mode_mismatch. Warn: order_status_mismatch, supplier_state_ahead, supplier_cost_drift (live supplier cost against the cost snapshot stored on the quote, above `SUPPLIER_COST_DRIFT_BP`).
- Writes: only `ledger_runs` and `ledger_mismatches`. The job never updates `orders`, `refunds` or `production_jobs` and never calls a create, refund, cancel or expire method.
- Mismatch rows hold provider references, amounts and status values. No email, name or address.
- Limits to respect: cron wall time 15 minutes and 1,000 D1 queries per invocation (a batch counts as one), so paging stops at a page budget and the cursor in `ledger_runs.cursor_json` resumes on the next tick.
- Vars: `LEDGER_MATCH_ENABLED`, `SUPPLIER_COST_DRIFT_BP`. Secrets: the payment and supplier keys already held by REL-403 and REL-502a; read-restricted keys if the providers offer them.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_ledger_match.sql`: creates `ledger_runs` and `ledger_mismatches` with their indexes. Down script drops both tables. No existing table changes.

**Rollback** Unset `LEDGER_MATCH_ENABLED`: the cron branch skips the job and the reconciliation tab shows the last run. The tables are additive and can be dropped with the down script. Because the job is read-only against orders and providers, stopping it leaves no partial state.

**Acceptance tests**

- Integration with fake payment and supplier clients: five synthetic orders (paid; partly refunded; fully refunded; disputed; expired before payment) whose fake provider state agrees with D1; the run ends `ok` with zero mismatches. Fails today: no job exists.
- Integration: the fake payment client lists a succeeded payment with no order; one critical `orphan_charge` is opened and one alert is raised in the alert mock; a second run leaves one row with a later `last_seen_at`.
- Integration: a D1 refund marked refunded whose provider state is failed opens `refund_state_mismatch`; a provider refund with no D1 row opens `orphan_refund`; a provider dispute on an order not marked disputed opens `dispute_unflagged`.
- Integration with the fake supplier: two supplier orders carrying the same job reference open `duplicate_supplier_order`; an unknown reference opens `orphan_supplier_order`; a job `submitted` with no supplier order opens `missing_supplier_order`.
- Integration, read-only proof: with one mismatch of every kind seeded, snapshots of `orders`, `refunds` and `production_jobs` before and after the run are identical and the fakes recorded zero mutating calls.
- Integration with an injected clock: a refund that turns to failed 48 hours after creation is caught by the next run through the 72-hour overlap; after the D1 row is corrected the mismatch is set to resolved with reason `cleared`.
- Fault injection: stop the run after the second page; the next tick resumes from the cursor; only one `running` row ever exists and no mismatch is duplicated; with no `ok` run for 26 hours the alert mock receives `ledger_match_stale`.
- Staging, recorded once per release candidate (payment and supplier sandboxes): after the REL-608a journey the run reports zero mismatches.

**External decisions and dependencies**

- REL-004a must confirm how the payment provider lists payments, refunds and disputes by creation time and how the chosen supplier lists or looks up orders. The research covers payout-level reconciliation only (balance transactions filtered by payout: confirmed in the OpenAPI spec, grade A; reports and payout events: grade B); the list calls this job needs are grade C today.
- D7: if the supplier has no list-by-date call, the supplier reverse check is recorded as `not_supported`, lookups by every reference we issued still run, and OPS does a monthly manual invoice comparison. The owner accepts or rejects that gap.
- Owner sets the cost-drift threshold and names who reviews the queue each working day.

**Design** B6: queues

**Evidence** Infrastructure audit: no reconciliation job, no stuck-order detector, cron failures only logged. Plan critique (commerce): daily balance-transaction matching alone misses refunds, disputes and supplier-side orders; reconciliation must not create a second supplier job after a restore; compare supplier cost at submission with what was charged. Cron limits and D1 query limits: grade A (Cloudflare docs through the docs search tool). Stripe reconciliation prose: grade B. Supplier listing ability: grade B, not re-checked.

**Notes** Payout-level matching of fees and payouts is a finance report and is not in this issue. The workbench endpoints mount under REL-509, which is not a listed dependency; until REL-509 ships, results reach OPS through the alert and the runbook's read-only D1 query.

### REL-605 · Backups and restore drill: nightly D1 export, lock on `masters/ordered/` only, restore to mid-order and re-run the sweeper

**Priority** P1 · **Owners** OPS · **Depends on** REL-002, REL-407a

Today there is no export script, no reference to Time Travel and no restore procedure in the repository, and R2 has no versioning. Done means the consumer D1 is exported every night to a private EU bucket with a 30-day lifecycle, a bucket lock covers `masters/ordered/` for the reprint window and no other prefix, and a dated staging drill shows that after a restore to a point between payment and supplier submission, and to a point after submission, replaying the deletion ledger and re-running the sweeper leaves exactly one supplier order per job, no second charge, and deleted accounts still deleted. Gate G6 is one such drill record.

**Files and components**

- workers/api/src/workflows/backup.ts (new: scheduled Workflow that runs the D1 export, streams the file to R2 and writes a manifest; follows Cloudflare's documented D1 backup Workflow example)
- workers/api/wrangler.toml (staging and production: Workflow binding and schedule, backup bucket binding with `jurisdiction = "eu"`, var `BACKUP_ENABLED`)
- workers/api/scripts/check_storage_rules.mjs (new: reads lock and lifecycle rules through the API and fails when they differ from `docs/release/storage-rules.md`)
- workers/api/scripts/restore_drill.sh (new: staging only; refuses any other `--env`; prints each step and its bookmark)
- workers/api/scripts/replay_deletion_ledger.mjs (new: reads `ops/deletion-ledger/` objects newer than the restore point and re-applies each deletion through the REL-309 module)
- docs/release/storage-rules.md (new: every prefix with its lock, lifecycle and reason)
- docs/release/restore-runbook.md and docs/release/restore-drill-YYYY-MM-DD.md (new: procedure and dated record with RPO, RTO, bookmarks, operator)
- Reused: sweeper (REL-407a) and, when present, ledger match (REL-407b) as the reconcile step; Time Travel bookmark step from REL-002

**API contract**

- none — no HTTP endpoint. A scheduled Workflow writes the backups; operators run the scripts with wrangler against staging.

**Data contract**

- Backup bucket: a separate private R2 bucket in the EU jurisdiction (binding written here as `CONSUMER_BACKUPS`). Keys `d1/consumer/{yyyy-mm-dd}/export.sql` and `d1/consumer/{yyyy-mm-dd}/manifest.json` {started_at, finished_at, bytes, sha256, table_row_counts}. Lifecycle rule: delete after 30 days (D12). No lock on this bucket.
- The export contains emails and delivery addresses, so the bucket has no public access, no custom domain and no presigned URL is ever issued for it. The Worker never logs a key's content or a row.
- Consumer artefact bucket rules: bucket lock on prefix `masters/ordered/` with a fixed duration `ORDERED_MASTER_LOCK_DAYS`; no lock on `masters/draft/`, `recipes/`, `previews/`, `support/` or `ops/`; lifecycle on `masters/draft/` per REL-307. The check script fails on a missing lock, an extra lock or a wrong lifecycle.
- Secrets and vars: `CF_API_TOKEN_D1_EXPORT` (a token limited to D1 export on the consumer database), `CF_ACCOUNT_ID`, `BACKUP_ENABLED`, `ORDERED_MASTER_LOCK_DAYS`.
- Time Travel is the first restore tool: always on, any minute in the last 30 days on the paid plan, restore overwrites in place and returns an undo bookmark, 10 restores per 10 minutes. The nightly export covers loss of the database itself and anything older than a bad change noticed late.
- Drill steps (staging, synthetic orders only): 1 import last night's export into a fresh EU D1 and compare per-table row counts with the manifest; 2 create a synthetic paid order and note T1 (after the paid claim, before submission) and T2 (after the supplier order exists); 3 `wrangler d1 time-travel restore` to T1 and record the undo bookmark; 4 replay the R2 deletion ledger for entries after T1; 5 run the sweeper, then the ledger match if deployed; 6 list supplier orders by job reference and payments by order: expect one and one; 7 check every non-terminal order's ordered master exists and its sha256 equals the snapshot; 8 repeat 3-7 for T2; 9 record RPO and RTO.
- Known gap the drill must cover: a restore rewinds D1 but not Workflow instances or provider state. After a T1 restore the order's Workflow instance may already be past submission, so the sweeper must act from the `production_jobs` row and a supplier lookup by reference, not from the existence of an instance. A failure here is a defect against REL-407a.
- Not backed up in the first release: recipe and preview objects. A second copy would have to be deleted with the original, and R2-to-R2 copy tooling is unverified. Protection is immutable keys and a single deletion module.

**Migration** No D1 migration. Infrastructure changes, each recorded in `docs/release/storage-rules.md`: create the EU backup bucket (jurisdiction is fixed at creation), add its 30-day lifecycle rule, add the lock rule on `masters/ordered/`, deploy the backup Workflow with its schedule, set the two secrets. Staging first; production after one green drill.

**Rollback** Unset `BACKUP_ENABLED` or remove the Workflow schedule: exports stop and existing ones expire after 30 days. A lock on a wrong prefix is fixed by deleting that rule; staging must show that deleting the rule releases the objects before any production lock is created (unverified today). A restore itself is rolled back with the undo bookmark that `time-travel restore` returns.

**Acceptance tests**

- Staging: after one scheduled run the backup bucket holds `export.sql` and `manifest.json` for the day; importing the export into a fresh database gives per-table row counts equal to the manifest (script assert). Fails today: no export exists.
- Script test: `check_storage_rules.mjs` passes on the intended rules and fails when a lock is added to `masters/draft/` or removed from `masters/ordered/`, or when the backup lifecycle is not 30 days.
- Staging, manual with a synthetic object: deleting a fresh object under `masters/ordered/drill/` is refused; deleting one under `masters/draft/drill/` succeeds.
- Drill T1 (signed fixture or payment sandbox, mock supplier or supplier sandbox): restore to between the paid claim and submission, replay, run the sweeper; the supplier lists exactly one order for the job reference and the payment side shows one successful payment and no refund.
- Drill T2: restore to after submission so D1 shows the job `queued`; the sweeper adopts the existing supplier order by reference; the supplier still lists one order and the job row ends `submitted` with that supplier order id.
- Drill, deletion replay: delete a synthetic account ten minutes after T0, restore to T0, run `replay_deletion_ledger.mjs`; D1 has no rows and R2 no objects for that account. Run once without the replay to show the rows come back, which proves the step is required.
- Alert mock: with no manifest newer than 26 hours the rule `backup_missing` fires (rule registered with REL-604b).
- Gate G6: a dated file `docs/release/restore-drill-YYYY-MM-DD.md` exists with RPO, RTO, bookmark ids and the operator's name for a staging drill run on the release candidate.

**External decisions and dependencies**

- Owner sets `ORDERED_MASTER_LOCK_DAYS` and the reprint window (D12 gives the rule, not the number).
- Owner names who may run a production restore and whether it needs two people.
- Owner accepts that recipe and preview objects have no second copy in the first release.
- OPS confirms at build time, by reading the docs with the host allowed (REL-004a), the exact export API steps, the lock command and whether a lock duration counts from object upload.

**Design** none

**Evidence** Infrastructure audit: no backups, no export script, no Time Travel reference, migration ledger reported diverged. Cloudflare research, grade A (Cloudflare docs through the docs search tool): Time Travel window and restore behaviour; `wrangler d1 export` and the documented backup Workflow example; import up to 5 GiB; bucket locks by prefix that override lifecycle rules; no object versioning; jurisdiction fixed at creation. That a lock duration counts from upload, and that removing a rule releases objects: grade C, to verify in staging. Plan critique: lock only ordered masters, 30-day backup lifecycle, replay a deletion ledger after restore, drill at two restore points.

**Notes** The plan lists dependencies 002 and 407a. The deletion replay uses the ledger from REL-309 and the reconcile step can use REL-407b, both P1; the drill for G6 should run after REL-309 ships. Because a lock is a fixed duration and cannot follow each order's delivery date, the REL-309 preview must show the later of the lock expiry and delivery plus the reprint window.

### REL-604b · Alerts for webhook failures, stuck orders and refund failures, proven by staging drills

**Priority** P1 · **Owners** OPS · **Depends on** REL-604a, REL-404

Today the only alert is the uptime probe posting to Slack (`workers/api/src/lib/uptime.ts:99-108`), the Worker probes itself, and cron failures only call `console.error` (`workers/api/src/index.ts:356-380`). A failing payment webhook, a paid order with no job or a failed refund would be seen only if someone looked. Done means a fixed set of rules is evaluated every 5 minutes from D1 state, each rule alerts once with a count and a queue link and reports when it clears, a stale-heartbeat endpoint lets an outside prober detect that the evaluator itself stopped, and a dated staging drill shows every rule firing on the real channel (gate G7).

**Files and components**

- workers/api/src/jobs/alertRules.ts (new: one pure function per rule taking counts and ages, returning firing or clear; `evaluateAlerts(env, now)`)
- workers/api/src/lib/alerts.ts (emitter from REL-604a, path as that issue defines it: add per-rule mute, reminder and a `resolved` message)
- workers/api/src/index.ts (run `evaluateAlerts` on every fifth tick of the `* * * * *` cron; wrap each scheduled task so a throw raises `cron_task_failed`; add `GET /health/ops`)
- workers/api/src/db/ops.ts (new: `alert_state`, `ops_heartbeats`, `ops_counters`)
- workers/api/src/types.ts and workers/api/wrangler.toml (vars below; `ALERT_MOCK` joins the list of variables that must be absent in production)
- workers/api/scripts/alert_drill.mjs (new: staging only; induces each condition with synthetic orders and the REL-608a fault-injection hooks, then waits for the alert)
- workers/api/scripts/check_deploy_config.mjs (the production deploy guard from REL-110, path as that issue defines it: also fails when `ALERT_MOCK` is set or no alert channel is configured)
- docs/release/alert-runbook.md (new: per rule, what it means and the first action) and docs/release/alert-drill-YYYY-MM-DD.md (dated record)
- Reused: Slack post and KV mute pattern (`workers/api/src/lib/uptime.ts:53-60`, key `uptime:mute:{hash}` in `RATE_LIMIT`); minute-bucket counters (`workers/api/src/lib/metrics.ts`, migration 0017 pattern); mail adapter from REL-110 as the second channel

**API contract**

- GET /health/ops — public, no auth, rate limited per IP — no body — 200 {ok:true} when the sweeper and alert-evaluator heartbeats are both newer than 15 minutes, else 503 {ok:false}; `Cache-Control: no-store`; no other field — 429 rate_limited
- No other endpoint. Rules are evaluated by cron; acknowledgement happens in the channel and in the REL-509 queues.

**Data contract**

- `alert_state`(rule TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('clear','firing')), first_seen_at INTEGER, last_fired_at INTEGER, last_count INTEGER, last_cleared_at INTEGER).
- `ops_heartbeats`(name TEXT PRIMARY KEY /* sweeper, alert_eval, ledger_match, backup, retention */, last_ok_at INTEGER NOT NULL).
- `ops_counters`(kind TEXT NOT NULL, bucket_min INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (kind, bucket_min)); kinds `webhook_sig_fail`, `webhook_handler_error`, `supplier_callback_error`, `notification_failed`; rows older than 48 hours are pruned daily.
- KV mute keys in `RATE_LIMIT`: `alert:mute:{rule}` with the rule's mute TTL.
- Webhook rules: W1 `webhook_signature_failures` 3 or more in 10 minutes (warn); W2 `webhook_handler_errors` any 5xx from the payment webhook route in 10 minutes (critical); W3 `sweeper_repaired_paid_claim` the sweeper found a paid session with no claim, which means webhook delivery is failing (critical); W4 `paid_unfulfillable` any order in that state (critical); W5 `supplier_callback_errors` 3 or more in 30 minutes (warn).
- Stuck-order rules: S1 `paid_without_job` order paid and no job started for longer than the D16 hold plus 15 minutes (critical); S2 `job_stuck_submitting` longer than 10 minutes (critical); S3 `production_overdue` in production longer than `PRODUCTION_SLA_DAYS` with no shipment (warn); S4 `needs_attention_stale` older than 24 hours (warn); S5 `workflow_errored` an errored instance for a non-terminal order (critical); S6 `heartbeat_stale` any heartbeat older than its limit (critical, also drives `/health/ops`).
- Refund and dispute rules: R1 `refund_failed` any refund row in that state (critical); R2 `refund_pending_long` pending longer than `REFUND_PENDING_HOURS` (warn); R3 `dispute_opened` (critical, with the response due date).
- Platform rules registered by other issues: `cron_task_failed`, `backup_missing` (REL-605), `ledger_mismatch_critical` and `ledger_match_stale` (REL-407b), `retention_unconfigured` (REL-309), `notification_failed` (REL-505).
- Alert body: environment, rule, severity, count, age of the oldest item, link to the matching `/admin/orders/` queue. Never an email, name, address, order number, piece id, free text or amount tied to a person.
- Vars: `ALERT_EMAIL_TO`, `PRODUCTION_SLA_DAYS`, `REFUND_PENDING_HOURS`, `ALERT_RULES_DISABLED`, `ALERT_MOCK` (CI and local only). Secret: `SLACK_WEBHOOK_URL` (name already listed at `workers/api/wrangler.toml:182`; whether it is set in production is unverified, REL-609). Thresholds above are defaults proposed in this spec; OPS confirms them.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_ops_alerts.sql`: creates `alert_state`, `ops_heartbeats`, `ops_counters`. Down script drops the three tables. If REL-604a already created a counters table, the rule kinds are added there and `ops_counters` is omitted.

**Rollback** List a rule in `ALERT_RULES_DISABLED` to silence it without a deploy of new code. Removing `evaluateAlerts` from the cron returns to uptime-only alerting; the down script drops the tables. `/health/ops` can stay; it exposes one boolean.

**Acceptance tests**

- Unit (node:test, table-driven, synthetic rows): every rule fires at its threshold and stays clear just below it. Fails today: no rule exists.
- Unit with the alert mock: a condition that holds over six evaluations sends one alert and one reminder after the mute window; when it clears, one `resolved` message is sent.
- Unit with sentinel fixture orders (REL-510a): the bodies of all rules contain no email, name, address line, order number, piece id or sentinel value.
- Integration with an injected clock: `GET /health/ops` returns 503 when the sweeper heartbeat is older than 15 minutes and 200 otherwise; the body has no field other than `ok`.
- Integration: a scheduled task that throws produces `cron_task_failed` in the alert mock.
- Script test: the deploy guard fails for production when `ALERT_MOCK` is set or when neither `SLACK_WEBHOOK_URL` nor `ALERT_EMAIL_TO` is configured.
- Signed fixture against the stubbed payment client: a `refund.failed` event raises R1 and the count in the alert equals the refund-failed queue count; a `charge.dispute.created` event raises R3.
- Staging drill, manual and recorded (gate G7): `alert_drill.mjs` induces bad signatures, a handler error, a paid order with a blocked workflow, a job frozen in `submitting`, a failed refund, a dispute and a stopped heartbeat; each alert reaches the real staging channel within its stated time, once, and reports resolved after cleanup; the dated record names who is on call.

**External decisions and dependencies**

- OPS chooses the alert channel for production, who is on call and the response time expected for critical rules.
- OPS chooses an outside prober for `/health/ops`; the current probe runs inside the same Worker, so it cannot detect its own stop. Cloudflare Monitors could do this but are labelled Beta (grade A for the label).
- `PRODUCTION_SLA_DAYS` depends on the supplier's production time, which is grade B and not re-checked (REL-004a).
- Owner decides whether critical alerts also go to a mailbox through the REL-110 adapter.

**Design** none

**Evidence** Infrastructure audit: uptime-to-Slack is the only alert, the probe is internal, cron failures are only logged, no stuck-order detector, a third uptime target points at a route that does not exist. Payments research: live webhooks are retried for up to three days and sandbox webhooks three times (grade B), so a broken handler is silent without W2 and W3. Cloudflare research, grade A (docs through the search tool): Workers Logs keep 7 days; Monitors exist and are Beta; email and webhook destinations on all plans. Plan critique: alert on refund failures, disputes and reconciliation mismatches; drive Workflow start from the job row.

**Notes** The plan lists dependencies 604a and 404. The stuck-order and refund rules read tables from REL-400, REL-407a, REL-410, REL-502b and REL-506a, all P0. Rules owned by other P1 issues are registered here by name so the drill covers them once those issues ship. The drill uses the staging-only fault-injection hooks from REL-608a; this issue adds none of its own.

### REL-510b · Final leak scan over the whole journey: outbound payment, supplier and mail captures, D1 dump, R2 listing, workflow state, logs and analytics

**Priority** P1 · **Owners** API · **Depends on** REL-608a

REL-510a gives a harness with sentinel fixtures and a log allow-list, and each issue adds its own outputs, but nothing yet runs the complete journey and searches everything it produced. Today access lines carry raw IP and user id to an external drain, the client error sink records page URLs, and the PNG download is named after the preview number. Done means one command runs the REL-608a journey with sentinel data, captures every outbound call and every stored artefact, and fails if a health-derived sentinel appears anywhere outside the browser draft store, the Keep request and the encrypted recipe, or if a personal or secret sentinel appears outside its listed sinks. A planted-leak control proves the scan can fail. Gate G5 is this scan green on the release candidate.

**Files and components**

- workers/api/test/leak/sentinels.mjs (from REL-510a, path as that issue defines it: add encodings and derived forms listed under data)
- workers/api/test/leak/scan.mjs (new: takes a directory of captures and returns hits as sink, field, sentinel class)
- workers/api/test/leak/capture.mjs (new: recorders for the fake payment, supplier, mail, provider, alert, error-report and analytics clients; HAR from Playwright; D1 dump; R2 listing with object metadata; Workflow instance params and step outputs; console output of wrangler dev)
- workers/api/test/leak/imageMeta.mjs (new: lists PNG text and eXIf chunks and JPEG APP and COM segments)
- workers/api/test/leak/planted.test.mjs (new: the control described in acceptance)
- workers/api/scripts/leak_scan.mjs (new: runs the journey, the captures and the scan; writes `leak-report.json` as a CI artefact)
- docs/release/leak-scan-register.md (new: one row per surface with owner issue, capture method and the personal fields allowed there)
- .github/workflows/worker-api.yml or the gate workflow REL-003 adds (new job `leak-scan` on every pull request that touches consumer code)
- Reused: sentinel fixtures and log field allow-list (REL-510a); `PaymentClient` and `SupplierClient` fakes and the journey scripts (REL-608a); mock mail transport (REL-110); analytics emitter allow-list (REL-604a)

**API contract**

- none — test and gate tooling only; no production route, table or binding is added.

**Data contract**

- Class H sentinels (health-derived; allowed only in the browser draft store before Keep, in the recipe field of `POST /v1/pieces`, and inside the AES-GCM recipe object): distinctive sample values of the generated series; aggregates of that series in physical units (mean, minimum, maximum, duration), computed by the harness; the window start as epoch seconds, epoch milliseconds, ISO 8601 and date-only text; a device label and a source file name; the normalised recipe points as decimal text and as bytes; the kept number; the client preview number.
- Class P sentinels (personal or secret; allowed only in listed sinks): email, recipient name, street, postcode, phone; mock provider access token; link tokens; email codes; session cookie value; Access token.
- Allowed sinks for class P: email in `identities.subject`, the order contact, the mail recipient field and the payment session customer email; name and address in the order contact and the supplier order payload (and the payment session only if D8 passes shipping details); tokens, codes and cookie values nowhere at rest or in logs in clear form (HMAC or hash forms are allowed). The kept number is allowed in its one D1 column and on the owner's piece page only.
- Encodings searched for every sentinel: plain, JSON-escaped, URL-encoded, base64, base64url, hex, numeric values rounded to 0 through 6 decimals; captured bodies are decompressed first.
- Surfaces scanned: 1 every browser request to our API (HAR), including URLs and headers; 2 outbound payment calls (session create, expire, refund), supplier calls (quote, order, cancel), every mail message (headers, text, HTML, attachments), mock provider calls, Turnstile verification, alert messages, error-report envelopes, analytics datapoints; 3 a full dump of the consumer D1 and the nightly export when REL-605 exists; 4 an R2 listing with keys, custom metadata and content-disposition, plus image metadata of previews, proofs and masters; recipe objects are checked to be ciphertext; 5 Workflow instance params and step outputs for the render and order workflows (ids and R2 keys only); 6 Worker console output and access lines; 7 client error-sink payloads (`workers/api/src/internal/stats.ts:90`); 8 the browser: address bar history, referrer at the payment and carrier hops, download file names, page titles, alt text and text descriptions, storage after Keep; 9 when shipped: admin responses and pages (REL-509), order lookup (REL-105), certificate lookup and `/verify/` (REL-508), support intake (REL-507), notices (REL-505).
- Structural checks beside the string search: supplier order payload keys are exactly file, spec, name, address, reference, and the reference is the job id; payment session has no image URL, a generic product name and metadata limited to order reference and attempt number; analytics datapoints are limited to the 14 events in the plan with their enumerated fields and carry no index tied to a session; every log line passes the field allow-list and consumer access lines carry a truncated IP; images carry an ICC profile and no other metadata; text descriptions describe style and palette only.
- Report: `leak-report.json` with a surface by sentinel-class matrix, bytes scanned per surface and hits as {surface, field path, sentinel id}. It never prints a class P value.
- All data is generated. No real signal, account, address or order is used.

**Migration** None. No schema, binding or secret changes.

**Rollback** Not applicable to production: the issue adds tests and a CI job. If one surface gives false positives it may be quarantined only by an entry in `docs/release/leak-scan-register.md` signed by the owner, and G5 is not green while any entry is quarantined.

**Acceptance tests**

- Control (node:test): for each surface class a test-only switch plants one sentinel in one sink (a log line, a supplier payload field, a mail body, an R2 key, an image text chunk, a Workflow step output, an analytics datapoint, a URL); the scan fails each time and names the sink and field. Fails today: the scan does not exist.
- CI, full journey with fakes (REL-608a import path at 1440): zero class H hits outside the three allowed places, and the report shows every registered surface with more than zero bytes scanned, so an empty capture cannot pass.
- CI: class P sentinels appear only in their allowed sinks; no token, code or cookie value appears in any capture in clear form.
- CI: the supplier order payload and the payment session payload pass their key allow-lists; the supplier reference and every public id are unrelated to the kept number and the preview number (the test regenerates both and searches for them).
- CI: every mail rendered in the journey has no image, no attachment and no class H sentinel; the consent receipt contains no measured value.
- CI: previews, proofs and masters contain an ICC profile and no other metadata; R2 keys and download file names are random ids. Today the download is named `generatedart-<seed>.png`.
- CI: analytics datapoints and log lines pass their allow-lists; the client error sink payloads contain no query string.
- Staging, recorded for G5 after all P1 surfaces have shipped: the scan runs against the staging journey with the payment and supplier sandboxes (captures taken at the client seams) and is green; the register has a row for every `/v1/` route in `workers/api/src/index.ts`, checked by a script that diffs the route table against the register.

**External decisions and dependencies**

- None blocks the build. Owner signs any quarantine entry.
- Decision already implied by the plan and enforced here: no artwork image in mail or in payment line items.

**Design** none

**Evidence** Infrastructure audit: access lines send raw IP and user id to an external drain (`workers/api/src/middleware/access.ts:86-93`); the client error sink logs page, stack and user agent. Journey audit: the preview number is an unsalted 32-bit client hash used in the download name. Plan critique (privacy): sentinel method, the list of uncovered sinks, the analytics allow-list, descriptions limited to visual form, URL and referrer captures. Workflow step results are stored by the platform for the retention period (grade A, Cloudflare docs through the docs search tool), which is why they are scanned. That hashing is not anonymisation: legal claim, grade C; this spec treats every data-derived number as a sentinel regardless.

**Notes** The plan lists REL-608a as the only dependency, which gives the journey and all P0 surfaces. Surfaces from P1 issues (REL-105, 505, 507, 508, 509 and the connect path of Slice B) register themselves as they ship, so the G5 run must be the last gate evaluated. How Workflow instance state is read in staging (binding status call or CLI) is confirmed at build time; in CI the fakes record it.

### REL-411 · Physical sample: order one print from a synthetic master, record trim and colour, owner approves

**Priority** P1 · **Owners** OWNER, OPS · **Depends on** REL-307, REL-502a

The catalogue variant, the master size, the 5 mm safe area and the proof guides rest on supplier claims read only as search excerpts (automatic bleed, fill-to-print-area sizing, colour handling, SKU codes), and no print has been made. Done means one 30 × 40 cm (12 × 16 in) sample, made from masters produced by the REL-307 renderer from the synthetic recipe, has been delivered to the owner, measured against a written checklist, and approved or sent back with corrections that are applied to REL-307, REL-308 and the catalogue. Gate G8 is the signed record. No health data and no customer order is involved.

**Files and components**

- workers/api/scripts/make_sample_masters.mjs (new: calls the REL-307 render path in staging for the fixed-seed synthetic piece and for a calibration sheet; writes both files and their sha256 to a local folder)
- Calibration sheet, a style rendered by the same engine and renderer: 1 px line on the trim edge; lines at 3 mm and 5 mm inside the trim on all four sides; corner marks; two 100 mm reference bars (horizontal and vertical); 21-step grey ramp; sRGB primary and secondary patches; line pairs at 1, 2 and 4 px; text at 6, 8 and 10 pt
- workers/api/scripts/check_sample_record.mjs (new: validates that the record has every required field)
- workers/api/scripts/approve_sample.sh (new: explicit `--env`; sets the two catalogue columns below in one statement)
- workers/api/src/catalog/handlers.ts (REL-401 file, path as that issue defines it: a variant without sample approval is reported unavailable when `REQUIRE_SAMPLE_APPROVAL=1`)
- docs/release/sample-print-YYYY-MM-DD.md (new: the record) and docs/release/sample-checklist.md (new)
- Reused: supplier client quote and SKU check (REL-502a) to confirm the SKU and price before ordering; the REL-307 renderer so the tested file is what production would send

**API contract**

- none new. Existing GET /v1/catalog (REL-401) — public — no body — the variant's `available` is false while `sample_approved_at` is NULL and `REQUIRE_SAMPLE_APPROVAL=1`; POST /v1/quotes (REL-402) then fails closed with its existing unavailable error.

**Data contract**

- Columns added to the catalogue `variants` table: `sample_approved_at` INTEGER NULL, `sample_record` TEXT NULL (path of the record file).
- Var: `REQUIRE_SAMPLE_APPROVAL` (set to 1 in production; unset in staging so Slice A can run before the sample arrives).
- Record fields: supplier, API version, SKU, paper, order date, order method (dashboard upload or pipeline), shipping method, days to delivery, packaging and any damage; sha256 of both files sent; sheet width and height in mm; distance from each paper edge to the 3 mm and 5 mm lines on all four sides; whether the 1 px trim line is visible on each side; measured length of both 100 mm bars; grey ramp: visible cast yes or no, first and last distinguishable step; patch comparison against a calibrated screen (and Lab values if a spectrophotometer is available); sharpness of the line pairs; smallest readable text; what is printed on the packing slip and label; photos of the print with a ruler (no address label in frame); outcome approved, approved with corrections, or rejected; owner name and date.
- Order method: by hand in the supplier dashboard with the two files, paid by the owner on the supplier account. If REL-502b is already deployed, a second run through the order pipeline with a live supplier key and an internal order is recorded as well; it also exercises the per-job artwork route, callbacks and tracking.
- No customer payment, no payment-provider call, no personal data other than the owner's own delivery address at the supplier.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_variant_sample_approval.sql`: adds `variants.sample_approved_at` and `variants.sample_record`. Down script removes both columns (table rebuild if needed).

**Rollback** Unset `REQUIRE_SAMPLE_APPROVAL` to remove the catalogue gate; run the down script to remove the columns. A rejected sample changes nothing in production: corrections go to REL-307, REL-308 or the catalogue data and a new sample is ordered, or D7's runner-up is evaluated.

**Acceptance tests**

- Automated check on the two files sent (script): pixel size equals the catalogue variant's required size (3600 × 4800 under D6 and REL-307), 8-bit, sRGB profile embedded, no other metadata, no baked bleed; sha256 values are written into the record.
- Supplier sandbox through the REL-502a client: a quote for the confirmed SKU to the owner's country returns available with a tracked shipping method; the response is attached to the record before the order is placed.
- Integration with fakes: with `REQUIRE_SAMPLE_APPROVAL=1` and `sample_approved_at` NULL, `GET /v1/catalog` reports the variant unavailable and `POST /v1/quotes` fails closed; after `approve_sample.sh` it is available. Fails today: the columns and the gate do not exist.
- Manual measurement, recorded: all four 5 mm lines are fully on the sheet; trim loss per side and the measured length of the 100 mm bars are within the tolerance the owner writes into the record before measuring.
- Manual inspection, recorded: the grey ramp shows no visible colour cast, and the owner accepts the patch comparison against the calibrated screen; any step that clips is listed.
- Manual inspection, recorded: the packing slip and label carry nothing beyond recipient name, address and a supplier or merchant reference; the finding is passed to REL-408 for the shipping copy.
- Script: `check_sample_record.mjs` passes on the dated record; the record carries the owner's outcome and date. If the outcome is approved with corrections, the changed values in REL-307, REL-308 or the catalogue are linked and either a second sample or a written owner waiver is recorded.

**External decisions and dependencies**

- Owner approves spending on the sample and holds a live supplier account with a payment method (REL-004b).
- D6 and D7 confirmed, and the exact 30 × 40 cm SKU verified by a sandbox lookup in REL-004a; the SKU code is unverified today (grade B).
- Owner sets the trim and scale tolerance before measuring.
- Lead time is days to weeks, so the order is placed as soon as REL-307 can produce the two files.

**Design** none

**Evidence** Supplier research, grade B (search excerpts; the review could not re-check any of it): Prodigi adds bleed automatically, offers fill, fit and stretch sizing, accepts JPG, PNG and PDF, and ships larger prints rolled; sRGB advice is first-party for another supplier only. The research review states that automatic bleed determines the master size and needs a direct read. The 5 mm safe margin and the pixel sizes are this project's own figures (arithmetic re-computed in the review). Plan critique: the sample is the only check of paper, colour and trim that REL-401, REL-307 and REL-308 are built on, and it has a long lead time.

**Notes** The catalogue gate (two columns and one variable) is the smallest mechanism that makes owner approval testable; it adds no screen. The plan says one print; this spec sends two files in one order (the synthetic artwork and a calibration sheet of the same size) because the artwork alone cannot show trim loss or scale. If the owner wants exactly one sheet, send the calibration sheet with the artwork placed inside the safe area. The critique also proposed replacing the hand-placed sample with one internal live order through the pipeline when the supplier sandbox does not advance orders; that needs REL-502b, which is not a dependency here, so it is specified as an optional second run.

### REL-505 · Order notices beyond receipt and shipped: in production, delivered or delivery check, and issue

**Priority** P1 · **Owners** API · **Depends on** REL-503

After the P0 slice a buyer gets a receipt (REL-405) and a shipped mail with a carrier link, and nothing else; no mail channel exists in the codebase today. Done means the buyer is told once when production starts, once when the print is delivered (or, when the supplier gives no delivered signal, asked once after the latest estimate whether it arrived), once when an issue needs their action and once when a reprint starts. Each notice is written to an outbox in the same D1 batch as the state change that causes it, so duplicate or out-of-order supplier callbacks cannot send it twice, and no notice carries artwork inputs.

**Routes**

- /orders/view/ (existing order page from REL-504; every notice links here through the REL-405 status link, exchanged by POST and stripped from the URL)

**Files and components**

- workers/api/src/notify/outbox.ts (new: `notificationStatement(order, kind, dedupeKey)` for the caller's batch; `drainOutbox(env, now)` with claim, send, mark)
- workers/api/src/notify/kinds.ts (new: kind -> template, dedupe-key rule, stale limit)
- Templates, text and HTML, in the REL-110 template directory: `order_in_production`, `order_delivered`, `order_delivery_check`, `order_issue_action_needed`, `order_reprint_started`
- Order transition helper from REL-400 (path as that issue defines it): add the outbox statement to the batches for in production, delivered, needs attention and reprint job created
- Order workflow notify step (REL-503) and the 5-minute sweeper (REL-407a): both call `drainOutbox`
- workers/api/src/index.ts (no new route)
- Reused: mail adapter, mock transport and suppression list (REL-110); status link token and POST exchange (REL-405); monotonic status guard (REL-503); guarded single-batch write (`workers/api/src/db/tokens.ts:153-245`)

**API contract**

- none public. Internal: POST /v1/admin/orders/:id/actions with action `resend_mail` (REL-509) — operator role — {mail_kind, reason, idempotency_key} — inserts a new outbox row with dedupe key `resend:{audit_id}` — errors as defined in REL-509

**Data contract**

- `notifications`(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), kind TEXT NOT NULL CHECK (kind IN ('order_in_production','order_delivered','order_delivery_check','order_issue_action_needed','order_reprint_started')), dedupe_key TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK (state IN ('pending','sending','sent','failed','suppressed')), attempts INTEGER NOT NULL DEFAULT 0, send_after INTEGER, created_at INTEGER NOT NULL, sent_at INTEGER, provider_message_id TEXT, last_error TEXT). Index on (state, send_after).
- Dedupe keys: `{order_id}:order_in_production:{job_seq}`; `{order_id}:order_delivered`; `{order_id}:order_delivery_check`; `{order_id}:order_issue_action_needed:{issue_id}`; `{order_id}:order_reprint_started:{job_seq}`. Insert is `INSERT … ON CONFLICT(dedupe_key) DO NOTHING` inside the transition batch.
- Claim before send: `UPDATE notifications SET state='sending', attempts=attempts+1 WHERE id=? AND state='pending'`; only the caller that changes one row sends. A row stuck in `sending` longer than 10 minutes returns to `pending`. Delivery to the mail provider is at-least-once: a crash after the provider accepted and before `sent` can produce one duplicate.
- Retries: up to 5 attempts with backoff, then `failed` and counter `notification_failed` for REL-604b. A row older than 24 hours past its `send_after` is set to `suppressed` with reason stale, so a late drain never announces old news. A recipient on the REL-110 suppression list gives `suppressed`.
- `order_delivered` is sent only on a delivered status from the supplier or carrier. Without one, `order_delivery_check` is scheduled at the latest delivery estimate plus `DELIVERY_CHECK_DELAY_DAYS` and says the print should have arrived, labelled as an estimate, with a link to report a problem. It is cancelled if a delivered status arrives or the order is cancelled, refunded or needs attention.
- Template content: order number, generic item name and size, one status sentence, the status link, the support address. Never: an image or attachment, the piece title, the kept or preview number, the window or any date derived from data, a full address, the carrier link (shipped mail only).
- Recipient: the order contact email. After account deletion with a live order (REL-309) notices still go there until the contact is erased.
- Vars: `DELIVERY_CHECK_DELAY_DAYS`, `NOTIFY_KINDS_DISABLED`. No new secret.
- Never logged: recipient address, message body. Logs carry notification id, kind and state.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_notifications_outbox.sql`: creates `notifications` and its index. Down script drops the table. If REL-405 or REL-503 already ships an outbox table, this migration only adds the five kinds to its CHECK and no second table is created.

**Rollback** List a kind in `NOTIFY_KINDS_DISABLED`: the transition still writes the row and the drain marks it `suppressed`, so order state is unaffected. Removing the feature is the down script plus removal of the outbox statements from the transition batches. Receipt and shipped mail are owned by P0 issues and keep working.

**Acceptance tests**

- Integration (mock mail, mock supplier script): an order advanced paid -> in production -> shipped -> delivered produces exactly one `order_in_production` and one `order_delivered` in the mock transport, besides the receipt and shipped mail, in that order. Fails today: no notice exists.
- Integration: the script sends the in-production callback twice and a shipped callback before it; still exactly one of each notice, and no in-production notice is sent after shipped.
- Fault injection: stop the Worker after the transition batch and before the send; the sweeper drains the pending row and one mail is sent. Stop it after the mock transport accepted and before `sent`: the row ends `sent` and the transport holds at most two messages.
- Integration with an injected clock: with no delivered status, at the latest estimate plus the delay one `order_delivery_check` is sent, its text says the date is an estimate, and it links to report a problem; it is not sent when a delivered status arrived first or the order needs attention.
- Integration (mock supplier address problem): one `order_issue_action_needed` is sent; following its link (Playwright) lands on the order page `attention` variant after the POST exchange with no token left in the URL. A reprint job (seq 2) sends one `order_reprint_started` and later its own in-production notice once.
- Leak test (REL-510a harness): all five templates rendered for the sentinel order contain no sentinel value, no kept or preview number, no piece title, no full address, no image tag and no attachment; each has a text and an HTML part.
- Integration: the mock transport fails five times; the row ends `failed`, the alert mock receives `notification_failed`, and the order status is unchanged. A recipient on the suppression list gives `suppressed` and no send.

**External decisions and dependencies**

- Sending domain and provider from REL-110 (owner).
- REL-004a records whether the chosen supplier emits a delivered status and whether its sandbox advances orders. For Prodigi no delivered event was found (grade B, not re-checked), so the delivery-check path is the default for the first supplier.
- Owner sets `DELIVERY_CHECK_DELAY_DAYS`; counsel reviews the wording of the issue notices (REL-004c).

**Design** B5: order (production, delivered, attention, reprint) — the screens the notices link to; the mail templates have no board

**Evidence** Codebase audit: no email channel, template or address column exists; the only outbound alert is the ops Slack webhook. Plan critique: shipped mail belongs to P0, this issue covers the rest; callbacks are a poke followed by a re-fetch with a monotonic guard, deduped per job and stage. Supplier research: delivered event missing for the provisional supplier (grade B). Mailbox-provider rule that one-click unsubscribe applies to marketing mail only: grade B. D1 `batch()` as one transaction: grade A (Cloudflare docs through the docs search tool).

**Notes** Cancel and refund notices are part of REL-406 and REL-410 (customer notice in their contracts). If those issues do not send them, add the kinds `order_cancelled`, `refund_issued` and `refund_failed` to this outbox rather than building a second path. Analytics events `order_delivered` and `order_issue` are emitted at the state transition by the REL-604a emitter, not by the mail path.

### REL-507 · Returns, damage report with photos, and support intake at `/support/`

**Priority** P1 · **Owners** WEB, API · **Depends on** REL-504, REL-408

The P0 slice lets a buyer press Report a problem on the order page (REL-504), which creates an issue row for operations, but there is no place to attach photos of damage, no returns path that states the policy, and no way to ask for help without an order; `contact/index.html` offers an email link only. Done means `/support/` takes a reason, a description and up to four photos for an order the visitor can access, or a general question with an email, tells the person what happens next under the published policy (REL-408), and puts the request in the operations queue where it is resolved by reprint or refund through existing actions. Photos are stored privately with location and other metadata removed.

**Routes**

- /support/ (new; `noindex`; added to the REL-607a path list for CSP and no-referrer; no wallet bundle)
- /orders/view/ (existing; Report a problem opens `/support/` with the order preselected)
- /contact/ (existing; gains a pointer to `/support/` for order problems)
- Footer (`_includes/ga/footer.html`): Support link

**Files and components**

- workers/api/src/support/handlers.ts (new: create request, upload photo, read own request)
- workers/api/src/support/photos.ts (new: type check by magic bytes; removes JPEG APP1, APP13 and COM segments and PNG text and eXIf chunks; size cap enforced on the stream before buffering)
- workers/api/src/db/support.ts (new)
- workers/api/src/index.ts (routes; Origin check)
- workers/api/client/support.ts (new) -> assets/js/ga-support.js; `build:support` in `workers/api/package.json`. The client redraws each photo to a canvas, scales the long side to at most 2400 px and re-encodes to JPEG before upload
- support/index.html (new), contact/index.html, _includes/ga/footer.html
- Mail template `support_received` (text and HTML; reference and next steps; does not repeat the description)
- Operations side: order-bound requests attach to the `order_issues` row from REL-504 so the existing queue (REL-506a, later REL-509) shows them; photo read route for operators
- Reused: private owner-checked R2 read with `Cache-Control: private` (`workers/api/src/datasets/handlers.ts:512-533`); order grant from REL-405; Turnstile check from REL-102 for the form without a session; reprint as job 2 (REL-506a) and refund (REL-410) as the only resolutions that move money or production; mask helpers from REL-105

**API contract**

- POST /v1/support/uploads — consumer session that can access the named order (owner session or order grant); Origin check — raw body `image/jpeg` or `image/png`, at most 8 MB, header `X-Order-Ref` — 201 {photo_id} — 401 unauthenticated; 404 not_found (order unknown or not accessible, one body); 413 too_large (rejected from Content-Length or when the stream passes the cap); 415 unsupported_type (decided by magic bytes); 429 rate_limited
- POST /v1/support/requests — with an order: consumer session that can access it; without an order: public with Turnstile (action `support_request`) and an email; Origin check — {category: damaged|wrong_item|not_arrived|quality|return|order_question|privacy|other, order_ref?, description (1 to 2000 characters), contact_email?, photo_ids? (at most 4, uploaded by this session for this order), idempotency_key, turnstile_token?} — 201 {request_ref, policy: within_window|outside_window|not_applicable, next_steps[], reply_within_days}; replay returns the same body — 400 invalid_input; 401 or 404 as above; 403 turnstile_failed; 409 photo_not_yours; 429 rate_limited
- GET /v1/support/requests/:ref — session that created it or can access its order — no body — 200 {request_ref, category, state: received|in_review|resolved|closed, resolution?: reprint|refund|none, created_at} with no internal notes; `Cache-Control: private, no-store` — 404 not_found
- GET /v1/admin/support/:ref/photos/:n — operator role (REL-509 `requireOperator`; before REL-509 ships, not mounted) — no body — 200 image bytes; `Cache-Control: private, no-store` — 404 not_found

**Data contract**

- `support_requests`(id TEXT PRIMARY KEY, ref TEXT NOT NULL UNIQUE /* random, shown to the person */, account_id TEXT, order_id TEXT, order_issue_id TEXT, category TEXT NOT NULL CHECK (category IN ('damaged','wrong_item','not_arrived','quality','return','order_question','privacy','other')), description TEXT NOT NULL, contact_email TEXT, policy_flag TEXT NOT NULL CHECK (policy_flag IN ('within_window','outside_window','not_applicable')), state TEXT NOT NULL CHECK (state IN ('received','in_review','resolved','closed')), resolution TEXT CHECK (resolution IN ('reprint','refund','none')), idempotency_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, resolved_at INTEGER, photos_delete_after INTEGER). Indexes on (order_id) and (state, created_at).
- `support_photos`(id TEXT PRIMARY KEY, request_id TEXT REFERENCES support_requests(id), order_id TEXT NOT NULL, uploader_session_hash TEXT NOT NULL, r2_key TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL, deleted_at INTEGER).
- R2, private consumer bucket: `support/{photo_id}.jpg` or `.png`; random ids; never under the public `captures/` allow-list (`workers/api/src/projects/studio.ts:346-351`). An upload not attached to a request within 24 hours is purged.
- Retention: photos are deleted `SUPPORT_PHOTO_RETENTION_DAYS` after the request is resolved, by the REL-309 retention job, with a ledger row. Requests of a deleted account are deleted with it unless an open dispute needs them (counsel).
- Policy inputs read from the REL-408 policy configuration: damage claim window in days, whether returns are accepted, reply time. `policy_flag` compares the delivered date with the window. A request outside the window is still accepted and marked; the page says what applies and makes no promise.
- Idempotency key scope: `support:{session or email hmac}:{client_key}` in `support_requests.idempotency_key`.
- Never logged, alerted or sent to analytics: the description, photo bytes, the contact email. The analytics event is `order_issue` with the category only.
- Vars: `SUPPORT_INTAKE_ENABLED`, `SUPPORT_PHOTO_RETENTION_DAYS`. No new secret.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_support_intake.sql`: creates `support_requests` and `support_photos` with their indexes. Down script exports open requests to `ops/support-export/` in the private bucket, drops both tables, and the `support/` prefix is purged by a listed command.

**Rollback** Unset `SUPPORT_INTAKE_ENABLED`: the three routes return 404, `/support/` shows the support address, and Report a problem on the order page falls back to the P0 behaviour from REL-504 without photos. Then run the down script.

**Acceptance tests**

- Playwright, keyboard only, at 1440, 390 and 320 with touch in Chromium and WebKit: from a synthetic delivered order choose Report a problem, select Arrived damaged, type a description, attach two generated JPEGs, submit; the confirmation shows a reference and next steps, focus is on its heading, progress and result are announced in `role=status`, errors in `role=alert`; no horizontal scroll at 320. Fails today: `/support/` does not exist.
- Integration with fake payment and supplier clients: the request appears on the order's issue with its category and photo count; resolving it by reprint creates exactly one job with seq 2; resolving another by refund creates exactly one refund row.
- Unit plus integration: upload a generated JPEG that carries EXIF GPS, an XMP block and a comment `SENTINEL-GPS`; the stored object has no APP1, APP13 or COM segment and does not contain the sentinel; the same for a PNG with text and eXIf chunks.
- Integration: a second session gets 404 on the request and on its photos; a photo id from another session gives 409 photo_not_yours; no photo is reachable through `/v1/captures/`.
- Integration: a fifth photo is rejected with 400; a 9 MB body is rejected with 413 and the handler read no more than the cap plus one chunk; an HTML file named `.jpg` is rejected with 415.
- Integration (mock mail): the same idempotency key submitted twice gives one request row and one `support_received` message.
- Integration with an injected clock: an order delivered 40 days ago with a 14-day window gives `policy: outside_window`, the page states what applies, and no reprint or refund is created automatically.
- Integration plus leak test: a general question with a valid mock Turnstile token and an email is stored with no order, and the response is identical whether or not that email has an account; a sentinel placed in the description appears in no log, alert or analytics capture.

**External decisions and dependencies**

- REL-408 publishes the returns stance, the damage claim window, who pays for a reprint and the reply time; none has an engineering default.
- Owner names the support mailbox and who answers it (listed in the plan as an open owner item).
- Counsel reviews the returns wording and the statutory-rights sentence (REL-004c); legal claims are grade C.
- REL-004a reads the supplier's claim rules. The research found 14 days from delivery in the terms and 30 days in the help centre for the provisional supplier (grade B, conflicting, not re-checked); our window must be shorter than whichever is true.
- Owner sets `SUPPORT_PHOTO_RETENTION_DAYS`; D12 does not list support photos.

**Design** B5: problem (entered from order)

**Evidence** Routes audit: `/contact/` has email, GitHub and Discord links only, no form and no support path; no support, returns or terms route exists. Plan critique: P0 has a Report a problem action creating `order_issues`; customer-facing returns, damage and intake stay P1 here. Backend audit: per-handler size limits run after the full body parse (`workers/api/src/datasets/handlers.ts:259-275`), which this spec avoids; the private R2 proxy pattern is reusable. Supplier claim windows: grade B.

**Notes** Photos are cleaned in two places on purpose: the browser re-encodes, and the server removes metadata segments without decoding, so the result does not depend on an image service. HEIC files are accepted only when the browser can decode them to a canvas; otherwise the page asks for a JPEG or PNG. Operator views and audited resolution actions belong to REL-509, which is not a listed dependency; until it ships, operations resolve order-bound requests through the minimal exception path of REL-506a.

### REL-508 · Certificate registry and privacy-safe lookup: no dates, values, numbers or device names

**Priority** P1 · **Owners** API, WEB · **Depends on** REL-400

Today `/verify/` runs no request and always shows No certificate found (`verify/index.html:13,18`), while its example certificate lists a number, a window, a content address and a token. After REL-202 the page says certificates are not issued yet. Done means each shipped order gets one certificate with a random id, and anyone holding that id can confirm at `/verify/` that it was issued for a print of a given specification in a given month, with an optional title the owner chose to make public. The lookup reads one table that contains nothing derived from the signal, so it cannot return a date of the window, a measured value, a kept or preview number, a file hash or a device name.

**Routes**

- /verify/ (existing; rewritten: real lookup with states default, found, notfound, notissued; example certificate reduced to the allowed fields)
- /orders/view/ (existing order page from REL-504: shows the certificate id and the control for the public title)

**Files and components**

- workers/api/src/certificates/handlers.ts (new: public lookup, owner read and title update)
- workers/api/src/certificates/issue.ts (new: `certificateStatement(order, snapshot)` added to the shipped transition batch; `newCertificateId()` from `crypto.getRandomValues`)
- workers/api/src/db/certificates.ts (new; the lookup query selects named columns from `certificates` only and joins nothing)
- Order transition helper from REL-400 (path as that issue defines it): add the certificate statement to the first shipped transition of job seq 1 and a revoke statement to the refunded-after-shipment transition
- workers/api/src/index.ts (routes; Origin check on the title update)
- workers/api/client/verify.ts (new) -> assets/js/ga-verify.js; `build:verify` in `workers/api/package.json`
- verify/index.html (remove the inline `onsubmit`; live region for the result; example block limited to title, edition, print specification and order month)
- docs/release/leak-scan-register.md (add the lookup response and `/verify/`)
- Reused: per-IP throttle `workers/api/src/lib/rateLimit.ts:15-36`; immutable `order_snapshots` as the only source of the print specification; retired-phrase test from REL-202

**API contract**

- POST /v1/certificates/lookup — public; rate limited per IP — {id} — 200 {status:'valid', certificate_id, title, edition:'1 of 1', product:{name, size_label, paper}, order_month:'YYYY-MM'}; 200 {status:'revoked', certificate_id} with no other field; 200 {status:'example'} for the reserved `GA-EXAMPLE-C-` ids; `Cache-Control: no-store` — 404 not_found with one body for unknown and malformed ids; 429 rate_limited. The id travels in the body, never in the path or query, so it does not reach access lines.
- GET /v1/certificates/status — public — no body — 200 {issuing: true|false} from `CERTIFICATES_ENABLED`; the page shows the `notissued` state when false — none
- GET /v1/orders/:id/certificate — owner session or order grant — no body — 200 {certificate_id, status, public_title, issued_at} — 404 not_found (no access, or not issued yet)
- PATCH /v1/orders/:id/certificate — owner member session; Origin check — {public_title: string up to 60 characters, or null} — 200 {certificate_id, public_title} — 404 not_found; 400 invalid_title (control characters, markup, longer than 60); 409 revoked

**Data contract**

- `certificates`(id TEXT PRIMARY KEY /* 'GA-C-' plus 16 Crockford base32 characters from a CSPRNG plus one check character */, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id), product_name TEXT NOT NULL, size_label TEXT NOT NULL, paper TEXT NOT NULL, order_month TEXT NOT NULL /* UTC month of payment, 'YYYY-MM' */, public_title TEXT, status TEXT NOT NULL CHECK (status IN ('valid','revoked')), issued_at INTEGER NOT NULL, revoked_at INTEGER, revoked_reason TEXT /* internal, never returned */).
- The table has no piece id, account id, kept number, preview number, master hash, window, signal kind, source class, device or provider column. The specification fields are copied from `order_snapshots` at issue.
- The id is random and is not a function of the order id, the piece, the recipe or any hash. Ids starting `GA-EXAMPLE-C-` are reserved for labelled examples and never issued.
- Issue: `INSERT … ON CONFLICT(order_id) DO NOTHING` in the same batch as the first shipped transition, so repeated shipment callbacks give one certificate. A reprint keeps the same certificate.
- Revoke: set in the same batch as a full refund after shipment; an operator revoke is an audited REL-509 action (target kind `certificate`).
- Title: NULL by default, shown as Untitled piece. The owner opts in on the order page, which states that anyone with the id can read it and asks not to include dates or readings. Account deletion (REL-309) sets it back to NULL; the certificate stays valid.
- Limits: 30 lookups per IP per 10 minutes (default proposed here).
- Vars: `CERTIFICATES_ENABLED`. No secret.
- Never logged or sent to analytics: the certificate id and the title.

**Migration** New consumer migration `workers/api/migrations-consumer/NNNN_certificates.sql`: creates `certificates`. Down script drops it after exporting issued rows to `ops/certificates-export/` in the private bucket. Static change: `verify/index.html` loses the example rows Number, Window, Rendered by, Artwork, Token and Made by.

**Rollback** Set `CERTIFICATES_ENABLED` off: the issue statement is skipped, `/verify/` shows the REL-202 not-issued text, and lookups return 404. Once a real certificate has been issued the table is kept and rollback is the flag alone, because dropping it would invalidate ids buyers already hold.

**Acceptance tests**

- Integration (mock supplier script): a synthetic order driven to shipped has exactly one `certificates` row; a repeated shipment callback leaves one; with a stubbed random source the id depends only on the random bytes, and two orders made from the same recipe get different ids. Fails today: no registry exists.
- Leak test (REL-510a harness, sentinel order): the lookup response has exactly the keys status, certificate_id, title, edition, product, order_month; neither it nor the rendered `/verify/` page contains a sentinel value, the window date, a device label, the kept number, the preview number, the master sha256, the order number, a piece id, an email, a name or a country.
- Integration: an unknown id and a malformed id return byte-identical 404 bodies; a revoked certificate returns only status and id.
- Integration: the 31st lookup from one IP within 10 minutes returns 429; the captured logs of the run contain no certificate id.
- Integration: the title defaults to Untitled piece; after the owner sets a public title the lookup returns it; another account's PATCH returns 404; after the account is deleted the title is Untitled piece again and the status is still valid.
- Signed fixture against the stubbed payment client: a full refund after shipment sets the certificate to revoked in the same batch.
- Playwright, keyboard only, at 1440, 390 and 320: on `/verify/` enter an issued id and get the found state announced in a live region; an unknown id gives notfound; with `CERTIFICATES_ENABLED` off the page shows notissued; the reserved example id shows the labelled example. Today the page makes no request and always answers No certificate found.
- Static test (extends the REL-202 retired-phrase test): `verify/index.html` no longer contains the rows Number, Window, content address or Token, nor the sentence that anyone with the certificate ID can verify it.

**External decisions and dependencies**

- Counsel (REL-004c) approves what the page claims. A lookup confirms that an id was issued for a print of a given specification; it does not prove a physical object is genuine.
- Owner decides whether the certificate id is printed on a packing slip or insert. Default here: not printed, shown on the order page only. Supplier insert options are grade B.
- Owner confirms that consumer certificates have no token or on-chain record in this release (privacy research default, grade C for its legal basis).

**Design** B5: certificate

**Evidence** Journey and routes audits: `/verify/` uses an inline handler that unhides a fixed notice and makes no network call; its copy claims anyone can verify a certificate. Backend audit: no consumer certificate registry; `mints`, `frozen_versions` and `derivations.feature_digest` are maker-side provenance only. Plan critique (privacy): seed, digest and preview number must never appear on a certificate; data-derived hashes are not anonymous identifiers (legal basis grade C; applied here as a design rule). Design brief: a certificate shows title, edition of one, print specification and order month.

**Notes** The brief shows a title on the certificate. A title typed by the owner can itself describe a date or a reading, and digits cannot simply be banned because the project's own example title contains them; this spec makes the public title opt-in with a warning and leaves the residual risk to the owner's choice. Certificates are issued at the first shipment rather than at payment so a cancelled order never has one. Receipts and notices do not mention a certificate until this issue ships (REL-202 rule).

### REL-213 · Provider verification approved (external)

**Priority** P1 · **Owners** OWNER · **Depends on** REL-212, REL-205, REL-207

Today no Google Cloud project, consent screen or verification request exists for this product, and until one is approved connect can only run in Testing status for accounts listed by hand (grade B). This issue tracks the external approval that REL-212 submits: Google's verification of the production client for the three read-only scopes and the security assessment that goes with restricted scopes. Done means the approval and the assessment letter are on file with a renewal date, the production consent screen is published, connect is switched from invite-only to open by one configuration change, and gate G9b is closed.

**Routes**

- /make/ (the INVITE-ONLY PREVIEW tag and the invite screen are switched off by configuration)
- /privacy/ and the consumer health data policy page from REL-202 (the disclosure and Limited Use statement that the submission cites must stay published)

**Files and components**

- docs/release/provider-verification.md (new): submission date, case reference, scopes submitted, assessor, approval date, assessment letter date, renewal date; no secrets
- workers/api/config/provider-verification.json (new): machine-readable {provider, scopes[], approved_at, assessment_valid_until}
- workers/api/wrangler.toml: CONNECT_GOOGLE_HEALTH_MODE under [env.production.vars], changed from invite_only to open after approval
- workers/api/src/connect/providers/googleHealth.ts: reads the mode (built in REL-204)
- workers/api/test/connect.verification.test.mjs (new): configuration guard and renewal check
- .github/workflows/worker-api.yml: run the guard in CI
- REL-604a alert plumbing: renewal reminder

**API contract**

- No new endpoint. GET /v1/connect — REL-203 — reports access "open" for google_health after the switch, and GET /v1/connect/google_health/start no longer returns 403 connect_invite_required

**Data contract**

- Var CONNECT_GOOGLE_HEALTH_MODE: invite_only | open, per environment
- Record file fields as listed under components; the scope list in the record must equal the scopes in the provider descriptor
- Evidence kept by the owner outside the repository: Google's approval message and the assessor's letter
- connect_invites rows stay after the switch and are ignored in open mode

**Migration** None. No schema change.

**Rollback** Set CONNECT_GOOGLE_HEALTH_MODE back to invite_only and deploy; the tag and the invite screen return. If Google suspends the client or the assessment lapses, also unset GOOGLE_HEALTH_CLIENT_ID so connect returns 503 and import remains the only path.

**Acceptance tests**

- Mode switch (unit with the mock token endpoint; fails today because no connect route or mode exists): with mode open, start succeeds for an account without an invite and GET /v1/connect reports access open; with mode invite_only the same account gets 403 connect_invite_required
- Configuration guard (CI test): the build fails if the production mode is open while provider-verification.json has no approved_at, or its assessment_valid_until is in the past, or its scope list differs from the provider descriptor
- Open mode in the page (Playwright, mock provider with mode open): the Connect card has no INVITE-ONLY PREVIEW tag, the invite screen is never shown, and the REL-202 copy test passes
- Rollback path (Playwright, mode invite_only): the tag and the invite screen are shown again and the granted path still works for an invited synthetic account
- Disclosure present (Jekyll build test): the consumer health data policy page contains the Limited Use statement and the in-product disclosure block that the submission cites, and the leaving screen lists exactly the scopes in the record
- Renewal reminder (unit with a fake clock): the scheduled check raises the REL-604a alert 60 days before assessment_valid_until and again when it has passed
- Manual, OWNER: docs/release/provider-verification.md is complete, the approval and the assessment letter are filed, and the production consent screen is published; G9b is marked closed

**External decisions and dependencies**

- Budget and timing for Google verification and the security assessment (no engineering default in the plan)
- Owner choice at release: ship import plus invite-only connect, or wait for this approval
- Exit rule from REL-212: if Google refuses a paid print for the same user or sending the image to a printer, Slice B leaves the release and this issue is closed as not pursued
- Annual renewal of the security assessment needs a named owner

**Design** none

**Evidence** All grade B (search excerpts of Google pages, not read in full): Health API scopes are Restricted; an unverified app is limited to 100 manually listed test users; public use needs Trust and Safety verification and a third-party security assessment repeated every 12 months, with assessor fees of 500 to 4,500 USD and 2 to 6 weeks; verification itself "can take several days". No end-to-end lead time is documented; 6 to 10 weeks or more is an inference. Grade C: every reading of the terms, including whether derived artwork and a print supplier are acceptable. Rests on critic findings coverage 2, ordering 8, privacy 2 and privacy 8.

**Notes** The critic proposed that this issue hold the submission; the approved plan puts the submission in REL-212 and makes this issue the approval, which is kept. It depends on REL-205 and REL-207 because the reviewer needs the built connect, disconnect and deletion flows. The owner column is OWNER only, yet the mode switch is a configuration change and deploy that API or OPS must make. This is likely the longest lead item for public connect and none of its timings are confirmed, so the plan's option to release with invite-only connect should be treated as the expected case. Whether the browser-direct design removes the security assessment requirement is unverified; assume it applies.

## P2

| ID | P | Title | Depends | Owners | Design |
|---|---|---|---|---|---|
| REL-104 | P2 | Passkeys: optional enrolment after email verification, and passkey sign-in | REL-101, REL-103, REL-109 | API, WEB | B1: passkey |
| REL-409 | P2 | Multi-item cart: several approved proofs in one quote, one payment and one supplier order | REL-400, REL-402, REL-403, REL-404, REL-410, REL-502b | API, WEB | none (no cart screen is drawn; the nearest screens are B4: details, quote and B5: order) |
| REL-412 | P2 | Second print size: one more catalogue variant with its own master, proof and sample print | REL-005, REL-307, REL-308, REL-401, REL-411, REL-502a | API, WEB, OPS, OWNER | B4: option, placement, proof (the option screen draws one print today; a second card is needed) |
| REL-108 | P2 | Link a wallet to a consumer account (association only, no maker rights) | REL-101, REL-109, REL-607a | API, WEB | none (wallets are drawn only on B1: makers; the nearest account screen is B1: account) |
| REL-210 | P2 | Native companion decision: stay web and import, or build an iOS or Android reader | REL-201, REL-209b | OWNER, WEB | none |
| REL-211 | P2 | Second provider or aggregator: re-verified choice, then one more adapter on the connect framework | REL-201, REL-203, REL-204, REL-205, REL-207, REL-212 | OWNER, COUNSEL, API, WEB | B2: leaving, returning, windows, connections, receipt (copy names the new account where the person must act) |
| REL-310 | P2 | Self-serve export of a member's own data | REL-109, REL-110, REL-305, REL-309, REL-400 | API, WEB | B1: privacy (the consent list and delete controls are drawn; the export block is not and needs a frame) |
| REL-601 | P2 | Fix orphan routes, Studio links, routes served with a 404 status, and missing profile pages | REL-001, REL-003, REL-107 | WEB | none (existing maker pages; no release board covers them) |
| REL-603 | P2 | Mobile performance budget, measured in CI | REL-003, REL-202, REL-607a | WEB | Sheets: Release Boards B (the 390 and 320 frames are the reference layouts) |
| REL-606 | P2 | Maker-side access hardening: admin by user id, origin checks, session revocation, safe URL import, rate limits | REL-003, REL-101, REL-509 | API, OPS | none |
| REL-607b | P2 | Content Security Policy and security headers on the rest of the site | REL-003, REL-202, REL-607a | WEB, API | none |
| REL-610 | P2 | Maker defects found in passing: render output not readable, token purchase claim and credit split, wrong status on a reverted transaction, missing OG image | REL-003 | API, WEB | none |
| REL-611 | P2 | Docs and deploy-path cleanup: one documented way to build, deploy and roll back | REL-002, REL-609 | OPS, WEB | none |

### REL-104 · Passkeys: optional enrolment after email verification, and passkey sign-in

**Priority** P2 · **Owners** API, WEB · **Depends on** REL-101, REL-103, REL-109

After REL-103 a consumer signs in with an emailed 6-digit code only, which the identity research rates as low assurance (grade B), and a grep of `workers/api/src`, `workers/api/client` and `workers/api/migrations` finds no passkey or WebAuthn code (backend audit, read from source). Done means a member can add one or more passkeys on `/account/`, sign in with one through browser autofill, and remove one. The email code stays the recovery path and a passkey is never required to keep, pay or track.

**Routes**

- /account/ (sign-in field with passkey autofill; optional prompt after email verification; passkey list with add and remove)

**Files and components**

- workers/api/src/auth/passkey.ts (new; handlers, next to the consumer auth handlers from REL-101 and REL-103)
- workers/api/src/index.ts (mount the six routes behind `requireConsumer` and the REL-101 Origin check)
- workers/api/src/types.ts and workers/api/wrangler.toml (vars `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS`, flag `PASSKEYS_ENABLED`)
- account/index.html and the `/account/` client bundle added by REL-109 under workers/api/client/ (prompt, list, `autocomplete="username webauthn"` on the email field, conditional mediation behind feature detection)
- workers/api/package.json (`@simplewebauthn/server`, `@simplewebauthn/browser`)
- workers/api/test/passkey.test.mjs (new) and workers/api/scripts/smoke_api.mjs (new cases)
- Reuse: session issue and rotation from REL-101; guest-upgrade rule from REL-103; `checkRateLimit` in workers/api/src/lib/rateLimit.ts for throttling only

**API contract**

- POST /v1/auth/passkey/register/options — consumer cookie `__Host-ga_c`, member only, Origin check — no body — 200 creation options (random `webauthn_user_id`, `excludeCredentials` with the account's own credentials, resident key required), `Cache-Control: no-store` — 401 no session; 403 `member_required` for a guest; 404 when the flag is off; 429
- POST /v1/auth/passkey/register/verify — same auth — `{response}` (attestation JSON), optional `label` — 201 `{id, label, device_type, backed_up, created_at}` — 400 `challenge_expired`; 400 `verification_failed`; 409 `credential_exists`; 409 `passkey_limit` (10 per account)
- POST /v1/auth/passkey/login/options — public, Origin check, IP rate limit — no body — 200 request options with an empty `allowCredentials` list (so the response is the same for every visitor) and a 5-minute HttpOnly challenge cookie `__Host-ga_pk` — 429
- POST /v1/auth/passkey/login/verify — public, needs the challenge cookie — `{response}` (assertion JSON) — 200 `{account:{id, kind}}`, a new session id in `__Host-ga_c`, the guest session's drafts attached under the REL-103 upgrade rule — 401 `passkey_failed` with one identical body for unknown credential, bad signature, counter regression and expired challenge; 429
- GET /v1/auth/passkeys — member session — no body — 200 `{passkeys:[{id, label, device_type, backed_up, created_at, last_used_at}]}` — 401
- DELETE /v1/auth/passkeys/:id — member session, Origin check, session created or re-verified by email code in the last 10 minutes — no body — 204 — 401; 403 `reauth_required`; 404 when the id belongs to another account

**Data contract**

- Consumer D1 (EU, REL-002) `passkey_credentials(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, identity_id TEXT NOT NULL UNIQUE REFERENCES identities(id) ON DELETE CASCADE, public_key BLOB NOT NULL, webauthn_user_id TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, device_type TEXT, backed_up INTEGER, transports TEXT, label TEXT, created_at INTEGER NOT NULL, last_used_at INTEGER)`; index on `account_id`
- The credential id (base64url) is stored as `identities.subject` with `type='passkey'`; REL-101 already makes `subject` UNIQUE, which is the duplicate-credential guard
- Consumer D1 `auth_challenges(id_hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('passkey_register','passkey_login')), session_id_hash TEXT, expires_at INTEGER NOT NULL)`; a challenge is consumed with one `DELETE … RETURNING`, so it is single-use. D1 is used because KV reads are eventually consistent
- Vars: `WEBAUTHN_RP_ID` (`generatedart.com`), `WEBAUTHN_ORIGINS` (site origins per environment). No new secret
- Never logged, stored in analytics or sent to the error reporter: challenge, attestation or assertion payload, public key, full credential id. The only analytics event is `account_upgraded` with method `passkey`

**Migration** One new migration in the consumer migration set created by REL-002 that creates `passkey_credentials` and `auth_challenges`. Down path: drop both tables and delete `identities` rows where `type='passkey'`. The maker database and migrations 0001-0021 are not touched.

**Rollback** Unset `PASSKEYS_ENABLED`: the register and login routes return 404 and the client hides the prompt and the autofill hint; email-code sign-in is unaffected. If the tables must go, run the down migration; affected members sign in by email code and can enrol again later.

**Acceptance tests**

- Playwright, Chromium with a CDP virtual authenticator, synthetic account `visitor@example.com`, mock mail transport: verify the email code, accept the prompt, sign out, sign in with the passkey; `/account/` lists the same kept synthetic piece
- Integration against `wrangler dev`: posting the same `login/verify` body a second time returns 401 `passkey_failed` and sets no session cookie (challenge is single-use)
- Integration: registration options issued to session A and posted to `register/verify` with session B's cookie return 400 `challenge_expired` and insert no row
- Integration: an assertion whose counter is lower than the stored non-zero counter returns 401; the response bodies for an unknown credential and for a bad signature are byte-identical
- Integration: a guest session gets 403 `member_required` on `register/options`; a consumer session created by passkey gets 401 on the maker route `GET /v1/projects/mine`
- Unit test executed in the workerd runtime: `@simplewebauthn/server` verifies one recorded synthetic registration and one assertion (this guards the grade-B claim that the library runs on Workers)
- Playwright keyboard-only at 390 and 320 px: the prompt is dismissed with 'Not now', focus returns to the account heading, the prompt does not reappear in that session, and email-code sign-in still completes
- Leak scan (REL-510a harness): no challenge, credential id or public key appears in access logs, error reports or analytics rows after the full flow

**External decisions and dependencies**

- OWNER confirms the relying-party id `generatedart.com` before the first enrolment; changing it later invalidates every stored passkey
- Library support on Workers is grade B (search excerpt of the JSR listing); the workerd unit test above settles it before merge
- Browser support figures for conditional create and the Signal API are grade B and partly unverified; the client must feature-detect and never assume

**Design** B1: passkey

**Evidence** Identity research section 2 (SimpleWebAuthn storage shape, autofill, recovery, WCAG 3.3.8): grade B, search summaries of first-party pages. NIST low-assurance statement for emailed codes: grade B. Absence of any passkey code and the consumer identity shape: read from the repository and the approved plan (REL-101).

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. Operators stay behind Cloudflare Access as REL-509 specifies; operator passkeys are out of scope. Passkeys do not change the rule that a consumer session can never call a maker route.

### REL-409 · Multi-item cart: several approved proofs in one quote, one payment and one supplier order

**Priority** P2 · **Owners** API, WEB · **Depends on** REL-400, REL-402, REL-403, REL-404, REL-410, REL-502b

The release sells one proof per order: `POST /v1/quotes` takes `{proof, address}` and each order has one active production job. The design audit records that no cart exists in the design project or in production, only an indicative order summary. Done means a buyer can put several approved proofs, each with a quantity, into a server-held cart, get one quote with one shipping charge, pay once, and receive one supplier order; a problem with one line can be reprinted or refunded without touching the others.

**Routes**

- /cart/ (new: lines, quantity, remove, continue to checkout)
- /pieces/proof/ (adds 'Add to cart' beside 'Order this print' once a proof is approved)
- /checkout/ (summary lists every line)
- /orders/view/ and /checkout/return/ (show lines; per-line issue and refund state)

**Files and components**

- cart/index.html and workers/api/client/cart.ts (new bundle `assets/js/ga-cart.js`, built by a new `build:cart` script in workers/api/package.json)
- workers/api/src/index.ts (cart routes), plus the quote, order, webhook and supplier modules delivered by REL-402, REL-403, REL-404 and REL-502b
- The CSP and `Referrer-Policy: no-referrer` rule set from REL-607a extended to `/cart/`
- Reuse: server-built payment line items (the browser sends only proof ids and quantities); the claim-row and single-batch patterns in workers/api/src/db/tokens.ts; idempotency scopes stay `checkout:{order}:{attempt}`, job id for the supplier create, `refund:{row}` for refunds

**API contract**

- GET /v1/cart — consumer session (guest or member) — no body — 200 `{items:[{proof_id, piece_id, variant_id, quantity, unit_amount, currency, available}], cart_hash}` with prices read from the server catalogue — 401
- PUT /v1/cart/items/:proof_id — consumer session, Origin check — `{quantity}` integer 1 to 5 — 200 cart — 404 proof not owned by this account; 409 `proof_not_approved`; 409 `sample_not_orderable`; 409 `variant_unavailable`; 422 `cart_full` (10 lines)
- DELETE /v1/cart/items/:proof_id — consumer session, Origin check — no body — 204 — 404
- POST /v1/quotes (extended) — consumer session — `{items:[{proof_id, quantity}], address}`; the existing `{proof, address}` body stays valid and means one line of quantity 1 — 201 `{quote_id, lines[], shipping, tax, total, delivery_window, expires_at, cart_hash}`; single use — 409 `unquotable_item` naming the line; fails closed when any line has no supplier quote or table rate
- POST /v1/orders (contract unchanged: client idempotency key, quote single-use) — writes one `order_lines` row per quote line and empties the cart in the same D1 batch — errors as in REL-403, plus 409 `cart_changed` when the cart hash differs from the quote
- GET /v1/orders/:id — owner — adds `lines[{line_no, title, variant, quantity, status}]` — 404 for another account

**Data contract**

- Consumer D1 `carts(id TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE, updated_at INTEGER NOT NULL)`
- `cart_items(cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE, proof_id TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 5), added_at INTEGER NOT NULL, PRIMARY KEY (cart_id, proof_id))`
- `order_lines(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), line_no INTEGER NOT NULL, proof_id TEXT NOT NULL, variant_id TEXT NOT NULL, quantity INTEGER NOT NULL, unit_amount INTEGER NOT NULL, tax_amount INTEGER NOT NULL, currency TEXT NOT NULL, master_sha256 TEXT, UNIQUE (order_id, line_no))`; if REL-400 already ships this table only the one-line limit is lifted
- `production_job_lines(job_id TEXT NOT NULL, order_line_id TEXT NOT NULL, PRIMARY KEY (job_id, order_line_id))` so a reprint job can cover a subset of lines; `refunds.order_line_id TEXT NULL` for per-line refunds (the REL-410 rule that the refund sum never exceeds the captured amount stays order-wide)
- R2 (private, EU): ordered masters at `masters/ordered/{order}/{line_no}`
- `cart_hash` = SHA-256 over the sorted `proof_id:quantity` pairs and the destination country; stored on the quote, never shown or logged
- Never in logs, analytics or the payment session: piece titles derived from data, kept numbers, recipe bytes. Payment line items carry product name, size and quantity only, and no artwork image (REL-510 rule)

**Migration** New consumer migration: create `carts`, `cart_items`, `production_job_lines`; add `order_lines` (or lift its limit) and `refunds.order_line_id`; backfill one `order_lines` row per existing order from its sealed snapshot. Down path: refuse to run if any order has more than one line; otherwise drop the new tables and the column.

**Rollback** Unset `CART_ENABLED`: the cart routes return 404, `/cart/` and the 'Add to cart' button are hidden, and `POST /v1/quotes` accepts only the single-proof body. Paid multi-line orders keep running through the workflow; the down migration is not run while any exist.

**Acceptance tests**

- Integration with the fake payment client and the mock supplier: two approved synthetic proofs (quantities 1 and 2) produce one order, one hosted session whose amount equals the quote total, and after the signed paid fixture exactly one job and one supplier order holding two items
- Integration: a `PUT` or quote body that carries a price, a variant the proof was not approved for, or quantity 6 changes nothing and returns 409 or 422; the stored amounts come from the catalogue
- Integration: adding a proof of a sample piece returns 409 `sample_not_orderable`; adding another account's proof returns 404
- Signed fixtures: duplicate, out-of-order and concurrent paid events for a two-line order leave one paid order and one job; an event whose amount differs from the sum of lines, shipping and tax moves the order to `paid_unfulfillable` and refunds
- Mock supplier script fails line 2 only: the order becomes `needs_attention`; refunding line 2 creates one `refunds` row keyed `refund:{row}` for that line's amount, and a second identical request does not exceed the captured total
- Integration: changing the cart after a quote makes `POST /v1/orders` return 409 `cart_changed`; no order row and no payment session are created
- Playwright, keyboard-only and touch at 390 and 320 px on `/cart/`: change a quantity, remove a line, reach checkout; totals are announced through a `role="status"` region and nothing scrolls horizontally
- Leak scan (REL-510a harness) over the payment and supplier captures of a two-line order: no sentinel sample value, kept number or preview number appears

**External decisions and dependencies**

- Whether the chosen supplier API version accepts several items in one order and reports issues per item is grade C (model recall only) and must be read directly, as REL-004a did for the single-item contract; if it does not, each line becomes its own production job under one order
- OWNER sets the line and quantity limits (10 lines and 5 per line are placeholders) and whether per-line cancellation before production is offered; the first cut cancels the whole order only (D13, D16)
- Returns and damage policy for part of an order needs a sentence in the REL-408 pages (OWNER, COUNSEL)

**Design** none (no cart screen is drawn; the nearest screens are B4: details, quote and B5: order)

**Evidence** Design audit section 4 ('Cart: Missing') and journey audit section 4: read from source. Server-built `line_items[].price_data` and session retrieval with expanded line items: grade A (Stripe SDK source read in this project). Refunds up to the captured amount: grade B. Supplier multi-item orders: grade C.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. A new board frame for `/cart/` is needed before build. If per-line supplier status is not available, the acceptance test for a single failed line must use the one-job-per-line variant.

### REL-412 · Second print size: one more catalogue variant with its own master, proof and sample print

**Priority** P2 · **Owners** API, WEB, OPS, OWNER · **Depends on** REL-005, REL-307, REL-308, REL-401, REL-411, REL-502a

D6 ships one variant, an unframed giclée at 30×40 cm. The critic moved the larger size out of the first slice because a 50×70 cm master is about 5906×8268 px at 300 dpi and roughly 200 MB as an RGBA buffer (the researcher's own arithmetic), which cannot be rasterised in a Worker isolate. Done means a second size is a catalogue row, not code: it renders through the D10 renderer, has its own crop and proof, is accepted by the supplier sandbox, and is switched on only after an approved sample print.

**Routes**

- /pieces/proof/ (option screen lists two sizes from `GET /v1/catalog`; placement uses the variant's aspect ratio)
- /make/ (step 4 lists catalogue variants only, as REL-106 already requires)
- /checkout/ and /orders/view/ (size label comes from the order snapshot)

**Files and components**

- Catalogue seed migration in the consumer migration set (REL-401 tables `products`, `variants`, per-region supplier SKU, shipping rates)
- The print-master renderer from REL-307 and REL-005: read pixel size, aspect and bleed policy from the variant row; add a render quota and timeout for the larger size
- The engine from REL-304 under workers/api/client/art/: composition must be defined for the second aspect ratio (5:7 against 3:4) with no device-pixel dependence
- The proof client and API from REL-308 (a proof row is per piece and variant, so the new size needs a new proof)
- workers/api/client/make.ts and the `/pieces/proof/` bundle: no size or price constant may be added
- docs/release/sample-print.md (the REL-411 record, extended with the second size)

**API contract**

- GET /v1/catalog — public — no body — 200 now returns two variants `{id, size_label, size_mm, aspect, price, currency, active}` — unchanged errors
- POST /v1/pieces/:id/proofs — consumer session, owner — `{variant_id, crop}` — 201 proof row with master hash and renderer version, or 202 queued — 409 `variant_unavailable` when the variant is inactive; 409 `sample_not_orderable`
- POST /v1/quotes — consumer session — unchanged body — 409 `proof_variant_mismatch` when the proof was approved for a different variant; 409 `variant_unavailable`
- No new endpoint

**Data contract**

- Consumer D1: one new `variants` row (size label '50 × 70 cm (20 × 28 in)' or the size the supplier confirms, `size_mm`, `min_px`, aspect, bleed policy, tax code, `active = 0` until the sample is approved), its per-region supplier SKU rows and shipping-rate rows, all in the columns REL-401 defines
- R2 (private, EU): masters under `masters/draft/` and `masters/ordered/{order}/` as in REL-307; the object is larger, so the upload goes straight from the renderer to R2, never through a Worker buffer
- No new secret or binding. Price, SKU and pixel size exist only in the catalogue rows

**Migration** A data migration in the consumer set inserting the variant, SKU and shipping-rate rows with `active = 0`; a second statement (run after OWNER approval of the sample) sets `active = 1`. Down path: set `active = 0`; delete the rows only if no `order_snapshots` row references the variant.

**Rollback** Set `variants.active = 0` for the new row. The catalogue stops offering it and quotes return 409 `variant_unavailable`. Orders already paid keep their sealed snapshot and finish. No code revert is needed if the size was added as data only.

**Acceptance tests**

- Integration: with the variant active in staging, `GET /v1/catalog` returns two variants and a repository grep test finds no size or price constant in workers/api/client/ (the REL-401 check, extended)
- Integration: a proof approved for the 30×40 variant used in `POST /v1/quotes` with the new variant returns 409 `proof_variant_mismatch`; changing the crop requires a new proof (REL-308 rule holds per variant)
- Renderer test in staging with a synthetic recipe: the stored master's pixel size equals the variant's `min_px`, it is 8-bit with sRGB embedded and other metadata stripped, and 20 consecutive renders finish inside the renderer's time and memory limits with no failed job
- Reference-renderer test: the same synthetic recipe, style, engine version and capture time give a byte-identical master on two runs at the new aspect ratio
- Supplier sandbox or mock supplier: an order created with the new SKU and master is accepted with no sizing issue reported; an unknown SKU fails the REL-502a availability check and the quote fails closed
- Integration: with `active = 0`, proof creation and quote both return 409 `variant_unavailable` and the option screen shows the size as not available with the reason
- Playwright at 1440, 390 and 320 px: the placement screen draws trim and safe-area guides at the 5:7 ratio, move and scale work by keyboard, and the text readout names the selected size
- Manual, recorded in docs/release/sample-print.md: one print from a synthetic master at the new size is measured for trim and colour and approved by OWNER before `active` is set to 1

**External decisions and dependencies**

- Supplier SKU, exact trim size, bleed handling and file limits for the second size are grade B and explicitly unverified in the supplier research; they must be confirmed by a sandbox product lookup or quote (REL-004a method) before the row is written
- OWNER sets the price and the shipping rate (rolled tube size may change the shipping class)
- OWNER approves the sample print; without it the variant stays inactive
- If the D10 renderer chosen in REL-005 cannot produce the larger master, the Containers fallback in D10 is the route; that is a renderer decision, not a catalogue one

**Design** B4: option, placement, proof (the option screen draws one print today; a second card is needed)

**Evidence** Pixel sizes and the 200 MB buffer figure: the supplier reviewer's own arithmetic, not a vendor figure. Worker memory limit of 128 MB per isolate: stated in the supplier review and the Cloudflare research (grade A for Cloudflare docs). Automatic bleed, SKU coverage and sRGB advice for the supplier: grade B, unverified. Critic finding 'D6, D10, REL-307 dependencies' set the one-size-first rule this issue follows.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. The plan does not name the second size; 50×70 cm is the size discussed in the research and the critique and is used here as the working assumption. A different size with the same 3:4 ratio would remove the engine-composition work and most of the proof work.

### REL-108 · Link a wallet to a consumer account (association only, no maker rights)

**Priority** P2 · **Owners** API, WEB · **Depends on** REL-101, REL-109, REL-607a

REL-101 keeps consumer accounts (`accounts`, `identities`, cookie `__Host-ga_c`) apart from the maker `users` table and wallet sign-in, and `identities.type` already allows `wallet`, but nothing writes such a row. Done means a signed-in member can prove control of a wallet with a signed message and see it listed on `/account/`, and can remove it. Linking records an association only: a consumer session never gains maker scope, no maker `users` row is created or changed, and no token grant is issued.

**Routes**

- /account/ (row 'Linked wallet' with a masked address, 'Link a wallet' and 'Remove')
- /connect/link/ (new page; the only place in this flow that loads the wallet bundle, because REL-607a forbids it on `/account/`)

**Files and components**

- connect/link/index.html (new) loading `assets/js/ga-auth.js` (workers/api/client/auth.ts) with a link mode
- workers/api/src/auth/walletLink.ts (new) and workers/api/src/index.ts
- account/index.html and the `/account/` client bundle from REL-109
- Reuse: `checkSiweBinding` (workers/api/src/auth/siwe.ts:77) for domain and origin binding; signature verification as in `verifyHandler` (workers/api/src/auth/siwe.ts:104); the `auth_challenges` single-use pattern (introduced by REL-104, or created here if REL-104 has not shipped)
- Not reused: `upsertUserByAddress` (workers/api/src/db/users.ts) and the `signup:{uid}` grant in workers/api/src/auth/siwe.ts; linking must not call either

**API contract**

- POST /v1/account/wallet/nonce — consumer cookie, member only, Origin check — no body — 200 `{nonce, statement: 'Link this wallet to your GeneratedArt account', expires_at}`; the nonce is bound to the session id hash, lasts 5 minutes and is single use — 401; 403 `member_required`; 429
- POST /v1/account/wallet/link — same auth — `{message, signature}` (EIP-4361 message) — 200 `{address_masked}` after checking domain, origin, the exact statement, the nonce for this session and the signature; inserts `identities(type='wallet', subject=<lower-case address>)` — 400 `invalid_message`; 400 `nonce_expired`; 401 `bad_signature`; 409 `wallet_linked_elsewhere` when the address belongs to another account (no merge); 409 `wallet_already_linked`
- DELETE /v1/account/wallet — member session, Origin check, session re-verified in the last 10 minutes — no body — 204 — 401; 403 `reauth_required`; 404 when none is linked
- GET /v1/account (the REL-109 account read) — adds `wallet: {address_masked, linked_at} | null`

**Data contract**

- Consumer D1 `identities`: one row per linked wallet, `type='wallet'`, `subject` = lower-case address, UNIQUE as defined by REL-101; at most one wallet identity per account, enforced by a partial unique index on `(account_id) WHERE type='wallet'`
- `auth_challenges` gains kind `wallet_link` (single-use nonce bound to `session_id_hash`)
- No row in the maker database: no `users` insert, no `token_ledger` entry, no `events` row. There is no foreign key across the two databases
- The address-to-email association is personal data: it is included in account deletion (REL-309) and in the export (REL-310); it never goes to analytics, and access lines for these routes carry no address
- A consent event or notice line records that the member linked a wallet (wording by COUNSEL)

**Migration** New consumer migration adding the partial unique index and the `wallet_link` challenge kind. Down path: delete `identities` rows where `type='wallet'`, drop the index. No maker migration.

**Rollback** Unset `WALLET_LINK_ENABLED`: the three routes return 404 and `/account/` hides the row; `/connect/link/` shows 'not available'. Existing link rows are inert and can be removed with the down migration.

**Acceptance tests**

- Integration with a locally generated test key (viem account, no real wallet or chain): nonce, signed message and link return 200; `/account/` shows the masked address
- Integration: a nonce issued to session A and used by session B returns 400 `nonce_expired`; posting the same signed message twice returns 400 on the second call
- Integration: linking an address that another synthetic account already holds returns 409 `wallet_linked_elsewhere`, and neither account's rows change
- Integration: after linking, the consumer session gets 401 on `GET /v1/projects/mine` and on `POST /v1/projects`; a D1 dump of the maker database shows no new `users` row and no `token_ledger` row with key `signup:*` for that address
- Integration: a message with a different statement, domain or chain binding is rejected with 400 `invalid_message`
- Playwright network capture: no request for `ga-auth.js`, `ga-mint.js` or `ga-wallet.js` occurs on `/account/`; the bundle loads only on `/connect/link/`
- Integration: `DELETE /v1/account/wallet` removes the row; account deletion (REL-309) also removes it; the REL-310 export of a linked account contains the address
- Leak scan (REL-510a harness): the full address does not appear next to an account id in access logs or analytics rows

**External decisions and dependencies**

- OWNER states what a linked wallet is for at launch (for example receiving an edition later through `/claim/`); if there is no use yet, the issue should wait, because the link is extra personal data with no purpose
- COUNSEL words the notice: a public address tied to an email identifies the person's on-chain history
- Whether a maker who is also a buyer may see consumer pieces from the maker dashboard is out of scope and stays 'no'

**Design** none (wallets are drawn only on B1: makers; the nearest account screen is B1: account)

**Evidence** Identity research section 7 (link only from a live session, session-bound nonce, explicit statement, refuse when the wallet belongs to another user, separate cookies): a design recommendation, with EIP-4361 at grade B. SIWE handlers, binding check and the signup grant: read from the repository. The data-protection reading of the address-email link is grade C (model recall of legal sources).

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. The design brief says wallets appear only on the makers pointer screen; a small account-row frame is needed before build.

### REL-210 · Native companion decision: stay web and import, or build an iOS or Android reader

**Priority** P2 · **Owners** OWNER, WEB · **Depends on** REL-201, REL-209b

Apple Health and Android Health Connect have no web or server API (grade A: HealthKit and Health Connect developer documentation read in this project), so at release Apple Watch and most Android watch owners can only import a file. This issue produces a written decision, not an app: stay web-only, build an iOS reader, build an Android reader, or both, with the cost, review risk and data path of each. Done means the decision record is signed by OWNER, the provider matrix is updated, and follow-up issues exist if the answer is to build.

**Routes**

- none (no page changes; if the decision is 'stay web', the `/make/` import copy from REL-202 and REL-209b stands)

**Files and components**

- docs/release/decisions/native-companion.md (new decision record)
- docs/release/provider-matrix.md (the REL-201 matrix; update the Apple and Android rows with the decision and date)
- A read-only query over the REL-604a analytics events `entry_path_chosen` and `window_selected` (source class, coverage band) for the share of import attempts by source class; no biometric value is involved
- The REL-209b parser's outcome counters (parsed, too large for this phone, unreadable) as the measure of how well import serves Apple users

**API contract**

- No endpoint is built by this issue
- Recorded in the decision as a proposal only, for a later issue: a native app would read one window on the device, reduce it to the recipe on the device, and hand that to the web flow with a one-time code, so D3 (raw series never reach our server) and D4 (recipe only at Keep, with consent) still hold

**Data contract**

- No table, key or secret
- The decision record must state for each option: approval steps, fees, lead time, the declared purpose the store requires, what leaves the device, who maintains the app, and the evidence grade of each fact
- Inputs are counts by source class and outcome only; no window time, device name, piece id or session key (the REL-604a allow-list)

**Migration** None.

**Rollback** A decision record is superseded by a newer dated record in the same folder; the earlier one is kept with status 'superseded'. Nothing is deployed.

**Acceptance tests**

- Docs check in CI (new script beside the REL-003 link crawl): docs/release/decisions/native-companion.md exists and contains the headings Options, Evidence and grades, Data path, Cost and lead time, Review risk, Decision, Kill criteria, Follow-up issues; the check fails today because the file does not exist
- Manual review: every external fact in the record carries grade A, B or C, and no grade B or C fact is the sole basis of the decision
- Staging test with synthetic events only: the analytics query returns a table of entry paths and source classes with counts and no other column; an event carrying a value or a time is rejected by the REL-604a allow-list
- Manual review: the record states the documented purpose tests (Apple licence agreement section 3.3.3(H) and guideline 2.5.1; the Play health apps declaration with its fixed feature list) and marks 'an art-first app may be refused' as an inference, not a documented outcome
- Manual: OWNER signature and date are present; docs/release/provider-matrix.md shows the same decision and date for the Apple and Android rows
- If the decision is to build: follow-up issues exist with owners, and each restates D3 and D4 as constraints; if not: the record names the measure and threshold that would reopen the question

**External decisions and dependencies**

- OWNER decides, with budget and who would build and maintain a native app
- COUNSEL reviews store terms and the health-purpose requirement before any submission (platform-terms reading is grade C until read by counsel)
- Apple Developer Program enrolment (99 USD per year, D-U-N-S number for organisations) and the Play health declaration are prerequisites of a 'build' decision, not of this issue

**Design** none

**Evidence** Grade A: HealthKit is an on-device native framework with no web or server route; enrolment fee and organisation requirements; licence section 3.3.3(H) and guideline 2.5.1 wording; Health Connect is on-device, Android-only, with no OAuth, and needs a Play health apps declaration. Grade B or unverified: Samsung Health partner approval, Play policy use-case list, everything about the consumer Health export. Inference: review risk for an art-first app.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. It depends on REL-209b because the import parser's real-world outcome is the main input. The acceptance items are document and query checks, since the plan defines this issue as a decision.

### REL-211 · Second provider or aggregator: re-verified choice, then one more adapter on the connect framework

**Priority** P2 · **Owners** OWNER, COUNSEL, API, WEB · **Depends on** REL-201, REL-203, REL-204, REL-205, REL-207, REL-212

At release only Google Health (Fitbit, Pixel Watch) can connect. The matrix rows for every other provider are grade B or C with low reviewer confidence, and an aggregator would store raw data with a third party, which conflicts with D3. Done has two parts: a decision record that re-reads the candidates' first-party documents and terms and picks one (or none), and, if one is picked, an adapter built on the REL-203 framework that passes the same state, replay, no-storage and leak tests as the Google adapter.

**Routes**

- /make/ (Connect card lists the second provider; same consent, leaving and returning states as REL-205)
- /account/connections/ (reconnect and disconnect for the second provider)
- /account/privacy/ (consent receipt names the new recipient by role and name)

**Files and components**

- docs/release/decisions/second-provider.md (new) and docs/release/provider-matrix.md (re-graded rows)
- workers/api/src/connect/ provider adapter for the chosen provider, implementing the REL-203 interface (start, callback with state and PKCE, one-shot token, revoke); no new framework code
- workers/api/client/ connect adapter for the provider: lists windows and reads one window in the browser, maps to signal schema v1 (REL-301)
- The REL-203 mock provider, parameterised by provider key, plus fixtures hand-built from the provider's published schema
- Copy in make/index.html, the consent text (REL-302) and the health data policy page (REL-202) for the new recipient
- workers/api/wrangler.toml and workers/api/src/types.ts: client id and secret names for the provider; the adapter returns 503 when they are absent

**API contract**

- No new route. The REL-203 routes serve the new provider key: GET /v1/connect/:provider/start — consumer session with live `make_artwork` consent — 302 to the provider — 403 without consent; 503 `provider_unconfigured`
- GET /v1/connect/:provider/callback — state cookie and PKCE — 302 back to `/make/` — 400 on state mismatch, replay or expiry
- POST /v1/connect/:provider/token — consumer session with live consent — no body — 200 access token once, `Cache-Control: no-store`, no refresh token requested or stored — 401; 403; 409 when already issued
- DELETE /v1/connect/:provider — consumer session — revoke call, consent event recorded — 204
- Only if the provider cannot be read from the browser (no CORS) and OWNER changes D3: a stateless pass-through `POST /v1/connect/:provider/window` that streams one window and stores nothing; this variant needs its own decision and copy change

**Data contract**

- No token column and no raw-series storage, as in REL-203 and D3
- Secrets: provider client id and client secret per environment (names fixed in the decision record)
- Stored provenance stays limited to source class, signal kind, duration band and coverage band (D4); the provider name appears in the consent event and receipt only
- For an aggregator: a new processor that stores raw data (the Junction and Terra documentation repositories describe storage or payload retention). That requires an owner change to D3, a new consent purpose or recipient line, a data-processing agreement, and a policy update before any code
- Never logged: access token, authorisation code, provider payload, window time, device label (REL-510a sentinels cover all five)

**Migration** None for a direct provider (the framework stores no provider data). If the consent receipt needs a new recipient entry, it is a new policy version and text hash under REL-302, not a schema change.

**Rollback** Remove the provider's client id and secret from the environment: start, callback and token return 503 and the Connect card shows the provider as not open. Kept pieces are unaffected unless the provider's terms require deletion, which REL-207 already handles.

**Acceptance tests**

- Docs check in CI: docs/release/decisions/second-provider.md exists with the candidate table, the grade of every fact, the terms questions and answers in writing, and the decision; the check fails today because the file does not exist
- Mock provider, parameterised by the new key: state mismatch, a replayed callback and an expired state are each rejected with 400; the token route answers once and then 409
- Playwright network capture with synthetic fixtures: no provider payload reaches `api.generatedart.com` on the browser-direct path; for the pass-through variant, a D1 dump, an R2 listing and the logs contain none of the sentinel sample values, window times or device labels
- Unit tests on fixtures hand-built from the provider's schema: one night and one workout map to signal schema v1 with units, gaps, coverage and timezone offset; a daily-summary-only signal is refused as a series
- Integration: a 401 from the mock provider leads to the re-consent state with focus on the Connect card; disconnect calls revoke and records a consent event
- Integration: with the provider's secrets unset the three routes return 503 `provider_unconfigured` and the page shows 'not open yet'
- Leak scan (REL-510a harness) over logs, analytics and error reports after the full mock journey: no token, code, payload or provider-specific device name appears

**External decisions and dependencies**

- OWNER and COUNSEL: the provider's terms must allow, in writing where the text is unclear, a paid print for the same user, sending the image to a printer, staff viewing the artwork and keeping pieces after revocation (the same four questions REL-212 put to Google)
- OWNER: whether D3 may be relaxed for a pass-through or an aggregator; the default answer in the plan is no
- Provider approval gates that cannot be scheduled: user caps until approval, partner programmes, production-key reviews. All are grade B or C today and must be read first-party before the choice
- Aggregator pricing, contract and terms could not be read at all; they are unverified, not merely grade C

**Design** B2: leaving, returning, windows, connections, receipt (copy names the new account where the person must act)

**Evidence** Grade A: aggregator technical path for Junction and Terra (hosted link widget, server-minted session, which upstream apps Junction provides and which need the customer's own credentials), read in their documentation repositories. Grade B, reviewer confidence low: Oura (10-user cap until approval; an agreement clause reported to bar charging users without written consent). Grade C, model recall only: WHOOP (aggregates only), Garmin (partner programme, data pushed to a server), Strava (workouts only, review before more than one athlete), Polar, Withings, Suunto, COROS. No candidate may be chosen on a grade B or C row.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. Two candidates look weak against D3 and the artwork input on current evidence (a push-to-server model, and aggregate-only data), but that evidence is grade C and must not be treated as settled. The critic's suggestion to keep the provider name out of the URL path (so access lines do not pair a provider with a user id) applies here as it does to REL-203.

### REL-310 · Self-serve export of a member's own data

**Priority** P2 · **Owners** API, WEB · **Depends on** REL-109, REL-110, REL-305, REL-309, REL-400

There is no export endpoint: the audit found only `mailto:` paths on `privacy/index.html:39-41`, and REL-109 removes those. Done means a signed-in member can request an export on `/account/privacy/`, is told when it is ready, and downloads a machine-readable manifest of their account, consents, pieces (with the stored recipe), proofs and orders, plus the image files, through owner-checked routes. Nothing is sent by email and files expire.

**Routes**

- /account/privacy/ (new 'Export your data' block: request, status, download list, expiry)
- /privacy/ (states that export is self-serve and what it contains)

**Files and components**

- workers/api/src/account/export.ts (new handlers) and an export Workflow modelled on the order workflow from REL-503; the queued, running, done pattern of `dispatchQueuedTrainingJobs` and `pollTrainingJobs` (workers/api/src/ai/training.ts:100-195) is the template if a Workflow is not used
- Reuse: the owner-checked private R2 proxy pattern of `getDatasetItemFileHandler` (workers/api/src/datasets/handlers.ts:512-533) for downloads; the AES-GCM envelope from REL-305 for the stored manifest; the mail adapter from REL-110
- docs/release/export.schema.json (new; the manifest schema, versioned)
- account/privacy/index.html and the `/account/` client bundle from REL-109; privacy/index.html
- The REL-309 deletion job (add export rows and objects to what it removes) and the REL-510a leak-scan output list

**API contract**

- POST /v1/account/exports — consumer cookie, member only, Origin check, session re-verified by email code in the last 10 minutes — no body — 202 `{id, status: 'queued'}`; if one is queued or building the same id is returned with 200 — 401; 403 `member_required`; 403 `reauth_required`; 409 `deletion_pending`; 429 `export_rate_limited` (one per 24 hours)
- GET /v1/account/exports — member — no body — 200 `{exports:[{id, status, requested_at, ready_at, expires_at, bytes, file_count}]}` — 401
- GET /v1/account/exports/:id/manifest — member, owner check — no body — 200 JSON as an attachment named `generatedart-export.json`, `Cache-Control: private, no-store` — 404 for another account; 409 `not_ready`; 410 `export_expired`
- GET /v1/account/exports/:id/files/:n — member, owner check — no body — 200 stream of file n listed in the manifest (preview, proof image or master), `Cache-Control: private, no-store` — 404; 410

**Data contract**

- Consumer D1 `data_exports(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK (status IN ('queued','building','ready','failed','expired')), requested_at INTEGER NOT NULL, started_at INTEGER, ready_at INTEGER, expires_at INTEGER, manifest_key TEXT, manifest_sha256 TEXT, bytes INTEGER, file_count INTEGER, error_code TEXT)`; partial unique index on `(account_id) WHERE status IN ('queued','building')`
- States: queued → building → ready → expired; building → failed (a new request is allowed). Each transition is one conditional UPDATE on the previous status
- R2 (private, EU): `exports/{account_id}/{export_id}/manifest.json`, stored encrypted with the REL-305 envelope because it holds the decrypted recipe; random ids only in keys; a lifecycle rule on `exports/` plus the `expires_at` check (7 days proposed)
- Manifest contents: account id and kind; identities (email, linked wallet, passkey labels); consent events with purpose, policy version, text hash and time; pieces with style, engine version, capture time, provenance bands, kept number and recipe points; proofs with crop, master hash and renderer version; orders with snapshot, events, refunds, tracking and address; file list. Not included: other people's data, operator audit entries, payment-provider internals
- Never logged or mailed: manifest bytes, object keys, the kept number, recipe points. The 'export ready' mail links to `/account/privacy/` with no token and no data. Download filenames and keys hold no email, title or kept number

**Migration** New consumer migration creating `data_exports` and its partial unique index. Down path: delete objects under `exports/`, then drop the table.

**Rollback** Unset `EXPORT_ENABLED`: the request route returns 404 and the page shows how to ask support instead; a scheduled purge removes objects under `exports/`. The down migration removes the table once the prefix is empty.

**Acceptance tests**

- Integration with the mock mail transport and fake payment and supplier clients: a synthetic member with one kept piece and one paid order requests an export; the job reaches `ready`; the manifest validates against docs/release/export.schema.json and its recipe points equal the stored recipe
- Integration: another account gets 404 on the manifest and file routes, a guest gets 403 `member_required`, and a signed-out request gets 401
- Integration: a second request while building returns the same id; a request less than 24 hours after a ready export returns 429; a session older than 10 minutes without re-verification returns 403 `reauth_required`
- Integration with an injected clock: after `expires_at` the manifest route returns 410 and, after the purge step, an R2 listing under `exports/{account_id}/` is empty
- Integration: account deletion (REL-309) removes the `data_exports` rows and objects; a request while deletion is pending returns 409 `deletion_pending`
- Leak scan (REL-510a harness, sentinel sample values): the mail capture, access logs, analytics rows and error reports contain no recipe value, kept number or object key; the only place the sentinels appear is the downloaded manifest
- Playwright keyboard-only at 390 and 320 px on `/account/privacy/`: request, status announced through `role="status"`, download; focus stays on the export block after each state change

**External decisions and dependencies**

- COUNSEL confirms the manifest scope and the response time the policy promises; the reading of access and portability rights in the privacy research is grade C (model recall of the legal text)
- OWNER sets the file lifetime (7 days proposed; D12 has no line for export files) and the rate limit
- Whether operator audit entries about the member belong in the export is a counsel question; they are excluded by default

**Design** B1: privacy (the consent list and delete controls are drawn; the export block is not and needs a frame)

**Evidence** No export route and the `mailto:` paths: read from the repository (infra audit, routes audit). R2 lifecycle rules by prefix and age, private proxy pattern, Workflows: Cloudflare documentation, grade A or B as recorded in the Cloudflare research. Legal basis for access and portability: grade C. Design audit: an 'Export everything' button exists in the old Wearables page as a no-op.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. Plan tension: REL-109 removes the `mailto:` export path at P0 while self-serve export is P2, so between release and this issue an export request needs a stated manual path (for example the support intake from REL-507). That should be written into REL-109's copy; it is not changed here. A single zip download is left out on purpose: building a zip that includes full-size masters inside a Worker would hit memory limits, and per-file owner-checked downloads avoid that.

### REL-601 · Fix orphan routes, Studio links, routes served with a 404 status, and missing profile pages

**Priority** P2 · **Owners** WEB · **Depends on** REL-001, REL-003, REL-107

The routes audit (read from source) found: `/claim/`, `/mint/`, `/models/mine/` and `/admin/stats/` have no inbound link; project cards on `/dashboard/projects/` offer only 'View repo' and 'Archive' (workers/api/client/dashboard.ts:69-91), so the Studio cannot be reached for an existing project; `/galleries/{slug}/`, `/briefs/{id}/` and `/p/{id}/` exist only through `404.html` and are served with HTTP 404; and every `/@handle/` link except the two files in `_authors/` is a dead end. Done means every internal link resolves with a 200 status to a working page and each of those routes is either linked from its natural parent or removed.

**Routes**

- /dashboard/projects/ (cards gain 'Open in Studio' → `/studio/?project={id}` and 'View page' → `/p/?id={id}`)
- /p/?id= (owner and collector link to `/mint/?id={id}` when the project is deployed)
- /u/?handle= (new generic profile page for any handle; `/@ga-smoke/` and `/@ga-curator/` keep working)
- /galleries/show/?slug=, /briefs/show/?id=, /p/?id=, /mint/?id= (become the link targets everywhere; the pretty paths stay as a fallback for old inbound links)
- /ai/ (Copilot row stops linking to bare `/studio/`), /sandbox/ ('Keep it' no longer discards the sketch), footer 'Studio' label
- /claim/, /models/mine/, /admin/stats/ (each linked from its parent, or removed from the build)

**Files and components**

- workers/api/client/dashboard.ts (`renderProjectCard`), workers/api/client/project-detail.ts (mint link)
- workers/api/client/galleries.ts:258 and workers/api/client/briefs.ts:424 (emit canonical query URLs instead of `/galleries/{slug}/` and `/briefs/{id}/`)
- workers/api/client/lib/links.ts (new helper `profileUrl(handle)`) used at workers/api/client/search.ts:84, briefs.ts:306, 343 and 467, feed.ts:71, 90 and 228, galleries.ts:255, 295 and 564, mint.ts:202, models.ts:111, profile-editor.ts:111
- u/index.html (new, `_layouts/profile.html`) and workers/api/client/profile.ts:218 (read the handle from `?handle=` when `data-handle` is empty)
- 404.html (add a `/@{handle}/` → `/u/?handle=` fallback beside the existing `/p/`, `/mint/`, `/briefs/`, `/galleries/` rules)
- _data/ga_nav.yml:39 (footer 'Studio' points at `/dashboard/projects/`; rename the label to 'Projects' or point it at `/studio/new/`), ai/index.html:13, sandbox/index.html:33, workers/api/client/studio.ts:236 (bare `/studio/` shows a project picker link instead of 'Missing ?project=ID')
- The link crawl from REL-003, extended to follow client-rendered links against the `wrangler dev` smoke with mocks

**API contract**

- No new endpoint
- Reused as is: GET /v1/users/:handle — public — 200 profile or 404 (workers/api/src/users/handlers.ts:128), which the generic `/u/` page calls
- Reused as is: GET /v1/projects/mine — maker session — list for the dashboard cards (workers/api/src/projects/handlers.ts:300)

**Data contract**

- No table, key or secret
- The site-repo sync that writes `_authors/{handle}.md` (workers/api/src/lib/github.ts, `GITHUB_SITE_REPO` at workers/api/wrangler.toml:148) is no longer needed for a profile to be reachable; whether to keep it is decided in REL-611

**Migration** None.

**Rollback** Revert the client bundles and pages in one commit; the 404 fallback rules are additive and can stay. No data to restore.

**Acceptance tests**

- Link crawl in CI over the built `_site` plus client-rendered links (mock API with one synthetic project, gallery, brief and user): zero internal links resolve with HTTP 404; today `/galleries/{slug}/` and `/briefs/{id}/` links fail this check
- Playwright with a mock maker session and one synthetic project: the card on `/dashboard/projects/` has 'Open in Studio' and it opens `/studio/?project={id}` with the sketch loaded from the mocked `GET /v1/projects/:id/file`
- Playwright: a search hit for a synthetic handle that has no `_authors/` file opens `/u/?handle=…` with HTTP 200 and the profile from the mock API; an unknown handle shows a not-found state with a link back to search
- Build test: every route in the route register has at least one inbound link from another built page or the nav data, or is listed as intentionally unlinked (`/studio/preview/`, `/embed/view/`); today `/claim/`, `/mint/`, `/models/mine/` and `/admin/stats/` fail
- Playwright: typing `/@synthetic-handle/` lands on the generic profile through the 404 fallback; typing `/galleries/synthetic-slug/` still reaches the gallery
- Playwright on `/ai/` and the footer: no link leads to a page whose first state is the error 'Missing ?project=ID'
- Keyboard-only run at 390 px over the changed card actions: each new link is reachable, has a visible focus ring and a 44 px target (REL-602 baseline)

**External decisions and dependencies**

- OWNER decides whether `/claim/`, `/models/mine/` and `/admin/stats/` are linked or removed; `/admin/stats/` should stay unlinked from public navigation and be listed as intentionally unlinked
- Serving the pretty paths with a 200 status (instead of linking to the query form) needs a routing layer in front of the static assets; that is a hosting choice for OPS and is not required by this issue

**Design** none (existing maker pages; no release board covers them)

**Evidence** Routes audit findings (a) navigation and the per-route table, journey audit section 6: all read from source in this project; live production behaviour was not probed and is unverified. The 404-status behaviour follows from `not_found_handling = "404-page"` in the root wrangler.toml and the script in 404.html, both read directly.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed (the critic assigned the link fixes to WEB). The route × role status register itself is a deliverable of the plan's step 3, not of this issue. The consumer-side dead ends (header 'Sign in' opening the wallet page, `/orders/` with one inbound link) are fixed by REL-107 and REL-504 and are not repeated here.

### REL-603 · Mobile performance budget, measured in CI

**Priority** P2 · **Owners** WEB · **Depends on** REL-003, REL-202, REL-607a

There is no performance budget or measurement. The journey audit (read from source) records that the Google Fonts stylesheet is render-blocking (`_layouts/ga.html:19-21`), that `assets/js/ga-auth.js` (151,516 bytes, the wallet library) loads on every page through `_includes/ga/scripts.html`, and that the `/make/` step bar hides the current step on narrow phones (`assets/css/ga-make.css:4-5`). Done means a budget file exists per route class, CI measures the built site against it at phone settings and fails a pull request that exceeds it, and the consumer journey meets it at 390 and 320 px.

**Routes**

- Consumer class: /, /moments/, /make/, /account/, /pieces/, /pieces/proof/, /checkout/, /checkout/return/, /orders/, /orders/view/
- Maker class (baseline, no growth): /studio/, /mint/, /wallet/, /dashboard/, /explore/
- No new route

**Files and components**

- perf-budget.json (new, repository root): per route class, limits for script bytes, stylesheet bytes, third-party requests, and lab timings
- workers/api/scripts/perf_budget.mjs (new): reads the built `_site`, sums the compressed size of scripts and stylesheets each page loads, and fails on a breach; a second step runs a headless phone-profile audit against the static build served locally
- The site workflow added by REL-003 under .github/workflows/ (new job `perf-budget`)
- _includes/ga/scripts.html (load `ga-auth.js`, `ga-feed.js` and `ga-chrome.js` only where needed; the consumer pages already drop the wallet bundle under REL-607a)
- _layouts/ga.html (fonts are self-hosted by REL-202; add `font-display: swap` and preload for the two text weights), assets/css/ga-make.css (step bar: current step scrolled into view; sticky header plus step bar is 116 px today), assets/css/ga-landing.css:4 (the `100vh; overflow:hidden` HUD must not clip at 320 px)
- workers/api/package.json (the per-bundle esbuild scripts: add `--metafile` output so the budget script can attribute bytes)

**API contract**

- No endpoint. `POST /v1/internal/client-error` (workers/api/src/internal/stats.ts:90) is unchanged and is not used for performance data
- No field timing is collected from visitors in this issue; if OWNER wants field data later it must go through the REL-604a allow-list with no session key

**Data contract**

- `perf-budget.json` proposed starting limits, to be confirmed by OWNER: consumer class at most 150 KB compressed script and 40 KB compressed CSS per page, zero third-party origins, no script over 60 KB that is not needed for first interaction; maker class limited to its measured size at the time of merge
- Lab limits for the consumer class on the audit tool's default phone profile: largest contentful paint at most 2.5 s, layout shift at most 0.1, total blocking time at most 300 ms
- Import bound (with REL-208): parsing the 60 MB synthetic file on the phone profile produces no main-thread task over 200 ms and stays under the stated phone size limit
- No table, key or secret

**Migration** None.

**Rollback** Set the CI job to report-only (a single flag in the workflow) if it blocks an urgent fix; the budget file and script stay. Page and CSS changes revert as ordinary commits.

**Acceptance tests**

- CI script on the built site: no consumer-class page references `ga-auth.js`, `ga-mint.js` or `ga-wallet.js`, and each page's compressed script total is within the budget; today `/make/` fails because the layout loads the 151 KB wallet bundle
- CI script: no consumer-class page requests a stylesheet, font or script from a third-party origin; today every page fails on the Google Fonts link
- Headless phone-profile audit of `/`, `/make/` (import path with the synthetic fixture) and `/pieces/` on the local static build with the mock API: the three lab limits hold on three consecutive runs
- Playwright at 320×568 and 390×844 with touch: on every consumer route the document has no horizontal overflow, and on `/make/` the current step is visible in the step bar after each step change; today the step bar check fails
- Playwright with 4× CPU throttle: importing the 60 MB synthetic file shows progress, input stays responsive, and no long task exceeds 200 ms on the main thread
- Regression check: a test branch that adds 50 KB to a consumer bundle makes the `perf-budget` job fail with the page and the bundle named
- Maker baseline: the recorded sizes of `ga-studio.js` (514 KB), `ga-mint.js` (336 KB) and `ga-wallet.js` (316 KB) are in the budget file and a growth of more than 5 percent fails

**External decisions and dependencies**

- OWNER confirms the numeric limits; the timing thresholds proposed here are the commonly cited 'good' web-vitals values and are grade C (model recall, not read first-party in this project)
- OWNER decides whether a manual run on one current iPhone and one Android phone is repeated here; gate G4 already records one before release
- Fingerprinted asset file names with long cache lifetimes (open item AUDIT-10) would help repeat visits; it is a build change for REL-611 or a follow-up, not part of this budget

**Design** Sheets: Release Boards B (the 390 and 320 frames are the reference layouts)

**Evidence** Bundle sizes, the script include, the font link and the CSS line references: read from the repository. Narrow-phone findings and the 60 MB main-thread parse: journey audit section 5 and section 2, read from source and not rendered in a browser. Timing thresholds: grade C. Critic finding 'REL-608, G3/G4, REL-603' moved the phone runs into the P0 acceptance; this issue adds the standing budget.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. Several fixes that make the budget reachable land earlier (REL-202 self-hosted fonts, REL-607a no wallet bundle on consumer pages, REL-208 parsing in a Web Worker); this issue measures and locks them in and fixes the remaining layout points.

### REL-606 · Maker-side access hardening: admin by user id, origin checks, session revocation, safe URL import, rate limits

**Priority** P2 · **Owners** API, OPS · **Depends on** REL-003, REL-101, REL-509

The infra audit (read from source) lists these maker-side weaknesses: admin is matched on a user-editable handle (workers/api/src/auth/admin.ts:14-23; handles change at workers/api/src/users/handlers.ts:209-221 with no retirement); state-changing routes rely on SameSite=Lax and CORS with no Origin check while the cookie is domain-wide; sessions cannot be revoked in bulk and the JWT key cannot be rotated; `import-urls` fetches any URL and buffers the body before the size check (workers/api/src/datasets/handlers.ts:380-390); several routes have no rate limit; the curator grant is a shell script that omits `--env production`. Done means each of these is closed with a test, and every admin write leaves an audit row.

**Routes**

- /admin/stats/ (unchanged page; access now requires the Cloudflare Access policy used for `/admin/*` in REL-509 as well as the admin check)
- No new page

**Files and components**

- workers/api/src/auth/admin.ts (`requireAdmin` matches `users.id` against `ADMIN_USER_IDS`; `ADMIN_HANDLES` is removed) and workers/api/wrangler.toml:186
- workers/api/src/auth/middleware.ts (`requireAuth` also checks KV `revoked-before:{uid}` and accepts `JWT_SECRET_PREVIOUS` for verification only), workers/api/src/auth/jwt.ts, workers/api/src/auth/me.ts (new `logoutAllHandler`)
- workers/api/src/index.ts: the Origin check from REL-101 applied to every maker POST, PATCH and DELETE; `bodyLimit` from `hono/body-limit` (present in the installed hono 4.12.16) before any handler; `checkRateLimit` (workers/api/src/lib/rateLimit.ts:15) added to mint prepare and confirm, freeze, search, explore, OG, feed and capture GET
- workers/api/src/datasets/handlers.ts (`import-urls`: https only, no IP-literal or `generatedart.com` hosts, manual redirect handling with at most 3 checked hops, content-type allow-list, `Content-Length` check and a streamed byte cap before buffering, timeout)
- workers/api/src/users/handlers.ts (handle change records the old handle), workers/api/src/internal/ (new curator and audit handlers), workers/api/scripts/grant_curator.sh (removed, or fixed with `--env production` until the route ships)
- workers/api/test/units.test.mjs and workers/api/scripts/smoke_api.mjs (new cases)

**API contract**

- POST /v1/auth/logout-all — maker session `ga_session`, Origin check — no body — 204; writes KV `revoked-before:{uid}` = now with a 7-day TTL and clears the cookie — 401
- POST /v1/internal/users/:id/curator — admin (Access plus `requireAdmin` by user id), Origin check — `{is_curator: boolean, reason: string 10-500 chars}` — 200 `{user_id, is_curator}` and one `admin_audit` row in the same D1 batch — 400 `reason_required`; 403 `not_admin` or `admin_unconfigured`; 404
- GET /v1/internal/audit — admin — `?cursor=&limit=` — 200 `{rows:[{id, actor_user_id, action, target_kind, target_id, reason, created_at}], next_cursor}` — 403
- PATCH /v1/me (changed) — maker session, Origin check — as today — additionally 409 `handle_retired` when the requested handle was vacated by another user in the last 90 days
- POST /v1/datasets/:slug/items/import-urls (changed) — owner — as today — per-URL results add `blocked_host`, `too_large`, `too_many_redirects`, `unsupported_type`
- All maker state-changing routes (changed) — 403 `bad_origin` when the Origin header is absent or not in `ALLOWED_ORIGINS`; 413 above the global body limit; 415 when the body is not JSON where JSON is expected

**Data contract**

- Maker D1 `admin_audit(id INTEGER PRIMARY KEY AUTOINCREMENT, actor_user_id INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT NOT NULL, reason TEXT NOT NULL, before_json TEXT, after_json TEXT, created_at INTEGER NOT NULL)`; append-only, enforced by triggers that abort UPDATE and DELETE
- Maker D1 `retired_handles(handle TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), retired_at INTEGER NOT NULL)`
- KV `SESSIONS`: `revoked-before:{uid}` → epoch seconds, TTL 7 days (the JWT lifetime); existing `revoked:{jti}` unchanged
- Vars and secrets: `ADMIN_USER_IDS` (replaces `ADMIN_HANDLES`), `JWT_SECRET_PREVIOUS` (optional, verify only), Access audience and team domain values as REL-509 names them
- Never logged: JWTs, the Access assertion header, fetched URL bodies; the audit `reason` is operator text and must not contain customer data

**Migration** A new maker migration at the next free number after 0021 in workers/api/migrations/ creating `admin_audit` (with its no-update and no-delete triggers) and `retired_handles`. Down path: drop the triggers and both tables. Migrations 0001-0021 are not edited; the production ledger must already be reconciled by REL-002.

**Rollback** Each control has its own switch: restore `ADMIN_HANDLES` matching by reverting admin.ts; set the Origin check to report-only through a var if a legitimate client is blocked; remove `JWT_SECRET_PREVIOUS` after a rotation. The down migration drops the two tables; the audit rows should be exported first.

**Acceptance tests**

- Integration (wrangler dev, mocks): a user who renames themselves to a handle previously listed as admin gets 403 on `GET /v1/internal/stats`; a user whose id is in `ADMIN_USER_IDS` gets 200 after renaming; today the first case returns 200
- Integration: a POST to `/v1/projects` with a valid session cookie and an Origin of `https://evil.example`, or with no Origin, returns 403 `bad_origin`; the same request from an allowed origin succeeds
- Integration: after `POST /v1/auth/logout-all`, a second still-unexpired session token for the same user gets 401 on `GET /v1/me`; a token signed with `JWT_SECRET_PREVIOUS` verifies and a token signed with an unknown key does not
- Integration with a local mock HTTP server: `import-urls` refuses an `http://` URL, an IP-literal host, a redirect chain of four hops and a 50 MB body, each with its named status, and the Worker never buffers more than the cap (asserted through the mock's bytes-sent counter)
- Integration: the curator route without a reason returns 400; with a reason it flips `users.is_curator` and writes exactly one `admin_audit` row; an UPDATE or DELETE on `admin_audit` fails
- Integration: 101 rapid calls to `GET /v1/search` from one address end in 429; a 2 MB JSON body to any maker POST returns 413 before the handler runs
- Integration: user B requesting the handle user A vacated an hour ago gets 409 `handle_retired`
- Smoke: the existing maker smoke (workers/api/scripts/smoke_api.mjs) passes unchanged apart from the added Origin header

**External decisions and dependencies**

- OWNER names the admin user ids and who may change them; the change stays a deploy-time var unless a roles table is wanted on the maker side
- OPS confirms the Cloudflare Access application from REL-509 also covers `/v1/internal/*` and `/admin/stats/`; how the Worker validates the Access assertion is taken from the REL-509 implementation (Access specifics were not read first-party in this project: grade C until then)
- OWNER sets the handle retirement period (90 days proposed) and the per-route rate limits

**Design** none

**Evidence** Infra audit section 2 (admin control, session and JWT, CSRF, import-urls, curator script) and section 1 (rate-limit coverage, request size limits): read from source; nothing was executed. The `hono/body-limit` middleware: present in workers/api/node_modules/hono 4.12.16, read directly. The rate limiter is a non-atomic KV get-then-put, suitable for throttling only (backend audit).

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. Consumer-side operator access is REL-509; this issue covers the maker and internal surface only. The `?api=` relay defect is fixed earlier by REL-001 and is not repeated here. Risk worth stating: until this ships, production admin stays closed because `ADMIN_HANDLES` is empty, which is the safe state.

### REL-607b · Content Security Policy and security headers on the rest of the site

**Priority** P2 · **Owners** WEB, API · **Depends on** REL-003, REL-202, REL-607a

REL-607a puts a CSP and `Referrer-Policy: no-referrer` on the consumer pages only. Everywhere else there is no header or meta policy (audit item F-07 is still open), 29 HTML files carry inline `<script>` blocks, 53 carry inline `style` attributes, and the Studio preview runs user code from a CDN. Done means every route is served with an enforced policy fitted to its class, inline scripts are gone outside the sandboxed preview, violations are reported to our own endpoint during a report-only period, and a build check stops new inline scripts.

**Routes**

- All routes not covered by REL-607a: /, /moments/, /explore/, /search/, /galleries/*, /briefs/*, /p/, /t/, /mint/, /models/*, /datasets/*, /dashboard/*, /workspace/, /wallet/, /connect/, /feed/, /studio/, /studio/new/, /sandbox/, /learn/, /embed/, /admin/stats/, static pages and 404.html
- Special classes: /studio/preview/ (sandboxed sketch runtime, keeps its own policy), /embed/view/ (must be frameable by other sites)

**Files and components**

- The header mechanism REL-607a introduced for the static-assets Worker (root wrangler.toml and the built `_site`), extended with one rule block per route class
- Inline scripts moved to files under assets/js/: `_includes/ga/scripts.html:7-16` (API base), 404.html:64 onward, connect/index.html, search/index.html, galleries/{index,new,edit,show}/index.html, t/index.html, wallet/index.html, datasets/{index,detail}/index.html, _layouts/profile.html, p/index.html, models/{index,detail,publish,mine}/index.html, explore/index.html, feed/index.html, dashboard/{projects,profile}/index.html, studio/index.html, mint/index.html, briefs/{index,new,show}/index.html; the inline `onsubmit` in verify/index.html:13; `_includes/utilities/analytics.html` removed (analytics is disabled in `_data/general_settings.yml`)
- studio/preview/index.html:10 (existing meta policy with `'unsafe-inline' 'unsafe-eval'` and `https://cdn.jsdelivr.net`; kept, and mirrored as a header for that path only)
- workers/api/src/internal/stats.ts (new `cspReportHandler`, modelled on `clientErrorHandler` at line 90) and workers/api/src/index.ts; API responses gain `X-Content-Type-Options: nosniff` through `hono/secure-headers` (present in the installed hono)
- A build check in the REL-003 site workflow: fail on `<script>` without `src` and on inline event-handler attributes outside studio/preview/

**API contract**

- POST /v1/internal/csp-report — public, IP rate limit (same `cerr:{minute}:{ip}` scheme as the client-error sink) — a CSP violation report, at most 8 KB — 204; increments a `metric_counters` row of kind `csp_violation` and logs only the violated directive, the blocked origin and the route template — 413; 429
- No other endpoint changes

**Data contract**

- Default policy for the remaining pages: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://api.generatedart.com` plus the configured IPFS gateway origin; `connect-src 'self' https://api.generatedart.com` plus the chain RPC origin on `/mint/` and `/wallet/` (workers/api/client/mint.ts:544 and wallet.ts:297 create a public RPC client); `font-src 'self'; frame-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; report-uri` to the endpoint above
- `/embed/view/`: same policy with `frame-ancestors *`. `/studio/preview/`: its existing policy, with `frame-ancestors 'self'`
- Other headers on these pages: `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, a `Permissions-Policy` that denies camera, geolocation and payment
- `style-src 'unsafe-inline'` stays in this issue because 53 pages and 39 client template strings use inline styles; removing it is a separate clean-up
- Reports never store the full document URL or query string; `metric_counters` (migration 0017) is reused, so there is no new table

**Migration** None (headers and files only; `metric_counters` already has a free-form `kind`).

**Rollback** Switch the header from `Content-Security-Policy` to `Content-Security-Policy-Report-Only` for the affected route class in one config change and redeploy the static site; the externalised scripts stay. The report endpoint can be disabled by removing its route.

**Acceptance tests**

- Playwright crawl of every route in the route register with the policy enforced and the mock API: zero CSP violations in the console and zero reports posted; today no policy header is present, so the header assertion fails
- Playwright: a test page fixture that injects an inline `<script>` and a script from `https://example.com` on `/explore/` shows both blocked and one report posted to the mock report endpoint
- Header test against the built site: `/dashboard/` responds with `frame-ancestors 'none'`; `/embed/view/` can be framed from a different local origin; `/studio/preview/` still runs the synthetic starter sketch inside the Studio iframe
- Build check: adding an inline `<script>` block or an `onclick` attribute to any page outside studio/preview/ fails the site workflow; the check passes on the cleaned tree
- Integration: a 20 KB body to `POST /v1/internal/csp-report` returns 413; 200 reports in a minute from one address end in 429; the stored log line contains no query string
- Playwright with a mock injected wallet on `/mint/` and `/wallet/`: the configure, prepare and confirm calls succeed under the policy, including the RPC read
- Maker smoke (workers/api/scripts/smoke_api.mjs) and the REL-003 keyboard smoke pass with the policy enforced

**External decisions and dependencies**

- OPS and OWNER choose the length of the report-only period before enforcement (two weeks proposed)
- OWNER confirms that `/embed/view/` may be framed by any site; the alternative is an allow-list of embedding origins
- Loading p5 from `cdn.jsdelivr.net` in the preview frame is kept for now; self-hosting it is an owner choice that would let the preview policy drop the CDN origin

**Design** none

**Evidence** Counts of inline scripts and styles, the preview meta policy, the font and analytics includes and the RPC client calls: read from the repository. AUDIT F-07 and AUDIT-05 ('security headers, CSP in report-only') still open: infra audit section 4. The header mechanism for the static-assets Worker is whatever REL-607a verified; no vendor behaviour is asserted here. `hono/secure-headers`: present in the installed package.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. The rendered-output fix in REL-610 (owner-checked image route on the API origin) is already covered by `img-src https://api.generatedart.com`. If REL-202 has not removed the Google Fonts link from `_layouts/ga.html`, `style-src` and `font-src` would need those two origins; the dependency on REL-202 avoids that.

### REL-610 · Maker defects found in passing: render output not readable, token purchase claim and credit split, wrong status on a reverted transaction, missing OG image

**Priority** P2 · **Owners** API, WEB · **Depends on** REL-003

Four defects were read in the maker code during the audit. (1) Image renders are stored under `renders/{uid}/…` (workers/api/src/render/handlers.ts:541) but the client asks `/v1/captures/renders/…` (workers/api/client/models.ts:391), which the reader's prefix allow-list rejects with 400 (workers/api/src/projects/studio.ts:346-351). (2) The token purchase claim and the ledger credit are two writes; if the credit fails, a retry gets 409 `already_claimed` and the credit is never applied (workers/api/src/tokens/handlers.ts:175-198), and the sender is not bound to the session. (3) `badRequest(c, "tx_reverted", 409)` returns 400 because the helper ignores the status (lines 31-33, 158). (4) The OG default points at `/assets/images/og-default.png`, which does not exist (workers/api/src/og/handlers.ts:8). Done means each is fixed with a test.

**Routes**

- /models/detail/?slug= (a finished image render is displayed)
- /wallet/ (purchase confirm shows the right outcome on retry and on a reverted transaction)
- Any shared project link (OG image resolves)

**Files and components**

- workers/api/src/render/handlers.ts (new `jobOutputHandler`) and workers/api/src/index.ts; workers/api/client/models.ts:391 (use the new route). Reuse the owner-checked private proxy of `getDatasetItemFileHandler` (workers/api/src/datasets/handlers.ts:512-533); do not add `renders/` to the public allow-list in studio.ts, because render outputs belong to one user
- workers/api/src/tokens/handlers.ts and workers/api/src/db/tokens.ts (`claimPurchase`, `applyLedgerEntry`): on a claim that already exists for the same user, re-run the credit with the same key `purchase:{chain}:{tx}` (it returns `applied` or `replayed`); require `tx.from` to equal the session address (`JwtPayload.sub`)
- workers/api/src/tokens/handlers.ts:31-33 and :158 (status for `tx_reverted`)
- workers/api/src/og/handlers.ts:8 and a new assets/img/og-default.png (1200×630, drawn from the existing assets/img/ga-og.svg)
- workers/api/test/units.test.mjs and workers/api/scripts/smoke_api.mjs (new cases); workers/api/client/wallet.ts (messages for 409 and 403)

**API contract**

- GET /v1/jobs/:id/output — maker session, owner of the job — no body — 200 image bytes from R2 key `render_jobs.output_key`, `Cache-Control: private, max-age=3600`, correct content type — 401; 404 for another user's job or a job with no image output; 409 `job_not_finished`
- POST /v1/tokens/purchase/confirm (changed) — maker session — `{pack_id, tx_hash}` — 200 with the purchase and balance on first success and on every retry by the same user (idempotent) — 409 `tx_reverted` (was 400); 409 `already_claimed` only when another user holds the claim; 403 `sender_mismatch` when `tx.from` is not the session address; 503 `purchase_unconfigured` unchanged
- GET /v1/og/projects/:id — public — unchanged contract; the fallback image URL now resolves with 200

**Data contract**

- No schema change. `token_purchases` keeps UNIQUE `(chain_id, tx_hash)`; `token_ledger.idempotency_key` keeps the key `purchase:{chain}:{tx}`, which is what makes the retry safe
- R2 `CAPTURES` bucket: keys `renders/{uid}/{jobId}-{seed}.{png|jpg}` unchanged; they are now read only through the owner-checked route
- New static file assets/img/og-default.png; no secret or binding

**Migration** None. A one-off read-only query lists `token_purchases` rows with no matching `token_ledger` row for key `purchase:{chain}:{tx}`; if any exist in production (the treasury is not configured there today, so none are expected) OPS replays the credit through the fixed route.

**Rollback** Revert the commit. The new GET route is additive; the purchase change only widens what a retry can do and keeps the same keys, so reverting cannot double-credit.

**Acceptance tests**

- Integration (wrangler dev with `RENDER_MOCK`): a synthetic image render job finishes, `GET /v1/jobs/:id/output` returns 200 with image bytes for the owner and 404 for a second user; today the client's URL returns 400
- Playwright on `/models/detail/` with the mock render: the result image element loads (natural width above zero)
- Integration with a stubbed RPC client and a fault injected between claim and credit: the first confirm fails after the claim; the retry returns 200 and the ledger shows exactly one credit for `purchase:{chain}:{tx}`; a third call returns 200 with `replayed` and the balance unchanged
- Integration with a stubbed RPC: a reverted receipt returns HTTP 409 with `tx_reverted` (today 400); a transaction whose `from` differs from the session address returns 403 `sender_mismatch` and claims nothing
- Integration: a second user posting the same transaction hash gets 409 `already_claimed` and no credit
- Build test: the path in `SITE_DEFAULT_OG` exists in the built `_site` and is a 1200×630 PNG; the OG handler for a synthetic project with no capture returns that URL
- Smoke: the existing token and render cases in workers/api/scripts/smoke_api.mjs still pass, including the unconfigured-treasury 503

**External decisions and dependencies**

- None gates the fixes. Token purchase stays switched off in production until OWNER configures `TOKEN_TREASURY_ADDRESS`; the fix should land before that
- OWNER approves the default share image

**Design** none

**Evidence** All four defects: backend audit sections 5 and 6 and infra audit section 4, confirmed by reading the cited lines in the repository in this session (`badRequest` ignores its third argument as a status; `assets/images/` does not exist while `assets/img/ga-og.svg` does). Nothing was executed; runtime behaviour is inferred from the code.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. Other maker defects in the audit (render jobs left `running` after a crashed request with the debit unrefunded; training dispatch that posts no dataset) are not in the plan's list for this issue and are left out; they deserve their own issue. The image route relies on the maker cookie being sent on an image request from the site to the API origin, which holds for the current same-site cookie settings; confirm after REL-609 checks the domain configuration.

### REL-611 · Docs and deploy-path cleanup: one documented way to build, deploy and roll back

**Priority** P2 · **Owners** OPS, WEB · **Depends on** REL-002, REL-609

The documentation describes a deploy path that is no longer the one in the repository. README.md (lines 28, 66, 147-185) and replit.md (lines 13, 39, 43) say Cloudflare Pages; the root wrangler.toml deploys an assets-only Worker through `scripts/cf-build.sh`; `.replit` still has a `[deployment]` block; `functions/p/_middleware.ts` is a Pages Function the Worker never runs; and the audit saw Pages-style Actions runs on main with no workflow file (inferred, unverified). Done means the docs match what REL-609 found, the dead path is removed or switched off, and a runbook covers deploy, rollback and migrations.

**Routes**

- none (no user-facing route changes; if the OG rewrite in `functions/p/_middleware.ts` is dropped, shared `/p/?id=` links rely on `GET /v1/og/projects/:id` instead)

**Files and components**

- README.md (architecture diagram, 'Cloudflare Pages setup' and deploy table rewritten for the static-assets Worker `generatedart`, Workers Builds, and `wrangler deploy --env production` from workers/api/; staging from REL-002)
- replit.md and .replit (remove the Pages statements and the `[deployment]` block at .replit:42-45)
- functions/p/_middleware.ts (delete, or document as unused; the choice follows the REL-609 finding on whether a Pages project still serves anything)
- docs/release/runbook.md (new: build, deploy, version rollback for both Workers, migration apply with a Time Travel bookmark first, pointer to the REL-605 restore drill)
- workers/api/wrangler.toml:148 (`GITHUB_SITE_REPO = "generatedart/generatedart"` does not match this repository; correct it or document why), and the missing `GITHUB_ORG` and `GITHUB_TEMPLATE_REPO` production vars
- workers/api/scripts/grant_curator.sh:56 (add `--env production` if REL-606 has not replaced the script)
- AUDIT.md (mark F-02 resolved with a pointer to the runbook) and .agents/memory/cloudflare-production-setup.md (replace the 2026-08-16 note on the diverged production schema with the reconciled state from REL-002)
- A docs check in the REL-003 site workflow

**API contract**

- No endpoint is added or changed

**Data contract**

- No table, key or secret is added
- The runbook lists, by name only, the bindings, secrets and vars each environment needs (the list in the routes audit: `DB`, `SESSIONS`, `RATE_LIMIT`, `CAPTURES`, `IMAGES`, `AI`; `JWT_SECRET` and the other secret names; the mock flags that must be absent in production) plus those added by the release issues
- No secret value, account id or token is written into any document

**Migration** None.

**Rollback** Documentation changes revert with the commit. Before the legacy Pages project is disabled, OPS records its settings in the runbook so it can be re-enabled; `functions/p/_middleware.ts` stays in git history.

**Acceptance tests**

- Docs check in CI: a search of README.md and replit.md for 'Cloudflare Pages' as the hosting target returns nothing, and `.replit` has no `[deployment]` block; today all three fail
- Docs check in CI: docs/release/runbook.md exists with the headings Build, Deploy static site, Deploy API, Roll back, Migrations, Restore, Environments; every command in it names an environment explicitly
- Dry run from a fresh clone following only the README: `bash scripts/cf-build.sh` produces `_site/`, and `npx wrangler deploy --dry-run` succeeds for the root Worker and, with `--env production`, for workers/api/ (no deploy is performed)
- Repository test: either `functions/` no longer exists or the README states that it is unused and why; no document claims Pages bindings are the rollback path
- Config test: the value of `GITHUB_SITE_REPO` in workers/api/wrangler.toml equals the value documented in the runbook, and `grant_curator.sh` (if still present) passes `--env production`
- Manual, recorded by OPS in the runbook: the REL-609 table shows one live deploy path for the site, and the legacy Pages project and its Actions runs are disabled or confirmed absent
- Link check: every relative link in README.md, AUDIT.md and docs/release/ resolves

**External decisions and dependencies**

- OPS, from REL-609: is a legacy Pages project still deploying or serving the domain? That fact decides whether `functions/p/_middleware.ts` is deleted and whether anything must be switched off in the Cloudflare and GitHub dashboards
- OWNER: which repository holds maker profile files (`GITHUB_SITE_REPO`), or whether that sync is retired now that REL-601 serves profiles from the API
- The exact version-rollback steps for Workers Builds are written into the runbook from the Cloudflare documentation at the time; they were not read in this project and are not asserted here

**Design** none

**Evidence** README, replit.md, .replit, both wrangler.toml files, functions/p/_middleware.ts and the curator script: read from the repository. 'Pages-style Actions runs appear on main' and whether Pages still deploys: inferred in the infra audit and unverified; production was not reachable in the audit session. AUDIT F-02 ('two competing static-deploy paths') open: infra audit section 4. The critic moved the deploy-path determination itself into REL-609, which is why this issue depends on it.

**Notes** The plan lists this P2 item by title only; owners and dependencies here are proposed. Risk of leaving this at P2: until REL-609 confirms which path serves production, a fix such as REL-001 could be merged and not served. REL-609 (P0) carries that check; this issue only cleans up afterwards. The Gemfile git-tag pin (F-19) and asset fingerprinting (AUDIT-10) are open prior-plan items that could be added here if OWNER wants them in scope.
