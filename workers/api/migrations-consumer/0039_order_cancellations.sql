-- REL-406 (#66): cancellations and the single fail-safe refund claim.
-- One cancellation open per order; the customer's Idempotency-Key is
-- unique per request. The cancellation mail (key cancelled:{order_id}) is
-- tracked on the row, since order_mail (0036) allows only the receipt.
CREATE TABLE IF NOT EXISTS order_cancellations (
  id              TEXT    PRIMARY KEY,
  order_id        TEXT    NOT NULL REFERENCES orders(id),
  job_id          TEXT    NOT NULL REFERENCES production_jobs(id),
  requested_by    TEXT    NOT NULL CHECK (requested_by IN ('customer', 'system', 'ops')),
  reason_code     TEXT    CHECK (reason_code IS NULL OR reason_code IN ('changed_mind', 'mistake', 'other', 'account_deleted', 'consent_withdrawn', 'ops')),
  state           TEXT    NOT NULL CHECK (state IN ('requested', 'supplier_cancel_pending', 'confirmed', 'refused')),
  refusal_reason  TEXT,
  idempotency_key TEXT    NOT NULL UNIQUE,
  refund_id       TEXT,
  mail_state      TEXT    NOT NULL DEFAULT 'none' CHECK (mail_state IN ('none', 'pending', 'sent', 'failed')),
  mail_attempts   INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  resolved_at     INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS order_cancellations_one_open ON order_cancellations (order_id) WHERE state IN ('requested', 'supplier_cancel_pending');
CREATE INDEX IF NOT EXISTS order_cancellations_state ON order_cancellations (state, updated_at);

CREATE TABLE IF NOT EXISTS auto_refunds (
  order_id   TEXT    NOT NULL REFERENCES orders(id),
  job_id     TEXT    NOT NULL,
  reason     TEXT    NOT NULL CHECK (reason IN ('supplier_failure', 'attention_timeout', 'master_unavailable')),
  refund_id  TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (order_id, job_id)
) WITHOUT ROWID;
