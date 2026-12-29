# Ops alert runbook (REL-604b, #81)

Every five minutes the API Worker (`* * * * *` cron, fifth minute) evaluates the rules below from the consumer database (`src/jobs/alertRules.ts`). A rule that starts firing sends **one** alert. While it keeps firing, it sends one reminder every 15 minutes (critical rules) or every 60 minutes (warn rules). W4 and R3 can stay open for days while someone works on them, so they remind daily. When it clears, it sends **one** `resolved` message. Each alert carries the environment, rule, code, severity, count, the age of the oldest item and a link to the queue. It never carries an email, name, address, order number, piece id, free text or amount.

**Status of this document:** the thresholds are the defaults proposed in #81, and OPS confirms them. The production channel, the on-call rota and the response times are OPS decisions that are not yet made. The staging drill (gate G7) has not run. Rules whose source is marked *pending* report `unavailable` until the named issue adds their table; they cannot fire yet.

## Local rehearsal

`node workers/api/scripts/alert_rehearsal_local.mjs <state-dir> --record docs/release/alert-rehearsal-local.md` runs the drill below against `wrangler dev` with the mock sink and synthetic signals in local D1. It covers fire, remind, mute and resolve for every rule with a live source, `unavailable` for the rest, and `/health/ops` 503 → 200. It takes up to 15 minutes, because the evaluator runs on every fifth minute. The last record is `docs/release/alert-rehearsal-local.md`. It is not gate G7.

## Staging drill (gate G7)

`workers/api/scripts/alert_drill.mjs` runs against staging only and refuses every other remote environment. OPS or REL runs it; it has not run yet. It needs staging's real database ids (#23) and a staging alert channel (`docs/release/alerts.md`).

1. Dry run, which prints the SQL and touches nothing: `node scripts/alert_drill.mjs --env staging` (from `workers/api`).
2. With the operator watching the staging channel: `DRILL_OPERATOR="<name>" DRILL_ON_CALL="<name>" node scripts/alert_drill.mjs --env staging --execute`.
3. It writes `docs/release/alert-drill-YYYY-MM-DD.md`. Fill in the last column: did each message, and its `resolved`, reach the channel once? The script reads `alert_state` and cannot see the channel.

It induces W1, W2, S1, S2, S5, S6, R1 and R3 with synthetic rows that hold no address, email or piece, waits up to 6 minutes for each to fire, then cleans up and waits up to 16 minutes for each to resolve. It stops before planting anything if one of these rules is already firing. If a run is interrupted, use the `--cleanup` command it printed at the start. Three limits:

- W2 is a count written to the database. Nothing outside the Worker can break the handler on demand; `test/alert.signals.test.mjs` proves that a real failure is counted.
- S6 uses an old `ledger_match` heartbeat. The sweeper's own is renewed every five minutes.
- W3, W4, W5, S3, S4, R2 and B1 are not in the drill. The local rehearsal covers their evaluation.

`node scripts/alert_drill.mjs --env local --persist-to <state-dir>/wrangler-state --execute` runs the same steps against the stack from `scripts/slice_a_local.sh <state-dir>`.

## Silencing and rollback

| What | How | Effect |
|---|---|---|
| Mute one rule for a while | `npx wrangler kv key put --env <env> --binding RATE_LIMIT "alert:mute:<rule>" 1 --ttl <seconds> --remote` | Still evaluated and recorded in `alert_state`; nothing is sent until the key expires. |
| Disable a rule | Add it to `ALERT_RULES_DISABLED` (comma-separated) in the environment's vars and deploy the config | Not evaluated; its state is left as it was. |
| Stop rule alerting | Remove `alert_eval` from `JOBS["* * * * *"]` in `src/cron.ts` | Back to uptime and cron-failure alerts only. The down migration drops the three tables. |

## Outside prober

`GET /health/ops` returns `200 {"ok":true}` when the `sweeper` and `alert_eval` heartbeats are both newer than 15 minutes, otherwise `503 {"ok":false}`. It is rate limited to 30 requests a minute per IP and never cached. The uptime probe inside the Worker cannot see its own Worker stop, so OPS points an **outside** prober at this endpoint. Which prober is an OPS decision. The sweeper beats after every run, so the endpoint returns 503 on a new deployment until the first five-minute tick, and stays 503 while `SWEEP_ENABLED=0`.

## Rules

<a id="webhook_signature_failures"></a>
### W1 `webhook_signature_failures` (warn)
**Fires when** there are 3 or more payment webhook signature failures in 10 minutes (counter `webhook_sig_fail`).
**First action:** check that the webhook signing secret in this environment matches the provider dashboard and has not been rotated. A burst from a single source may be probing: confirm that the route still rejects it.

<a id="webhook_handler_errors"></a>
### W2 `webhook_handler_errors` (critical)
**Fires when** the payment webhook route returns any 5xx in 10 minutes (counter `webhook_handler_error`). A missing signing secret (503) counts only while `CHECKOUT_ENABLED=1`. If the database itself is down the count cannot be written either: look for `alert_eval` log lines with `count_failed`.
**First action:** `npx wrangler tail --env <env>` and filter on the webhook route; read the `error_code` in the access lines. The provider retries, so fix forward or roll back (runbook: Roll back).

<a id="sweeper_repaired_paid_claim"></a>
### W3 `sweeper_repaired_paid_claim` (critical) · source `sweeper_runs`
**Fires when** a sweeper run in the last 30 minutes found a paid session the webhook never claimed (`unclaimed_repaired`). An abandoned checkout does not count. Webhook delivery is failing.
**First action:** check the provider's webhook delivery log for this endpoint, then W1 and W2.

<a id="paid_unfulfillable"></a>
### W4 `paid_unfulfillable` (critical) · source `orders`
**Fires when** any order is in `paid_unfulfillable`.
**First action:** open the queue. Each order needs a refund or a manual fulfilment decision.

<a id="supplier_callback_errors"></a>
### W5 `supplier_callback_errors` (warn)
**Fires when** there are 3 or more supplier callback errors in 30 minutes (counter `supplier_callback_error`).
**First action:** check the supplier's status page and the callback signing secret.

<a id="paid_without_job"></a>
### S1 `paid_without_job` (critical) · source `orders`, `production_jobs`
**Fires when** an order is paid (or in its hold) and its job is still `queued` after the payment hold (`ORDER_HOLD_MINUTES`, default 45) plus 15 minutes. The claim creates the job with the payment, so a job that has not left `queued` is a job that has not started. The time counts from the payment or, for a job that was resubmitted, from the resubmission. A `held` job is S4's.
**First action:** check the order's workflow instance. If it is blocked, see S5.

<a id="job_stuck_submitting"></a>
### S2 `job_stuck_submitting` (critical) · source `production_jobs`
**Fires when** a job has been in `submitting` for longer than 10 minutes.
**First action:** check that the supplier API is reachable, then retry the submission from the queue.

<a id="production_overdue"></a>
### S3 `production_overdue` (warn) · source `production_jobs`
**Fires when** a job has been accepted by the supplier (`submitted`) or in production (`in_production`) longer than `PRODUCTION_SLA_DAYS` (default 10) with no shipment.
**First action:** ask the supplier for the status. Tell the customer through the order page if the delay is confirmed.

<a id="needs_attention_stale"></a>
### S4 `needs_attention_stale` (warn) · source `order_attention`
**Fires when** an item has been in the needs-attention queue for more than 24 hours.
**First action:** assign it in the queue.

<a id="workflow_errored"></a>
### S5 `workflow_errored` (critical) · source `job_fulfilment`
**Fires when** the last Workflow run of a job failed and its order is not finished (delivered, cancelled, refunded, or a lost dispute with no print on its way). The run records its own failure (`end_reason = 'workflow_errored'`, `ended_at` empty). The mark goes when a restarted run reads the supplier, when a run ends, or when the job is resubmitted. An instance that was terminated by hand, or stopped by the platform, leaves no mark.
**First action:** find the `workflow_errored` log line (order id, job id, error code) and read the failing step with `npx wrangler workflows instances describe <workflow name> <instance id>`; the instance id is `job_fulfilment.workflow_instance_id`. Every step can run again safely, so restart the instance once the cause is gone. The sweeper restarts only a job that is still `queued`. No queue lists exactly these orders, so the link opens all orders.

<a id="heartbeat_stale"></a>
### S6 `heartbeat_stale` (critical)
**Fires when** a producer that has reported at least once is older than its limit: `sweeper` and `alert_eval` 15 minutes; `ledger_match`, `backup` and `retention` 26 hours. The `sweeper` and `alert_eval` heartbeats also drive `/health/ops`. A job that is switched off after it has run (`SWEEP_ENABLED`, `LEDGER_MATCH_ENABLED`, `RETENTION_ENABLED`) goes stale and pages: mute the rule if that is intended. The same goes for `RETENTION_DRY_RUN=1`: a dry run deletes nothing, so it does not renew the `retention` heartbeat.
**First action:** look for `cron_task_failed` alerts and the `cron` log lines of that job.

<a id="refund_failed"></a>
### R1 `refund_failed` (critical) · source `orders`
**Fires when** any order is in `refund_failed`, or has a failed refund that no later refund of the same payment covers. The count is the refund-failed queue count. A failed row stays `failed`; a new refund of that payment clears the alert.
**First action:** open the queue and read the provider's failure reason. Retry, or refund by another route.

<a id="refund_pending_long"></a>
### R2 `refund_pending_long` (warn) · source `refunds`
**Fires when** a refund has been `created` (its provider call has not gone out) or `pending` longer than `REFUND_PENDING_HOURS` (default 48).
**First action:** check the refund at the provider.

<a id="dispute_opened"></a>
### R3 `dispute_opened` (critical) · source `disputes`
**Fires when** a dispute is opened. The alert carries `due_in_h`, the hours until the response is due.
**First action:** gather the order evidence and respond before the due date.

<a id="backup_missing"></a>
### B1 `backup_missing` (critical) · registered by #80
**Fires when** `BACKUP_ENABLED=1` and the `backup` heartbeat is missing or older than 26 hours, meaning no nightly export was stored.
**First action:** look up today's `backup-YYYY-MM-DD` Workflow instance (`npx wrangler workflows instances describe generatedart-consumer-backup-<env> backup-YYYY-MM-DD`) and read the failing step. A `backup_unconfigured:<names>` error lists the vars or secrets that are missing. Time Travel still covers the last 30 days. See `docs/release/restore-runbook.md`.

<a id="retention_missing"></a>
### T1 `retention_missing` (critical)
**Fires when** `RETENTION_ENABLED=1`, `RETENTION_DRY_RUN` is not `1`, and the `retention` heartbeat is missing or older than 26 hours: expired personal data is not being deleted. The heartbeat is written only when every retention rule succeeded. Right after switching retention on it fires until the first run at 04:00 UTC: mute it until then.
**First action:** read the last row of `retention_runs`. `detail_json` has one count per rule, and `-1` marks a rule that failed; the `retention_rule_failed` log line names it too. A run without `finished_at` stopped part-way. Every rule can run again safely, and the next daily run retries it.

## Other alerts

- `cron_task_failed:<job>`: a scheduled job threw. The other jobs of the same tick still ran. Read the job's `cron` log line (`error_code`).
- `cron_unknown`: a cron trigger fired that `src/cron.ts` has no jobs for, so nothing ran. Compare the triggers in `wrangler.toml` with the keys of `JOBS`; the `cron` log line names the string.
- `uptime_failed`: the in-Worker uptime probe (`src/lib/uptime.ts`).
- Rules registered later by other issues: `ledger_mismatch_critical` and `ledger_match_stale` (#79), `retention_unconfigured` (#77), `notification_failed` (#84).

## Deploy guard

Run this before a production deploy:

```bash
npx wrangler secret list --env production --format json > /tmp/secrets.json
node scripts/check_alert_config.mjs --env production --secrets-json /tmp/secrets.json
```

The guard fails when `ALERT_MOCK` (or `ANALYTICS_MOCK`) is set, or when neither `ALERT_EMAIL_TO` nor a `SLACK_WEBHOOK_URL` / `ALERT_WEBHOOK_URL` secret is configured. The secret list holds names only. Without it, the channel check reports UNVERIFIED.
