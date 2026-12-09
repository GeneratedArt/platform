-- REL-506a (#67): orders that need an action, with a deadline, and the
-- append-only record of operator actions (until REL-509 #76's audit_log).
-- Address revisions reuse REL-400 (#58)'s append-only order_addresses
-- (seq + 1) and production_jobs.address_seq; the snapshot is never edited.
CREATE TABLE IF NOT EXISTS order_attention (
  id              TEXT    PRIMARY KEY,
  order_id        TEXT    NOT NULL REFERENCES orders(id),
  job_id          TEXT    REFERENCES production_jobs(id),
  reason          TEXT    NOT NULL CHECK (reason IN ('address', 'supplier_hold', 'asset', 'master_unavailable', 'other')),
  detail_code     TEXT,
  opened_at       INTEGER NOT NULL,
  deadline_at     INTEGER NOT NULL,
  resolved_at     INTEGER,
  resolution      TEXT    CHECK (resolution IS NULL OR resolution IN ('resubmitted', 'reprinted', 'refunded', 'auto_refunded', 'cleared')),
  action_id       TEXT,
  address_key     TEXT    UNIQUE,
  address_tries   INTEGER NOT NULL DEFAULT 0,
  blocked_at      INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS order_attention_one_open ON order_attention (order_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS order_attention_deadline ON order_attention (resolved_at, deadline_at);

CREATE TABLE IF NOT EXISTS order_actions (
  id              TEXT    PRIMARY KEY,
  order_id        TEXT    NOT NULL REFERENCES orders(id),
  action          TEXT    NOT NULL CHECK (action IN ('resubmit', 'reprint', 'refund', 'close_job', 'extend_deadline')),
  reason          TEXT    NOT NULL,
  params_json     TEXT,
  operator        TEXT    NOT NULL,
  idempotency_key TEXT    NOT NULL UNIQUE,
  result          TEXT    NOT NULL,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_actions_order ON order_actions (order_id, created_at);
CREATE TRIGGER IF NOT EXISTS order_actions_no_update BEFORE UPDATE ON order_actions
BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER IF NOT EXISTS order_actions_no_delete BEFORE DELETE ON order_actions
BEGIN SELECT RAISE(ABORT, 'append_only'); END;
