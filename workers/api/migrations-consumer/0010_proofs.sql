-- REL-308 (#54) · Proofs: numbered, immutable once approved. Consumer
-- database only. Number allocation: #32.
--
-- One proof per (piece, variant, crop, engine), each tied to exactly one
-- REL-307 master. Approval copies master_key, master_sha256 and
-- renderer_version from the `ready` master in one conditional UPDATE; after
-- that the row can never change. A new crop is a new, unapproved proof
-- with the next version. Deletes stay allowed so that piece deletion
-- cascades; orders keep their own copy in order_snapshots (REL-400 #58).
CREATE TABLE proofs (
  id                TEXT    PRIMARY KEY,
  piece_id          TEXT    NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
  account_id        TEXT    NOT NULL,
  variant_id        TEXT    NOT NULL,
  version           INTEGER NOT NULL CHECK (version > 0),
  crop_json         TEXT    NOT NULL,
  crop_hash         TEXT    NOT NULL,
  engine_version    TEXT    NOT NULL,
  master_id         TEXT    NOT NULL REFERENCES master_renders(id),
  master_key        TEXT,
  master_sha256     TEXT,
  renderer_version  TEXT,
  ack_text_version  TEXT,
  approved_at       INTEGER,
  created_at        INTEGER NOT NULL,
  UNIQUE (piece_id, variant_id, version),
  UNIQUE (piece_id, variant_id, crop_hash, engine_version),
  UNIQUE (master_id),
  CHECK (approved_at IS NULL OR (master_key IS NOT NULL AND master_sha256 IS NOT NULL AND ack_text_version IS NOT NULL))
);
CREATE INDEX proofs_account_created ON proofs (account_id, created_at);

CREATE TRIGGER proofs_no_update_after_approval
BEFORE UPDATE ON proofs
WHEN OLD.approved_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'proof_immutable');
END;

CREATE TRIGGER proofs_frozen_columns
BEFORE UPDATE OF piece_id, account_id, variant_id, version, crop_json, crop_hash, engine_version, master_id ON proofs
BEGIN
  SELECT RAISE(ABORT, 'proof_frozen_column');
END;
