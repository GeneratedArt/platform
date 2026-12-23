-- 0048: the printed sheet of a variant, in millimetres (REL-401 #36).
--
-- Consumer database only. The proof page (REL-308 #54) needs it to place the
-- safe line: inset px = safe_area_mm * master_px_w / sheet_w_mm. Rows are
-- data: catalog_apply.mjs fills both columns from the reviewed file. Until
-- then they are NULL and no safe line is drawn, rather than a guessed one.
ALTER TABLE variants ADD COLUMN sheet_w_mm INTEGER CHECK (sheet_w_mm IS NULL OR sheet_w_mm > 0);
ALTER TABLE variants ADD COLUMN sheet_h_mm INTEGER CHECK (sheet_h_mm IS NULL OR sheet_h_mm > 0);
