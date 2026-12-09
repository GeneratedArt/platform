-- REL-400 (#58) · Orders: immutable snapshots, explicit state machine,
-- checkout attempts, production jobs, webhook inbox, refunds.
-- Commerce range 0030-0049 (#101). Consumer D1 only; nothing references the
-- maker database. Ids are random 128-bit text. piece_id and proof_id carry
-- no foreign key (pieces #46 / proofs #54 not yet merged; when a piece is
-- deleted they are set NULL by the deleting code, never cascaded).
-- The transition seed is generated: node scripts/gen_order_state_doc.mjs --sql

CREATE TABLE order_transitions (
  from_status TEXT NOT NULL,
  to_status   TEXT NOT NULL,
  PRIMARY KEY (from_status, to_status)
) WITHOUT ROWID;

CREATE TABLE orders (
  id                     TEXT    PRIMARY KEY,
  public_number          TEXT    NOT NULL UNIQUE,
  account_id             TEXT    NOT NULL REFERENCES accounts(id),
  piece_id               TEXT,
  proof_id               TEXT,
  quote_id               TEXT    NOT NULL UNIQUE REFERENCES quotes(id),
  status                 TEXT    NOT NULL CHECK (status IN (
                           'awaiting_payment', 'paid', 'paid_unfulfillable', 'in_hold', 'submitting',
                           'in_production', 'shipped', 'delivered', 'needs_attention', 'cancel_requested',
                           'cancelled', 'refund_pending', 'refunded', 'refund_failed', 'disputed')),
  resume_status          TEXT,
  currency               TEXT    NOT NULL CHECK (length(currency) = 3),
  total_minor            INTEGER NOT NULL CHECK (total_minor > 0),
  captured_minor         INTEGER NOT NULL DEFAULT 0 CHECK (captured_minor >= 0),
  refunded_minor         INTEGER NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  payment_intent_id      TEXT    UNIQUE,
  current_attempt_no     INTEGER NOT NULL DEFAULT 0,
  client_idempotency_key TEXT    NOT NULL,
  hold_until             INTEGER,
  paid_at                INTEGER,
  cancelled_at           INTEGER,
  shipped_at             INTEGER,
  delivered_at           INTEGER,
  dispute_outcome        TEXT    CHECK (dispute_outcome IS NULL OR dispute_outcome IN ('won', 'lost')),
  version                INTEGER NOT NULL DEFAULT 0,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  UNIQUE (account_id, client_idempotency_key)
);
CREATE INDEX orders_account_created ON orders(account_id, created_at);
CREATE INDEX orders_status_updated ON orders(status, updated_at);

-- Every order starts unpaid at version 0.
CREATE TRIGGER orders_insert_guard BEFORE INSERT ON orders
WHEN NEW.status <> 'awaiting_payment' OR NEW.version <> 0
BEGIN SELECT RAISE(ABORT, 'order_must_start_awaiting_payment'); END;

-- The transition table is the only list of legal status changes.
CREATE TRIGGER orders_status_guard BEFORE UPDATE OF status ON orders
WHEN NOT EXISTS (SELECT 1 FROM order_transitions WHERE from_status = OLD.status AND to_status = NEW.status)
BEGIN SELECT RAISE(ABORT, 'illegal_transition'); END;

CREATE TRIGGER orders_dispute_guard BEFORE UPDATE OF status ON orders
WHEN NEW.status = 'disputed' AND OLD.captured_minor <= 0
BEGIN SELECT RAISE(ABORT, 'dispute_without_capture'); END;

CREATE TRIGGER orders_no_delete BEFORE DELETE ON orders
WHEN OLD.status NOT IN ('delivered', 'cancelled', 'refunded')
BEGIN SELECT RAISE(ABORT, 'order_not_terminal'); END;

CREATE TABLE order_snapshots (
  order_id               TEXT    PRIMARY KEY REFERENCES orders(id),
  variant_id             TEXT    NOT NULL,
  product_title          TEXT    NOT NULL,
  size_label             TEXT    NOT NULL,
  supplier               TEXT    NOT NULL,
  supplier_sku           TEXT    NOT NULL,
  region                 TEXT    NOT NULL,
  currency               TEXT    NOT NULL,
  item_minor             INTEGER NOT NULL,
  shipping_minor         INTEGER NOT NULL,
  shipping_method        TEXT    NOT NULL,
  tax_behavior           TEXT    NOT NULL CHECK (tax_behavior = 'inclusive'),
  total_minor            INTEGER NOT NULL CHECK (total_minor = item_minor + shipping_minor),
  delivery_days_min      INTEGER,
  delivery_days_max      INTEGER,
  proof_id               TEXT    NOT NULL,
  proof_version          INTEGER,
  crop_json              TEXT,
  master_id              TEXT,
  master_key             TEXT,
  ordered_master_key     TEXT,
  master_sha256          TEXT,
  master_width_px        INTEGER,
  master_height_px       INTEGER,
  master_format          TEXT,
  renderer_version       TEXT,
  engine_version         TEXT,
  ship_to_json           TEXT    NOT NULL,
  contact_email          TEXT,
  terms_version          TEXT    NOT NULL,
  terms_text_sha256      TEXT,
  print_consent_event_id TEXT,
  supplier_cost_json     TEXT,
  created_at             INTEGER NOT NULL,
  -- Payment facts: written once, at the paid claim (#60).
  sealed_at              INTEGER,
  checkout_session_id    TEXT,
  payment_intent_id      TEXT,
  amount_paid_minor      INTEGER,
  tax_included_minor     INTEGER
);

CREATE TRIGGER order_snapshots_immutable BEFORE UPDATE OF
  order_id, variant_id, product_title, size_label, supplier, supplier_sku, region, currency,
  item_minor, shipping_minor, shipping_method, tax_behavior, total_minor, delivery_days_min,
  delivery_days_max, proof_id, proof_version, crop_json, master_id, master_key, ordered_master_key,
  master_sha256, master_width_px, master_height_px, master_format, renderer_version, engine_version,
  ship_to_json, contact_email, terms_version, terms_text_sha256, print_consent_event_id,
  supplier_cost_json, created_at
ON order_snapshots
BEGIN SELECT RAISE(ABORT, 'snapshot_immutable'); END;

CREATE TRIGGER order_snapshots_sealed BEFORE UPDATE ON order_snapshots
WHEN OLD.sealed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'snapshot_sealed'); END;

-- Payment facts are set together with sealed_at, in one UPDATE.
CREATE TRIGGER order_snapshots_seal_required BEFORE UPDATE OF
  sealed_at, checkout_session_id, payment_intent_id, amount_paid_minor, tax_included_minor
ON order_snapshots
WHEN NEW.sealed_at IS NULL
BEGIN SELECT RAISE(ABORT, 'snapshot_seal_required'); END;

CREATE TRIGGER order_snapshots_no_delete BEFORE DELETE ON order_snapshots
WHEN (SELECT status FROM orders WHERE id = OLD.order_id) NOT IN ('delivered', 'cancelled', 'refunded')
BEGIN SELECT RAISE(ABORT, 'order_not_terminal'); END;

-- Append-only address corrections; seq 1 copies the snapshot (#67).
CREATE TABLE order_addresses (
  order_id     TEXT    NOT NULL REFERENCES orders(id),
  seq          INTEGER NOT NULL CHECK (seq >= 1),
  ship_to_json TEXT    NOT NULL,
  reason       TEXT    NOT NULL,
  actor        TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (order_id, seq)
) WITHOUT ROWID;
CREATE TRIGGER order_addresses_no_update BEFORE UPDATE ON order_addresses
BEGIN SELECT RAISE(ABORT, 'append_only'); END;

CREATE TABLE order_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT    NOT NULL REFERENCES orders(id),
  seq         INTEGER NOT NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('status_changed', 'attempt_opened', 'attempt_closed', 'payment_event',
                                               'job_state', 'refund_state', 'dispute', 'address_changed', 'note')),
  from_status TEXT,
  to_status   TEXT,
  actor_kind  TEXT    NOT NULL CHECK (actor_kind IN ('customer', 'payment_webhook', 'workflow', 'sweeper', 'supplier', 'ops', 'system')),
  actor_ref   TEXT,
  detail_json TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (order_id, seq)
);
CREATE TRIGGER order_events_no_update BEFORE UPDATE ON order_events
BEGIN SELECT RAISE(ABORT, 'append_only'); END;
CREATE TRIGGER order_events_no_delete BEFORE DELETE ON order_events
BEGIN SELECT RAISE(ABORT, 'append_only'); END;

CREATE TABLE checkout_attempts (
  id              TEXT    PRIMARY KEY,
  order_id        TEXT    NOT NULL REFERENCES orders(id),
  attempt_no      INTEGER NOT NULL CHECK (attempt_no >= 1),
  provider        TEXT    NOT NULL,
  session_id      TEXT    UNIQUE,
  idempotency_key TEXT    NOT NULL UNIQUE CHECK (idempotency_key = 'checkout:' || order_id || ':' || attempt_no),
  status          TEXT    NOT NULL CHECK (status IN ('creating', 'open', 'complete', 'expired', 'failed')),
  expires_at      INTEGER,
  created_at      INTEGER NOT NULL,
  closed_at       INTEGER,
  UNIQUE (order_id, attempt_no)
);
CREATE UNIQUE INDEX checkout_attempts_one_open ON checkout_attempts(order_id) WHERE status IN ('creating', 'open');

CREATE TABLE production_jobs (
  id                     TEXT    PRIMARY KEY,
  order_id               TEXT    NOT NULL REFERENCES orders(id),
  seq                    INTEGER NOT NULL CHECK (seq >= 1),
  kind                   TEXT    NOT NULL CHECK (kind IN ('original', 'reprint')),
  state                  TEXT    NOT NULL CHECK (state IN ('queued', 'held', 'submitting', 'submitted', 'in_production',
                                                           'shipped', 'delivered', 'cancel_requested', 'cancelled', 'failed')),
  attempt                INTEGER NOT NULL DEFAULT 0,
  supplier               TEXT    NOT NULL,
  supplier_order_id      TEXT,
  address_seq            INTEGER NOT NULL DEFAULT 1,
  artwork_token_hash     TEXT,
  tracking_json          TEXT,
  last_error_code        TEXT,
  created_by             TEXT    NOT NULL,
  action_idempotency_key TEXT    UNIQUE,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  UNIQUE (order_id, seq),
  CHECK ((seq = 1) = (kind = 'original'))
);
CREATE UNIQUE INDEX production_jobs_one_active ON production_jobs(order_id) WHERE state NOT IN ('delivered', 'cancelled', 'failed');

-- Inbox: no payload is stored; handlers re-fetch the object (#60).
CREATE TABLE webhook_events (
  provider     TEXT    NOT NULL,
  event_id     TEXT    NOT NULL,
  type         TEXT    NOT NULL,
  object_id    TEXT,
  order_id     TEXT,
  received_at  INTEGER NOT NULL,
  processed_at INTEGER,
  outcome      TEXT    CHECK (outcome IS NULL OR outcome IN ('claimed', 'duplicate', 'ignored', 'unfulfillable', 'deferred', 'error')),
  PRIMARY KEY (provider, event_id)
) WITHOUT ROWID;
CREATE INDEX webhook_events_unprocessed ON webhook_events(processed_at, received_at);

CREATE TABLE refunds (
  id                     TEXT    PRIMARY KEY,
  order_id               TEXT    NOT NULL REFERENCES orders(id),
  payment_intent_id      TEXT    NOT NULL,
  payment_captured_minor INTEGER NOT NULL CHECK (payment_captured_minor > 0),
  amount_minor           INTEGER NOT NULL CHECK (amount_minor > 0),
  currency               TEXT    NOT NULL,
  reason                 TEXT    NOT NULL CHECK (reason IN ('unfulfillable', 'duplicate_payment', 'cancelled', 'supplier_failure', 'attention_timeout', 'ops')),
  state                  TEXT    NOT NULL CHECK (state IN ('created', 'pending', 'succeeded', 'failed', 'cancelled')),
  provider_refund_id     TEXT    UNIQUE,
  idempotency_key        TEXT    NOT NULL UNIQUE CHECK (idempotency_key = 'refund:' || id),
  dedupe_key             TEXT    UNIQUE,
  requested_by           TEXT    NOT NULL,
  failure_code           TEXT,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
);
CREATE INDEX refunds_intent ON refunds(payment_intent_id, state);

-- Sum per payment intent never exceeds what that payment captured. D1 runs
-- one writer per database, so the read inside the trigger cannot race.
CREATE TRIGGER refunds_sum_guard BEFORE INSERT ON refunds
WHEN NEW.amount_minor + (SELECT COALESCE(SUM(amount_minor), 0) FROM refunds
                          WHERE payment_intent_id = NEW.payment_intent_id
                            AND state IN ('created', 'pending', 'succeeded')) > NEW.payment_captured_minor
BEGIN SELECT RAISE(ABORT, 'refund_exceeds_captured'); END;

-- A failed or cancelled refund stays closed; a retry is a new row.
CREATE TRIGGER refunds_no_reopen BEFORE UPDATE OF state ON refunds
WHEN OLD.state IN ('failed', 'cancelled', 'succeeded') AND NEW.state <> OLD.state
BEGIN SELECT RAISE(ABORT, 'refund_closed'); END;

INSERT INTO order_transitions (from_status, to_status) VALUES
  ('awaiting_payment', 'paid'),
  ('awaiting_payment', 'paid_unfulfillable'),
  ('awaiting_payment', 'cancelled'),
  ('paid', 'in_hold'),
  ('paid', 'cancel_requested'),
  ('paid_unfulfillable', 'refund_pending'),
  ('in_hold', 'submitting'),
  ('in_hold', 'cancel_requested'),
  ('in_hold', 'needs_attention'),
  ('submitting', 'in_production'),
  ('submitting', 'needs_attention'),
  ('submitting', 'cancel_requested'),
  ('in_production', 'shipped'),
  ('in_production', 'needs_attention'),
  ('in_production', 'cancel_requested'),
  ('in_production', 'cancelled'),
  ('shipped', 'delivered'),
  ('shipped', 'needs_attention'),
  ('delivered', 'needs_attention'),
  ('needs_attention', 'in_hold'),
  ('needs_attention', 'in_production'),
  ('needs_attention', 'shipped'),
  ('needs_attention', 'delivered'),
  ('needs_attention', 'cancel_requested'),
  ('needs_attention', 'refund_pending'),
  ('cancel_requested', 'cancelled'),
  ('cancel_requested', 'in_production'),
  ('cancel_requested', 'needs_attention'),
  ('cancelled', 'refund_pending'),
  ('cancelled', 'paid_unfulfillable'),
  ('refund_pending', 'refunded'),
  ('refund_pending', 'refund_failed'),
  ('refund_failed', 'refund_pending'),
  ('refund_failed', 'refunded'),
  ('disputed', 'in_production'),
  ('disputed', 'shipped'),
  ('disputed', 'delivered'),
  ('disputed', 'refunded'),
  ('disputed', 'needs_attention'),
  ('paid', 'disputed'),
  ('paid_unfulfillable', 'disputed'),
  ('in_hold', 'disputed'),
  ('submitting', 'disputed'),
  ('in_production', 'disputed'),
  ('shipped', 'disputed'),
  ('delivered', 'disputed'),
  ('needs_attention', 'disputed'),
  ('cancel_requested', 'disputed'),
  ('cancelled', 'disputed'),
  ('refund_pending', 'disputed'),
  ('refunded', 'disputed'),
  ('refund_failed', 'disputed');
