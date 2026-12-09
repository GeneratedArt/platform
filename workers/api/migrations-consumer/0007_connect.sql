-- REL-203 (#70) · One-shot wearable connection attempts and invite codes.
--
-- D3: no column for the authorisation code, PKCE verifier, access token,
-- refresh token, id token, provider user id, email address or device name.
-- The code and verifier live only in the sealed __Host-ga_cx cookie; the
-- token exists in the Worker only inside POST /v1/connect/:provider/token.
-- Every status change is one conditional UPDATE ... WHERE id = ? AND status = ?.

CREATE TABLE connect_attempts (
  id                TEXT    PRIMARY KEY,
  account_id        TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  session_id_hash   TEXT    NOT NULL,
  provider          TEXT    NOT NULL,
  state_hash        TEXT    NOT NULL UNIQUE,
  status            TEXT    NOT NULL CHECK (status IN ('started','returned','exchanging','granted','denied','error','expired','revoked')),
  return_to         TEXT    NOT NULL CHECK (return_to IN ('make','connections')),
  scopes_requested  TEXT    NOT NULL,
  scopes_granted    TEXT,
  error_code        TEXT,
  consent_event_id  TEXT    NOT NULL,
  created_at        INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL,
  returned_at       INTEGER,
  granted_at        INTEGER,
  token_expires_at  INTEGER,
  revoked_at        INTEGER,
  revoke_reason     TEXT
);
-- One open attempt per account and provider.
CREATE UNIQUE INDEX connect_attempts_one_open
  ON connect_attempts (account_id, provider)
  WHERE status IN ('started','returned','exchanging');
CREATE INDEX connect_attempts_by_account
  ON connect_attempts (account_id, provider, created_at DESC);

CREATE TABLE connect_invites (
  id           TEXT    PRIMARY KEY,
  provider     TEXT    NOT NULL,
  code_hash    TEXT    NOT NULL UNIQUE,
  account_id   TEXT    REFERENCES accounts(id) ON DELETE SET NULL,
  redeemed_at  INTEGER,
  revoked_at   INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX connect_invites_one_per_account
  ON connect_invites (provider, account_id)
  WHERE account_id IS NOT NULL;
