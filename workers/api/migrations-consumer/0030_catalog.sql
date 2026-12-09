-- REL-401 (#36) · Server catalogue. Commerce migrations use 0030-0049
-- (allocation on #101; 0003 is taken by REL-110 mail).
--
-- Consumer database only. One source of price: every amount a page shows
-- comes from GET /v1/catalog over these rows; the quote (REL-402 #57) is the
-- only place a total is computed. Rows are data, applied from a reviewed
-- JSON file by scripts/catalog_apply.mjs, never constants in code.
--
-- `supplier`, `supplier_sku` and anything cost-like stay inside the API:
-- the catalogue response never contains them.

CREATE TABLE products (
  id          TEXT    PRIMARY KEY,
  slug        TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  description TEXT,
  kind        TEXT    NOT NULL CHECK (kind IN ('print')),
  tax_code    TEXT    NOT NULL,
  active      INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- `sku` is our own code, not the supplier's. Prices are tax-inclusive (D8).
CREATE TABLE variants (
  id                TEXT    PRIMARY KEY,
  product_id        TEXT    NOT NULL REFERENCES products(id),
  sku               TEXT    NOT NULL UNIQUE,
  name              TEXT    NOT NULL,
  paper             TEXT    NOT NULL,
  aspect_w          INTEGER NOT NULL CHECK (aspect_w > 0),
  aspect_h          INTEGER NOT NULL CHECK (aspect_h > 0),
  master_px_w       INTEGER NOT NULL CHECK (master_px_w > 0),
  master_px_h       INTEGER NOT NULL CHECK (master_px_h > 0),
  safe_area_mm      INTEGER NOT NULL CHECK (safe_area_mm >= 0),
  currency          TEXT    NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency)),
  unit_amount_minor INTEGER NOT NULL CHECK (unit_amount_minor > 0),
  tax_behavior      TEXT    NOT NULL CHECK (tax_behavior = 'inclusive'),
  active            INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  sort              INTEGER NOT NULL DEFAULT 0,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX variants_product ON variants(product_id, sort);

-- Per supply region: the supplier's SKU and the size label buyers in that
-- region read (centimetres or inches).
CREATE TABLE variant_regions (
  variant_id   TEXT    NOT NULL REFERENCES variants(id),
  region       TEXT    NOT NULL,
  supplier     TEXT    NOT NULL,
  supplier_sku TEXT    NOT NULL,
  size_label   TEXT    NOT NULL,
  available    INTEGER NOT NULL DEFAULT 0 CHECK (available IN (0, 1)),
  PRIMARY KEY (variant_id, region)
);

-- `postal_code_pattern` and `region_required` feed address validation in
-- REL-402 (#57); both are data from the REL-408 (#56) country list.
CREATE TABLE shippable_countries (
  country             TEXT    PRIMARY KEY CHECK (length(country) = 2 AND country = upper(country)),
  region              TEXT    NOT NULL,
  active              INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  postal_code_pattern TEXT,
  region_required     INTEGER NOT NULL DEFAULT 0 CHECK (region_required IN (0, 1))
);

-- Tracked shipping only (D7).
CREATE TABLE shipping_rates (
  id                TEXT    PRIMARY KEY,
  country           TEXT    NOT NULL,
  method            TEXT    NOT NULL,
  amount_minor      INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency          TEXT    NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency)),
  tracked           INTEGER NOT NULL CHECK (tracked = 1),
  delivery_days_min INTEGER CHECK (delivery_days_min IS NULL OR delivery_days_min >= 0),
  delivery_days_max INTEGER CHECK (delivery_days_max IS NULL OR delivery_days_max >= delivery_days_min),
  active            INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  UNIQUE (country, method)
);
