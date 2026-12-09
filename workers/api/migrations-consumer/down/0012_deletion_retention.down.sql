-- OPS: copy deletion_ledger to R2 ops/deletion-ledger/ BEFORE running this
-- (docs/release/retention-schedule.md); the ledger is what keeps correct
-- deletions deleted after a restore.
ALTER TABLE sessions DROP COLUMN reauth_at;
ALTER TABLE accounts DROP COLUMN deletion_state;
DROP TABLE IF EXISTS retention_runs;
DROP TABLE IF EXISTS deletion_ledger;
DROP INDEX IF EXISTS uq_deletion_requests_open;
DROP TABLE IF EXISTS deletion_requests;
