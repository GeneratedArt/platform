-- Test variants for the REL-307/308 tests, written into S07's real
-- `products` and `variants` tables (REL-401 #36, migration 0030). On the
-- assembled tree the catalogue tables exist, so no stand-in table is made.
INSERT OR IGNORE INTO products (id, slug, name, description, kind, tax_code, active, created_at, updated_at) VALUES
  ('prod_test_masters', 'test-masters', 'Test print', NULL, 'print', 'txcd_test', 1, 1, 1);
INSERT OR IGNORE INTO variants (id, product_id, sku, name, paper, aspect_w, aspect_h, master_px_w, master_px_h, safe_area_mm, currency, unit_amount_minor, tax_behavior, active, sort, updated_at) VALUES
  ('var_giclee_30x40', 'prod_test_masters', 'GA-T-3040', '30 × 40 cm', 'Cotton rag, matte', 3, 4, 3600, 4800, 5, 'EUR', 8900, 'inclusive', 1, 0, 1),
  ('var_test_small', 'prod_test_masters', 'GA-T-S', 'Test small', 'Cotton rag, matte', 3, 4, 360, 480, 5, 'EUR', 8900, 'inclusive', 1, 1, 1),
  ('var_test_small_b', 'prod_test_masters', 'GA-T-SB', 'Test small landscape', 'Cotton rag, matte', 4, 3, 480, 360, 5, 'EUR', 8900, 'inclusive', 1, 2, 1),
  ('var_retired', 'prod_test_masters', 'GA-T-R', 'Retired', 'Cotton rag, matte', 3, 4, 360, 480, 5, 'EUR', 8900, 'inclusive', 0, 3, 1);
