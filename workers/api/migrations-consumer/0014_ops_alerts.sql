-- REL-604b (#81) · Operational alert state, heartbeats and counters.
--
-- Consumer database (CONSUMER_DB). Number 0014 claimed on
-- https://github.com/GeneratedArt/platform/issues/32. No column holds a person,
-- an email, an order number or free text: rules, names, kinds and integers only.

-- One row per rule the evaluator has seen; drives fire-once / remind / resolved.
CREATE TABLE alert_state (
  rule            TEXT    PRIMARY KEY,
  state           TEXT    NOT NULL CHECK (state IN ('clear', 'firing')),
  first_seen_at   INTEGER,
  last_fired_at   INTEGER,
  last_count      INTEGER,
  last_cleared_at INTEGER
);

-- Last successful run of each scheduled producer (sweeper, alert_eval,
-- ledger_match, backup, retention). Read by GET /health/ops and rule S6.
CREATE TABLE ops_heartbeats (
  name       TEXT    PRIMARY KEY,
  last_ok_at INTEGER NOT NULL
);

-- Minute-bucketed event counts (webhook_sig_fail, webhook_handler_error,
-- supplier_callback_error, notification_failed). Pruned after 48 hours.
CREATE TABLE ops_counters (
  kind       TEXT    NOT NULL,
  bucket_min INTEGER NOT NULL,
  count      INTEGER NOT NULL,
  PRIMARY KEY (kind, bucket_min)
);
