-- REL-509 (#76): operator roles and the append-only audit log. Every
-- workbench action writes its audit row in the same D1 batch as its state
-- change; an outcome is a second row, never an edit. before/after hold
-- status values, amounts, ids and changed field names only: never an
-- email, name, address line or customer free text.
CREATE TABLE IF NOT EXISTS roles (
  id              TEXT    PRIMARY KEY,
  account_id      TEXT    NOT NULL REFERENCES accounts(id),
  role            TEXT    NOT NULL CHECK (role IN ('admin', 'support')),
  granted_by      TEXT    NOT NULL,            -- account id or 'bootstrap'
  granted_at      INTEGER NOT NULL,
  grant_audit_id  TEXT    NOT NULL,
  revoked_at      INTEGER,
  revoked_by      TEXT,
  revoke_audit_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS roles_one_active ON roles (account_id, role) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS audit_log (
  id               TEXT    PRIMARY KEY,
  at               INTEGER NOT NULL,
  actor_account_id TEXT,                       -- NULL only for 'bootstrap'
  actor_role       TEXT    NOT NULL,
  action           TEXT    NOT NULL,
  target_kind      TEXT    NOT NULL CHECK (target_kind IN ('order', 'refund', 'production_job', 'issue', 'role', 'certificate', 'reconciliation', 'support_request')),
  target_id        TEXT    NOT NULL,
  reason           TEXT    NOT NULL,
  before_json      TEXT,
  after_json       TEXT,
  outcome          TEXT    NOT NULL CHECK (outcome IN ('requested', 'applied', 'denied', 'failed')),
  idempotency_key  TEXT    UNIQUE,
  request_id       TEXT
);
CREATE INDEX IF NOT EXISTS audit_log_target ON audit_log (target_kind, target_id, at);
CREATE INDEX IF NOT EXISTS audit_log_actor ON audit_log (actor_account_id, at);
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'append_only'); END;
