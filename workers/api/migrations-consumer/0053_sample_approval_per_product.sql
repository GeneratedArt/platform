-- 0053: one approved sample per supplier product (REL-411 #83, owner decision
-- of 23 December 2026).
--
-- Consumer database only. A size is made as another product in each region (the
-- US one has another sheet), so the approval belongs to the supplier product.
-- Regions that sell the same product share it; a region whose product changes
-- has none until that product's own sample is approved.
--
-- Nothing is copied from variants.sample_approved_at (0049): it does not say
-- which product was measured. Approve again from the record. That column stays
-- for the Worker from before this migration; the current one does not read it.
CREATE TABLE sample_approvals (
  variant_id   TEXT    NOT NULL REFERENCES variants(id),
  supplier     TEXT    NOT NULL,
  supplier_sku TEXT    NOT NULL,
  approved_at  INTEGER,
  record       TEXT    NOT NULL,
  PRIMARY KEY (variant_id, supplier, supplier_sku)
);

-- Another paper or size needs new samples of every product.
CREATE TRIGGER variants_sample_approvals_void AFTER UPDATE OF paper, master_px_w, master_px_h, sheet_w_mm, sheet_h_mm ON variants
WHEN OLD.paper IS NOT NEW.paper OR OLD.master_px_w IS NOT NEW.master_px_w OR OLD.master_px_h IS NOT NEW.master_px_h OR OLD.sheet_w_mm IS NOT NEW.sheet_w_mm OR OLD.sheet_h_mm IS NOT NEW.sheet_h_mm
BEGIN
  UPDATE sample_approvals SET approved_at = NULL WHERE variant_id = NEW.id;
END;
