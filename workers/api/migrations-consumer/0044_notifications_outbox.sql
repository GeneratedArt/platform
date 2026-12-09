-- REL-505 (#84): order notices beyond receipt and shipped. Each row is
-- written in the same D1 batch as the state change that causes it; the
-- dedupe key makes duplicate or out-of-order supplier callbacks harmless.
CREATE TABLE IF NOT EXISTS notifications (
  id                  TEXT    PRIMARY KEY,
  order_id            TEXT    NOT NULL REFERENCES orders(id),
  kind                TEXT    NOT NULL CHECK (kind IN ('order_in_production', 'order_delivered', 'order_delivery_check', 'order_issue_action_needed', 'order_reprint_started')),
  dedupe_key          TEXT    NOT NULL UNIQUE,
  state               TEXT    NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'failed', 'suppressed')),
  attempts            INTEGER NOT NULL DEFAULT 0,
  send_after          INTEGER,
  claimed_at          INTEGER,
  created_at          INTEGER NOT NULL,
  sent_at             INTEGER,
  provider_message_id TEXT,
  last_error          TEXT
);
CREATE INDEX IF NOT EXISTS notifications_due ON notifications (state, send_after);
