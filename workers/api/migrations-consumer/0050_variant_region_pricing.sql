-- 0050: a price per region and shipping per size (REL-412 #90).
--
-- Consumer database only. Rows stay data from the reviewed catalogue file.
--   variant_regions.unit_amount_minor  overrides the variant's price there;
--                                      NULL keeps the one price.
--   shipping_rates.variant_id          a rate for that size only (a rolled
--                                      tube can cost more). A size with any
--                                      rate of its own never uses the general
--                                      ones, so a missing one is not guessed.
-- A region added after a sample was approved (0049) with a supplier product the
-- size did not have yet takes the approval back, like a changed product does.
ALTER TABLE variant_regions ADD COLUMN unit_amount_minor INTEGER CHECK (unit_amount_minor IS NULL OR unit_amount_minor > 0);

-- UNIQUE (country, method) has to let a size add its own rate.
CREATE TABLE shipping_rates_new (
  id                TEXT    PRIMARY KEY,
  variant_id        TEXT    REFERENCES variants(id),
  country           TEXT    NOT NULL,
  method            TEXT    NOT NULL,
  amount_minor      INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency          TEXT    NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency)),
  tracked           INTEGER NOT NULL CHECK (tracked = 1),
  delivery_days_min INTEGER CHECK (delivery_days_min IS NULL OR delivery_days_min >= 0),
  delivery_days_max INTEGER CHECK (delivery_days_max IS NULL OR delivery_days_max >= delivery_days_min),
  active            INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1))
);
INSERT INTO shipping_rates_new (id, country, method, amount_minor, currency, tracked, delivery_days_min, delivery_days_max, active)
  SELECT id, country, method, amount_minor, currency, tracked, delivery_days_min, delivery_days_max, active FROM shipping_rates;
DROP TABLE shipping_rates;
ALTER TABLE shipping_rates_new RENAME TO shipping_rates;
CREATE UNIQUE INDEX shipping_rates_scope ON shipping_rates (COALESCE(variant_id, ''), country, method);

CREATE TRIGGER variant_regions_sample_void_new AFTER INSERT ON variant_regions
WHEN NOT EXISTS (SELECT 1 FROM variant_regions x WHERE x.variant_id = NEW.variant_id AND x.region <> NEW.region AND x.supplier = NEW.supplier AND x.supplier_sku = NEW.supplier_sku)
BEGIN
  UPDATE variants SET sample_approved_at = NULL WHERE id = NEW.variant_id;
END;
