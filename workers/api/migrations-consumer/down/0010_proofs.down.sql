-- Down path for 0010_proofs.sql (REL-308 #54). Only while no quote or
-- order snapshot references a proof; after that, fix forward.
DROP TRIGGER IF EXISTS proofs_frozen_columns;
DROP TRIGGER IF EXISTS proofs_no_update_after_approval;
DROP TABLE IF EXISTS proofs;
