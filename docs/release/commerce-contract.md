# Commerce contract (server side)

Owner: Session 07 (commerce and fulfilment backend). This page lists the HTTP
shapes and code seams other sessions build against. The code is the source of
truth: each section names the file. If you need a change, raise it on the issue
named in that section. Do not change the shape in UI code.

All bodies are JSON. Amounts are integer minor units. Any tax we are registered to collect is inside them, never added.
Timestamps are Unix seconds. Every error body is `{ error: "<code>", request_id, ...extra }`.
Every order route answers `Cache-Control: no-store`.

## For S05: checkout, return, receipt and timeline UI (#57, #59, #65, #68)

### Catalogue (#36): `GET /v1/catalog[?country=XX]`

Public, with no cookie. It is the only price source. Each variant now also carries:

```json
"print": { "master_px": { "w": 3600, "h": 4800 }, "safe_area_mm": 5 },
"sheet_mm": { "w": 300, "h": 400 }, "safe_inset_mm": 5
```

`proofs` is `true` while `PROOFS_ENABLED` is `"1"`, else `false`. The piece page offers a print only
when it is `true` and a size is `available`. Like `cart`, it changes the `ETag`, not `version`.

**Safe inset.** `safe_area_mm` is the inset from the trimmed edge that must hold
no essential mark. In master pixels the inset is
`round(safe_area_mm * master_px.w / sheet_mm.w)`.

For the staging giclée 30×40 cm, that is 12 px/mm × 5 mm = **60 px** on each
edge of the 3600×4800 master, or 1.67% of the width and 1.25% of the height.

Draw the overlay as a fraction of the preview: `inset_x = safe_inset_mm / sheet_mm.w` and
`inset_y = safe_inset_mm / sheet_mm.h`. Both fields are null until the catalogue file that sets
the sheet size is applied (migration `0048`, then `catalog_apply.mjs`): draw no line then.

Do not hard-code 5 mm. Read it per variant (`src/db/catalog.ts`).

**More than one size (#90).** A size is catalogue data only: a `variants` row, its region rows and
its rates in the reviewed file (migration `0050`).
- A region may carry its own price (`variant_regions.unit_amount_minor`). With `?country=` the price
  is that region's. Without it, `price.varies_by_country` is true and the client must say so.
- A size may carry its own shipping rates (`shipping_rates.variant_id`). It then never uses the
  general ones: a country without a rate of its own is refused with `no_shipping_rate`, unless the
  supplier quotes one.
- A new size stays off sale until a sample is approved for the region's supplier product (`REQUIRE_SAMPLE_APPROVAL`, #83).
- The proof page offers 3:4 sizes only. Another shape needs an engine version that composes it (S03).

### Approval

Proof approval belongs to #54: it sets `proofs.approved_at`. Commerce only reads it.
A quote over an unapproved proof answers `409 proof_not_approved`, and a quote
over a sample piece answers `409 sample_not_printable`.

### Quote (#57): `POST /v1/quotes`

The request is `{ proof_id, ship_to }`. The `Idempotency-Key` header is optional; a replay returns `200` with `replayed: true`. You must be signed in as a consumer, and the request must come from an allowed Origin.

A new quote answers `201 { quote }` (`publicQuote`, `src/quotes/handlers.ts`):

```
id, state (open|redeemed|expired), proof_id, variant {id, size_label},
currency, item {amount_minor}, shipping {amount_minor, method, tracked:true,
delivery_days {min,max}}, total {amount_minor, tax_included:true},
ship_to {country, region, postal_code_masked}, terms_version, created_at, expires_at
```

`GET /v1/quotes/:id` returns the same shape.

Errors:

| Status | Code |
|---|---|
| 400 | `invalid_body`, `unknown_field`, `invalid_proof_id`, `idempotency_key_required` / `invalid_idempotency_key` |
| 422 | `invalid_address` (with `fields`), `unshippable_country` |
| 409 | `idempotency_conflict`, `proof_not_approved`, `sample_not_printable`, `variant_unavailable` (not sold, or not in that region), `no_shipping_rate` (never an estimate) |
| 404 | `proof_not_found`, `quote_not_found` |
| 429 | `rate_limited` |
| 503 | `checkout_closed` (with `reason`: `proofs_unavailable` or `terms_unpublished`) |

### Cart and orders of several prints (#89)

Off unless `CART_ENABLED` is `"1"`: the cart routes answer 404, `POST /v1/quotes` refuses `items` as an
unknown field, `GET /v1/catalog` has no `cart` key and nothing links to `/cart/`. Paid orders of several
prints keep running with the switch off.

- `GET /v1/cart` → `{ items: [{ proof_id, piece_id, variant_id, size_name, quantity, unit_amount, currency, available }], cart_hash }`. Prices are read from the catalogue each time.
- `PUT /v1/cart/items/:proof_id` `{ quantity }` (1 to 5; at most 10 prints) → the cart. 404 `proof_not_found`; 409 `proof_not_approved`, `sample_not_orderable`, `variant_unavailable`; 422 `invalid_quantity`, `unknown_field`, `cart_full`.
- `DELETE /v1/cart/items/:proof_id` → 204, or 404.
- `POST /v1/quotes` also takes `{ items: [{ proof_id, quantity }], ship_to }`. 409 `unquotable_item` has `reason` (the code a single print would get) and, when one print is the cause, its `proof_id`. Every quote has `lines`; one from a cart has `cart_hash`.
- `POST /v1/orders`: the replay of an `Idempotency-Key` is answered first. Redeeming the quote, writing the order with its lines and emptying the cart are one batch. The redeem itself checks that the cart still equals the quote (else 409 `cart_changed`, and the quote stays open) and that no unpaid order holds one of the prints (409 `open_order_exists`).

**Shipping** is one charge for the order: the highest table rate among its prints, or the supplier's price
for the whole parcel when a print has no table rate. With neither there is no quote. The owner has yet to
confirm this rule and the two limits.

**Lines** (`order_lines`, migration 0051): every order has them, never changed after they are written. The
order header sums them up ("3 prints"); mails and lists show the header, the order page and the receipt
show the lines. An order of several prints gets no certificate until the owner says what it should name.

**One print of several**: the operator action `refund` takes `line_no` and refunds that print's price, once;
for the last print left it refunds what remains, shipping included. `reprint` takes `line_nos`. A print
refunded before the order goes to the supplier is left out of it. The sum of refunds can never pass the
captured amount, as before.

**Not confirmed:** that the supplier takes several items in one order. Keep the switch off until its
sandbox has shown it.

### Order and checkout (#59)

**`POST /v1/orders`** takes `{ quote_id, confirm_duplicate? }` and the `Idempotency-Key` header. It returns
`{ order: {id, public_number, status, total_minor, currency}, checkout: {url, expires_at} | null }`.

| Status | Code |
|---|---|
| 403 | `email_verification_required`, `consent_required` |
| 409 | `quote_already_used`, `quote_expired`, `master_unavailable`, `open_order_exists` (with `order_id`), `paid_order_exists` (with `order_id`; resend with `confirm_duplicate: true`) |
| 502 | `payment_provider_unavailable` |
| 503 | `checkout_closed` |

An order that is still unpaid 24 hours later (`ORDER_PAYABLE_HOURS`), with every session read back as expired, is closed as `cancelled` by the sweeper and no longer answers `open_order_exists`. The buyer can also close it at once with the cancel route below.
`/checkout/` never opens the payment page of the order in `open_order_exists` on its own. It reads that order,
shows its number, total and destination beside the new price, and the buyer either pays it or cancels it for
the new one.

**`POST /v1/orders/:id/checkout`** resumes payment. It returns `{ checkout }`, `409 already_paid` for an order that was paid, or `409 not_payable` for one that was cancelled unpaid or is past its payable window. No new page is opened for an order that was cancelled meanwhile.

### Status: `GET /v1/orders/:id[?refresh=1]`

Readers are the owner, an order grant, or the status-link cookie. Any other reader gets a single `404`.

```
order {
  id, public_number, status, display_state, total_minor, currency, created_at,
  items [{title, size_label, qty, unit_minor}], shipping_minor,
  destination_masked {country, postal_code},
  attempt {state, expires_at} | null, can_resume,
  refunds [{amount_minor, state: pending|done|failed, created_at, second_payment?: true}],
  owed_minor,                         // left owed by a failed refund; 0 nothing; null not on record
  refund_with_team,                   // a failed refund is in the operators' queue (same rule as the workbench)
  reprint { reported } | null,        // the latest print is a free reprint; reported: owner only, their own report
  partner_has: nothing|sent|unknown,  // whether the print partner was given the file, name and address
  under_review,                       // dispute open: neutral copy only
  actions { can_cancel, cancel_until, can_fix_address },
  attention { reason, cause: refused|mismatch|null, deadline_at } | null,
  cancellation { state, refusal_reason } | null,
  timeline [{ key: placed|paid|production|shipped|delivered|issue|cancelled|refund,
              state: done|current|upcoming|problem, at, label, detail, until? }],
  shipments [{ carrier, tracking_number, tracking_url (https or null), shipped_at }],
  delivery { estimate {from, to} | null, delivered_at, basis: carrier|supplier|estimate|null },
  destination { name, city, postal_code, country }   // name and postal_code null unless owner
  fix_address { name, line1, line2, city, region, postal_code, country } | null  // owner only, while can_fix_address
  artwork { description, preview_url }  // preview_url null unless owner, and once the piece is deleted
}
```

- **`status`** is the server state machine: `docs/release/order-state-machine.md`.
- **`display_state`** applies only before payment: `paid | pending | declined | expired | abandoned | checking | null`.
  On the return page, poll with `?refresh=1`; the server reads the provider at most once every 5 s per order.
  In between, it repeats the answer of the last read (at most 10 s old). `checking` means that a refresh was
  asked for and no recent answer exists, for example because the provider could not be reached: never offer
  to pay in that state.
- **`attention.reason`** is one of `address | supplier_hold | asset | master_unavailable | other`.
  Only `address` has a customer action (`can_fix_address`). For the others, show "we're on it" and the deadline.
- **`refunds[].second_payment`** is there only when the order was paid more than once and this refund returns
  the extra payment. The order goes on: leave it out of "refunded in full", and say it in a sentence of its own.
  Such a refund is no step of the timeline, unless it failed and the money is still owed.
- **`owed_minor`** comes from the order and all its refund rows. Never add up the `failed` rows of `refunds`:
  one can fail because the money had already gone back. Show an amount only when it is a number above 0.
  One later refund settles one failed part of at most its amount, never one of another print.
- **`refund_with_team`**: say that a person handles the refund only when it is true.
- **`partner_has`** is `sent` from the moment a job is being submitted, also for an order that was cancelled
  later. `unknown`: a submit began and was taken back. Say "nothing was printed" only for `nothing`.
- Action buttons only show for the owner: every flag is false for a grant reader or a status-link reader.

Timeline (#68, `src/orders/timeline.ts`):

- Exactly one entry is `current`, and every entry has a text label.
- `paid.until` is the end of the cancel window.
- `delivered` with basis `estimate` is labelled "Estimated delivered", and its `detail` explains the basis.
- Render `tracking_url` as a link only when it is non-null. Otherwise show the carrier and number as text.

### Order list (#68): `GET /v1/orders[?cursor=]`

This needs a member session. It returns
`{ orders: [{id, status, status_label, placed_at, item {name, size_label}, total {amount_minor, currency}}], next_cursor }`,
newest first, 20 per page. A malformed cursor answers `400 invalid_cursor`.

### Report a problem (#68): `POST /v1/orders/:id/issues`

The request is `{ type: damage|not_received|address|other, description }`, with a description of 1 to 1000 characters. It needs an allowed Origin, order access and an `Idempotency-Key`.

| Response | Meaning |
|---|---|
| `201 { issue: {id, type, state:"open", created_at} }` | Created; a replay returns `200` with the same issue |
| `409 issue_limit` | 3 open issues per order |
| `409 order_not_paid` | |
| `422 invalid_request` | Bad body or missing key |
| `429 rate_limited` | 5 a day per session |

`GET /v1/orders/:id/issues` returns `{ issues: [{id, type, state, created_at, closed_at, description?}] }`. Only the owner gets `description`. An issue an operator opened is internal: it is not in this list or the timeline, and does not count towards the 3.

The order read gains `actions.can_report`, and an open issue adds a "Problem reported" `issue` entry to the timeline.

### Cancel (#66): `POST /v1/orders/:id/cancel`

This needs a member session and an `Idempotency-Key`. The body is `{ reason_code?: changed_mind|mistake|other, unpaid_only?: boolean }`.

| Response | Meaning |
|---|---|
| `200 {outcome:"cancelled", refund:{state, amount_minor, currency}\|null}` | Done |
| `202 {outcome:"cancel_pending"}` | The supplier is being asked. Poll GET; `cancellation.state` settles. |
| `409 {error:"cancel_refused", reason, next:"report_problem"}` | Refused |
| `409 already_paid` / `payment_pending` | The order was, or is being, paid at the provider. It is claimed as usual and nothing is cancelled. |
| `502 payment_provider_unavailable` (with `order_id`) | Unpaid order: the payment page is not known to be closed. Nothing is cancelled; try again. |

**An order that is not paid** is cancelled only after its payment page is expired at the provider and read back. The answer is `200 {outcome:"cancelled", refund:null}`, also on a repeat with any key. There is no `order_cancellations` row, no refund and no mail. A page opened in another tab meanwhile is closed too. A page whose id never arrived is first asked for again under its own provider key, then closed. With `unpaid_only: true`, which checkout sends, a paid order is never cancelled: `409 already_paid`. A cancel asked for by an operator or the system still refuses an unpaid order (`not_paid`). `display_state` is `null` for an order cancelled before payment.

`reason` on a refusal is one of `in_production`, `shipped`, `delivered`, `supplier_refused`, `dispute_open` or `already_cancelled_or_refunded`.

### Address fix (#67): `POST /v1/orders/:id/address`

The body is the same `ship_to` shape as the quote, and the country must not change. It needs a member session and an `Idempotency-Key`.

- `200 { order: {status}, attention: {state: "resolved", resolution} }` means the job is resubmitted (a replay returns the same).
- `429 rate_limited` (address tries are capped).
- `409 no_action_needed` / `invalid_state`.
- `422 invalid_address` / `country_change_not_allowed`.

### Receipt (#65): `GET /v1/orders/:id/receipt[?format=text]`

Returns `{ receipt }` (`Receipt` in `src/orders/receipt.ts`):

```
order {id, number, placed_at, paid_at}, seller {name, address, tax_id},
items [{name, size_label, quantity, amount_minor}], shipping {method, amount_minor},
tax {included:true, amount_minor|null},   // amount_minor: 0 none charged; null not on record
total {amount_minor, currency},
payment {method:"card"}, ship_to {name, city, postal_code, country},
printer_receives [..], cancel_until
```

- An unpaid order answers `409 receipt_unavailable`.
- `?format=text` returns a plain-text attachment.
- Only the owner gets the recipient's name and postal code. A lookup-code or status-link reader gets initials ("T. K.") and a masked postal code ("10•••").

### Refunds (#61)

Refunds only appear as `order.refunds[]` and `status` (`refund_pending`, `refunded`, `refund_failed`).
No provider id, reason or dispute detail reaches the client.

### Status links (#65)

- `POST /v1/orders/link/exchange` swaps the emailed token for the one-order `__Host-ga_o` cookie.
- `DELETE /v1/orders/link/session` ends it.

### Support intake (#85): `/v1/support/*`

All three routes return 404 unless `SUPPORT_INTAKE_ENABLED=1`. Every response carries `Cache-Control: private, no-store`. `order_ref` is the order id (`ord_…`) that the order page already holds.

**`POST /v1/support/uploads`**
- Needs `requireAllowedOrigin` and a consumer session that owns the order or holds an unexpired grant for it. A status-link cookie is not enough.
- Headers: `X-Order-Ref: ord_…` and `Content-Type: image/jpeg|image/png`. The body is the raw image bytes, at most 8 MB. Re-encode on the client first: the long side at most 2400 px, as JPEG.
- `201 {photo_id: "sph_…"}`.
- Errors:
  - `401 unauthenticated`
  - `404 not_found`, one body for an unknown order and for someone else's
  - `413 too_large`, from Content-Length or when the stream passes the cap
  - `415 unsupported_type`, decided by magic bytes
  - `429 rate_limited`: 20 a day per session
- The server removes JPEG APP1/APP13/COM segments and PNG tEXt/iTXt/zTXt/eXIf/tIME chunks.
- An upload not used in a request within 24 h is deleted.

**`POST /v1/support/requests`**
- Body: `{category, order_ref?, description, contact_email?, photo_ids?, idempotency_key, turnstile_token?}`.
  - `category` is one of `damaged | wrong_item | not_arrived | quality | return | order_question | privacy | other`.
  - `description` is 1–2000 characters after trimming.
  - `photo_ids` holds at most 4 ids, each uploaded by this session for this order.
  - `idempotency_key` matches `[A-Za-z0-9_-]{16,80}`.
- **With `order_ref`:** needs the same session as the upload. No email and no Turnstile.
- **Without `order_ref`:** a general question. It needs `contact_email` and a Turnstile token for action `support_request`, and photos are not allowed. The widget action is `support_request`; the server uses the same `verifyTurnstile` as guest sessions and email sign-in (action, hostname from `ALLOWED_ORIGINS`). In dev and CI with `TURNSTILE_MOCK=1` the token `mock-pass` or `mock-pass:support_request` passes.
- `201 {request_ref: "SR-XXXXXXXXXX", policy: within_window|outside_window|not_applicable, next_steps: [code…], reply_within_days: number|null}`. A replay with the same key returns the same body.
- `next_steps` codes: `we_review`, `track_on_order_page`, `carrier_check`, `resolution_by_reprint_or_refund_if_eligible`, `outside_window_policy_applies`, `privacy_request_route`, `reply_by_email`.
  - The page owns the wording.
  - No code promises a reprint or refund.
  - With the owner's window unset, `policy` is `not_applicable` and `reply_within_days` is `null`.
- Errors:
  - `400 invalid_input {field}`: a fifth photo, a bad category, an unknown field, or photos on a general question
  - `401 unauthenticated`: an order request with no session
  - `404 not_found`
  - `403 turnstile_failed`
  - `503 turnstile_unconfigured`: no Turnstile secret, or the mock switched on in production (fails closed; nothing is stored)
  - `409 photo_not_yours`
  - `409 order_not_paid`
  - `429 rate_limited`: 5 a day per session or email
- The general-question response is the same whether or not the email has an account.

**`GET /v1/support/requests/:ref`**
- Readable by the session that created the request, its account, or a reader of its order with write access.
- `200 {request_ref, category, order_id, state: received|in_review|resolved|closed, resolution: reprint|refund|none|null, policy, photo_count, created_at}`. It never includes the description or internal notes.
- Anything else gets `404 not_found`.

**Deletion.** A purged photo leaves a `deletion_ledger` row (`support_photo`). Deleting an account deletes its requests and their photos and closes the `order_issues` row that such a request opened (`account_deleted`), once that request is gone and no open request uses it. A report made on the order page stays open. A request whose order has an open dispute stays until the dispute closes; the daily support purge then deletes it. A guest with an unanswered request is not purged as stale.

**Mail.** `support_received` sends the reference, the reply time (if set) and the support link only. Its idempotency key is `support:{ref}`.

### Certificates (#86): `/verify/` and the order page

**`POST /v1/certificates/lookup`**
- Public, behind `requireAllowedOrigin`. Body: `{id}`. The id is never put in the path or query.
- Limited to 30 lookups per IP per 10 minutes.
- Responses:
  - `200 {status: "valid", certificate_id, title, product: {name, size_label, paper}, order_month: "YYYY-MM"}`. `title` is `null` when unset: show "Untitled piece". A certificate names one print; it does not say how many prints of the piece exist, because a piece can be ordered again.
  - `200 {status: "revoked", certificate_id}`, with no other field.
  - `200 {status: "example"}` for ids starting `GA-EXAMPLE-C-`.
  - `404 {error: "not_found"}` for unknown ids, malformed ids, and while issuing is off. It is the same body every time, apart from the per-request `request_id`.
  - `429 rate_limited`.
- Ids look like `GA-C-` plus 17 Crockford base32 characters, the last being a check character that rejects any single wrong character and any swap of two neighbouring characters (GF(32) Damm-style check, version 2, issued from #259 on). An id issued before #259 carries the version 1 check (`(s*32 + v) % 31`); the server still looks those up, so no issued record is invalidated. Ids carry no version marker: the server tries version 2, then version 1, and the stored id is the authority. A client must not reject an id on its check character; check the shape only. Uppercase the input before you send it.

**`GET /v1/certificates/status`**
- Returns `{issuing: true|false}`. When it is `false`, show the `notissued` state.

**`GET /v1/orders/:id/certificate`**
- Read access is the same as `GET /v1/orders/:id` (`requireOrderAccess("404")`): the owner's session, a session holding an unexpired, unrevoked order grant, or the email status-link cookie `__Host-ga_o`. Each is scoped to this one order.
- Returns `200 {certificate_id, status, public_title, issued_at}`.
- Returns the same `404 not_found` before the first shipment, for another order, for a revoked or expired link or grant, and with no credentials.
- Read-only for every reader except the owner. The client shows the title control only to the owner's session.

**`PATCH /v1/orders/:id/certificate`**
- For the owner's member session only. A grant holder gets 404. The status-link cookie is not a consumer session, so it is refused before the handler runs.
- Body: `{public_title: string (1–60, no markup or control characters) | null}`.
- Returns `200 {certificate_id, public_title}`.
- Errors: `400 invalid_title`, `404 not_found`, `409 revoked`.
- Show the warning from #86 next to the control: anyone with the id can read the title, so don't include dates or readings.

**Issuing and revoking.** A certificate is issued at the first shipment. It is revoked by a full refund after shipment, or by an audited ops action. Receipts and notices do not mention certificates.

## For S02: clock and tick seams (#62, #63, #64, #66, #67)

Every time-dependent step takes `now` (Unix seconds) and never reads the wall clock when `now` is given:

| Seam | File |
|---|---|
| `tick(env, params, now, opts)`: one inline step of the order driver | `src/orders/driver.inline.ts` |
| `stepSubmit(env, params, now)` → `submitJob(..., { now })`: lease and timestamps | `src/orders/steps.ts`, `src/suppliers/jobs.ts` |
| `runSweeper(env, { now, clock })`: `clock` drives the 60 s budget | `src/orders/sweeper.ts` |
| `settleOpenCancellations(env, now)`, `settleCancellation(env, id, now)` | `src/orders/cancel.ts` |
| `expireAttention(env, now)`, `sweepFailedJobs(env)` | `src/orders/attention.ts`, `src/orders/failsafe.ts` |
| `runJob(env, cron, name, job)` / `runScheduled(cron, env, ctx, jobs)` run cron rows from the `JOBS` table | `src/cron.ts` |
| `runOrderWorkflow(params, runner)`: with a fake `StepRunner`, it replays steps (#181) | `src/orders/workflow.run.ts` |

Faults are `FAULT_INJECT=<point>` and are ignored in production; see `WIRED_FAULT_POINTS`. Test hooks
(`TEST_HOOKS`, `TEST_HOOKS_KEY`) are #168. Production has no `[[workflows]]`
binding; the inline driver and the sweeper cover it.

## For S06: grant and mail seams (#33, #78)

- **Grant.** `attachOrderGrant(env, { accountId, orderId, source: "lookup"|"status_link", now })`
  in `src/orders/links.ts`. It is idempotent per (account, order) and refreshes the expiry.
  A right code is answered `{ ok: true, order: { id } }`; every other answer of the verify route is unchanged
  and names no order. The page hands the id to `/orders/view/` in `sessionStorage`, never in the address.
- **Mail.** `registerOrderMailer(fn)` in `src/orders/mailer.ts`. Call it once at module
  load from the #33 adapter. `fn(m: OrderMail) => Promise<{ ok, code? }>`, where `m` is one of:

  | Template | `idempotencyKey` | `params` |
  |---|---|---|
  | `order_receipt` | `receipt:{order_id}` | `ReceiptMailParams` |
  | `order_shipped` | `shipped:{order_id}:{shipment_id}` | `{order_number, carrier, tracking_url, status_url}` |
  | `order_cancelled` | `cancelled:{order_id}` | `{order_number, refund_minor, currency, status_url}` |

  The adapter must dedupe on `idempotencyKey` (`mail_messages`). Until an adapter is
  registered, order mail stays `pending` and the drains retry it; nothing is lost.
  `to` is the order's verified email. Do not log it.
