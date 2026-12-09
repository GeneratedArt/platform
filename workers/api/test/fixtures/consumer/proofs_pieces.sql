-- TEST FIXTURE ONLY: the smallest pieces/proofs shape the quote route reads.
-- The real tables arrive with REL-305 (#46) and REL-308 (#54); the columns
-- here are the ones those issues' data contracts name. Replace this file with
-- the real migrations once they merge.
CREATE TABLE pieces (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('draft', 'kept', 'deleted')),
  is_sample  INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE TABLE proofs (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  piece_id    TEXT NOT NULL REFERENCES pieces(id),
  variant_id  TEXT NOT NULL,
  approved_at INTEGER,
  created_at  INTEGER NOT NULL
);
