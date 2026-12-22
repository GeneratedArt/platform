-- Not a fixture: a hand-written schema stub for tests (no data about any person), so it lives
-- outside fixtures/ and the REL-003 fixture guard. Moved from test/fixtures/masters/.
-- Cut-down stand-in for S07's `variants` (REL-401 #114, migration 0030):
-- only the columns the REL-307 read seam selects, plus the staging variant.
CREATE TABLE IF NOT EXISTS variants (
  id          TEXT    PRIMARY KEY,
  master_px_w INTEGER NOT NULL,
  master_px_h INTEGER NOT NULL,
  active      INTEGER NOT NULL DEFAULT 0
);
INSERT INTO variants (id, master_px_w, master_px_h, active) VALUES
  ('var_giclee_30x40', 3600, 4800, 1),
  ('var_test_small', 360, 480, 1),
  ('var_test_small_b', 480, 360, 1),
  ('var_retired', 360, 480, 0);
