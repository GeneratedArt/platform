-- REL-504 (#68): problems a customer reports against one order. The
-- description is customer free text: kept only here, deleted with the order
-- record (D12), never logged, alerted, mailed or sent to the supplier.
CREATE TABLE IF NOT EXISTS order_issues (
  id              TEXT    PRIMARY KEY,
  order_id        TEXT    NOT NULL REFERENCES orders(id),
  source          TEXT    NOT NULL CHECK (source IN ('customer', 'ops')),
  type            TEXT    NOT NULL CHECK (type IN ('damage', 'not_received', 'address', 'other')),
  description     TEXT    NOT NULL CHECK (length(description) BETWEEN 1 AND 1000),
  state           TEXT    NOT NULL CHECK (state IN ('open', 'closed')),
  closed_reason   TEXT,
  idempotency_key TEXT    NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL,
  closed_at       INTEGER
);
CREATE INDEX IF NOT EXISTS order_issues_order_state ON order_issues (order_id, state);
