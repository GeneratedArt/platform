-- REL-606 (#97): maker-side admin audit log and handle retirement.
-- admin_audit is append-only: the triggers abort any UPDATE or DELETE.
CREATE TABLE admin_audit (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id  INTEGER NOT NULL REFERENCES users(id),
  action         TEXT    NOT NULL,
  target_kind    TEXT    NOT NULL,
  target_id      TEXT    NOT NULL,
  reason         TEXT    NOT NULL,
  before_json    TEXT,
  after_json     TEXT,
  created_at     INTEGER NOT NULL
);

CREATE TRIGGER admin_audit_no_update BEFORE UPDATE ON admin_audit
BEGIN
  SELECT RAISE(ABORT, 'admin_audit is append-only');
END;

CREATE TRIGGER admin_audit_no_delete BEFORE DELETE ON admin_audit
BEGIN
  SELECT RAISE(ABORT, 'admin_audit is append-only');
END;

-- A handle its owner gave up. Nobody else can take it for 90 days.
CREATE TABLE retired_handles (
  handle      TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  retired_at  INTEGER NOT NULL
);
