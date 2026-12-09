-- REL-310 (#94): self-serve export of a member's own data.
-- States: queued → building → ready → expired; building → failed.
-- Each transition is one conditional UPDATE on the previous status.
-- The manifest itself lives in the private consumer bucket under
-- exports/{account_id}/{id}/manifest.json, sealed (AES-GCM) because it
-- holds decrypted recipes. Random ids only in keys.
CREATE TABLE data_exports (
  id               TEXT    PRIMARY KEY,
  account_id       TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status           TEXT    NOT NULL CHECK (status IN ('queued','building','ready','failed','expired')),
  requested_at     INTEGER NOT NULL,
  started_at       INTEGER,
  ready_at         INTEGER,
  expires_at       INTEGER,
  manifest_key     TEXT,
  manifest_sha256  TEXT,
  bytes            INTEGER,
  file_count       INTEGER,
  error_code       TEXT
);
CREATE UNIQUE INDEX idx_data_exports_open ON data_exports(account_id) WHERE status IN ('queued','building');
CREATE INDEX idx_data_exports_account ON data_exports(account_id, requested_at DESC);
CREATE INDEX idx_data_exports_status ON data_exports(status, expires_at);
