-- REL-502a (#55) · Latest supplier check per SKU and region.
-- Commerce migrations use 0030-0049 (allocation on #101). The catalogue read
-- (REL-401 #36) treats a region as unavailable when the latest check says
-- the SKU is missing or not available; no check yet means "not known", which
-- does not block a sale.
CREATE TABLE supplier_sku_checks (
  supplier    TEXT    NOT NULL,
  api_version TEXT    NOT NULL,
  sku         TEXT    NOT NULL,
  region      TEXT    NOT NULL,
  sku_exists  INTEGER NOT NULL CHECK (sku_exists IN (0, 1)),
  available   INTEGER NOT NULL CHECK (available IN (0, 1)),
  detail_code TEXT,
  checked_at  INTEGER NOT NULL,
  PRIMARY KEY (supplier, sku, region)
);
