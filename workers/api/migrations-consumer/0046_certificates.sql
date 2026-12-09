-- REL-508 (#86): certificate registry. One row per shipped order, with a
-- random id. Nothing here is derived from the signal: no piece, account,
-- kept or preview number, master hash, window, device or provider column.
-- The print specification is copied from order_snapshots and the catalogue
-- variant at issue.
CREATE TABLE IF NOT EXISTS certificates (
  id             TEXT    PRIMARY KEY CHECK (id GLOB 'GA-C-*' AND length(id) = 22),
  order_id       TEXT    NOT NULL UNIQUE REFERENCES orders(id),
  product_name   TEXT    NOT NULL,
  size_label     TEXT    NOT NULL,
  paper          TEXT    NOT NULL,
  order_month    TEXT    NOT NULL CHECK (order_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  public_title   TEXT    CHECK (public_title IS NULL OR length(public_title) BETWEEN 1 AND 60),
  status         TEXT    NOT NULL CHECK (status IN ('valid', 'revoked')),
  issued_at      INTEGER NOT NULL,
  revoked_at     INTEGER,
  revoked_reason TEXT
);
