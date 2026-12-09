-- REL-507 (#85): support intake. A request may name an order the
-- requester can access (then it is linked to an order_issues row and shows
-- in the ops queue) or be a general question with a contact email.
-- Descriptions and emails are customer text: never logged or alerted.
CREATE TABLE IF NOT EXISTS support_requests (
  id                  TEXT    PRIMARY KEY,
  ref                 TEXT    NOT NULL UNIQUE,
  account_id          TEXT,
  session_hash        TEXT,
  order_id            TEXT    REFERENCES orders(id),
  order_issue_id      TEXT    REFERENCES order_issues(id),
  category            TEXT    NOT NULL CHECK (category IN ('damaged', 'wrong_item', 'not_arrived', 'quality', 'return', 'order_question', 'privacy', 'other')),
  description         TEXT    NOT NULL,
  contact_email       TEXT,
  policy_flag         TEXT    NOT NULL CHECK (policy_flag IN ('within_window', 'outside_window', 'not_applicable')),
  state               TEXT    NOT NULL CHECK (state IN ('received', 'in_review', 'resolved', 'closed')),
  resolution          TEXT    CHECK (resolution IS NULL OR resolution IN ('reprint', 'refund', 'none')),
  resolve_audit_id    TEXT,
  idempotency_key     TEXT    NOT NULL UNIQUE,
  mail_state          TEXT    NOT NULL DEFAULT 'pending' CHECK (mail_state IN ('pending', 'sent', 'failed', 'skipped')),
  mail_attempts       INTEGER NOT NULL DEFAULT 0,
  created_at          INTEGER NOT NULL,
  resolved_at         INTEGER,
  photos_delete_after INTEGER,
  CHECK (order_id IS NOT NULL OR contact_email IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS support_requests_order ON support_requests (order_id);
CREATE INDEX IF NOT EXISTS support_requests_state ON support_requests (state, created_at);

CREATE TABLE IF NOT EXISTS support_photos (
  id                    TEXT    PRIMARY KEY,
  request_id            TEXT    REFERENCES support_requests(id),
  seq                   INTEGER,
  order_id              TEXT    NOT NULL REFERENCES orders(id),
  uploader_session_hash TEXT    NOT NULL,
  r2_key                TEXT    NOT NULL UNIQUE,
  content_type          TEXT    NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  bytes                 INTEGER NOT NULL,
  sha256                TEXT    NOT NULL,
  created_at            INTEGER NOT NULL,
  deleted_at            INTEGER,
  UNIQUE (request_id, seq)
);
CREATE INDEX IF NOT EXISTS support_photos_request ON support_photos (request_id);
CREATE INDEX IF NOT EXISTS support_photos_unattached ON support_photos (created_at) WHERE request_id IS NULL AND deleted_at IS NULL;
