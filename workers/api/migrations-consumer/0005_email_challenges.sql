-- REL-103 (#43) · Email sign-in challenges.
-- The code is stored only as HMAC-SHA-256(EMAIL_CODE_KEY, challenge_id ':' code).
-- id_hash = SHA-256 of the random 128-bit challenge_id the browser holds.
-- Rows live at most 10 minutes; deleted on success and on lock, expired
-- rows are ignored on read. `purpose` lets REL-105 (#78) reuse the table.
CREATE TABLE email_challenges (
  id_hash      TEXT    PRIMARY KEY,
  account_id   TEXT    NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose      TEXT    NOT NULL CHECK (purpose IN ('sign_in')),
  email_norm   TEXT    NOT NULL,
  code_hmac    TEXT    NOT NULL,
  key_version  INTEGER NOT NULL DEFAULT 1,
  attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  consumed_at  INTEGER NULL
);
CREATE INDEX idx_email_challenges_email ON email_challenges(email_norm, created_at);
