-- Down for 0050. Deploy a Worker from before 0050 first. Rates of one size
-- and prices of one region are removed: the older code would apply them to
-- every size. They stay in the reviewed catalogue file.
DROP TRIGGER variant_regions_sample_void_new;
CREATE TABLE shipping_rates_old (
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
INSERT INTO shipping_rates_old SELECT id, country, method, amount_minor, currency, tracked, delivery_days_min, delivery_days_max, active FROM shipping_rates WHERE variant_id IS NULL;
DROP TABLE shipping_rates;
ALTER TABLE shipping_rates_old RENAME TO shipping_rates;
ALTER TABLE variant_regions DROP COLUMN unit_amount_minor;
