# S04 commerce register

State of the 22 commerce issues S04 owns, and what is needed from outside the
repository to finish them. Updated 2026-12-23, against main `9160d44b`. No
issue is complete until its code is on main and its external row is done.
Evidence below comes from the fake payment provider and the mock supplier. No
sandbox or live call has been made.

## State of the code

Every S04 pull request is merged. Before the next deploy, apply consumer
migrations 0048 to 0052 and maker migration 0022, then the catalogue file
(`workers/api/scripts/catalog_apply.mjs`).

## Review of 23 December

An outside review reproduced defects in merged and open S04 work. They were
fixed in #363, #364, #349 and #352. Its tests are on main in
`workers/api/test/review/`, which no CI job runs. Of those on S04 work, five
fail on main. The first is an open question; the others show no open defect:

| Test | Why it fails |
|---|---|
| #348 a sample of one regional product opens the others | Waits for the owner (O6) |
| #61 a cancel that paid back only a part is in a queue | The rest is now refunded, so nothing is left for a queue |
| #80 a cancel in the new hold after a restore | It uses an order older than the hold it tests; `orders.restore-print.test.mjs` covers the case |
| #352 payment page of an older order expires | It throws an error class from another bundle; it passes with the matching one |
| #352 an order written after 0051 by the older Worker | It first checks that the order has no line; the database now writes one |

## Issues

| Issue | On main | Open work | Waits for |
|---|---|---|---|
| #36 Catalogue | Catalogue API, regions, rates, sheet size (0048) | None | Supplier's trimmed size (S2) |
| #55 Supplier client | Mock and adapter, refusals read, quote privacy check | None | S1, S2 |
| #56 Sale terms | Pages in draft, terms hash on each order, release check | None | O1, O2, C1 |
| #57 Quotes | Server-priced, expiring, single use, source of the shipping price | None | S1 |
| #58 Orders | Schema, state machine, append-only history, a returned refund reopens the order | None | - |
| #59 Checkout | Hosted page, idempotent start, return states, retry key, `checkout_started` | None | P1, P2 |
| #60 Webhooks | Signature, replay, re-fetch, out-of-order events, `payment_result` | None | P2 |
| #61 Refunds, disputes | Refund cap, dispute isolation, lost, repeated, returned and partial refunds | None | P2 |
| #62 Supplier order | Write-ahead, lookup before create, no blind repeat, money read again before each create | None | S1 |
| #63 Workflow | #317, with a real local Workflow in CI | None | T1 |
| #64 Sweeper | Recovery of stuck orders, restart of an errored Workflow | None | T1, O4 |
| #65 Receipts, links | Mail, link exchange | None | O5 |
| #66 Cancellation | Cancel and refund, no print after a refund | None | O3 |
| #67 Exceptions | Failure refund, operator routes | Address change on a paused supplier order | S1, O4 |
| #68 Order page | Order list and timeline | None | O5 |
| #79 Ledger match | Both directions, after a restore, live print under a closed job | None | P2, S1 |
| #83 Sample | Checklist, nothing sells without an approved sample, a new region voids the approval | None | O6 |
| #84 Notices | Notices, a delivery check for each print | None | O5 |
| #85 Support | Intake, photo storage and removal | None | O5 |
| #86 Certificates | Registry, rendered pages checked, none after a full refund | None | O7 |
| #89 Cart | Cart of several prints, switched off | None | S3, O8, C1 |
| #90 Second size | Price and shipping for each size; no second size is active | None | O6, S2; 5:7 also needs S03 |

## What is needed from outside

Nothing here can be decided or filled in by engineering. Where a default is
shown, the product runs on it until the owner answers.

### Payment provider (#25, #26)

| Id | Needed | Then |
|---|---|---|
| P1 | An account for the seller's legal entity, with sandbox access; one pinned API version; a payment method configuration with cards and wallets only; adaptive pricing off in the dashboard | Set `STRIPE_API_VERSION` and `PAYMENT_METHOD_CONFIG_ID`. The secret key is entered with `wrangler secret put`, never in the repository |
| P2 | A sandbox webhook endpoint on that same API version, sent the events below | Run `probe_payment_sandbox.mjs` and the sandbox list below, then set `MAPPING_VERIFIED` |

The endpoint is `POST /v1/webhooks/payments`. Subscribe it to exactly these:

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `checkout.session.async_payment_failed`, `checkout.session.expired`
- `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`,
  `charge.refund.updated`
- `charge.dispute.created`, `charge.dispute.updated`,
  `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`,
  `charge.dispute.closed`

Check in the sandbox:

1. Paying, declining and abandoning each give the right return state.
2. The same idempotency key with other parameters is refused.
3. A partial refund works, and one above the captured amount is refused.
4. A dispute opened, won and lost, each by signed event.
5. The daily ledger match lists the same sessions, refunds and disputes.
6. Tax appears inside an unchanged total for a registered country.

### Supplier (#25)

| Id | Needed | Then |
|---|---|---|
| S1 | A sandbox key; the API version; whether a repeated create with the same reference or key makes a second order; the refusal codes; until when an order can be cancelled or its address changed | Fill `probe_supplier_sandbox.example.json` from the supplier's own reference, run the probe, record the result in `supplier-api-version.md` |
| S2 | For each region: SKU, exact trimmed size in mm, bleed, accepted file and colour profile, shipping price and days per country | Fill the catalogue file and run `catalog_apply.mjs --check` |
| S3 | Whether one order accepts several items and reports problems per item | #352 sends one supplier order with all prints. If the supplier refuses that, the cart stays off |

### Owner (#26)

| Id | Decision | Today | Where |
|---|---|---|---|
| O1 | Seller's legal name, country and contact address; currency; countries sold to; who pays duties | Draft list, all marked pending | `_data/commerce.json` |
| O2 | Tax registrations | None, so no page may say tax is included | `tax-registrations.md` |
| O3 | Cancellation hold; days to report damage and days to ask for a reprint, both shorter than the supplier's | 45 minutes; the others unset | `ORDER_HOLD_MINUTES`, `_data/commerce.json`, `REPRINT_WINDOW_DAYS` |
| O4 | Hours before an unresolved problem is refunded automatically; who receives alerts; the supplier cost rise that raises a warning | 120 hours; nobody; 1000 basis points | `ATTENTION_AUTO_REFUND_HOURS`, `SUPPLIER_COST_ALERT_BP` |
| O5 | Sending domain and support mailbox; the wording of #320, #334 and #346 | Unset | #33 |
| O6 | The spend for a sample print of each size, then measure and sign it; whether one approved sample covers every region and supplier product, or each needs its own | No size approved | `sample-checklist.md` |
| O7 | Certificate wording, whether the card shows the number, and what it says for several prints | Draft wording; none for several prints | #86 |
| O8 | For the cart: shipping as one charge, the highest rate among the prints; at most 10 prints, 5 copies each | As stated, switched off | `CART_ENABLED` |

### Counsel (#27)

| Id | Needed |
|---|---|
| C1 | Sale terms, withdrawal rights for made-to-order prints, returns and damage wording, governing law. For the cart: returning or refunding part of an order |

### Test environment (#23)

| Id | Needed |
|---|---|
| T1 | A deployed staging Worker with the Workflow binding and both schedules. CI runs the Workflow on a local engine only |
