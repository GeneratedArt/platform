# Alert rehearsal, local (REL-604b #81)

Run 2026-12-09 at commit `0587874` with `node workers/api/scripts/alert_rehearsal_local.mjs`: `wrangler dev`, the real rules and cron, the mock alert sink (`ALERT_MOCK=1`), and synthetic signals in local D1. This is **not** the staging drill (gate G7). G7 needs the staging channel, the on-call rota and an operator; see `docs/release/alert-runbook.md`.

| Step | Result |
|---|---|
| /health/ops is 503 with a stale sweeper and no evaluator heartbeat | pass |
| pass 1: the evaluator ran | pass |
| pass 1: webhook_signature_failures fires and is sent to the mock sink | pass |
| pass 1: webhook_handler_errors fires and is sent to the mock sink | pass |
| pass 1: supplier_callback_errors fires and is sent to the mock sink | pass |
| pass 1: heartbeat_stale fires and is sent to the mock sink | pass |
| pass 1: backup_missing fires and is sent to the mock sink | pass |
| pass 1: the 10 rules without a table report unavailable | pass |
| pass 1: sweeper_repaired_paid_claim has no state | pass |
| pass 1: paid_unfulfillable has no state | pass |
| pass 1: paid_without_job has no state | pass |
| pass 1: job_stuck_submitting has no state | pass |
| pass 1: production_overdue has no state | pass |
| pass 1: needs_attention_stale has no state | pass |
| pass 1: workflow_errored has no state | pass |
| pass 1: refund_failed has no state | pass |
| pass 1: refund_pending_long has no state | pass |
| pass 1: dispute_opened has no state | pass |
| pass 2: webhook_handler_errors reminds | pass |
| pass 2: supplier_callback_errors reminds | pass |
| pass 2: heartbeat_stale reminds | pass |
| pass 2: backup_missing reminds | pass |
| pass 2: webhook_signature_failures is muted, still firing, not sent | pass |
| pass 3: webhook_signature_failures resolves | pass |
| pass 3: webhook_handler_errors resolves | pass |
| pass 3: supplier_callback_errors resolves | pass |
| pass 3: heartbeat_stale resolves | pass |
| pass 3: backup_missing resolves | pass |
| /health/ops is 200 with fresh sweeper and evaluator heartbeats | pass |

Result: every step passed.
