# Daily ledger match (REL-407b #79)

## What the job does

`runLedgerMatch` lists payment-provider objects (payments, refunds, disputes) and supplier orders for a window, and compares them with D1 in both directions.

- **Window:** it starts 72 hours before the point up to which finished runs cover all time without a gap, and runs to 10 minutes ago. A manual run over a later window does not move that point. The first run starts at the first order.
- **Writes:** only `ledger_runs` and `ledger_mismatches`.
- **Never:** it never creates, refunds, cancels or expires anything.

## Switching it on

| Setting | Effect |
|---|---|
| `LEDGER_MATCH_ENABLED=1` | Turns the job on |
| Daily cron `0 4 * * *` (`ledger_match`) | Starts a run |
| `*/5` (`ledger_resume`) | Resumes a run that stopped at its budget (40 pages or 200 objects a tick) or on an error |
| `*/5` (`ledger_stale`) | Pages `ledger_match_stale` once a day when there has been no `ok` run for 26 hours |

**Rollback:** unset the var. The tables are additive.

## Mismatch kinds and what to do

The workbench (#76) lists every open mismatch, with or without an order: `/admin/orders/` → Reconciliation, which reads `GET /v1/admin/reconciliation`. The tab names the next step from this table (`client/admin/money.ts`; keep the two in step) and changes nothing itself: acknowledging and resolving are API calls.

| Kind | Severity | Meaning | First action |
|---|---|---|---|
| `orphan_charge` | critical | The provider shows a succeeded payment that no order holds | Find the session in the provider dashboard. Refund it there, or attach it if the webhook was lost (the sweeper #64 normally claims these). |
| `duplicate_charge` | critical | A second succeeded payment for an order that already has one | Refund the duplicate (#60 covers the automatic case) |
| `missing_payment` | critical | An order is paid in D1, but the provider does not have that payment or did not take the money | Hold the print. Check that the keys belong to the right account, then escalate |
| `amount_or_currency_mismatch` | critical | The captured amount or currency differs from D1 | Stop and escalate. Do not edit D1. |
| `orphan_refund` | critical | A provider refund with no D1 row (dashboard refund) | Record it, or reverse it, with the owner |
| `missing_refund` | critical | D1 has a refund the provider does not know | Check the keys first. The buyer may not have their money: refund from the provider's dashboard only after finding out why |
| `refund_state_mismatch` | critical | The provider refund state or amount differs from D1 | Re-apply the refund event (#61). A refund that failed later shows up here. |
| `refund_sum_exceeds_captured` | critical | Succeeded refunds add up to more than the captured amount | Escalate to finance |
| `dispute_unflagged` | critical | The provider has a dispute that D1 does not | Replay the dispute webhook (#61), then answer the dispute |
| `dispute_state_mismatch` | critical | A dispute is open in D1 but closed, or unknown, at the provider. The order stays on hold until it is closed here | Resend the dispute event from the provider's dashboard |
| `duplicate_supplier_order` | critical | Two live supplier orders carry one job id | Cancel the extra order at the supplier (workbench `cancel` targets ours) |
| `orphan_supplier_order` | critical | A supplier order whose reference is not one of our jobs, or whose job we have cancelled or closed | Check the supplier dashboard. Cancel it if it is not ours, or if the buyer already has the money back. |
| `missing_supplier_order` | critical | A job we recorded as submitted has no supplier order | Use workbench `resubmit` or `reprint` |
| `mode_mismatch` | critical | A live object in staging, or a test object in production | Check the keys |
| `order_status_mismatch` | warn | The provider shows the payment succeeded while the order is still awaiting payment | The sweeper claims it; check again after 5 minutes |
| `supplier_state_ahead` | warn | The supplier stage is ahead of the job | The workflow poll catches up; check that it is running |

Each kind is opened once (deduped on `dedupe_key`). A repeat detection only updates `last_seen_at`. One that was cleared and comes back is opened again and pages again. One an operator resolved stays resolved while the provider shows the same facts, and opens again when they change. A second payment that was refunded in full is not a mismatch. A mismatch whose object was rechecked in a complete run, and was not seen again, is set to `resolved` with reason `cleared`. Acknowledging or resolving a mismatch by hand is audited.

## Supplier reverse check (D7)

The supplier client exposes `listOrders`; the mock supplier implements it, and the real one is grade C until #25. If the supplier has no list-by-date call, `supplier_reverse` is recorded as `not_supported`. The lookups by our own references still run. OPS then compares the supplier's invoice by hand once a month. The owner must accept or reject that gap.

## Read-only query when the workbench is not available

```bash
npx wrangler d1 execute CONSUMER_DB --env production --remote --command "SELECT kind, severity, order_id, provider_ref, first_seen_at, last_seen_at FROM ledger_mismatches WHERE state = 'open' ORDER BY severity, last_seen_at DESC"
```

## Report

`GET /v1/admin/reconciliation` returns these fields:
- `last_run`: the latest run, with its window, its object counts, how many rows it opened and cleared, the supplier reverse-check result and any error.
- `report.open`: open rows counted by kind and severity.
- `report.last_ok_at`: when the last run finished `ok`.

## Outages

A payment or supplier error on any page:
- marks the run `partial`, keeping its cursor and the error code
- raises one `ledger_match_failed` alert

The `*/5` `ledger_resume` tick then continues from that page. Rows already opened are keyed by `dedupe_key`, so a resumed run never duplicates them.
