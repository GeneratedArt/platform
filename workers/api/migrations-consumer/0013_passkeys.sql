-- REL-104 (#88) · Passkeys for consumer members.
--
-- The credential id (base64url) is the identities.subject of a
-- type='passkey' identity; UNIQUE(type, subject) from 0002 is the
-- duplicate-credential guard. passkey_credentials holds the verifier
-- side only (public key, counter, flags).
-- auth_challenges: id_hash = SHA-256 of the challenge; a challenge is
-- consumed with one DELETE ... RETURNING, so it is single-use. D1, not KV,
-- because KV reads are eventually consistent. session_id_hash binds a
-- registration challenge to the consumer session that asked for it, and a
-- login challenge to the __Host-ga_pk cookie that came with it.
CREATE TABLE passkey_credentials (
  id                TEXT    PRIMARY KEY,
  account_id        TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  identity_id       TEXT    NOT NULL UNIQUE REFERENCES identities(id) ON DELETE CASCADE,
  public_key        BLOB    NOT NULL,
  webauthn_user_id  TEXT    NOT NULL,
  counter           INTEGER NOT NULL DEFAULT 0,
  device_type       TEXT    NULL,
  backed_up         INTEGER NULL,
  transports        TEXT    NULL,
  label             TEXT    NULL,
  created_at        INTEGER NOT NULL,
  last_used_at      INTEGER NULL
);
CREATE INDEX idx_passkey_credentials_account ON passkey_credentials(account_id);

CREATE TABLE auth_challenges (
  id_hash          TEXT    PRIMARY KEY,
  kind             TEXT    NOT NULL CHECK (kind IN ('passkey_register','passkey_login')),
  session_id_hash  TEXT    NULL,
  user_handle      TEXT    NULL,   -- register only: the webauthn user id offered
  expires_at       INTEGER NOT NULL
);
CREATE INDEX idx_auth_challenges_expires ON auth_challenges(expires_at);
