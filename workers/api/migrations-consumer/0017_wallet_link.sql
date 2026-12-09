-- REL-108 (#91) · Link a wallet to a consumer account (association only).
--
-- A linked wallet is an identities row with type 'wallet' (allowed since
-- 0002) and subject = the lower-case address. UNIQUE(type, subject) from
-- 0002 stops one address being linked to two accounts. The partial index
-- below allows at most one wallet per account. Nothing is written to the
-- maker database: no users row, no token grant, no session.
--
-- auth_challenges (0013) gains the kind 'wallet_link'. The nonce is single
-- use and bound to the consumer session that asked for it. SQLite cannot
-- alter a CHECK, so the table is rebuilt. It holds only short-lived
-- challenges and nothing references it.
CREATE UNIQUE INDEX uq_identities_one_wallet ON identities(account_id) WHERE type = 'wallet';

CREATE TABLE auth_challenges_new (
  id_hash          TEXT    PRIMARY KEY,
  kind             TEXT    NOT NULL CHECK (kind IN ('passkey_register','passkey_login','wallet_link')),
  session_id_hash  TEXT    NULL,
  user_handle      TEXT    NULL,
  expires_at       INTEGER NOT NULL
);
INSERT INTO auth_challenges_new (id_hash, kind, session_id_hash, user_handle, expires_at)
  SELECT id_hash, kind, session_id_hash, user_handle, expires_at FROM auth_challenges;
DROP TABLE auth_challenges;
ALTER TABLE auth_challenges_new RENAME TO auth_challenges;
CREATE INDEX idx_auth_challenges_expires ON auth_challenges(expires_at);
