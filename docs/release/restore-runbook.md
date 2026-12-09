# Restore runbook: consumer D1 (REL-605, #80)

Status on 2026-12-09:
- **Not exercised.** No staging environment exists (#23), no backup bucket exists, and the nightly backup Workflow is not written yet (part 2 of #80).
- What exists: the manifest and verify tooling, a local rehearsal of the export and import, the storage-rule check, and a staging-only drill script.

## Which tool, when
| Situation | Tool | Window |
|---|---|---|
| A bad migration or bad write noticed within 30 days | **Time Travel**: `wrangler d1 time-travel restore` | any minute in the last 30 days (Workers Paid). The restore overwrites in place and returns an undo bookmark. Limit: 10 restores per 10 minutes. |
| Database lost, or a bad change found more than 30 days later | nightly export `d1/consumer/{date}/export.sql` in the EU backup bucket | 30 days (lifecycle, D12) |
| Recipe or preview objects | none in the first release | protected by immutable keys and one deletion module (owner to accept) |

Before any production migration, `scripts/migrate_with_bookmark.sh` records a bookmark (#23). That bookmark is the first restore target.

## Time Travel restore (production needs owner approval; whether a second person is required is open on #80)
1. Get the bookmark for the target minute and keep it in the incident notes:
   ```bash
   npx wrangler d1 time-travel info CONSUMER_DB --env <env> --timestamp <ISO> --json
   ```
2. Restore. **Record the undo bookmark the command returns**: it is the only way back.
   ```bash
   npx wrangler d1 time-travel restore CONSUMER_DB --env <env> --timestamp <ISO> --json
   ```
3. Replay the deletion ledger for entries after the restore point (`scripts/replay_deletion_ledger.mjs`, REL-309 #77). Without this step, deleted accounts come back.
4. Run the sweeper (REL-407a #64), then the ledger match (REL-407b #79) if it is deployed. A restore rewinds D1 but not Workflow instances, the payment provider or the supplier. The sweeper must act from `production_jobs` rows and a supplier lookup by reference, never from the existence of a Workflow instance.
5. Check: one supplier order per job, one successful payment per order, and ordered masters present with their snapshot sha256.
6. To undo the restore:
   ```bash
   npx wrangler d1 time-travel restore CONSUMER_DB --env <env> --bookmark <undo bookmark>
   ```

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
   It must print `verify: OK`.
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
```bash
npm run backup:rehearse
```
This migrates a throwaway local D1, seeds synthetic rows and exports them with `wrangler d1 export`. It then builds the manifest, imports the export into a fresh database and checks the per-table counts. CI runs it in the `wrangler dev` smoke job.
