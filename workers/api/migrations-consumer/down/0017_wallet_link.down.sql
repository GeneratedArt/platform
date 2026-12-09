-- Down for 0017_wallet_link: removes every linked wallet (an association
-- only; nothing else refers to it) and the wallet_link challenge kind.
DELETE FROM identities WHERE type = 'wallet';
DROP INDEX IF EXISTS uq_identities_one_wallet;
CREATE TABLE auth_challenges_old (
  id_hash          TEXT    PRIMARY KEY,
  kind             TEXT    NOT NULL CHECK (kind IN ('passkey_register','passkey_login')),
  session_id_hash  TEXT    NULL,
  user_handle      TEXT    NULL,
  expires_at       INTEGER NOT NULL
);
INSERT INTO auth_challenges_old (id_hash, kind, session_id_hash, user_handle, expires_at)
  SELECT id_hash, kind, session_id_hash, user_handle, expires_at FROM auth_challenges WHERE kind != 'wallet_link';
DROP TABLE auth_challenges;
ALTER TABLE auth_challenges_old RENAME TO auth_challenges;
CREATE INDEX idx_auth_challenges_expires ON auth_challenges(expires_at);
