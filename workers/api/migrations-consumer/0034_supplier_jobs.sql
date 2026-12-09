-- REL-502b (#62) · Supplier orders for production jobs.
-- Commerce range 0030-0049 (#101). Consumer D1 only.
-- One supplier_jobs row per production job; reference = idempotency key =
-- production_jobs.id. Tokens are never stored: only their SHA-256, for
-- lookup. No callback body is stored anywhere.

CREATE TABLE supplier_jobs (
  job_id              TEXT    PRIMARY KEY REFERENCES production_jobs(id),
  supplier            TEXT    NOT NULL,
  api_version         TEXT    NOT NULL,
  reference           TEXT    NOT NULL UNIQUE CHECK (reference = job_id),
  supplier_order_id   TEXT    UNIQUE,
  submit_attempts     INTEGER NOT NULL DEFAULT 0,
  submitting_at       INTEGER,
  submitted_at        INTEGER,
  master_key          TEXT    NOT NULL,
  master_sha256       TEXT    NOT NULL,
  token_version       INTEGER NOT NULL DEFAULT 1,
  asset_token_hash    TEXT    NOT NULL UNIQUE,
  callback_token_hash TEXT    NOT NULL UNIQUE,
  stage               TEXT    NOT NULL DEFAULT 'none' CHECK (stage IN ('none', 'accepted', 'in_production', 'shipped', 'delivered')),
  stage_rank          INTEGER NOT NULL DEFAULT 0 CHECK (stage_rank IN (0, 10, 20, 30, 40)),
  supplier_cancelled  INTEGER NOT NULL DEFAULT 0 CHECK (supplier_cancelled IN (0, 1)),
  has_issue           INTEGER NOT NULL DEFAULT 0 CHECK (has_issue IN (0, 1)),
  failure_class       TEXT    CHECK (failure_class IS NULL OR failure_class IN ('address', 'asset', 'sku', 'other')),
  failure_code        TEXT,
  last_refreshed_at   INTEGER,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);

-- Supplier progress never goes backwards.
CREATE TRIGGER supplier_jobs_stage_monotonic BEFORE UPDATE OF stage_rank ON supplier_jobs
WHEN NEW.stage_rank < OLD.stage_rank
BEGIN SELECT RAISE(ABORT, 'stage_regression'); END;

-- Once set, the supplier order id never changes.
CREATE TRIGGER supplier_jobs_order_id_fixed BEFORE UPDATE OF supplier_order_id ON supplier_jobs
WHEN OLD.supplier_order_id IS NOT NULL AND NEW.supplier_order_id IS NOT OLD.supplier_order_id
BEGIN SELECT RAISE(ABORT, 'supplier_order_id_fixed'); END;

CREATE TABLE supplier_events (
  job_id      TEXT    NOT NULL REFERENCES production_jobs(id),
  stage       TEXT    NOT NULL,
  shipment_id TEXT    NOT NULL DEFAULT '',
  source      TEXT    NOT NULL CHECK (source IN ('submit', 'callback', 'poll', 'sweeper')),
  observed_at INTEGER NOT NULL,
  applied     INTEGER NOT NULL CHECK (applied IN (0, 1)),
  PRIMARY KEY (job_id, stage, shipment_id)
) WITHOUT ROWID;

CREATE TABLE shipments (
  id                   TEXT    PRIMARY KEY,
  job_id               TEXT    NOT NULL REFERENCES production_jobs(id),
  supplier_shipment_id TEXT    NOT NULL,
  carrier              TEXT,
  tracking_number      TEXT,
  tracking_url         TEXT,
  shipped_at           INTEGER,
  delivered_at         INTEGER,
  created_at           INTEGER NOT NULL,
  UNIQUE (job_id, supplier_shipment_id)
);
