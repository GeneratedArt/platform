-- Rollback of 0038_sweeper_runs.sql (REL-407a #64).
DROP INDEX IF EXISTS refunds_state_created;
DROP INDEX IF EXISTS production_jobs_state;
DROP INDEX IF EXISTS checkout_attempts_status_created;
DROP INDEX IF EXISTS sweeper_runs_started;
DROP TABLE IF EXISTS sweeper_runs;
