# Sweeper runbook (REL-407a, #64)

The sweeper runs every 5 minutes (`*/5 * * * *`, `src/orders/sweeper.ts`). It looks for stranded orders and repairs them through the same idempotent functions the primary path uses. Each run writes one row to `sweeper_runs` on `CONSUMER_DB`. That row holds counts and an error code only, never personal data, and is kept for 14 days.

## Settings

| Var | Default | Meaning |
|---|---|---|
| `SWEEP_ENABLED` | on | `"0"` skips the run (kill switch) |
| `SWEEP_BATCH` | 20 (max 100) | rows per check, oldest first |
| `SWEEP_UNCLAIMED_AFTER_S` | 180 | age of an open checkout attempt before the session is re-fetched |
| `SWEEP_UNSTARTED_AFTER_S` | 600 | time after the hold before a queued job counts as not started |
| `SWEEP_SUBMITTING_AFTER_S` | 600 | age of a `submitting` job before the sweeper re-drives it |
| `SWEEP_REFUND_PENDING_AFTER_S` | 3600 | age of an unsettled refund before it is re-driven |
| `REFUND_STUCK_ALERT_H` | 240 | hours before `refund_stuck` fires. This is a proposal: the owner decides it (#26). |

A run ends within about 60 s. Each of the four checks may use a quarter of that plus whatever earlier checks left over, so a slow provider cannot take the time of the others. A check that runs out records `error_code = budget`, and the next run continues with the oldest rows. If `budget` repeats, the provider is slow or `SWEEP_BATCH` is too high. Two runs can overlap, because every repair is a conditional update or an idempotent call.

## Alerts

All alerts go through `alert()` (#41). Each key carries the row id, so every row is muted separately for 5 minutes.

| Key | Severity | Meaning | Manual repair |
|---|---|---|---|
| `sweeper_repaired_claim:{order}` | warn | The sweeper claimed a paid session that the webhook never delivered. The order is now `paid` with job 1, as if the webhook had arrived. | Nothing for the order. If several appear, check webhook delivery at the provider (endpoint, signing secret, `webhook_events`). |
| `job_not_started:{job}` | warn | A queued job of a paid order is past its hold, and its Workflow did not start (no binding, `ORDER_WORKFLOW_ENABLED=0`, or a start error). | Fix the binding or the flag. The next run starts the job (`already exists` counts as success). Where there is no binding (local or staging before launch), use the inline driver. |
| `paid_without_job:{order}` | **page** | The order is `paid` but has no production job. That should be impossible, because the claim inserts the job in the same batch. | Nothing is automatic. Check the order's `order_events` and the snapshot. Then refund through the ops path (#76) or open attention (#67). Do not insert a job by hand. |
| `supplier_duplicate_order:{job}` | **page** | The supplier has more than one order for one job reference, either on a stuck job or in the 24 h sample of submitted jobs. | Nothing is automatic: no cancel and no refund. Cancel the extra order at the supplier by its id, keeping the one recorded in `production_jobs.supplier_order_id`. If the job is still `submitting`, keep the oldest order. Record what you did in the ops log. |
| `refund_failed:{refund}` | warn | The provider reports the refund as failed. The row is `failed`, and the order moves to `refund_failed` when it owes the money. | Ask the provider why (card expired or closed). Then retry through the ops refund path, which creates a new row with a new key. |
| `refund_stuck:{refund}` | warn, at most once a day per row | The refund is still `created` or `pending` after `REFUND_STUCK_ALERT_H`. | Look the refund up at the provider by `provider_refund_id`, or by the `refund_id` in its metadata. The sweeper keeps reading it back. Escalate to the provider if it really is stuck. |
| `sweeper_failed:{check}` | **page** | Something in the check threw. If it was one row, the rows behind it and the other checks still ran. The run recorded the first error as `{check}:{code}`. | Read the `commerce` log lines for that run: `sweeper_row_failed` names the order or job. If the same row fails on every run, look that order up at the provider and settle it by hand. Common causes are a D1 error or the provider being unreachable. The next run retries. |

## What each check does

- **unclaimed**:
  - Selects open checkout attempts with a session, on `awaiting_payment` orders, older than the threshold, and re-fetches each session.
  - A paid session goes through `fulfilCheckout(…, "sweeper")`, with the same guards as the webhook. Then the job starts and the receipt is sent (`afterClaim`).
  - An expired session closes its attempt.
  - An open session is left alone. Nothing expires on a local timer.
- **unstarted**:
  - Selects queued jobs of `paid` or `in_hold` orders whose hold ended more than the threshold ago.
  - A job with no `workflow_started_at` gets `startOrderWorkflow`.
  - A started job whose instance reports `errored` or `terminated` is restarted. Every step is idempotent.
- **submitting**:
  - Selects jobs in `submitting` past the threshold and calls `findOrdersByReference(job_id)`.
  - More than one supplier order triggers a page.
  - Otherwise `stepSubmit` runs. It looks up before creating: one existing order is persisted with no create, and none leads to exactly one create.
  - The check also samples up to 20 jobs submitted in the last 24 h and confirms one supplier order per reference.
- **refunds**:
  - A `created` row (no provider id) is re-run with `executeRefund` under the same key, `refund:{id}`. After 24 h it lists refunds on the payment first.
  - A `pending` row is read back with `retrieveRefund` and passed to `applyRefundEvent`.

## Rollback

Remove the `*/5 * * * *` trigger from `wrangler.toml` and redeploy, or set `SWEEP_ENABLED=0`. The primary paths keep working, but the gaps described in #64 reopen. Down migration: `migrations-consumer/down/0038_sweeper_runs.down.sql`.

## Checks after deploy (staging)

Two consecutive ticks should leave two `sweeper_runs` rows, no more than 6 minutes apart, with `error_code` null:

```sql
SELECT id, started_at, finished_at, error_code FROM sweeper_runs ORDER BY started_at DESC LIMIT 2;
```

A time-travel restore rewinds `production_jobs`. Run the sweeper before restarting any Workflow (#80), so the stuck-submitting lookup runs first and prevents a second supplier order.
