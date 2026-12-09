# Order contact erasure and account unlink (REL-309 #77)

S07 owns the order tables. The deletion flow (`src/account/*`, the daily retention run) belongs to S06. This page is the interface between the two. Code: `workers/api/src/orders/contact.ts`. Schema and guards: `migrations-consumer/0047_order_contact_erasure.sql`. Tests: `workers/api/test/orders.contact.test.mjs`.

## Calls for S06

| Call | When | Result |
|---|---|---|
| `requestCancel(env, orderId, "system", "account_deleted:" + orderId, "account_deleted", now)` | Immediate phase, for a paid order whose job has not reached production. | `cancelled`: one refund, no supplier order, one `order_cancelled` mail.<br>`cancel_pending`: submitted; the 5-minute settle or a replay with the same key finishes it.<br>`refused {in_production \| shipped \| delivered \| dispute_open \| …}`: keep the order.<br>`not_paid`: the order was never paid.<br>The same key always settles the same row. |
| `eraseOrderContact(env, orderId, now)` | Deferred phase. The order is terminal and past `terminal_at + REPRINT_WINDOW_DAYS`, plus any #80 lock. | `erased`, `already_erased`, `not_terminal` or `not_found`. Idempotent.<br>`eraseContactStatements(db, orderId, now)` returns the same writes, for your own batch. |
| `unlinkErasedOrders(env, accountId)` | After every order of the account is erased. | `{unlinked, remaining}`. When `remaining` is 0, the account row can be deleted. Idempotent. |

Write the `deletion_ledger` row (`order_contact`, order id) yourself, as for every other subject.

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

The person's own account row can then be deleted. Their unordered quotes cascade with it (0032). While any order is still linked, deleting the account row fails on the foreign key.

## Not decided here

- **Owner:** `REPRINT_WINDOW_DAYS`, which sets when erasure runs.
- **Counsel (#27):** which fields the tax record keeps. Until then, only the country is kept (`ERASED_RETAINS`). Changing that needs a new migration, because the guard pins the exact tombstone.
- **S06:** an order in `needs_attention` (job held for an address, nothing submitted) also cancels through `requestCancel` (tested). `cancellable()` in `orderParticipant.ts` treats it as "finish then delete" today.
