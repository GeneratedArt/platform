# Order exceptions runbook (REL-506a, #67)

An order needs an action when the supplier rejects the address or asset, the supplier pauses the order (`has_issue`), or the ordered master is unavailable after payment. The order moves to `needs_attention`, and one `order_attention` row opens with `deadline_at = now + ATTENTION_AUTO_REFUND_HOURS`. The default is 120 h, which is an owner decision (#26). At the same time alert `order_needs_attention` (warn) and analytics `order_issue` fire.

The attention closes with exactly one resolution:

| Resolution | How |
|---|---|
| `resubmitted` | The customer posts a corrected address (`POST /v1/orders/:id/address`), or an operator runs `resubmit`. |
| `reprinted` | An operator runs `reprint`. |
| `refunded` | An operator runs `refund` for the remaining amount. |
| `auto_refunded` | The deadline passed (5-minute cron, `expireAttention`). |
| `cleared` | The supplier lifted its hold, or the job shipped. |

## Reasons

| Reason | Source | Usual action |
|---|---|---|
| `address` | supplier rejected the recipient | The customer fixes it on the order page (same country only, three tries). Otherwise an operator refunds. |
| `asset` | supplier could not fetch the file | Check `masters/ordered/{order_id}/` and the asset token route, then `resubmit`. |
| `master_unavailable` | the ordered master is missing or its hash differs | Never re-render (#54). Refund, or re-proof outside this tool. |
| `supplier_hold` | supplier reports an issue on a live order | Read the supplier dashboard. The hold clears on re-fetch, or the order is refunded at the deadline after the supplier cancel is confirmed. |
| `other` | SKU or other permanent refusal | Refund. |

## Operator actions (P0, until the REL-509 #76 workbench)

The routes are `GET /v1/internal/orders/attention` and `POST /v1/internal/orders/:id/actions`. They require `Authorization: Bearer $OPS_ACTION_TOKEN`, a secret of at least 32 random bytes. If the secret is unset, both routes answer 503.

Whether the token is set in production before #76 is an owner decision.

Use the script, which reads the token from the environment:

```bash
OPS_ACTION_TOKEN=... node workers/api/scripts/ops_order_action.mjs list --base https://<staging api host>
```

```bash
OPS_ACTION_TOKEN=... node workers/api/scripts/ops_order_action.mjs ord_... refund --reason "Supplier lost the parcel, refund agreed" --operator alex --amount 1345 --base https://<staging api host>
```

Every action needs a reason of 10 to 500 characters, an operator name and an idempotency key (the script makes one and prints it). A retry with the same key returns the stored result and does nothing new. Each accepted action writes one row to `order_actions`, which is append-only: triggers abort any UPDATE or DELETE. Until #76, the operator name is self-declared.

| Action | Allowed when | Effect |
|---|---|---|
| `resubmit` | open attention, and the job is held or failed with no supplier order | Requeues the same job id under a fresh Workflow instance. Lookup before create still applies. |
| `reprint` | no active job (for example, job 1 delivered) | Creates job `seq + 1`, kind `reprint`, with a new id. That gives it a new supplier reference, idempotency key and asset token. It reuses `masters/ordered/{order_id}/` and makes no charge. |
| `refund` | no open dispute; amount at most captured minus already refunded | A **full** refund cancels the print first (through #66): a job not yet submitted is closed, a submit in flight is waited for (`supplier_cancel_pending`, refunded once it settles), and a supplier order is cancelled and confirmed. `--without-supplier-cancel` refunds past a known supplier order and must be explained in the reason. A **partial** refund leaves the print alone. The admin page's refund follows the same rules. |
| `close_job` | a queued or held job with no supplier order | The job becomes `cancelled`. Use it before a reprint when the original will not be resubmitted. A paid order gets an attention row with a deadline, so it ends in a reprint or a refund. |
| `extend_deadline` | open attention | Moves the deadline by `--hours` (1 to 720). It also clears a blocked marker. |

**Before a reprint**, check by hand:

1. The supplier order for the earlier job is delivered or cancelled, not still in production.
2. The ordered master exists and matches `master_sha256`.
3. The customer agreed, under the reprint policy (#56).

## Deadline

Every 5 minutes, `expireAttention` handles each open row past its deadline:

- **Job shipped or delivered:** the row is resolved as `cleared`.
- **Live supplier order:** the order is cancelled through #66. The refund is made once the supplier confirms the cancel, and the row is resolved as `auto_refunded`.
  - If the supplier **refuses** the cancel, nothing is refunded, the row stays open and page alert `attention_deadline_blocked` fires once. Resolve it by hand: either the order ships, or refund with `--without-supplier-cancel` and a reason.
- **No supplier order:** the job is closed, `autoRefund(attention_timeout)` runs, and the row is resolved as `auto_refunded`.
- **Open dispute:** no refund is made (#61).

## Supplier cost alert

`supplier_cost_drift` (warn) fires just before a job is submitted, when a live supplier quote differs from the cost stored with the order by more than `SUPPLIER_COST_ALERT_BP`, up or down. The default is 1000 (10 %), a proposal for the owner to set (#26). `expect` and `got` are items plus shipping in minor units; `code` is the currency. The print is submitted anyway. If more than one order alerts, compare the supplier's price list with the catalogue. When the supplier cannot be asked, the log line `order_step` with step `cost_check` says `unavailable` and no alert is sent.

## Rollback

Unset `OPS_ACTION_TOKEN`: the operator routes then answer 503. Before reverting the code, resolve the open rows. Without it, held jobs wait, the #64 alerts fire, and no deadline refund happens. The down migration drops `order_actions`, which is the only record of operator refunds and reprints. Run it only in staging.
