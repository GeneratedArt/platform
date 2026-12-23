# Restore runbook: consumer D1 (REL-605, #80)

Status on 2026-12-09:
- **Not exercised.** No staging environment exists (#23) and no backup bucket exists. The nightly backup Workflow (`BackupWorkflow`, part 2 of #80) is written and unit-tested against a fake D1 export API, but has not run against a real account.
- What exists: the manifest and verify tooling, a local rehearsal of the export and import, the storage-rule check, a staging-only drill script, the backup Workflow (staging binding only), and the `backup_missing` alert (B1, #81).

## Which tool, when
| Situation | Tool | Window |
|---|---|---|
| A bad migration or bad write noticed within 30 days | **Time Travel**: `wrangler d1 time-travel restore` | any minute in the last 30 days (Workers Paid). The restore overwrites in place and returns an undo bookmark. Limit: 10 restores per 10 minutes. |
| Database lost, or a bad change found more than 30 days later | nightly export `d1/consumer/{date}/export.sql` in the EU backup bucket | 30 days (lifecycle, D12) |
| Recipe or preview objects | none in the first release | protected by immutable keys and one deletion module (owner to accept) |

Before any production migration, `scripts/migrate_with_bookmark.sh` records a bookmark (#23). That bookmark is the first restore target.

## Before any restore: stop what cannot be undone
Set these to `"0"` and deploy, so nothing charges, refunds or prints from a rewound row while you work:
`CHECKOUT_ENABLED`, `ORDER_WORKFLOW_ENABLED`, `SUPPLIER_SUBMIT_ENABLED`, `REFUNDS_ENABLED`, `SWEEP_ENABLED`.
Refund and dispute events that arrive meanwhile are stored and applied by the sweeper once `REFUNDS_ENABLED` is back on. After step 3 below, set all of them back and deploy; then do step 4.

Events that were delivered **after the restore point and before the restore** are gone from D1, and the provider does not send them again by itself. Resend them from the provider's dashboard (payments, refunds and disputes since the restore point). Every handler is idempotent.

## Time Travel restore (production needs owner approval; whether a second person is required is open on #80)
1. Get the bookmark for the target minute and keep it in the incident notes:
   ```bash
   npx wrangler d1 time-travel info CONSUMER_DB --env <env> --timestamp <ISO> --json
   ```
2. Stop the jobs that act on orders. The sweeper runs every 5 minutes, and on restored rows it could send a refunded order to print. Deploy with `SWEEP_ENABLED=0` and `ORDER_WORKFLOW_ENABLED=0`, and pause the instances already waiting in their hold:
   ```bash
   npx wrangler workflows instances list <order workflow> --env <env> --status running
   ```
   ```bash
   npx wrangler workflows instances pause <order workflow> <instance id> --env <env>
   ```
   - Pause them, do not terminate them: the sweeper restarts a terminated instance.
3. Restore. **Record the undo bookmark the command returns**: it is the only way back.
   ```bash
   npx wrangler d1 time-travel restore CONSUMER_DB --env <env> --timestamp <ISO> --json
   ```
4. Replay the deletion ledger for entries after the restore point. Without this step, deleted accounts come back. The first command changes nothing and lists what is back; the second deletes it again:
   ```bash
   node scripts/replay_deletion_ledger.mjs --env staging --after <ISO restore point>
   ```
   ```bash
   node scripts/replay_deletion_ledger.mjs --env staging --after <ISO restore point> --execute
   ```
   - It must end with `replay: OK`, and a second run must find nothing.
   - It never cancels or refunds an order. The payment provider has already done that, and the restore lost the refund's key, so a second run could refund twice. Orders of deleted accounts that are not finished are printed in `orders_to_review`: compare each with the provider and the supplier first.
   - It refuses production until the owner decides who may run a production restore (#80).
   - It reads the ledger copy in the consumer bucket, which a D1 restore does not touch. An account has its entry from the moment its deletion starts.
   - A single piece has its entry before anything of it is removed, whoever deleted it. It is deleted again.
   - `pieces_without_recipe` lists pieces whose recipe object is missing and that have no entry: deleted before pieces had entries, or a lost object. An operator decides.
5. Settle every order in `orders_to_review`. Then deploy with both switches removed, and resume the instances whose orders should go on. That runs the sweeper (REL-407a #64), then the ledger match (REL-407b #79) if it is deployed. A restore rewinds D1 but not Workflow instances, the payment provider or the supplier. The sweeper must act from `production_jobs` rows and a supplier lookup by reference, never from the existence of a Workflow instance.
6. Check: one supplier order per job, one successful payment per order, and ordered masters present with their snapshot sha256.
7. To undo the restore:
   ```bash
   npx wrangler d1 time-travel restore CONSUMER_DB --env <env> --bookmark <undo bookmark>
   ```

## Restore point in the middle of an order: what to expect
A restore rewinds `CONSUMER_DB` only. The payment provider, the supplier and Workflow instances keep everything that happened after the restore point. For each place an order can be at the restore point, the table lists the expected result after step 5 (the sweeper, `src/orders/sweeper.ts`) and the test that shows it. Every row is a local test with fakes. None of them has been run against a restored staging database (gate G6).

| At the restore point | After the restore point (not in D1) | Expected after the sweeper | Evidence (`workers/api/test/`) |
|---|---|---|---|
| `awaiting_payment`, checkout session open | buyer paid; webhook already handled | `sweepUnclaimedSessions` re-fetches the session and claims it: one order, one job, `sweeper_repaired_claim` warn. A late webhook replay changes nothing | `orders.sweeper.test.mjs` "missed webhook: one run claims the paid session" |
| same, amount differs at the provider | paid a different amount | `paid_unfulfillable` with exactly one refund row | "missed webhook with a mismatched amount" |
| `awaiting_payment`, session open | session expired at the provider | the attempt closes. No local timer is used | "an open session is left alone; one the provider reports expired closes its attempt" |
| `paid`, job queued | Workflow instance still running | the instance is left alone and noted as started | `orders.restore.test.mjs` "an instance that is alive is left alone" |
| `paid`, job queued | the instance finished: the print is at the supplier | the job gets a new instance. Its submit looks the order up by reference and stores it; no second create | "back to before the payment, after the print was ordered" |
| `awaiting_payment` | paid, and the print is at the supplier | the claim makes the job again under the **same id** (derived from order and sequence), then as above | same |
| `paid` or `in_hold` | print ordered; the buyer cancels before the sweeper runs | past the hold, the cancel looks the order up first and asks the supplier. No answer: the cancel waits | "a buyer's cancel asks the supplier, and never refunds a live print" |
| before a reprint | reprint ordered | the operator's new reprint has the same job id, so it finds the same supplier order | "a lost reprint made again is the same job" |
| `paid`, no job row | — | `paid_without_job` **page**. Nothing is automatic | "a paid order with no job pages paid_without_job" |
| job `submitting` | supplier order created | `sweepStuckSubmitting` looks the order up by reference (`job_…`). It is persisted as `submitted` with no new create | "stuck submitting with the supplier order already made" |
| job `submitting` | nothing at the supplier | exactly one create | "stuck submitting with no supplier order" |
| job `submitted` or later | supplier shipped or delivered | D1 is behind until the next supplier callback or poll. The status guard is monotonic (`order-state-machine.md`), so a replayed callback moves it forward once | `notify.outbox.test.mjs` "duplicate and out-of-order callbacks" |
| any | two supplier orders for one reference | `supplier_duplicate_order` **page**. No cancel, no refund | "two supplier orders for one reference" |
| refund row `created` or `pending` | refund settled or failed at the provider | re-driven under the same `refund:{row id}` key. Failed becomes `refund_failed` (alert). Stuck becomes `refund_stuck`, at most once a day | "a refund left `created` for two hours", "a pending refund the provider reports failed", "a refund pending past REFUND_STUCK_ALERT_H" |
| **no refund row** (cancelled or refunded after the restore point) | refund issued at the provider | before any refund, and before any print is ordered, the provider's refunds for that payment are read. An unknown one is recorded, the new refund stops as `unrecorded_provider_refund`, and a fully refunded order is not printed | "after it was cancelled and refunded"; `payments.integrity.test.mjs` "a refund the database lost" |
| **no order row** (ordered after the restore point) | paid, perhaps printed | **Not repaired.** The webhook raises `payment_unknown_session` and the ledger match opens `orphan_charge`, with the order id from the payment. Refund it in the provider's dashboard, or rebuild it by hand | none: residual |
| mail sent (receipt, shipped, cancelled, support) | message delivered | a marker in KV (hash of the message key, 45 days) stops a second copy. If KV has no marker, the provider's own dedupe on the key is all that is left | "receipt mail: sent once" |

## Switch on the nightly backup (staging first)
The Workflow is bound in `[env.staging]` only. Production gets the same block after one green drill. Every step below is an OPS action against staging.
1. Create the bucket (jurisdiction is fixed at creation) and its 30-day lifecycle rule. The rule is recorded in `docs/release/storage-rules.md`:
   ```bash
   npx wrangler r2 bucket create generatedart-consumer-backups-staging --jurisdiction eu
   ```
2. Create an API token that is limited to D1 export on the staging consumer database, then store it as a secret:
   ```bash
   npx wrangler secret put CF_API_TOKEN_D1_EXPORT --env staging
   ```
3. Set `CF_ACCOUNT_ID`, `BACKUP_D1_DATABASE_ID` (the staging consumer database id) and `BACKUP_ENABLED = "1"` in `[env.staging.vars]`, then deploy staging.
4. The `0 4 * * *` cron job `backup_start` creates one instance a day, with the id `backup-YYYY-MM-DD`. To run one now:
   ```bash
   npx wrangler workflows trigger generatedart-consumer-backup-staging --env staging
   ```
5. Check the instance, then the objects `d1/consumer/{date}/export.sql` and `manifest.json`. Verify the export against its manifest with `scripts/backup_manifest.mjs verify` (below).

A missing variable fails the instance with `backup_unconfigured:<names>`. Once `BACKUP_ENABLED=1`, B1 `backup_missing` fires whenever no backup has been stored for 26 hours.

## Restore from a nightly export
1. Fetch `export.sql` and `manifest.json` for the chosen date. Never create a presigned URL for this bucket.
2. Create a fresh EU database:
   ```bash
   npx wrangler d1 create <name> --jurisdiction eu
   ```
3. Import the export:
   ```bash
   npx wrangler d1 execute <name> --remote --file export.sql
   ```
4. Verify the import against the manifest:
   ```bash
   node scripts/backup_manifest.mjs verify --export export.sql --manifest manifest.json --db d1:<name>:<env>
   ```
   It must print `verify: OK`. It also checks that the export holds every table its applied migrations create, because a manifest built from an incomplete export agrees with itself.
5. Point the binding at the new database in a reviewed `wrangler.toml` change, then do steps 3–5 of the Time Travel procedure.

## Drill (gate G6)
Run the dry-run first. It prints every command and executes nothing:
```bash
bash scripts/restore_drill.sh --env staging --t1 <ISO> --t2 <ISO>
```
Then run the real drill with the operator's name set:
```bash
DRILL_OPERATOR="<name>" bash scripts/restore_drill.sh --env staging --t1 <ISO> --t2 <ISO> --execute
```
The `--execute` run writes `docs/release/restore-drill-YYYY-MM-DD.md`. Gate G6 needs a record with no PENDING step, run on the release candidate. The script refuses every `--env` except staging.

## Rehearse locally (no account needed)
The deletion replay, on a local D1 and bucket in the state a restore leaves:
```bash
npm run replay:rehearse
```
The export and import:
```bash
npm run backup:rehearse
```
This migrates a throwaway local D1, seeds synthetic rows and exports them with `wrangler d1 export`. It then builds the manifest, imports the export into a fresh database and checks the per-table counts. CI runs it in the `wrangler dev` smoke job.
