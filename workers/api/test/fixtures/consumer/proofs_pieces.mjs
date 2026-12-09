// Schema-only test fixture (no rows), kept as a source module so the
// fixture guard (REL-003 #24) treats it as code, not data.
export const PROOFS_SQL = `
-- TEST FIXTURE ONLY: the smallest shapes of tables other open issues own,
-- with the column names from their data contracts:
--   pieces            REL-305 (#46)
--   master_renders    REL-307 (#53)
--   proofs            REL-308 (#54)
--   consent_*         REL-302 (#44, PR #122)
-- Replace with the real migrations once they merge.
CREATE TABLE pieces (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('draft', 'kept', 'deleted')),
  is_sample  INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE TABLE master_renders (
  id               TEXT PRIMARY KEY,
  piece_id         TEXT NOT NULL REFERENCES pieces(id) ON DELETE CASCADE,
  account_id       TEXT NOT NULL,
  variant_id       TEXT NOT NULL,
  width_px         INTEGER NOT NULL,
  height_px        INTEGER NOT NULL,
  format           TEXT NOT NULL CHECK (format IN ('png', 'jpeg')),
  state            TEXT NOT NULL CHECK (state IN ('queued', 'rendering', 'ready', 'failed', 'expired')),
  r2_key           TEXT,
  sha256           TEXT,
  renderer_version TEXT,
  created_at       INTEGER NOT NULL
);
CREATE TABLE proofs (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  piece_id         TEXT NOT NULL REFERENCES pieces(id),
  variant_id       TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  crop_json        TEXT NOT NULL DEFAULT '{"x":0,"y":0,"scale":1}',
  engine_version   TEXT NOT NULL DEFAULT 'synthetic-1',
  master_id        TEXT REFERENCES master_renders(id),
  master_key       TEXT,
  master_sha256    TEXT,
  renderer_version TEXT,
  approved_at      INTEGER,
  created_at       INTEGER NOT NULL
);
CREATE TABLE consent_principals (
  id         TEXT PRIMARY KEY,
  account_id TEXT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE consent_events (
  id             TEXT PRIMARY KEY,
  principal_id   TEXT NOT NULL REFERENCES consent_principals(id),
  purpose        TEXT NOT NULL CHECK (purpose IN ('make_artwork', 'keep_recipe', 'print_and_send_to_printer')),
  event_type     TEXT NOT NULL CHECK (event_type IN ('given', 'withdrawn')),
  policy_version TEXT NOT NULL,
  text_hash      TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);
`;
