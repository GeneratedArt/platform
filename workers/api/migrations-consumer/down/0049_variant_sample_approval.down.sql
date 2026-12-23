-- Down for 0049. Unset REQUIRE_SAMPLE_APPROVAL first: with it set, the
-- catalogue reads sample_approved_at. Approvals are lost; the records in
-- docs/release/ are not, and approve_sample.mjs can apply them again.
DROP TRIGGER IF EXISTS variant_regions_sample_void;
DROP TRIGGER IF EXISTS variants_sample_void;
ALTER TABLE variants DROP COLUMN sample_record;
ALTER TABLE variants DROP COLUMN sample_approved_at;
