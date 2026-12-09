-- REL-105 (#78) · Order lookup without an account.
--
-- One row per lookup start, written for a match and a non-match alike, so
-- the table never tells whether an order or address exists. order_id is
-- NULL when nothing matched; code_hmac is NULL then too (no code exists).
-- id_hash is SHA-256 of the random lookup_id handed to the browser; the
-- lookup_id itself is never stored. email_hmac is used for rate limits
-- only. Rows are purged 24 h after creation by the REL-309 (#77) job.
--
-- The order-scoped grant (source 'lookup') lives in the REL-405 (#65)
-- grant table, which does not exist yet; that migration adds the source
-- value. Until then the grant is issued through the OrderGrantIssuer seam
-- in src/orders/seams.ts.
CREATE TABLE order_lookups (
  id_hash      TEXT    PRIMARY KEY,
  order_id     TEXT    NULL,
  email_hmac   TEXT    NOT NULL,
  code_hmac    TEXT    NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  consumed_at  INTEGER NULL,
  ip_trunc     TEXT    NULL
);
CREATE INDEX idx_order_lookups_email ON order_lookups(email_hmac, created_at);
CREATE INDEX idx_order_lookups_order ON order_lookups(order_id, created_at);
