-- REL-405 (#65): status links, order-scoped access, receipt mail ledger.
-- Tokens and cookie values are stored only as hex SHA-256.

CREATE TABLE order_links (
  id                TEXT    PRIMARY KEY,
  order_id          TEXT    NOT NULL REFERENCES orders(id),
  token_hash        TEXT    NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  purpose           TEXT    NOT NULL CHECK (purpose IN ('status')),
  created_at        INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL CHECK (expires_at > created_at),
  revoked_at        INTEGER,
  last_exchanged_at INTEGER,
  exchange_count    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX order_links_order ON order_links (order_id);

-- Cookie `__Host-ga_o`: one order, read only, one hour.
CREATE TABLE order_access_sessions (
  id_hash    TEXT    PRIMARY KEY CHECK (length(id_hash) = 64),
  order_id   TEXT    NOT NULL REFERENCES orders(id),
  link_id    TEXT    NOT NULL REFERENCES order_links(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
) WITHOUT ROWID;
CREATE INDEX order_access_sessions_expires ON order_access_sessions (expires_at);

-- An order-scoped read grant attached to a consumer account, for a
-- signed-in visitor who is not the buyer: order lookup (REL-105 #78)
-- attaches 'lookup'. Same read scope as the status-link cookie.
CREATE TABLE order_grants (
  account_id TEXT    NOT NULL,
  order_id   TEXT    NOT NULL REFERENCES orders(id),
  source     TEXT    NOT NULL CHECK (source IN ('status_link', 'lookup')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (account_id, order_id)
) WITHOUT ROWID;

-- Order mail ledger until the mail adapter (REL-110 #33) lands; after that
-- mail_messages dedupes by the same idempotency key and this stays the
-- drain's work list. No address, subject or body is stored.
CREATE TABLE order_mail (
  order_id        TEXT    NOT NULL REFERENCES orders(id),
  kind            TEXT    NOT NULL CHECK (kind IN ('receipt')),
  idempotency_key TEXT    NOT NULL UNIQUE,
  state           TEXT    NOT NULL CHECK (state IN ('pending', 'sent', 'failed')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  last_attempt_at INTEGER,
  sent_at         INTEGER,
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (order_id, kind)
) WITHOUT ROWID;
