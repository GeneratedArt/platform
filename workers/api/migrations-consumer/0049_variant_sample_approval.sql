-- 0049: the owner's approval of a physical sample (REL-411 #83, gate G8).
--
-- Consumer database only. scripts/approve_sample.mjs sets both columns after
-- it has checked the signed record. With REQUIRE_SAMPLE_APPROVAL=1 a variant
-- without approval is not for sale (src/db/catalog.ts).
ALTER TABLE variants ADD COLUMN sample_approved_at INTEGER;
ALTER TABLE variants ADD COLUMN sample_record TEXT;

-- The approval is for the print that was measured. Another paper, size or
-- supplier product needs its own sample.
CREATE TRIGGER variants_sample_void AFTER UPDATE OF paper, master_px_w, master_px_h, sheet_w_mm, sheet_h_mm ON variants
WHEN OLD.sample_approved_at IS NOT NULL AND (OLD.paper IS NOT NEW.paper OR OLD.master_px_w IS NOT NEW.master_px_w OR OLD.master_px_h IS NOT NEW.master_px_h OR OLD.sheet_w_mm IS NOT NEW.sheet_w_mm OR OLD.sheet_h_mm IS NOT NEW.sheet_h_mm)
BEGIN
  UPDATE variants SET sample_approved_at = NULL WHERE id = NEW.id;
END;
CREATE TRIGGER variant_regions_sample_void AFTER UPDATE OF supplier, supplier_sku ON variant_regions
WHEN OLD.supplier IS NOT NEW.supplier OR OLD.supplier_sku IS NOT NEW.supplier_sku
BEGIN
  UPDATE variants SET sample_approved_at = NULL WHERE id = NEW.variant_id;
END;
