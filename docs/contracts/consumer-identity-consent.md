# Consumer identity, session and consent: contract for other sessions

Owner: session 06 (REL-101 #32, REL-110 #33, REL-102 #42, REL-103 #43, REL-302 #44, REL-109 #47).
Status: implemented on the draft stack #107 → #112 → #115 → #118 → REL-302 PR. Names below are what the code does today; changes are announced on the issue before they land.

All consumer endpoints are on the API host (`https://api.generatedart.com`, staging per REL-002). Browsers call them with `credentials: 'include'` and `Content-Type: application/json` on every request with a body. Every state-changing call must come from an origin in `ALLOWED_ORIGINS`.

## 1. Session (everyone)

| What | Value |
|---|---|
| Cookie | `__Host-ga_c`: opaque, 43 characters, `Path=/; Secure; HttpOnly; SameSite=Lax`, no `Domain`. JavaScript never reads it. |
| Server context | `c.get('consumer')` = `{accountId, kind: 'guest'\|'member', sessionHash, expiresAt}` |
| Database | `env.CONSUMER_DB` only. Never join, FK or batch with `env.DB`. |
| Lifetime | 30 days sliding (`CONSUMER_SESSION_TTL_GUEST_S` / `_MEMBER_S`); owner decision pending in REL-004b. |

Guards, always in this order:

```ts
v1.post("/v1/your-route", requireAllowedOrigin, requireConsumer, requireMember, requireConsent("…"), handler);
//                         403 origin_forbidden  401 unauthenticated  403 member_required  403 consent_required {purpose}
//                         415 unsupported_media_type  401 session_expired (cookie cleared)
//                                               503 consumer_unconfigured
```

`GET` routes skip `requireAllowedOrigin`. Maker routes keep `requireAuth` and never accept `__Host-ga_c`; consumer routes never accept `ga_session`.

Endpoints:

| Route | Result |
|---|---|
| `GET /v1/session` | 200 `{account:{id, kind}, session:{expires_at}, has_email}` · 401 `unauthenticated` / `session_expired` |
| `POST /v1/session/guest` `{turnstile_token}` | 201 creates a guest; 200 when a live cookie already exists. Turnstile action `guest_session`; `TURNSTILE_MOCK=1` accepts `mock-pass`. |
| `POST /v1/session/logout` | 204; revokes the session and clears the cookie. |
| `DELETE /v1/session` | 204; same effect, for API clients. |

**Never cache the account id in the browser across a sign-in.** A guest who verifies an address that already has an account is *merged*: the response has `merged: true` and a different `account.id`. Re-read `GET /v1/session` after verify.

## 2. Keep flow, for S05 (REL-303 #45, REL-305 #46, REL-306 #52)

The order of calls from the Keep prompt (board B1 `keep` → `code` → `returned`):

1. `GET /v1/consents/texts?locale=en` gives `{policy_version, age_statement{text,text_hash}, texts:[{purpose, title, body, text_hash, recipients, storage, retention, withdraw, …}]}`. Render `body` verbatim next to an **unticked** checkbox. Texts are marked `draft: true` until counsel signs them (REL-004c).
2. Ensure a session: `GET /v1/session`, and if that gives 401, `POST /v1/session/guest`.
3. `POST /v1/consents` with `{purpose:'keep_recipe', policy_version, text_hash, age_18:true, locale:'en'}`:
   - 201 `{consent:{id,purpose,state,created_at}, receipt}`; 200 if already given under the same text
   - 409 `stale_consent_text`: re-fetch the texts and ask again
   - 422 `age_declaration_required`
   - `make_artwork` is given the same way at the consent step before import or connect.
4. If `has_email` is false: `POST /v1/auth/email/start {email}`, which gives 202 `{challenge_id, expires_in:600, resend_after:60}`. Then `POST /v1/auth/email/verify {challenge_id, code}`, which gives 200 `{account:{id,kind:'member'}, upgraded, merged}`. Verify errors are 400 `invalid_code`, 410 `code_expired` and 429 `too_many_attempts`. The same tab and piece stay selected; no navigation is needed.
5. `POST /v1/pieces`. Mount it as `requireAllowedOrigin, requireConsumer, requireMember, requireConsent('make_artwork','keep_recipe')`. A 403 `consent_required` carries the missing `purpose`; show that checkbox again.

Server hooks S05 must register (otherwise data is lost or withdrawal is incomplete):

```ts
import { registerMergeRule } from "../consumer/merge";
registerMergeRule({ table: "pieces", column: "account_id", mode: "repoint" });   // guest pieces move to the member on merge

import { registerWithdrawEffect } from "../consent/service";
registerWithdrawEffect("keep_recipe", async (env, accountId) => {
  const n = await deleteAllPiecesOf(env, accountId);                          // REL-305 delete function
  return [`pieces_deleted:${n}`];
});
```

Also:

- Take the next free consumer migration number (`0008` onward; the allocation table is on #32) and post it on #32 first.
- A piece row must not reference `consent_events`. Consent proof outlives the account; read state only through `requireConsent` or `checkConsents(db, accountId, purposes)`.
- Mail: register a template in `src/mail/templates/registry.ts` with closed `paramKeys`. The registry test refuses any key that looks like an artwork input (recipe, point, sample, window, device, style, preview, kept, piece, image, value, unit, …). Send with `sendMail(env, {template, to, params, idempotencyKey})` inside `waitUntil`.

**Keep Idempotency-Key (REL-306 #52, S06 decision for S03 and S05).**

- **One key per capture.** S05 mints a random UUIDv4 and keeps it in this tab's `sessionStorage` under `ga.keep.<capture_id>` (`client/make/keep-model.ts` `keyFor`). Once the piece is kept, S05 forgets it. The key never goes into `LocalDraft` or IndexedDB: `validateDraft` refuses a `keep_key` field.
- **`capture_id` is S03's.** It is a random UUIDv4 minted by `newCapture`, never sequential and never derived from data. A new capture always gets a new id.
- **`LocalDraft` schema version 2** adds an optional `capture_id` (UUIDv4, or S03's 32-hex fallback) for the capture chosen for Keep.
  - S03's `snapshot()` includes it, and `restore()` recreates that capture with the same id.
  - This is what keeps the key across a reload and across the sign-in round trip (`/account/?return_to=/make/?d=…`), because captures otherwise live only in memory.
  - Version 1 records are still read unchanged and become version 2 on their next save. The IndexedDB store (`DB_VERSION` 1) is unchanged, so existing drafts are kept.
- **`provenance.signal_kind`** (version 2 only, optional) is the server's closed list: `heart_rate | sleep_stage | workout_heart_rate | other` (`DRAFT_SIGNAL_KINDS`, pinned by a test to `CONNECT_KINDS` + `other`). It is never a column name, unit, device, date or reading; anything else is refused (`draft_signal_kind`). An import column outside the list is `other`. A draft without it is still valid, and Keep then sends `other` for an import.
- **Final interface, for S03 and S05:**
  - `LocalDraft` v2: `{ ..., schema_version: 2, capture_id?: string, provenance: { source_class?, signal_kind?, duration_band?, coverage_band? } }`. `DraftSnapshot` takes the same optional fields.
  - `validateDraft(d)` throws one of `draft_unknown_field:*`, `draft_schema_version`, `draft_capture_id`, `draft_signal_kind`, `draft_unknown_provenance:*`, or the recipe errors.
  - `bindKeepKeys(session | null): Promise<"none" | "kept" | "adopted" | "forgot">`, `forgetKeepKeys(): number`, `KEEP_KEY_PREFIX = "ga.keep."`, `KEEP_OWNER_KEY = "ga.keep-owner"`.
  - S05 passes `bindKeys: () => bindKeepKeys(await getSession())` to `mountKeep` (adopted in #232 @ 13704ef). S03 carries `capture_id` and `signal_kind` through `draftSnapshot()` and `restore()`.
- **Owner binding** (`client/consumer/keep-scope.ts`):
  - `bindKeepKeys(session)` runs when `/make/` loads and after the guest session is created. S05 should also call it right before `keyFor`.
  - A member's key is tagged with a truncated SHA-256 of the account id.
  - If a different member signs in, the tab forgets every `ga.keep.*` key. Signing out, a session that has ended, "Clear this device" and account deletion also forget them.
  - A Keep that was pressed with everything ticked and then sent the visitor to `/account/` leaves `ga.keep-signin` in the tab: the capture id, the consent version, the boxes that were ticked but not recorded yet, the owner tag the tab had and, after the sign-in, the tag of who signed in. No account id and no address. `/make/` removes it as it reads it, and finishes that one Keep only when the member, the capture and the consent version are the same and no other box has to be ticked (an agreement withdrawn in between is never given again); otherwise the form says that the piece is not kept yet. A guest who enters the emailed code on `/make/` itself does not need it.
  - When no answer to a Keep arrived, the tab holds `ga.keep.<capture_id>.no-answer`, so the page keeps saying that it does not know whether the piece was kept. It holds no account id and is forgotten with that capture's key.
  - A guest has no owner tag. Guests cannot keep (403 `member_required`), so a key minted as a guest has no piece behind it and moves with the guest's upgrade or merge.
- **Server.** `UNIQUE (account_id, idempotency_key)` plus the kept-number check: a key replayed by another account can never return or attach to that account's piece, and a key replayed with a changed body answers 409 `idempotency_conflict`. S05 then mints a new key.

## 3. Signed-in navigation, for S03 (REL-107 #49, REL-601 #95)

The header decides its state from one call, `GET /v1/session` with credentials, made after first paint:

| Response | Header (1440) | Header (390 / 320) |
|---|---|---|
| 401 (any error), network failure, or `kind:'guest'` | `Make` · `Sign in` → `/account/` | `Make` · `Sign in` |
| 200 `kind:'member'` | `Make` · `Your pieces` → `/pieces/` · `Orders` → `/orders/` · account email → `/account/` | `Make` · `Pieces` · `Account` |

Rules:

- No wallet control, token balance or link to `/connect/` on `/make/`, `/account/`, `/pieces/`, `/orders/` or `/checkout/`. `/connect/` (maker wallet sign-in) is reached only from maker pages and the B1 `makers` card.
- **The account email in the header**: `GET /v1/session` will also return `email` for members, which is the member's own verified address. It arrives with the REL-109 account-pages PR. Until then show "Account". Never put the address in a URL, a `data-` attribute that analytics reads, or a log.
- Never send the cookie to a third party, and never read `document.cookie` for it (it is `HttpOnly`).
- Sign out: `POST /v1/session/logout` (204), then render the signed-out header and announce "Signed out" in a `role=status` region.
- `?return_to=` on `/account/` is honoured only for same-site paths starting with `/make/`, `/pieces/`, `/orders/`, `/checkout/` or `/account/`.

## 4. Consent endpoints (REL-109 account pages, REL-203 connect)

| Route | Result |
|---|---|
| `GET /v1/consents` | `{consents:[{id, purpose, title, state:'given'\|'withdrawn', given_at, withdrawn_at, policy_version}]}` |
| `GET /v1/consents/:id/receipt[?format=text]` | JSON receipt (allow-listed keys), or a text download. 404 for another account's event. |
| `POST /v1/consents/:id/withdraw` | No body. 200 `{consent:{…state:'withdrawn'}, effects:[…]}`. Idempotent. |

Effects today:

- `make_artwork`: `server_draft_deleted`, `clear_local_draft` (the client must clear IndexedDB `ga-make`), `new_imports_and_connections_blocked`
- `keep_recipe`: `new_keeps_blocked`, plus whatever REL-305 registers
- `print_and_send_to_printer`: `new_proofs_quotes_and_orders_blocked`

The connect token route (REL-203 #70) mounts `requireConsent('make_artwork')`. Proof, quote and order creation mount `requireConsent('print_and_send_to_printer')`.

## 5. Mail (REL-405 #65, REL-406 #66, REL-105 #78)

`sendMail(env, {template, to, params, idempotencyKey})` returns `{status:'sent'|'replayed'|'suppressed'|'failed', messageId}`. Use keys such as `receipt:{order_id}` or `shipped:{order_id}:{shipment_id}`. Treat `suppressed` and `failed` like `sent` in user-facing responses. In CI and dev, read mail back with `GET /v1/internal/mail-mock?idempotency_key=…|template=…|to=…` (404 unless `MAIL_TRANSPORT=mock` outside production). The mock fails on purpose for `bounce+…@example.com` (permanent) and `transient+…@example.com` (transient).

## 6. Test harness

`workers/api/test/helpers/` provides:

- `D1Shim` (on `node:sqlite`) and `freshConsumerDb()`, which applies every `migrations-consumer/*.sql`
- `KVShim` and `loadWorker()`, which bundles the real `src/index.ts`
- `caller()` (fetch with Origin, cookie, body and IP)
- `seedAccount`, `seedSession`, `seedMember` and `captureLogs`

`npm run check:consumer-migrations` applies the same migrations with `wrangler --local`.

## Account deletion and retention (REL-309 #77)

`DELETE /v1/account` and the daily retention job live in `workers/api/src/account/` and `workers/api/src/jobs/retention.ts`. Neither knows about the pieces or orders tables. Those owners register a participant at module load:

```ts
import { registerDeletionParticipant } from "../account/deletion";
registerDeletionParticipant({
  name: "pieces",            // or "orders"
  slot: "pieces",            // "orders" runs at step 2, "pieces" at step 3
  async immediate(env, { accountId, requestId, now }) {
    // delete recipes, previews, draft masters, unapproved proofs, piece_inputs,
    // and the pieces rows that no kept order references
    return { deleted: [{ kind: "piece", id }, { kind: "r2_object", id: key }] };
  },
  // orders only:
  async preview(env, accountId) { return [{ order_ref, effect, kept, kept_until }]; },
  async keepsAccount(env, accountId) { return /* a live order still needs the account */ false; },
  async blocksGuestPurge(env, accountId) { return /* any order or open checkout attempt */ false; },
  async deferred(env, { now, reprintWindowDays, dryRun }) { return { deleted: [...], released: [accountIds] }; },
});
```

- **Idempotency.** `immediate` must be safe to run twice. A crash resumes from the last completed step, and the daily job finishes requests left in `requested` or `failed`. `deletion_ledger` is UNIQUE on (kind, id).
- **Ledger content.** Return ids and object keys only: never content, never an address. Each subject is written to `deletion_ledger` and, when `CONSUMER_BUCKET` is bound, to `ops/deletion-ledger/yyyy/mm/dd/` in R2. The R2 copy of an account is written when its deletion starts, so an account kept for its orders is covered too. `scripts/replay_deletion_ledger.mjs` reads the R2 copy after a restore (#80). A new subject kind needs a case in `src/account/replay.ts`.
- **From the first step on**, no session of the account is accepted, even one created while its sessions were being revoked. Signing in with its address answers 409 `deletion_in_progress` after the right code, until the deletion is finished.
- **Idempotency key.** Stored as `{account}:{key}`, so the same key from two accounts never meets.
- **Step order:**
  1. Mark the account `requested` and revoke its sessions.
  2. Orders, then support requests.
  3. Pieces.
  4. Server draft.
  5. Confirmation mail (`account_deleted`).
  6. Identities and pending codes. Consent principals are unlinked, and their events stay.
  7. A piece saved since step 3 is removed as well (`removeLatePieces`; the daily job does the same for every account that waits for an order). Then the account row is deleted, or kept as `pending_orders` while `keepsAccount` is true.
- **Re-verification.** A member needs a code verified in the last 10 minutes (`sessions.reauth_at`, set by `POST /v1/auth/email/verify`). While signed in, a member may start a code only for their own address. Guests need no code.
- **Flags.** `ACCOUNT_DELETE_ENABLED=1` opens the route; when unset it returns 404 and the page shows NOT OPEN YET. `RETENTION_ENABLED=1` and `RETENTION_DRY_RUN=1` gate the job. `REPRINT_WINDOW_DAYS` is 60 (owner, 2026-12-23); if it is ever unset, the deferred phase deletes nothing and logs an `alert` line.
- **Retention rules (daily).**
  - Resume unfinished deletions. One that fails does not stop the next; the rule reports the failure at the end.
  - Finish pieces left `deleting` for more than an hour.
  - Remove pieces that could not go when `keep_recipe` was withdrawn (`withdrawn_pieces`). What a guest withdrew before signing in to an existing account (`consent_principals.merged_at`, migration 0054) does not count: it was never about that account's pieces. The next save asks for the consent again.
  - Remove pieces that could not go when their connection was ended with `delete` (`disconnected_pieces`, `leftToDelete` in `src/db/connect.ts`). A later `keep` that covers the piece wins, and an account that a guest was merged into is left alone.
  - Deferred order phase.
  - Purge guests idle for more than 30 days, unless a participant blocks it.
  - Purge sessions expired or revoked more than 1 day ago.
  - Purge email codes past expiry.
  - Purge passkey and wallet challenges (`auth_challenges`) past expiry (`expires_at <= now`, the complement of the consume check). Pending challenges stay. At most `CHALLENGE_BATCH` × `CHALLENGE_MAX_BATCHES` (500 × 20) per run; the rest go the next day. Issuing a challenge still sweeps as well.
  - Purge `order_lookups` older than 24 hours.
  - Purge drafts past expiry.

**Support (#85).** Requests and photos are deleted by S04's participant (`src/support/deletion.ts`, rules in `docs/release/commerce-contract.md`). S02 adds three things:

- What a buyer typed about a problem on the order page (`order_issues.description`) is replaced in the deferred run that erases that order's contact.
- A guest's requests move to the member account on sign-in (merge rule).
- A replay after a restore runs the support participant again, and deletes the photos the ledger names.

**Orders participant (registered, `src/account/orderParticipant.ts`).** S06 reads S07's order tables and changes status only through `transitionStatements`.

- **Preview** (`GET /v1/account/deletion-preview`; `reprint_window_days` is the window in days, or `null` while it is unset). The page names every order that is not finished, and every finished one that keeps its print file and contact, with its date:
  - `awaiting_payment`, or `paid`/`in_hold`/`needs_attention` with the job still `queued`/`held` (never sent to the supplier; for `needs_attention` this is the supplier refusing the address at submit) → `cancel_and_refund`.
  - A finished order (`delivered`, `cancelled`, `refunded`, or a lost dispute with no other dispute open; `FINISHED_SQL` in `src/orders/state.ts`) → `already_terminal`, with `kept_until` = the date it finished (`FINISHED_AT_SQL`) + `REPRINT_WINDOW_DAYS`, or `null` while that is unset. While a print of it is still on its way: `finish_then_delete`, no date.
  - Anything else → `finish_then_delete`.
- **Immediate:**
  - An unpaid order has its open session expired and read back. If the session reads back complete it is claimed, not cancelled. Otherwise the order goes `awaiting_payment → cancelled` (actor `customer`, `reason: account_deleted`).
  - A paid order the preview marks `cancel_and_refund` goes through S07's `requestCancel(env, id, "system", "deletion:<order>", "account_deleted")` (#240). `cancelled` and `cancel_pending` log `deletion_order_cancel`. A pending cancel is settled by S07's cron. A refusal (dispute, the job moved on) keeps the order and logs a `deletion_order_cancel_pending` alert with `reason`. Rerunning this step starts no second cancellation: the order is no longer cancellable, and `requestCancel` finds its open cancellation by order.
  - An order at or past the supplier is kept (`finish_then_delete`) under S07's existing cancellation rules.
  - A `disputed` order is not cancellable; it is left to S07 (#61).
  - `order_grants` held by the account are deleted.
- **Master safety (before any piece deletion):** `secureOrderedMasters(env, { accountId } | { pieceId })` in the same file. For each order that is `paid`/`in_hold`/`disputed` and whose job has no `master_copied_at`, it runs S07's `stepMasterCopy` early: a hash-checked copy from `masters/draft/{piece}/` to `masters/ordered/{order}/`. It returns `{ secured, unsecured }`. Account deletion calls it at step 2, before the pieces step (3). **Any other path that deletes a piece calls it first**: `removePiece` below, and S04's disconnect with `pieces: "delete"` (#73). It defers the piece, reported as `deferred_live_order`, if `unsecured` is non-empty. When the draft is already missing, S07's step holds the job and raises `master_unavailable`.
- **Paid-order retention (what stays after the piece goes):** the `orders`, `order_snapshots`, `order_events`, `refunds` and `shipments` rows are order and tax records (`KEPT_ALWAYS`); how long they're kept is counsel's call. `masters/ordered/{order}/` and the delivery contact stay while the order is live and then until terminal + `REPRINT_WINDOW_DAYS`. That window is an owner decision; while it's unset nothing is erased and an alert fires. The contact and the print file are erased by the deferred phase below. The piece row, its recipe, preview and draft masters can go at any time once its master is secured. A piece is never kept for an order.
- **One piece, account stays (`src/account/pieceRemoval.ts`).** `removePiece(env, pieceId)` is used by `DELETE /v1/pieces/:id`, by the withdrawal of `keep_recipe` and by the daily job:
  1. `closePieceCheckouts` expires an open checkout at the provider, reads it back and cancels the order (`reason: piece_deleted`). A session that was paid is claimed, and the piece stays: 409 `payment_in_progress`. If the provider cannot be asked: 503 `payment_unavailable`, nothing changed.
  2. `secureOrderedMasters`; 409 `deferred_live_order` if a print file cannot be copied.
  3. `deletePiece`, which writes the `piece` ledger entry first, so a restore cannot bring the piece back.

  The answer is 204, or 200 `{deleted, kept, kept_until}` when a paid order keeps its snapshot and print file. `GET /v1/pieces/:id` (owner only) says the same beforehand in `on_delete`, and lists the piece's orders in `orders`: `[{id, public_number, status_label, paid}]`, newest first, unpaid and cancelled ones too. Disconnect with `pieces: "delete"` runs step 1 through `registerOrderHold`.
- **keepsAccount / blocksGuestPurge:** true while any order references the account. `orders.account_id` is a NOT NULL foreign key.
- **Deferred phase** (retention rule `deferred_orders`, daily) over S07's `src/orders/contact.ts` and migrations 0047 (#248) and 0054. It covers accounts in `pending_orders`:
  - **Erase.** A finished order's delivery contact is erased with `eraseContactStatements`:
    - snapshot and every address revision become `{"erased":1,"country":…}`;
    - `contact_email` is set to NULL and the quote's address is cleared;
    - `contact_erased_at` is stamped once.
  - **When an order is due.**
    - Never paid: at once (the preview keeps nothing).
    - Paid: at `delivered_at`/`cancelled_at`/`updated_at` + `REPRINT_WINDOW_DAYS`, the preview's `kept_until`; a later delivery of a reprint counts instead. After a lost dispute: from the day the last dispute closed, or the last delivery if later.
    - Never before `orders.contact_erase_after` (REL-605 #80 lock).
  - **Print files.** `masters/ordered/{order}/` of a paid order is deleted on the same date, when the account or the piece was deleted. A live member who deleted only the piece keeps the order's address. The ledger entry `r2_object masters/ordered/{order}/` marks it done. A refused delete (bucket lock, #80) is logged as `deletion_deferred_failed` and tried the next day.
  - **Not while a job is active.** An order with a production job that is not `delivered`, `cancelled` or `failed` (a reprint) is left alone.
  - **Batch.** At most `DEFERRED_BATCH` (200) orders per run.
  - **Unlink.** `unlinkErasedOrders` moves each erased order and its quote to the reserved account `acc_unlinked`. When no order references the account, it is released; the retention job deletes the row and completes the request.
  - **Retry safety.**
    - Each statement is idempotent.
    - The `order_contact` ledger rows are derived from `contact_erased_at` (the ledger is UNIQUE per subject).
    - Every pending account is unlinked on every run.
    - So a run cut short at any point is finished by the next.
  - **Policy left open.**
    - `REPRINT_WINDOW_DAYS`: 60 (owner, 2026-12-23). Unset raises an alert and erases nothing.
    - `ERASED_RETAINS = ["country"]` (counsel, #27).
    - How long the order and tax records themselves are kept (counsel).
- **Reserved account `acc_unlinked`** (S07's, created by the first unlink):
  - 0047 refuses an identity, an order, or deleting it;
  - `findSession` (`src/db/consumer.ts`) never resolves a session for it, so it cannot sign in, buy, export or request deletion;
  - order lookup matches nothing once `contact_email` is erased;
  - a new sign-up with the old address links nothing back.
  - Its export would hold only erased orders. No route serves it.

## Data export (REL-310 #94)

Off unless `EXPORT_ENABLED=1` (every route 404). Consumer cookie, member only.

| Route | Notes |
|---|---|
| `POST /v1/account/exports` | Origin check; code verified in the last 10 min (`reauth_at`). 202 `{id, status:"queued"}`; 200 with the same id while one is queued or building. 403 `member_required` / `reauth_required`; 409 `deletion_pending`; 429 `export_rate_limited` (+ `Retry-After`, `retry_at`) within 24 h of a ready or expired one |
| `GET /v1/account/exports` | `{exports:[{id, status, requested_at, ready_at, expires_at, bytes, file_count}], ttl_days}`, latest first |
| `GET /v1/account/exports/:id/manifest` | `generatedart-export.json` attachment, `private, no-store`. 404 other account; 409 `not_ready`; 410 `export_expired` |
| `GET /v1/account/exports/:id/files/:n` | File n of `manifest.files`. Same errors |

**Registered sections.** `orders`: `account/orderParticipant.ts`. `pieces` and `proofs`: `account/pieceParticipant.ts` (S06, over S05's tables). The proofs section exports every proof the member made: approved or not, the variant, version, crop and engine. `master_sha256` and `renderer_version` appear only once a proof is approved. The approved image is offered as a `proof_image` file while its draft master exists. Master ids and object keys are never exported. S05 may replace either section by registering the same name.

**Contributing a section (pieces S05, proofs S05, orders S07).** Call once at module load:

```ts
import { registerExportSection } from "../account/export";
registerExportSection({
  name: "pieces",            // "pieces" | "proofs" | "orders"
  async collect(env, { accountId, addFile }) {
    // rows for this member; addFile({kind, key, content_type}) returns file_n
    return [...];
  },
});
```

The orders section is registered by S06 from S07's tables (`src/account/orderParticipant.ts`). Each order row holds `ref`, status and dates, a `snapshot` of what was bought (no object keys, supplier cost or payment ids), `events` (kind, from/to status, time), `refunds`, the latest `tracking` and the delivery `address`. Row shapes are in `workers/api/schemas/export.schema.json` (`pieces[].recipe.points_q16` is the decrypted stored recipe). Until a section registers, the manifest says `section_status.<name> = "unavailable"`. Object keys passed to `addFile` stay inside the sealed manifest object and are never returned.

**Storage.** `exports/{account_id}/{export_id}/manifest.json` in `CONSUMER_BUCKET`, sealed with AES-256-GCM in the REL-305 envelope layout under the `PIECE_KEY_V*` ring, AAD `ga-export-v1|{export_id}`. No key → the build fails with `key_unconfigured`. Files expire after `EXPORT_TTL_DAYS` (default 7, owner decision); the minute cron purges them and fails builds stalled > 15 min. Account deletion (step 4) removes rows and objects.

**Mail.** `export_ready` (param `expires_days` only) links to `/account/privacy/`; no token, id or data.

## Wallet link, association only (REL-108 #91)

All three routes answer 404 until `WALLET_LINK_ENABLED=1`. Before that flag is set, the owner states what a linked wallet is for and counsel words the notice (#91).

- `POST /v1/account/wallet/nonce`: member, Origin check. Returns `{nonce, statement, chain_id, expires_at}`. The nonce lasts 5 minutes, is single use (an `auth_challenges` row of kind `wallet_link`, migration 0017) and is bound to the session's `id_hash`.
- `POST /v1/account/wallet/link {message, signature}`: an EIP-4361 message with the exact statement "Link this wallet to your GeneratedArt account", a domain from `ALLOWED_ORIGINS`, a `uri` on the same authority and the chain `WALLET_LINK_CHAIN_ID` (default 1).
  - Success: 200 `{address_masked, linked_at}`.
  - Errors: 400 `invalid_message` or `nonce_expired`; 401 `bad_signature`; 409 `wallet_linked_elsewhere` (no merge) or `wallet_already_linked` (one wallet per account).
- `DELETE /v1/account/wallet`: member, with a code verified in the last 10 minutes. 204, or 404 `no_wallet`.
- `GET /v1/session` adds `wallet: {address_masked, linked_at} | null` for members while the flag is on. The issue named `GET /v1/account`, which doesn't exist; `/account/` reads the session.
- Stored as `identities(type='wallet', subject=lower-case address)`. Account deletion removes it with the other identities, and the export lists it with the full address. Logs carry `wallet_link {outcome}` only.
- **Isolation:** no maker `users` row, no `token_ledger` grant, no maker session. A consumer cookie still gets 401 on maker routes. `upsertUserByAddress` and the signup grant are not called.
- Not built yet: the `/connect/link/` page and the `/account/` row. Both wait on the owner's purpose statement.
