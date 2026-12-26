-- Down for 0053. Deploy a Worker from before 0053 first. Approvals are lost;
-- the records in docs/release/ are not. That Worker sells nothing until
-- variants.sample_approved_at is set again with its own approve_sample.mjs.
DROP TRIGGER IF EXISTS variants_sample_approvals_void;
DROP TABLE IF EXISTS sample_approvals;
