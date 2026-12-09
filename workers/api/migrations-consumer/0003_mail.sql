-- REL-110 (#33) · Transactional mail.
--
-- No recipient address, subject or body is stored outside the mock
-- outbox. `to_hmac` / `address_hmac` = HMAC-SHA-256(MAIL_HMAC_KEY,
-- lower-cased address): pseudonymisation, so suppressions work without a
-- plain address list.

CREATE TABLE mail_messages (
  id                   TEXT    PRIMARY KEY,
  -- Caller-scoped: code:{challenge}, consent:{event}, receipt:{order}, …
  idempotency_key      TEXT    NOT NULL UNIQUE,
  template             TEXT    NOT NULL,
  template_version     INTEGER NOT NULL,
  to_hmac              TEXT    NOT NULL,
  transport            TEXT,
  provider_message_id  TEXT,
  status               TEXT    NOT NULL CHECK (status IN ('queued','sent','failed','bounced','complained','suppressed')),
  attempts             INTEGER NOT NULL DEFAULT 0,
  last_error_code      TEXT,
  created_at           INTEGER NOT NULL,
  sent_at              INTEGER
);
CREATE INDEX idx_mail_messages_provider ON mail_messages(provider_message_id);

CREATE TABLE mail_suppressions (
  address_hmac  TEXT    PRIMARY KEY,
  reason        TEXT    NOT NULL CHECK (reason IN ('bounce','complaint','manual')),
  created_at    INTEGER NOT NULL
);

-- Webhook / queue dedupe: one row per provider event.
CREATE TABLE mail_events (
  transport    TEXT    NOT NULL,
  event_id     TEXT    NOT NULL,
  kind         TEXT    NOT NULL,
  received_at  INTEGER NOT NULL,
  PRIMARY KEY (transport, event_id)
);

-- Written only by the mock transport (MAIL_TRANSPORT=mock, never in
-- production). Lets CI and staging read codes and receipts back.
CREATE TABLE mail_mock_outbox (
  id               TEXT PRIMARY KEY,
  idempotency_key  TEXT,
  template         TEXT,
  to_address       TEXT,
  subject          TEXT,
  text             TEXT,
  html             TEXT,
  created_at       INTEGER
);
