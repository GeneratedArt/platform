-- REL-503 (#63) · One row per production job driven by the order workflow.
-- Ids, keys and timestamps only: no name, address, email or token.
CREATE TABLE job_fulfilment (
  job_id                TEXT    PRIMARY KEY REFERENCES production_jobs(id),
  order_id              TEXT    NOT NULL REFERENCES orders(id),
  hold_until            INTEGER NOT NULL,
  workflow_instance_id  TEXT    NOT NULL,
  workflow_started_at   INTEGER,
  master_copied_at      INTEGER,
  shipped_notified_at   INTEGER,
  estimated_delivery_at INTEGER,
  delivered_at          INTEGER,
  delivered_basis       TEXT    CHECK (delivered_basis IS NULL OR delivered_basis IN ('carrier', 'supplier', 'estimate')),
  ended_at              INTEGER,
  end_reason            TEXT,
  updated_at            INTEGER NOT NULL
);
CREATE INDEX job_fulfilment_order ON job_fulfilment(order_id);
