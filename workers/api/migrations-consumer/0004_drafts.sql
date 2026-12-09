-- REL-102 (#42) · Server-side draft pointer.
-- Path, style and step only: no window, recipe, sample or free-text
-- column. The recipe draft lives in the browser (IndexedDB `ga-make`).
-- The primary key on account_id is the one-draft-per-account rule.
CREATE TABLE drafts (
  account_id  TEXT    PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  draft_id    TEXT    NOT NULL,
  entry_path  TEXT    NOT NULL CHECK (entry_path IN ('connect', 'import', 'sample')),
  style_id    TEXT    NOT NULL,
  step        INTEGER NOT NULL CHECK (step BETWEEN 1 AND 5),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
