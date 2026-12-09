-- REL-407b (#79): daily ledger match of charges, refunds, disputes and
-- supplier orders against D1. The job writes only these two tables.
CREATE TABLE IF NOT EXISTS ledger_runs (
  id               TEXT    PRIMARY KEY,
  started_at       INTEGER NOT NULL,
  finished_at      INTEGER,
  window_start     INTEGER NOT NULL,
  window_end       INTEGER NOT NULL,
  state            TEXT    NOT NULL CHECK (state IN ('running', 'ok', 'partial', 'failed')),
  cursor_json      TEXT,
  payment_objects  INTEGER NOT NULL DEFAULT 0,
  supplier_objects INTEGER NOT NULL DEFAULT 0,
  opened           INTEGER NOT NULL DEFAULT 0,
  cleared          INTEGER NOT NULL DEFAULT 0,
  supplier_reverse TEXT    CHECK (supplier_reverse IS NULL OR supplier_reverse IN ('ok', 'not_supported', 'failed')),
  error            TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_runs_one_running ON ledger_runs (state) WHERE state = 'running';
CREATE INDEX IF NOT EXISTS ledger_runs_state ON ledger_runs (state, finished_at);

CREATE TABLE IF NOT EXISTS ledger_mismatches (
  id               TEXT    PRIMARY KEY,
  dedupe_key       TEXT    NOT NULL UNIQUE,   -- {kind}:{provider}:{ref}
  run_id           TEXT    NOT NULL,
  kind             TEXT    NOT NULL,
  severity         TEXT    NOT NULL CHECK (severity IN ('critical', 'warn')),
  provider         TEXT    NOT NULL CHECK (provider IN ('payment', 'supplier')),
  order_id         TEXT,
  job_id           TEXT,
  provider_ref     TEXT,
  expected_json    TEXT,
  actual_json      TEXT,
  object_at        INTEGER,                    -- creation time of the object checked
  first_seen_at    INTEGER NOT NULL,
  last_seen_at     INTEGER NOT NULL,
  state            TEXT    NOT NULL CHECK (state IN ('open', 'acknowledged', 'resolved')),
  resolved_reason  TEXT,
  resolve_audit_id TEXT
);
CREATE INDEX IF NOT EXISTS ledger_mismatches_state ON ledger_mismatches (state, severity, last_seen_at);
