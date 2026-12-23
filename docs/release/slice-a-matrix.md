# Slice A state-by-method matrix (REL-608a, #69)

Every state and transition of the order state machine (REL-400 #58, `workers/api/src/orders/state.ts`) has one row. Each row names how the state is induced in CI (fake payment client, mock supplier, fault injection) and in staging (real payment and supplier sandboxes). `workers/api/test/matrix.complete.test.mjs` fails when a transition has no row, or when a row names a spec file that does not exist.

Status on 2026-12-23:
- `tests/e2e/slice-a/commerce.test.mjs` drives the real handlers in a local Worker with the S07 fakes and the mock mail adapter. `tests/e2e/slice-a/buyer.test.mjs` drives the buyer UI: import, window, Keep, proof, checkout and return. Rows that name one of them are covered in CI with mocks.
- The specs cover more than the matrix has rows for: a late expired event after the paid claim, paid events after a cancellation, five concurrent paid deliveries, recovery after a supplier timeout and after a kill between create and persist, and the #82 leak scan. Their notes are in `evidence.jsonl`.
- Rows that name a file in `workers/api/test/` are driven in the unit suite through the real route, signed webhook or supplier observation, with the same fakes. The file was chosen from the `order_events` rows that the suite writes, not from test names. `orders.state.test.mjs` is not named, because it walks the state machine directly.
- Two transitions stay `planned:`, because no code path writes them today; `matrix.complete.test.mjs` holds that list. `needs_attention` → `shipped`: a cleared hold goes through `in_production` first. `refund_failed` → `refunded`: a refund made at the provider goes through `refund_pending` first.
- `*` → `disputed` is driven from every state in which an order rests. `cancelled` and `paid_unfulfillable` with money captured move on to `refund_pending` in the call that writes them.
- The spec that exists today is `tests/e2e/slice-a/journey.test.mjs`. It covers the pre-order part of the journey (import, window, render, capture, format) on today's `/make/`, in six projects.
- Staging cells are all UNVERIFIED: staging does not exist yet (#23) and there are no sandbox accounts yet (#26).

`*` in **from** means every state except `awaiting_payment` and `disputed` (the `DISPUTABLE` list in `state.ts`).
In the spec columns, `planned: name (#issue)` marks a spec that will be written when that issue lands. A path in backticks is a spec that exists.

## Pre-order journey (no order state yet)
| Step | CI method (mock) | CI spec | Staging method (sandbox) | Staging spec |
|---|---|---|---|---|
| import a generated file, select its window, render, capture, choose a format | built `_site`, API mocked, sentinel CSV | `tests/e2e/slice-a/journey.test.mjs` | staging site and API | planned: slice-a-sandbox |
| keep with an email code | mail mock `GET /v1/internal/mail-mock` | planned: journey-happy (#43, #45, #46) | `MAIL_ALLOWED_RECIPIENT_DOMAINS` | planned: slice-a-sandbox |
| proof, address, quote | fake clients | planned: journey-happy (#54, #57) | supplier sandbox quote | planned: slice-a-sandbox |

The whole purchase, from import to the paid order page, also runs with the keyboard only and under reduced motion: `tests/e2e/slice-a/keyboard.test.mjs` (Chromium 1440, fakes).

## Order transitions
| From | To | CI method (mock) | CI spec | Staging method (sandbox) | Staging spec |
|---|---|---|---|---|---|
| `awaiting_payment` | `paid` | signed `paid` fixture → stubbed payment client; spec: happy path (paid webhook ×3), pending return; buyer.test.mjs (UI). still planned: payment-events (#60) | `tests/e2e/slice-a/commerce.test.mjs` | sandbox test card on the hosted page (or manual run, slice-a-manual-pay.md) | planned: slice-a-sandbox |
| `awaiting_payment` | `paid_unfulfillable` | amount-mismatch fixture; sample piece; master_missing fault | `workers/api/test/webhook.payments.test.mjs` | amount-mismatch session in sandbox | planned: slice-a-sandbox |
| `awaiting_payment` | `cancelled` | account deletion expires the open session, then closes the order | `workers/api/test/account.orders.test.mjs` | session expire call | planned: slice-a-sandbox |
| `paid` | `in_hold` | workflow start after paid batch; spec: happy path; buyer.test.mjs (UI) | `tests/e2e/slice-a/commerce.test.mjs` | as CI, after a sandbox payment | planned: slice-a-sandbox |
| `paid` | `cancel_requested` | POST cancel before the hold starts | `workers/api/test/orders.cancel.test.mjs` | — | — |
| `paid_unfulfillable` | `refund_pending` | claim guard refuses → automatic refund (fake client) | `workers/api/test/webhook.payments.test.mjs` | sandbox refund API | planned: slice-a-sandbox |
| `in_hold` | `submitting` | tick past ORDER_HOLD_MINUTES=1; spec: happy path; buyer.test.mjs (UI) | `tests/e2e/slice-a/commerce.test.mjs` | hold shortened by var | planned: slice-a-sandbox |
| `in_hold` | `cancel_requested` | POST cancel during hold; spec: cancel in hold (#66) | `tests/e2e/slice-a/commerce.test.mjs` | — | — |
| `in_hold` | `needs_attention` | ordered master's hash differs | `workers/api/test/orders.workflow.test.mjs` | — | — |
| `submitting` | `in_production` | mock supplier `accept`; spec: happy path; buyer.test.mjs (UI) | `tests/e2e/slice-a/commerce.test.mjs` | supplier sandbox accept | planned: slice-a-sandbox |
| `submitting` | `needs_attention` | fault `supplier_create_timeout`; script `reject`; spec: supplier rejection (script `reject`); the create timeout is retried, not held: partial step (#62) | `tests/e2e/slice-a/commerce.test.mjs` | — | — |
| `submitting` | `cancel_requested` | cancel after the supplier order was saved and before the order moved (Worker killed in between) | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `in_production` | `shipped` | mock supplier `ship`; spec: happy path; buyer.test.mjs (UI) | `tests/e2e/slice-a/commerce.test.mjs` | supplier sandbox, if it advances (unknown, #25) | planned: slice-a-sandbox |
| `in_production` | `needs_attention` | mock supplier `hold`; spec: attention expiry (mock supplier `hold`) (#67) | `tests/e2e/slice-a/commerce.test.mjs` | — | — |
| `in_production` | `cancel_requested` | POST cancel after submit; spec: cancel after submit (#66) | `tests/e2e/slice-a/commerce.test.mjs` | — | — |
| `in_production` | `cancelled` | mock supplier `cancel` (supplier-side) | `workers/api/test/orders.workflow.test.mjs` | — | — |
| `shipped` | `delivered` | mock supplier `deliver`; spec: happy path; buyer.test.mjs (UI) | `tests/e2e/slice-a/commerce.test.mjs` | supplier sandbox, if it advances (unknown, #25) | planned: slice-a-sandbox |
| `shipped` | `needs_attention` | supplier hold after the parcel left | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `delivered` | `needs_attention` | operator reprint after 'arrived damaged' | `workers/api/test/orders.attention.test.mjs` | — | — |
| `needs_attention` | `in_hold` | operator fixes address and resubmits | `workers/api/test/orders.attention.test.mjs` | — | — |
| `needs_attention` | `in_production` | supplier hold cleared on the next refresh | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `needs_attention` | `shipped` | operator records a shipment | planned: exception-path (#67) | — | — |
| `needs_attention` | `delivered` | delivery observed while the hold is still open | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `needs_attention` | `cancel_requested` | attention deadline passes with a live supplier order | `workers/api/test/orders.attention.test.mjs` | — | — |
| `needs_attention` | `refund_pending` | deadline refund (ATTENTION_AUTO_REFUND_HOURS shortened); spec: attention expiry, supplier rejection (#67) | `tests/e2e/slice-a/commerce.test.mjs` | — | — |
| `cancel_requested` | `cancelled` | mock supplier confirms cancel; spec: cancel in hold, cancel after submit (#66) | `tests/e2e/slice-a/commerce.test.mjs` | — | — |
| `cancel_requested` | `in_production` | supplier refuses a cancel it had not answered; the same when the parcel already left | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `cancel_requested` | `needs_attention` | supplier reports a problem while the cancel is pending | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `cancelled` | `refund_pending` | refund after cancel (fake client); spec: cancel in hold, cancel after submit (#66) | `tests/e2e/slice-a/commerce.test.mjs` | sandbox refund API | planned: slice-a-sandbox |
| `cancelled` | `paid_unfulfillable` | unpaid order closed by account deletion, then a signed `paid` event | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `refund_pending` | `refunded` | signed refund-succeeded fixture | `workers/api/test/refunds.test.mjs` | sandbox refund API | planned: slice-a-sandbox |
| `refund_pending` | `refund_failed` | fault `refund_failed`; failed-refund fixture | `workers/api/test/refunds.test.mjs` | — | — |
| `refunded` | `refund_failed` | failed event for a refund that had succeeded | `workers/api/test/refunds.review.test.mjs` | — | — |
| `refund_failed` | `refund_pending` | operator retry (workbench) | `workers/api/test/refunds.test.mjs` | — | — |
| `refund_failed` | `refunded` | operator records an external refund | planned: exception-path (#76) | — | — |
| `disputed` | `in_production` | signed dispute-won fixture | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `disputed` | `shipped` | signed dispute-won fixture | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `disputed` | `delivered` | signed dispute-won fixture | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `disputed` | `refunded` | signed dispute-won fixture on an order that was already refunded | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `disputed` | `needs_attention` | dispute won while the job was held | `workers/api/test/orders.transitions.test.mjs` | — | — |
| `*` | `disputed` | signed dispute-opened fixture from each disputable state | `workers/api/test/orders.transitions.test.mjs` | sandbox dispute test card | planned: slice-a-sandbox |

## Evidence
Each run appends one line per project to `tests/e2e/artifacts/slice-a/evidence.jsonl`, with the commit, the run id, the spec, the project, the mode (`mock` or `sandbox`), the status and the duration. It also writes the off-site requests of that run as an `http_out` capture, for the final leak scan (#82). CI uploads both. Gate G3a (three consecutive green `slice-a-sandbox` runs on one commit) is recorded in `docs/release/gates.md` once staging exists.
