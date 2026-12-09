# Runbook: D1 migrations, bookmarks, verification and restore

Issue: REL-002 [#23](https://github.com/GeneratedArt/platform/issues/23). Tools are in `workers/api/scripts/`.

## Every remote apply

```bash
cd workers/api
npm run migrate:staging            # DB in staging
npm run migrate:consumer:staging   # CONSUMER_DB in staging
MIGRATE_APPROVED_BY=<owner> npm run migrate:prod -- --yes
```

`migrate_with_bookmark.sh` does four things, in order:
1. Lists pending migrations (read-only).
2. Reads the current Time Travel bookmark. With no bookmark it refuses to apply.
3. Appends UTC time, environment, database, pending names, bookmark and operator to `docs/release/migration-log.md`.
4. Runs `wrangler d1 migrations apply`.

`DRY_RUN=1` prints the commands and the log line without running anything.

## Verify

```bash
node scripts/verify_schema_parity.mjs --actual d1:DB:staging --counts-out /tmp/before.json      # before
npm run migrate:staging
node scripts/verify_schema_parity.mjs --expected fresh:migrations --actual d1:DB:staging --counts-baseline /tmp/before.json
```

The check compares table, column and type names, plus index and trigger names, against a fresh apply. It runs `PRAGMA foreign_key_check` and compares per-table row counts. Exit 0 means parity.

## Restore

```bash
npx wrangler d1 time-travel restore <database> --bookmark <bookmark from migration-log.md> --env <env>
```

A restore overwrites the database in place and cancels in-flight queries. Every write made after the bookmark is lost. Wrangler prints an undo bookmark; record it in the log. Re-run the parity check straight away. After a restore in an environment with orders, re-run the sweeper (#64).

## Production ledger reconciliation (one time, owner-approved)

This must happen before the first deploy of new Worker code. Each step's output is attached to #23.

1. **State.** Re-run the read-only probe with a read-only token (#22):
   ```bash
   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_ZONE_ID=… node scripts/prod_state_check.mjs --out ../../docs/release/observations/<date>.json
   ```
2. **Generate.** This runs offline:
   ```bash
   node scripts/reconcile_ledger.mjs generate --observations ../../docs/release/observations/<date>.json --out scripts/reconcile_prod_ledger.sql
   ```
   The generator inserts ledger rows for migrations whose schema is fully present. For a partly applied migration it applies only the missing statements. It leaves absent migrations to `wrangler d1 migrations apply`. It blocks with `needs_review` on type drift, unexpected columns, or data statements in a partly applied file. A pure seed file such as `0004_seed_demo_users.sql` needs `--seed-policy skip` (mark it applied without running it) or `--seed-policy apply`. That choice is the owner's.
3. **Rehearse locally on synthetic data.** CI already does this:
   ```bash
   npm run ledger:rehearse
   ```
4. **Rehearse on the disposable copy inside the account** (owner-approved; the copy holds personal data):
   ```bash
   npx wrangler d1 export generatedart --remote --env production --output /secure/prod.sql
   npx wrangler d1 create generatedart-prodcopy
   npx wrangler d1 execute generatedart-prodcopy --remote --file /secure/prod.sql
   node scripts/verify_schema_parity.mjs --actual d1:generatedart-prodcopy:remote --counts-out /tmp/before.json
   npx wrangler d1 execute generatedart-prodcopy --remote --file scripts/reconcile_prod_ledger.sql
   # point a temporary [env.prodcopy] at generatedart-prodcopy, then:
   npx wrangler d1 migrations apply DB --env prodcopy --remote   # must report nothing pending afterwards
   node scripts/verify_schema_parity.mjs --expected fresh:migrations --actual d1:generatedart-prodcopy:remote --counts-baseline /tmp/before.json
   ```
   `reconcile_ledger.mjs rehearse --db /secure/prod.sql` runs the same rehearsal on the operator's machine. Use it only if the owner accepts the export leaving the account.
5. **Production.** In a quiet window, with `MIGRATE_APPROVED_BY` set:
   1. Record a bookmark with `npx wrangler d1 time-travel info generatedart --env production` and add it to `migration-log.md`.
   2. Run `npx wrangler d1 execute generatedart --remote --env production --file scripts/reconcile_prod_ledger.sql`.
   3. Run `MIGRATE_APPROVED_BY=<owner> npm run migrate:prod -- --yes`.
   4. Run the parity check, then the read-only part of the maker smoke.
6. **Close out.** Delete `generatedart-prodcopy` and `/secure/prod.sql`, then date the deletion in `environments.md`.

## Bookmark drill (staging, before the first production apply)

Write a throwaway migration that is never committed, for example `migrations/9999_drill.sql` containing `CREATE TABLE drill_x(id INTEGER);`. Apply it with `npm run migrate:staging`. Check that the parity check fails, then restore to the logged bookmark and check that it passes again. Delete the file and record both bookmarks in the log.
