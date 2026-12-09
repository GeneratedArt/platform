-- Cut-down stand-in for S07's `variants` (REL-401 #114, migration 0030):
-- only the columns the REL-307/308 read seams select, plus the staging variant.
CREATE TABLE IF NOT EXISTS variants (
  id           TEXT    PRIMARY KEY,
  name         TEXT    NOT NULL,
  master_px_w  INTEGER NOT NULL,
  master_px_h  INTEGER NOT NULL,
  safe_area_mm INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 0
);
INSERT INTO variants (id, name, master_px_w, master_px_h, safe_area_mm, active) VALUES
  ('var_giclee_30x40', '30 × 40 cm', 3600, 4800, 5, 1),
  ('var_test_small', 'Test small', 360, 480, 5, 1),
  ('var_test_small_b', 'Test small landscape', 480, 360, 5, 1),
  ('var_retired', 'Retired', 360, 480, 5, 0);
