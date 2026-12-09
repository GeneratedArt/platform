-- REL-309 (#77) · Account deletion and retention, consumer side.
--
-- deletion_requests: one per DELETE /v1/account; `step` makes the
--   immediate phase resumable; the partial unique index allows one open
--   request per account. account_ref is the (random) account id.
-- deletion_ledger: ids and object keys only, never content or an
--   address; UNIQUE(subject_kind, subject_id) keeps replays idempotent.
--   It is also written to R2 (ops/deletion-ledger/...) when the consumer
--   bucket is bound, because a D1 restore rewinds this table (REL-605 #80).
-- retention_runs: one row per daily run, counts per rule.
-- accounts.deletion_state, sessions.reauth_at: added columns.
--
-- The orders.* columns from the issue (contact_erase_after,
-- contact_erased_at) belong to the orders migration (REL-400 #58).
CREATE TABLE deletion_requests (
  id               TEXT    PRIMARY KEY,
  account_ref      TEXT    NOT NULL,
  requested_at     INTEGER NOT NULL,
  state            TEXT    NOT NULL CHECK (state IN ('requested','immediate_done','deferred','completed','failed')),
  step             INTEGER NOT NULL DEFAULT 0,
  deferred_until   INTEGER NULL,
  completed_at     INTEGER NULL,
  last_error       TEXT    NULL,
  idempotency_key  TEXT    UNIQUE
);
CREATE UNIQUE INDEX uq_deletion_requests_open ON deletion_requests(account_ref) WHERE state != 'completed';

CREATE TABLE deletion_ledger (
  id            TEXT    PRIMARY KEY,
  request_id    TEXT    NULL,
  subject_kind  TEXT    NOT NULL CHECK (subject_kind IN ('account','identity','piece','draft','order_contact','r2_object','support_photo')),
  subject_id    TEXT    NOT NULL,
  deleted_at    INTEGER NOT NULL,
  UNIQUE (subject_kind, subject_id)
);

CREATE TABLE retention_runs (
  id           TEXT    PRIMARY KEY,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER NULL,
  dry_run      INTEGER NOT NULL,
  scanned      INTEGER NULL,
  deleted      INTEGER NULL,
  errors       INTEGER NULL,
  detail_json  TEXT    NULL
);

ALTER TABLE accounts ADD COLUMN deletion_state TEXT NOT NULL DEFAULT 'active' CHECK (deletion_state IN ('active','requested','pending_orders'));
ALTER TABLE sessions ADD COLUMN reauth_at INTEGER NULL;
