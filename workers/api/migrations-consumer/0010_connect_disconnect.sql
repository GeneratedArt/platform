-- REL-207 (#73) · Disconnect and revocation.
--
-- connect_attempts gains the visitor's own disconnect: disconnected_at is
-- set once (a repeated DELETE never moves it) and pieces_choice records the
-- keep-or-delete choice that was applied ('keep' or 'delete', checked in
-- code). Neither column is indexed or constrained, so the down path can drop
-- them.
--
-- connection_events is the append-only record of a disconnect. It sits
-- beside REL-302's consent_events instead of inside it: consent_events
-- constrains purpose and event_type with CHECKs and has no detail column, and
-- SQLite cannot widen a CHECK without rebuilding that append-only table.
-- Same principal (consent_principals.id, no foreign key to accounts) and the
-- same no-update, no-delete triggers. Stored: provider key, choice,
-- overridden, reason. Never: a token, measured value, window time, device
-- name, piece id or number.
ALTER TABLE connect_attempts ADD COLUMN disconnected_at INTEGER;
ALTER TABLE connect_attempts ADD COLUMN pieces_choice TEXT;

CREATE TABLE connection_events (
  id            TEXT    PRIMARY KEY,
  principal_id  TEXT    NOT NULL REFERENCES consent_principals(id) ON DELETE RESTRICT,
  attempt_id    TEXT    NOT NULL UNIQUE,
  event_type    TEXT    NOT NULL CHECK (event_type IN ('connection_revoked')),
  provider      TEXT    NOT NULL,
  choice        TEXT    NOT NULL CHECK (choice IN ('keep', 'delete')),
  overridden    INTEGER NOT NULL CHECK (overridden IN (0, 1)),
  reason        TEXT    NOT NULL CHECK (reason IN ('user_disconnect')),
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_connection_events_principal ON connection_events(principal_id, created_at DESC);

CREATE TRIGGER connection_events_no_update BEFORE UPDATE ON connection_events
BEGIN
  SELECT RAISE(ABORT, 'connection_events is append-only');
END;

CREATE TRIGGER connection_events_no_delete BEFORE DELETE ON connection_events
BEGIN
  SELECT RAISE(ABORT, 'connection_events is append-only');
END;
