-- REL-101 (#32) · Consumer identity.
--
-- Consumer database only (binding CONSUMER_DB, EU jurisdiction, created by
-- REL-002 #23). Nothing here references the maker database: no foreign
-- key, join or batch crosses to `DB`, and the maker `users` table, the
-- `ga_session` cookie and the SIWE flow are untouched.
--
-- 0001 is reserved for REL-002's `schema_meta`; numbering allocation is
-- recorded on https://github.com/GeneratedArt/platform/issues/32.

-- An account id is base64url of 16 random bytes. It is never derived from
-- an email address, a wallet address or any signal data.
CREATE TABLE accounts (
  id          TEXT    PRIMARY KEY,
  kind        TEXT    NOT NULL CHECK (kind IN ('guest', 'member')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- One row per way of proving who you are. `subject` is normalised by type:
--   email   → trimmed, lower-cased, NFC address
--   passkey → credential id            (REL-104 #88; not written before)
--   wallet  → lower-case 0x address    (REL-108 #91; association only)
CREATE TABLE identities (
  id           TEXT    PRIMARY KEY,
  account_id   TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type         TEXT    NOT NULL CHECK (type IN ('email', 'passkey', 'wallet')),
  subject      TEXT    NOT NULL,
  verified_at  INTEGER,
  created_at   INTEGER NOT NULL,
  UNIQUE (type, subject)
);
CREATE INDEX idx_identities_account ON identities(account_id);

-- Opaque server-side sessions. The cookie carries a 32-byte random token;
-- only its SHA-256 (hex) is stored, so a database read cannot be replayed
-- as a cookie. Sessions live in D1, not KV, because KV is eventually
-- consistent and a revoked session must stop working at once.
CREATE TABLE sessions (
  id_hash       TEXT    PRIMARY KEY,
  account_id    TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  revoked_at    INTEGER
);
CREATE INDEX idx_sessions_account ON sessions(account_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
