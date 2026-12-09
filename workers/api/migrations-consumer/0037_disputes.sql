-- REL-410 (#61): disputes, and no refund while one is open.
-- No cardholder data, email, address or evidence text.

CREATE TABLE disputes (
  id                TEXT    PRIMARY KEY,          -- provider dispute id
  order_id          TEXT    NOT NULL REFERENCES orders(id),
  payment_intent_id TEXT    NOT NULL,
  amount_minor      INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency          TEXT    NOT NULL,
  reason_code       TEXT,
  status            TEXT    NOT NULL,
  due_by            INTEGER,
  outcome           TEXT    CHECK (outcome IN ('won', 'lost', 'warning_closed')),
  opened_at         INTEGER NOT NULL,
  closed_at         INTEGER,
  updated_at        INTEGER NOT NULL,
  CHECK ((closed_at IS NULL) = (outcome IS NULL))
);
CREATE INDEX disputes_order_open ON disputes (order_id, closed_at);

-- Once closed, a dispute stays closed with its outcome.
CREATE TRIGGER disputes_no_reopen BEFORE UPDATE ON disputes
WHEN OLD.closed_at IS NOT NULL AND (NEW.closed_at IS NULL OR NEW.outcome IS NOT OLD.outcome)
BEGIN SELECT RAISE(ABORT, 'dispute_closed'); END;

CREATE TRIGGER refunds_block_on_dispute BEFORE INSERT ON refunds
WHEN EXISTS (SELECT 1 FROM disputes WHERE order_id = NEW.order_id AND closed_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'dispute_open'); END;
