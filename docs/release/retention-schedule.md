# Retention schedule: consumer data (REL-309 #77)

One row per class of data: how long it stays, what ends it, and which code does it. The daily job is `src/jobs/retention.ts` (04:00 UTC). It runs only with `RETENTION_ENABLED=1`; `RETENTION_DRY_RUN=1` counts without deleting.

**Status.** The periods marked "owner" or "counsel" are not decided. Nothing here chooses them, and the code does nothing in their place. Tests are in `workers/api/test/`.

| Data | Stays until | What ends it | Test |
|---|---|---|---|
| Kept piece: recipe, preview and its small copy, draft print files, proofs | the person deletes the piece or account, withdraws `keep_recipe`, or ends a connection with `delete` | at once (`account/pieceRemoval.ts`, `account/pieceParticipant.ts`, `connect/disconnect.ts`); left over: rules `stuck_pieces`, `withdrawn_pieces`, `disconnected_pieces` | `account.pieces`, `account.scope`, `pieces.small`, `connect.disconnect.leftovers` |
| Server draft | its expiry, or Keep, or deletion | rule `drafts` | `account.deletion` |
| Email, passkey and wallet as sign-ins | deletion or unlink | step 6 | `account.deletion` |
| Sessions | expired or revoked for 1 day; unusable at once | rule `expired_sessions` | `account.deletion` |
| Email codes; passkey and wallet challenges | expiry | rules `email_codes`, `auth_challenges` | `account.deletion`, `account.retention.challenges` |
| Order lookups | 24 hours | rule `order_lookups` | `account.deletion` |
| Guest account with no order or open checkout | 30 days idle | rule `stale_guests` | `account.deletion` |
| Data export | `EXPORT_TTL_DAYS` (code default 7; owner to confirm), or account deletion | minute cron; step 4 | `account.export` |
| Order delivery contact and email, after account deletion | order finished + 60 days (`REPRINT_WINDOW_DAYS`; owner, 2026-12-23); an order never paid: next run | rule `deferred_orders` | `account.deferred` |
| Ordered print file, after account or piece deletion | the same date; never while a reprint is running; never before a bucket lock ends (`ORDERED_MASTER_LOCK_DAYS`, owner, unset) | rule `deferred_orders` | `account.deferred`, `account.scope` |
| Ordered print file and delivery contact of a customer who deletes nothing | **not decided** (owner, counsel #27) | nothing | none |
| Support request and its photos | account deletion, or the end of an open dispute on the order; photos also `SUPPORT_PHOTO_RETENTION_DAYS` after the resolution (owner, unset); otherwise **not decided** | `support/deletion.ts`, `support/purge.ts` | `support.intake`, `account.scope` |
| Problem reported on the order page: its text | with the order's delivery contact | rule `deferred_orders` | `account.scope` |
| Question sent while signed out | **not decided** (S04, owner) | nothing | none |
| Support photo never attached to a request | 24 hours | `support/purge.ts` | `support.intake` |
| Order record: snapshot without contact, events, refunds, tax fields | statutory period (**counsel #27**) | nothing | `account.deferred` |
| Consent events | proof of consent; period **counsel #27** | nothing; unlinked from the account at step 6 | `account.deletion` |
| Deletion ledger (ids only), database and bucket | at least as long as any backup it must be replayed over; period **not decided** (#80) | nothing | `account.replay` |
| Backups; server logs | 30 days; 7 days | platform settings | none |

**Finished** means delivered, cancelled or refunded, and also a lost payment dispute with no other dispute open (such an order stays `disputed`). The 60 days start at the last delivery, a reprint included. After a lost dispute they start when the last dispute on the order closed, or at the last delivery if that is later. A print job that is still running waits in every case.

The 60 days are how long we keep the file and address, not how long a customer may ask for a reprint; that offer is a separate decision (#56, #67). If `REPRINT_WINDOW_DAYS` is ever unset, the deferred rule deletes nothing and alerts every day.

**Outside this schedule:** the payment provider's and the print partner's own copies. Their periods are in their contracts (#25, #27).
