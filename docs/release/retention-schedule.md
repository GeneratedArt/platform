# Retention schedule (REL-309, #77)

One row per data class. Each row gives:
- how long the data is kept;
- what starts that period;
- the code or job that deletes it;
- the test that shows it.

This is a record of what the code does on `main`, not a policy. Where policy is still open, the row says so and names who decides. When a period changes in code, change the row in the same PR.

Jobs:
- **Daily job:** `runRetention` (`workers/api/src/jobs/retention.ts`), run by the `0 4 * * *` cron. It is gated by `RETENTION_ENABLED=1`. With `RETENTION_DRY_RUN=1` it only counts. Each run writes a `retention_runs` row.
- **Export job:** `runExportJobs` (`workers/api/src/account/export.ts`), from `workers/api/src/cron.ts`.

Account deletion (`DELETE /v1/account`) runs the immediate phase in `workers/api/src/account/deletion.ts`, steps 1–7. Every deleted subject is written to `deletion_ledger`.

## Consumer account data

| Data class | Kept for | Starts at | Deleted by | Evidence |
|---|---|---|---|---|
| Session (`sessions`) | Guest and member lifetime: `CONSUMER_SESSION_TTL_GUEST_S` and `CONSUMER_SESSION_TTL_MEMBER_S`, default 30 days, sliding (touched at most once an hour). The row is kept 1 more day after it expires or is revoked | creation; each touch | daily `expired_sessions`; account deletion step 1 revokes every session | `test/consumer.session.test.mjs`; `test/account.deletion.test.mjs` "purges, dry run and the gate" |
| Idle guest account (`accounts.kind='guest'`) | 30 days without activity (`GUEST_IDLE_S`) | the later of `updated_at` and the last session `last_seen_at` | daily `stale_guests`, through the same immediate phase as a deletion (no mail). Skipped while the guest has an order or an open checkout | `test/account.deletion.test.mjs` "stale guests"; `test/account.orders.test.mjs` "guest purge" |
| Server draft (`drafts`) | 30 days (`DRAFT_TTL_S`, D12) | last save | daily `drafts`; account deletion step 4 | `test/account.deletion.test.mjs` "purges, dry run and the gate" |
| Email sign-in code (`email_challenges`) | 10 minutes (`CODE_TTL_S`); HMAC only | issue | daily `email_codes` after expiry; deletion step 6 removes pending codes | `test/consumer.emailauth.test.mjs`; `test/account.deletion.test.mjs` |
| Passkey and wallet challenges (`auth_challenges`) | 5 minutes (`REGISTER_TTL_S`, `PASSKEY_CHALLENGE_TTL_S`, `WALLET_NONCE_TTL_S`) | issue | expired rows are removed when the next challenge is issued (`auth/passkey.ts`, `auth/walletLink.ts`). **Not in the daily job on `main`:** draft #253 adds a bounded daily purge that leaves pending rows alone | `test/consumer.passkey.test.mjs`; `test/wallet.link.test.mjs` |
| Sign-in identities (`identities`: email, passkey, wallet) | until account deletion or removal by the member | — | deletion step 6; `DELETE /v1/auth/passkeys/:id`; `DELETE /v1/account/wallet` | `test/account.deletion.test.mjs`; `test/consumer.passkey.test.mjs`; `test/wallet.link.test.mjs` |
| Order lookup request (`order_lookups`) | 24 hours | request | daily `order_lookups` | `test/account.deletion.test.mjs` "purges, dry run and the gate"; `test/orders.lookup.test.mjs` |
| Data export (`data_exports` and `exports/{account}/{id}/`) | `EXPORT_TTL_DAYS`, 1–30, default 7 | ready | export job: objects deleted, row marked `expired`; account deletion step 4 deletes rows and objects | `test/account.export.test.mjs` |
| Consent events (`consent_events`) | kept; append-only (D12) | — | never deleted. Deletion unlinks the principal, so events stay under a random id | `test/consumer.consent.test.mjs`; `test/account.deletion.test.mjs` |
| Deletion record (`deletion_requests`, `deletion_ledger`) | kept; ids and object keys only, no content | deletion | never deleted. The ledger is replayed after a restore (`docs/release/storage-rules.md`, `ops/`) | `test/account.deletion.test.mjs` |

## Pieces

| Data class | Kept for | Starts at | Deleted by | Evidence |
|---|---|---|---|---|
| Recipes, previews, draft masters, proofs | until the piece or the account is deleted | — | the pieces participant at deletion step 3. `src/consumer/pieces` is on `main` (#182). **Not on main:** the pieces deletion participant arrives with #218. Before any piece goes, `secureOrderedMasters` copies the draft master of a paid order to `masters/ordered/` | `test/account.orders.test.mjs` "master safety"; `test/masters.test.mjs` "deleting the piece removes master rows and draft objects but not ordered copies"; #218's deletion tests |

## Orders (S07 tables)

| Data class | Kept for | Starts at | Deleted by | Evidence |
|---|---|---|---|---|
| Unpaid order | cancelled at deletion; snapshot not kept | deletion | the orders participant expires the checkout session, reads it back, then cancels | `test/account.orders.test.mjs` "delete with an unpaid order" |
| Paid order, not in production | cancelled and refunded at deletion; snapshot kept as an order record | deletion | the orders participant calls `requestCancel` (#240, open; #218 and #252 carry the same change) | `test/account.orders.test.mjs` in #240 |
| Order in production or later: snapshot, ordered master, delivery contact, email | until terminal + `REPRINT_WINDOW_DAYS` (`kept_until` in the preview) | delivered, cancelled or last update | daily `deferred_orders`. **Not on main yet:** #248 (S07) makes the contact erasable and the account unlinkable (migration `0047`), and #252 (S06, on #248) adds the deferred phase that erases and unlinks in batches of `DEFERRED_BATCH`. With `REPRINT_WINDOW_DAYS` unset the rule alerts (`reprint_window_unset`) and deletes nothing | `test/account.orders.test.mjs` "preview"; `test/account.deferred.test.mjs` in #252 |
| Order and tax records (no artwork inputs) | kept | — | not deleted | `KEPT_ALWAYS` in `account/deletion.ts` |
| Order grants held by the deleted account (`order_grants`) | until deletion | — | the orders participant at deletion | `test/account.orders.test.mjs` "grants" |

## Outside the database

| Data class | Kept for | Deleted by | Evidence |
|---|---|---|---|
| Consumer D1 backups (`d1/consumer/`) | 30 days (`TAILS.backups_days`, D12) | R2 lifecycle on the backups bucket. **Not applied yet:** the bucket does not exist (`docs/release/storage-rules.md`) | `scripts/check_storage_rules.mjs` |
| Worker logs | 7 days (`TAILS.logs_days`); field allow-list, no addresses or tokens (`src/lib/log.ts`) | the log sink's retention (a provider setting, not code) | the leak scan in `.github/workflows/worker-api.yml` |
| Ordered masters (`masters/ordered/`) | `ORDERED_MASTER_LOCK_DAYS` bucket lock | lock expiry | `docs/release/storage-rules.md` |

## Open decisions

- **`REPRINT_WINDOW_DAYS`** (owner): until it is set, no order data is released after the order finishes.
- **`ORDERED_MASTER_LOCK_DAYS`** (owner): see `storage-rules.md`.
- **Session lifetime** (owner, #32): 30 days sliding is the proposed default.
- **`EXPORT_TTL_DAYS`** and the export rate limit (owner, #94).
- **Tax-record retention period** (counsel, #27): "kept" above has no end date yet.
- **Deferred erasure of the delivery contact** (S07 schema change, #77 note 3): #248 and #252, open.
- **`auth_challenges`** are swept only when the next challenge is issued; a daily rule would make the 5-minute bound hold without traffic. This is a code gap, not a policy choice: #253, open.
