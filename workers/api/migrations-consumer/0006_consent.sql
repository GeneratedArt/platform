-- REL-302 (#44) · Append-only consent events.
--
-- A principal is a random id with NO foreign key to accounts, so deleting
-- an account cannot cascade into proof of consent; REL-309 (#77) sets
-- consent_principals.account_id to NULL instead.
-- consent_events is append-only: triggers abort every UPDATE and DELETE.
-- Current state = the latest event per (principal, purpose).
-- No measured value, window time, device name, piece id, kept or preview
-- number, email or IP address is stored in an event.

CREATE TABLE consent_principals (
  id          TEXT    PRIMARY KEY,
  account_id  TEXT    NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_consent_principals_account ON consent_principals(account_id);

CREATE TABLE consent_events (
  id               TEXT    PRIMARY KEY,
  principal_id     TEXT    NOT NULL REFERENCES consent_principals(id) ON DELETE RESTRICT,
  purpose          TEXT    NOT NULL CHECK (purpose IN ('make_artwork','keep_recipe','print_and_send_to_printer')),
  event_type       TEXT    NOT NULL CHECK (event_type IN ('given','withdrawn')),
  policy_version   TEXT    NOT NULL,
  text_hash        TEXT    NOT NULL,
  locale           TEXT    NOT NULL,
  age_declared_18  INTEGER NOT NULL CHECK (age_declared_18 = 1),
  recipients_json  TEXT    NOT NULL,
  retention_json   TEXT    NOT NULL,
  supersedes_id    TEXT    NULL REFERENCES consent_events(id),
  created_at       INTEGER NOT NULL
);
CREATE INDEX idx_consent_events_latest ON consent_events(principal_id, purpose, created_at DESC);
-- A given event can be withdrawn once; a second withdrawal is a no-op.
CREATE UNIQUE INDEX idx_consent_events_supersedes ON consent_events(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER consent_events_no_update BEFORE UPDATE ON consent_events
BEGIN
  SELECT RAISE(ABORT, 'consent_events is append-only');
END;

CREATE TRIGGER consent_events_no_delete BEFORE DELETE ON consent_events
BEGIN
  SELECT RAISE(ABORT, 'consent_events is append-only');
END;

-- Claim row: each given event's receipt is mailed at most once.
CREATE TABLE consent_receipt_mail (
  event_id  TEXT    PRIMARY KEY REFERENCES consent_events(id),
  sent_at   INTEGER NOT NULL
);
