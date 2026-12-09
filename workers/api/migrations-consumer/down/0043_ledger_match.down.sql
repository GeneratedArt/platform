-- Rollback of 0043_ledger_match.sql (REL-407b #79). The job is read-only
-- against orders and providers, so dropping its tables loses only history.
DROP INDEX IF EXISTS ledger_mismatches_state;
DROP TABLE IF EXISTS ledger_mismatches;
DROP INDEX IF EXISTS ledger_runs_state;
DROP INDEX IF EXISTS ledger_runs_one_running;
DROP TABLE IF EXISTS ledger_runs;
