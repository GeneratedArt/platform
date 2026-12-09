-- REL-407a (#64): one row per 5-minute sweeper run; counts and an error
-- code only, no personal data. Pruned after 14 days by the daily cron.
-- Scan indexes for the four checks. orders(status) is already served by
-- orders_status_updated (status leading), so no second index is added.
CREATE TABLE IF NOT EXISTS sweeper_runs (
  id                   TEXT    PRIMARY KEY,
  started_at           INTEGER NOT NULL,
  finished_at          INTEGER,
  unclaimed_checked    INTEGER,
  unclaimed_repaired   INTEGER,
  unstarted_checked    INTEGER,
  unstarted_repaired   INTEGER,
  submitting_checked   INTEGER,
  submitting_repaired  INTEGER,
  refunds_checked      INTEGER,
  refunds_repaired     INTEGER,
  alerts               INTEGER NOT NULL DEFAULT 0,
  error_code           TEXT
);
CREATE INDEX IF NOT EXISTS sweeper_runs_started ON sweeper_runs (started_at);
CREATE INDEX IF NOT EXISTS checkout_attempts_status_created ON checkout_attempts (status, created_at);
CREATE INDEX IF NOT EXISTS production_jobs_state ON production_jobs (state);
CREATE INDEX IF NOT EXISTS refunds_state_created ON refunds (state, created_at);
