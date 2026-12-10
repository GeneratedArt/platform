# Slice A state-by-method matrix (REL-608a, #69)

Every state and transition of the order state machine (REL-400 #58, `workers/api/src/orders/state.ts`) has one row. Each row names how the state is induced in CI (fake payment client, mock supplier, fault injection) and in staging (real payment and supplier sandboxes). `workers/api/test/matrix.complete.test.mjs` fails when a transition has no row, or when a row names a spec file that does not exist.

Status on 2026-12-10 (branch of #69, on top of #220; not on main yet):
- `tests/e2e/slice-a/commerce.test.mjs` drives the real handlers in a local Worker with the S07 fakes and the mock mail adapter. `tests/e2e/slice-a/buyer.test.mjs` drives the buyer UI: import, window, Keep, proof, checkout and return. Rows that name one of them are covered in CI with mocks. Every other commerce row is still `planned:`.
- The specs cover more than the matrix has rows for: a late expired event after the paid claim, paid events after a cancellation, five concurrent paid deliveries, recovery after a supplier timeout and after a kill between create and persist, and the #82 leak scan. Their notes are in `evidence.jsonl`.
- `cancelled` → `paid_unfulfillable` (payment after an unpaid order was cancelled) is not driven yet. The pay-after-cancel spec cancels a paid order.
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

## Order transitions
| From | To | CI method (mock) | CI spec | Staging method (sandbox) | Staging spec |
|---|---|---|---|---|---|
| `awaiting_payment` | `paid` | signed `paid` fixture → stubbed payment client | `tests/e2e/slice-a/commerce.test.mjs` happy path (paid webhook ×3), pending return; `tests/e2e/slice-a/buyer.test.mjs` (UI). Still planned: payment-events (#60) | sandbox test card on the hosted page (or manual run, slice-a-manual-pay.md) | planned: slice-a-sandbox |
| `awaiting_payment` | `paid_unfulfillable` | amount-mismatch fixture; sample piece; master_missing fault | planned: payment-events, sample-guard (#60) | amount-mismatch session in sandbox | planned: slice-a-sandbox |
| `awaiting_payment` | `cancelled` | expired fixture; abandon the fake session | planned: payment-events (#59) | session expire call | planned: slice-a-sandbox |
| `paid` | `in_hold` | workflow start after paid batch | `tests/e2e/slice-a/commerce.test.mjs` happy path; `tests/e2e/slice-a/buyer.test.mjs` (UI). Was planned: journey-happy (#63) | as CI, after a sandbox payment | planned: slice-a-sandbox |
| `paid` | `cancel_requested` | customer cancel before hold starts | planned: cancel-in-hold (#66) | — | — |
| `paid_unfulfillable` | `refund_pending` | claim guard refuses → automatic refund (fake client) | planned: payment-events (#60) | sandbox refund API | planned: slice-a-sandbox |
| `in_hold` | `submitting` | tick past ORDER_HOLD_MINUTES=1 | `tests/e2e/slice-a/commerce.test.mjs` happy path; `tests/e2e/slice-a/buyer.test.mjs` (UI). Was planned: journey-happy (#63) | hold shortened by var | planned: slice-a-sandbox |
| `in_hold` | `cancel_requested` | POST cancel during hold | `tests/e2e/slice-a/commerce.test.mjs` cancel in hold (#66) | — | — |
| `in_hold` | `needs_attention` | mock supplier script `issue_address` before submit | planned: exception-path (#67) | — | — |
| `submitting` | `in_production` | mock supplier `accept` | `tests/e2e/slice-a/commerce.test.mjs` happy path; `tests/e2e/slice-a/buyer.test.mjs` (UI). Was planned: journey-happy (#62) | supplier sandbox accept | planned: slice-a-sandbox |
| `submitting` | `needs_attention` | fault `supplier_create_timeout`; script `reject` | `tests/e2e/slice-a/commerce.test.mjs` supplier rejection (script `reject`); the create timeout is retried, not held: partial step (#62) | — | — |
| `submitting` | `cancel_requested` | cancel racing submit (one conditional job transition) | planned: cancel-in-hold (#66) | — | — |
| `in_production` | `shipped` | mock supplier `ship` | `tests/e2e/slice-a/commerce.test.mjs` happy path; `tests/e2e/slice-a/buyer.test.mjs` (UI). Was planned: journey-happy (#62) | supplier sandbox, if it advances (unknown, #25) | planned: slice-a-sandbox |
| `in_production` | `needs_attention` | mock supplier `hold` | `tests/e2e/slice-a/commerce.test.mjs` attention expiry (mock supplier `hold`) (#67) | — | — |
| `in_production` | `cancel_requested` | POST cancel after submit | `tests/e2e/slice-a/commerce.test.mjs` cancel after submit (#66) | — | — |
| `in_production` | `cancelled` | mock supplier `cancel` (supplier-side) | planned: supplier-failure (#66) | — | — |
| `shipped` | `delivered` | mock supplier `deliver` | `tests/e2e/slice-a/commerce.test.mjs` happy path; `tests/e2e/slice-a/buyer.test.mjs` (UI). Was planned: journey-happy (#63) | supplier sandbox, if it advances (unknown, #25) | planned: slice-a-sandbox |
| `shipped` | `needs_attention` | mock supplier `issue_address` after ship | planned: exception-path (#67) | — | — |
| `delivered` | `needs_attention` | customer 'Report a problem' | planned: exception-path (#68) | — | — |
| `needs_attention` | `in_hold` | operator fixes address and resubmits | planned: exception-path (#67) | — | — |
| `needs_attention` | `in_production` | operator releases a held job | planned: exception-path (#67) | — | — |
| `needs_attention` | `shipped` | operator records a shipment | planned: exception-path (#67) | — | — |
| `needs_attention` | `delivered` | operator records delivery | planned: exception-path (#67) | — | — |
| `needs_attention` | `cancel_requested` | operator cancels | planned: exception-path (#67) | — | — |
| `needs_attention` | `refund_pending` | deadline refund (ATTENTION_AUTO_REFUND_HOURS shortened) | `tests/e2e/slice-a/commerce.test.mjs` attention expiry, supplier rejection (#67) | — | — |
| `cancel_requested` | `cancelled` | mock supplier confirms cancel | `tests/e2e/slice-a/commerce.test.mjs` cancel in hold, cancel after submit (#66) | — | — |
| `cancel_requested` | `in_production` | mock supplier `refuse_cancel` | planned: cancel-in-hold (#66) | — | — |
| `cancel_requested` | `needs_attention` | supplier cancel unanswered past limit | planned: cancel-in-hold (#66) | — | — |
| `cancelled` | `refund_pending` | refund after cancel (fake client) | `tests/e2e/slice-a/commerce.test.mjs` cancel in hold, cancel after submit (#66) | sandbox refund API | planned: slice-a-sandbox |
| `cancelled` | `paid_unfulfillable` | pay-after-cancel fixture | planned: payment-events (#60) | — | — |
| `refund_pending` | `refunded` | signed refund-succeeded fixture | planned: payment-events (#61) | sandbox refund API | planned: slice-a-sandbox |
| `refund_pending` | `refund_failed` | fault `refund_failed`; failed-refund fixture | planned: payment-events (#61) | — | — |
| `refund_failed` | `refund_pending` | operator retry (workbench) | planned: exception-path (#76) | — | — |
| `refund_failed` | `refunded` | operator records an external refund | planned: exception-path (#76) | — | — |
| `disputed` | `in_production` | signed dispute-won fixture | planned: payment-events (#61) | — | — |
| `disputed` | `shipped` | signed dispute-won fixture | planned: payment-events (#61) | — | — |
| `disputed` | `delivered` | signed dispute-won fixture | planned: payment-events (#61) | — | — |
| `disputed` | `refunded` | signed dispute-won fixture | planned: payment-events (#61) | — | — |
| `disputed` | `needs_attention` | dispute won while the job was held | planned: payment-events (#61) | — | — |
| `*` | `disputed` | signed dispute-opened fixture from each disputable state | planned: payment-events (#61) | sandbox dispute test card | planned: slice-a-sandbox |

## Evidence
Each run appends one line per project to `tests/e2e/artifacts/slice-a/evidence.jsonl`, with the commit, the run id, the spec, the project, the mode (`mock` or `sandbox`), the status and the duration. It also writes the off-site requests of that run as an `http_out` capture, for the final leak scan (#82). CI uploads both. Gate G3a (three consecutive green `slice-a-sandbox` runs on one commit) is recorded in `docs/release/gates.md` once staging exists.
