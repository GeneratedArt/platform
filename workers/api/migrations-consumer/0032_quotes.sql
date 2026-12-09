-- REL-402 (#57) · Quotes: one server-priced, single-use offer per proof and address.
-- Commerce range 0030-0049 (#101). proof_id and piece_id carry no foreign key
-- yet: proofs (REL-308 #54) and pieces (REL-305 #46) do not exist; a later
-- migration may add the references once they do.
CREATE TABLE quotes (
  id                    TEXT    PRIMARY KEY,
  account_id            TEXT    NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  proof_id              TEXT    NOT NULL,
  piece_id              TEXT    NOT NULL,
  variant_id            TEXT    NOT NULL,
  region                TEXT    NOT NULL,
  supplier_sku          TEXT    NOT NULL,
  size_label            TEXT    NOT NULL,
  currency              TEXT    NOT NULL CHECK (length(currency) = 3),
  item_minor            INTEGER NOT NULL CHECK (item_minor > 0),
  shipping_minor        INTEGER NOT NULL CHECK (shipping_minor >= 0),
  shipping_method       TEXT    NOT NULL,
  shipping_source       TEXT    NOT NULL CHECK (shipping_source IN ('table', 'supplier')),
  tax_behavior          TEXT    NOT NULL CHECK (tax_behavior = 'inclusive'),
  total_minor           INTEGER NOT NULL CHECK (total_minor = item_minor + shipping_minor),
  delivery_days_min     INTEGER,
  delivery_days_max     INTEGER,
  supplier_quote_status TEXT    NOT NULL CHECK (supplier_quote_status IN ('ok', 'unavailable')),
  supplier_cost_json    TEXT,
  ship_to_json          TEXT,
  country               TEXT    NOT NULL,
  terms_version         TEXT    NOT NULL,
  state                 TEXT    NOT NULL CHECK (state IN ('open', 'redeemed', 'expired', 'superseded')),
  idempotency_key       TEXT    UNIQUE,
  created_at            INTEGER NOT NULL,
  expires_at            INTEGER NOT NULL,
  redeemed_at           INTEGER,
  redeemed_order_id     TEXT,
  CHECK ((state = 'redeemed') = (redeemed_at IS NOT NULL AND redeemed_order_id IS NOT NULL))
);
CREATE UNIQUE INDEX quotes_one_open ON quotes(account_id, proof_id) WHERE state = 'open';
CREATE INDEX quotes_state_expiry ON quotes(state, expires_at);
