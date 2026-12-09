-- REL-401 (#36) down. Tables that reference these (quotes, orders) must be
-- dropped first once they exist.
DROP TABLE IF EXISTS shipping_rates;
DROP TABLE IF EXISTS shippable_countries;
DROP TABLE IF EXISTS variant_regions;
DROP INDEX IF EXISTS variants_product;
DROP TABLE IF EXISTS variants;
DROP TABLE IF EXISTS products;
