-- REL-305 (#46) · Kept pieces. Consumer database only.
--
-- A piece row holds no window start or end, date, zone, device, provider,
-- sample value or recipe point. The recipe is an AES-256-GCM object in the
-- private EU bucket (recipes/{id}.bin); the preview is previews/{id}.png.
-- Both keys contain only the random piece id. Number allocation: #32.
--
-- Down path drops the tables; run it only after every object under
-- recipes/ and previews/ is deleted (R2 has no versioning; these rows are
-- the only index to those objects). Take a Time Travel bookmark first.
CREATE TABLE pieces (
  id               TEXT    PRIMARY KEY,
  account_id       TEXT    NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  status           TEXT    NOT NULL CHECK (status IN ('saving', 'kept', 'deleting')),
  is_sample        INTEGER NOT NULL CHECK (is_sample IN (0, 1)),
  style_id         TEXT    NOT NULL CHECK (style_id IN ('flow', 'pigment', 'diffuse', 'light', 'geo', 'type')),
  engine_version   TEXT    NOT NULL,
  schema_version   INTEGER NOT NULL,
  preview_key      TEXT    NULL,
  preview_sha256   TEXT    NULL,
  preview_w        INTEGER NULL,
  preview_h        INTEGER NULL,
  idempotency_key  TEXT    NOT NULL,
  created_at       INTEGER NOT NULL,
  kept_at          INTEGER NULL,
  updated_at       INTEGER NOT NULL,
  UNIQUE (account_id, idempotency_key)
);
CREATE INDEX pieces_account_status_created ON pieces (account_id, status, created_at DESC);

CREATE TABLE piece_inputs (
  piece_id           TEXT    PRIMARY KEY REFERENCES pieces(id) ON DELETE CASCADE,
  source_class       TEXT    NOT NULL CHECK (source_class IN ('import', 'connect', 'sample')),
  signal_kind        TEXT    NOT NULL CHECK (signal_kind IN ('heart_rate', 'sleep_stage', 'workout_heart_rate', 'other')),
  duration_band      TEXT    NOT NULL CHECK (duration_band IN ('<15 min', '15–60 min', '1–2 h', '2–3 h', '3–4 h', '4–5 h', '5–6 h', '6–7 h', '7–8 h', '8–9 h', '9–10 h', '10–11 h', '11–12 h', '12–13 h', '13–14 h', '14–15 h', '15–16 h', '16–17 h', '17–18 h', '18–19 h', '19–20 h', '20–21 h', '21–22 h', '22–23 h', '23–24 h', '1–3 d', '3–14 d', '>14 d')),
  coverage_band      TEXT    NOT NULL CHECK (coverage_band IN ('full', 'most', 'partial', 'sparse')),
  point_count        INTEGER NOT NULL CHECK (point_count BETWEEN 2 AND 600),
  kept_number        TEXT    NOT NULL,
  number_version     INTEGER NOT NULL,
  salt_version       INTEGER NOT NULL,
  recipe_key         TEXT    NOT NULL,
  ciphertext_sha256  TEXT    NOT NULL,
  key_version        INTEGER NOT NULL,
  created_at         INTEGER NOT NULL
);
