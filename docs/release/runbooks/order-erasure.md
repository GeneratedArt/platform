# Order contact erasure and account unlink (REL-309 #77)

S07 owns the order tables. The deletion flow (`src/account/*`, the daily retention run) belongs to S06. This page is the interface between the two. Code: `workers/api/src/orders/contact.ts`. Schema and guards: `migrations-consumer/0047_order_contact_erasure.sql`; `0054_deletion_faults.sql` replaces four of its triggers. Tests: `workers/api/test/orders.contact.test.mjs`.

## Calls for S06

| Call | When | Result |
|---|---|---|
| `requestCancel(env, orderId, "system", "account_deleted:" + orderId, "account_deleted", now)` | Immediate phase, for a paid order whose job has not reached production. | `cancelled`: one refund, no supplier order, one `order_cancelled` mail.<br>`cancel_pending`: submitted; the 5-minute settle or a replay with the same key finishes it.<br>`refused {in_production \| shipped \| delivered \| dispute_open \| …}`: keep the order.<br>`not_paid`: the order was never paid.<br>The same key always settles the same row. |
| `eraseOrderContact(env, orderId, now)` | Deferred phase. The order is finished (`FINISHED_SQL` in `src/orders/state.ts`: delivered, cancelled, refunded, or a lost dispute with no other one open), no print is on its way, and `FINISHED_AT_SQL + REPRINT_WINDOW_DAYS` has passed, plus any #80 lock. | `erased`, `already_erased`, `not_terminal` or `not_found`. Idempotent.<br>`eraseContactStatements(db, orderId, now)` returns the same writes, for your own batch. |
| `unlinkErasedOrders(env, accountId)` | After every order of the account is erased. | `{unlinked, remaining}`. When `remaining` is 0, the account row can be deleted. Idempotent. |

Write the `deletion_ledger` row (`order_contact`, order id) yourself, as for every other subject. To make the step exactly-once, put `eraseContactStatements(...)` and `INSERT OR IGNORE INTO deletion_ledger …` in one `db.batch`. If the batch fails part-way, nothing is written, and replaying the whole batch changes nothing. This is tested.

The idempotency key in #240 is `deletion:<order id>`, and this table says `account_deleted:<order id>`. Either works, as long as every run uses the same key for the same order. #240's form is fine.

## What erasure changes

- `order_snapshots.ship_to_json` and every `order_addresses` revision become exactly `{"erased":1,"country":"<same>"}`. `contact_email` becomes NULL.
- `quotes.ship_to_json` becomes NULL.
- `orders.contact_erased_at` is stamped. It is set once and never cleared.
- Nothing else changes: amounts, tax, print spec, master sha256, terms, payment facts, status, events and refunds stay as recorded. The triggers refuse any other change, any other tombstone shape, erasure of a live order and any undo.
- Readers:
  - the receipt returns `ship_to: {name: null, city: null, postal_code: null, country}`;
  - the order page only ever used the country and a masked postal code.

## Unlink

`orders.account_id` stays `NOT NULL`. Making it nullable needs `orders` rebuilt, and SQLite's deferred foreign-key check refuses that rebuild at COMMIT once child rows exist; a test records this.

Instead, an erased order and the quote it was priced from move to the reserved account `acc_unlinked`:
- It's created by the first unlink.
- It is a `member`, so the guest purge never touches it.
- It can't be deleted, can't get an identity, and can't place an order.
- An order moves to it only after its contact is erased. Nothing moves back or anywhere else.
- Nothing can act as it. Its row can't be updated, so `deletion_state` can't send it through the deletion run. No row naming it can be inserted into `identities`, `sessions`, `passkey_credentials`, `email_challenges`, `order_grants`, `data_exports`, `deletion_requests`, `quotes`, `drafts`, `connect_attempts` or `connect_invites`. So no sign-in, grant, export or deletion request can ever reach the unlinked orders.

The person's own account row can then be deleted. Their unordered quotes cascade with it (0032). While any order is still linked, deleting the account row fails on the foreign key.

## Rollback (staging only)

Run `down/0054…` first: it gives the four triggers back as 0047 made them. After both, delete both rows from `d1_migrations`; with only the 0047 row gone, 0047 would run again without 0054, and a lost dispute would keep its contact for good.

`down/0047…` keeps erased contacts erased. Once any order has been unlinked, it refuses before changing anything: its first statement fails a CHECK. That is because the reserved account then holds orders. It runs only while no order is unlinked. After a rollback, delete the `0047_order_contact_erasure.sql` row from `d1_migrations`, so that the next `wrangler d1 migrations apply` runs it again exactly once. `scripts/consumer_updown_local.sh` runs up → down → up on wrangler's local D1.

The migration tests build their database through that same ledger (`test/helpers/migrationLedger.mjs`): 0001–0046 are applied and recorded, real piece, master and proof rows are seeded, and then only the pending 0047 is applied.

## Acceptance (no staging)

`workers/api/test/orders.contact.acceptance.test.mjs` uses a local D1, the mock supplier, fake payments and synthetic data:
- **Populated fixtures:** two accounts × six order states, plus refunds and disputes, at 0046. Applying 0047 leaves every row of every table unchanged. Down restores the triggers and data exactly. Up again is clean.
- **Tenant boundaries:** erasing and unlinking account A leaves every row of account B unchanged, including B's own erased order, which stays with B. Live orders answer `not_terminal`.
- **Accounting references:** every row keyed by the order, except the snapshot and address, is identical after erase and unlink. That covers refunds, disputes, events, transitions, checkout, job, shipment and the money columns. The refund-sum guard still holds. After erasure the contact email remains only on `identities`, which S06 deletes with the account.
- **Re-run after interruption:** a failure inside the erase or unlink batch leaves nothing behind, and a re-run completes. A run that crashes between steps resumes. A replay changes nothing.
- **Reserved account:** every guard above is exercised, the account is created lazily, and a second creation is a no-op.

## Not decided here

- **Owner:** `REPRINT_WINDOW_DAYS`, which sets when erasure runs: 60 (2026-12-23).
- **Counsel (#27):** which fields the tax record keeps. Until then, only the country is kept (`ERASED_RETAINS`). Changing that needs a new migration, because the guard pins the exact tombstone.
- **S06:** an order in `needs_attention` (job held for an address, nothing submitted) also cancels through `requestCancel` (tested). `cancellable()` in `orderParticipant.ts` treats it as "finish then delete" today.
