# Alerts and product events (REL-604a, #41)

Status: code in place. The destination and the drill are **not verified**. Both need OPS and the owner (see "Open decisions").

## Where alerts come from
| Key | Raised by | Severity | Fields sent |
|---|---|---|---|
| `uptime:{host}{path}` | per-minute probe (`src/lib/uptime.ts`) on `/health`, `/v1/me` (expects 401), `UPTIME_PROJECT_PROBE_URL` (`https://generatedart.com/make/`) | page | `url`, `expect`, `got`, `ms` |
| `cron_task_failed:{job}` | any scheduled job that throws (`src/cron.ts`): `uptime_probe`, `training_dispatch`, `training_poll`, `frozen_audit`, `prune_views`, `prune_metrics`, `provider_renewal` | page | `job`, `error_code` |
| sweeper keys (`sweeper_*`, `paid_without_job`, `refund_stuck`, ...) | reconciliation sweeper (`src/orders/sweeper.ts`, #64); runbook `runbooks/sweeper.md` | warn / page | `check`, `order_id`, `job_id`, `refund_id`, `count` |
| `order_needs_attention:{order}`, `attention_deadline_blocked:{order}` | exception recovery (`src/orders/attention.ts`, #67); runbook `runbooks/order-exceptions.md` | warn | `order_id`, `job_id`, `check` (reason) |
| `order_issue_reported:{order}` | customer 'Report a problem' (`src/orders/issues.ts`, #68); never carries the description | warn | `order_id`, `check` (issue type) |
| `ledger_mismatch:{kind}`, `ledger_match_stale`, `ledger_match_failed` | daily ledger match (`src/jobs/ledgerMatch.ts`, #79); runbook `runbooks/reconciliation.md` | page (critical kinds, stale) / warn | `check` (kind or phase), `order_id`, `job_id`, `count`, `error_code` |
| `notification_failed:{kind}` | order notices outbox (`src/notify/outbox.ts`, #84) after 5 tries with backoff; re-send from the workbench (`resend_mail` with the notice kind) | warn | `check` (kind), `order_id` |
| `provider_verification:google_health` | daily `provider_renewal` (`src/connect/verification.ts`, REL-213 #87): assessment ends within 60 days (warn), has ended (page while open, else warn), or `CONNECT_GOOGLE_HEALTH_MODE=open` with no `GOOGLE_HEALTH_ASSESSMENT_VALID_UNTIL` (page) | warn or page | `count` (days left), `status`, `error_code` |

`alert()` (`src/lib/alerts.ts`) sends a fixed summary and only the fields allow-listed in `LOG_FIELDS.alert_fields`. It never sends error text, emails, addresses or request input. Each key is muted for 5 minutes in `RATE_LIMIT` KV under `alert:mute:{sha256(key)[0:16]}`.

## Where alerts go
1. `ALERT_WEBHOOK_URL` (secret, optional) if it is set.
2. Otherwise `SLACK_WEBHOOK_URL` (secret). Whether it is set in production is UNVERIFIED (see `docs/release/production-state.md`).
3. If neither is set, or the post fails, the result is `unrouted`: an error-level `alert_unrouted` log line. It is loud in Workers Logs, but nobody gets paged.

Staging sets neither webhook, so drills never page production channels. CI and local runs use `ALERT_MOCK=1`, which records alerts and prints them as `alert` log lines.

## Staging drill (OPS; not run yet)
1. Set a staging-only webhook:
   ```bash
   npx wrangler secret put ALERT_WEBHOOK_URL --env staging
   ```
   Paste the staging channel's webhook when prompted.
2. Set `UPTIME_PUBLIC_BASE = "https://api.staging.generatedart.com"` and a deliberately bad `UPTIME_PROJECT_PROBE_URL` (for example `https://staging.generatedart.com/does-not-exist/`) in `[env.staging.vars]`, then deploy staging.
3. Within 2 minutes, expect exactly **one** message for `uptime:staging.generatedart.com/does-not-exist/`, then none for 5 minutes (the mute). Record the time and a screenshot in #41.
4. Restore the probe URL to `/make/` and redeploy. If the drill leaves the var unset, use `""`. Never use the old `/projects/genesis/`.

## Product events
- Registry: `src/analytics/events.ts`. It holds exactly the plan's 14 events, and every property is a closed list of strings.
- Server events call `emit(env, event, props)`. The three browser events (`entry_path_chosen`, `window_selected`, `render_completed`) arrive through `POST /v1/events`, sent by `client/lib/events.ts` `track()` with `credentials: "omit"`.
- Datasets: production writes to `ga_events`, staging to `ga_events_staging` and local to `ga_events_dev`. Analytics Engine is sampled and keeps data for 3 months, so it serves funnels only. Order counts come from D1.
- Rejected input (an unknown event, property or value) is dropped before the sink. Outside strict mode it is counted and logged as `analytics_rejected` with the reason only. Under `LOG_STRICT=1` it throws.
- Entry-path report for the native-companion decision (REL-210, #92): `workers/api/scripts/entry_path_report.mjs` (`--sql` prints the query). It returns exactly three columns: `measure` (`entry_path` or `source_class`), `value` and `count`. OPS runs it against `ga_events_staging` first with a read-only Analytics Engine token. It has not been run against any dataset yet.
  - **Offline and live, side by side.** Offline: `--input test/fixtures/entry-path-synthetic.json`, run in CI by `test/entry-path-report.test.mjs`. Live: `--dataset … --days N` with a token, run by OPS.
    - **Same rows.** Both keep `entry_path_chosen` and `window_selected`, with values in `connect`, `import` and `sample`; the SQL filters `blob2` to that list too. Both weight each datapoint by `_sample_interval`, and both print three columns.
    - **Differences:**
      - Offline has no time window; it counts every datapoint in the file. Live counts the last N days (1–90).
      - Offline counts are exact for the file. Live counts are Analytics Engine's sampled estimates, so at low volume a class can read 0 or jump by the sample interval.
      - Offline proves the aggregation and the column shape. Only a live run shows real traffic, whether the browser events reach the dataset (`POST /v1/events` with `credentials: "omit"`), and whether ad blockers drop them.
      - Live needs `CLOUDFLARE_ACCOUNT_ID` and a read-only Analytics Engine token. OPS holds both; staging comes first.
      - Interpreting the counts for the native-companion decision is OWNER's call (#92). The report states no threshold.

## Open decisions
- Which channel receives production alerts, and who is on it (OPS and owner).
- Whether an Analytics Engine dataset outside the EU stores is acceptable (D11 / REL-004c #27). The events carry no personal data by construction.
- Whether the browser may call `/v1/events` before Keep (#41 note 1). If not, drop the three browser events.

## Rollback
Revert the PR, then set `UPTIME_PROJECT_PROBE_URL = ""` rather than the old URL. Datapoints already written expire with the dataset.
