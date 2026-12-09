-- REL-307 (#53) · Print masters: one stored, verified file per piece,
-- variant, crop and engine version. Consumer database only. Number
-- allocation: #32.
--
-- R2 keys hold random ids only: masters/draft/{piece_id}/{master_id}.png
-- and .preview.png; masters/ordered/{order_id}/{master_id}.png is written
-- only by copyMasterToOrdered. The stored master is canonical and is never
-- re-rendered for an order (REL-005 #29 contract).
CREATE TABLE master_renders (
  id                 TEXT    PRIMARY KEY,
  piece_id           TEXT    NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
  account_id         TEXT    NOT NULL,
  variant_id         TEXT    NOT NULL,
  crop_json          TEXT    NOT NULL,
  crop_hash          TEXT    NOT NULL,
  engine_version     TEXT    NOT NULL,
  width_px           INTEGER NOT NULL CHECK (width_px > 0),
  height_px          INTEGER NOT NULL CHECK (height_px > 0),
  format             TEXT    NOT NULL CHECK (format IN ('png', 'jpeg')),
  state              TEXT    NOT NULL CHECK (state IN ('queued', 'rendering', 'ready', 'failed', 'expired')),
  attempts           INTEGER NOT NULL DEFAULT 0,
  render_token_hash  TEXT,
  token_used_at      INTEGER,
  r2_key             TEXT,
  preview_key        TEXT,
  sha256             TEXT,
  bytes              INTEGER,
  renderer_version   TEXT,
  error_code         TEXT,
  created_at         INTEGER NOT NULL,
  started_at         INTEGER,
  finished_at        INTEGER,
  UNIQUE (piece_id, variant_id, crop_hash, engine_version),
  CHECK (state <> 'ready' OR (sha256 IS NOT NULL AND r2_key IS NOT NULL AND bytes IS NOT NULL))
);
CREATE INDEX master_renders_state_created ON master_renders (state, created_at);
CREATE INDEX master_renders_account_created ON master_renders (account_id, created_at);
