-- Down for 0045. Export open requests first (docs/release/runbooks/support.md),
-- then purge the R2 prefix support/ with the listed command.
DROP INDEX IF EXISTS support_photos_unattached;
DROP INDEX IF EXISTS support_photos_request;
DROP TABLE IF EXISTS support_photos;
DROP INDEX IF EXISTS support_requests_state;
DROP INDEX IF EXISTS support_requests_order;
DROP TABLE IF EXISTS support_requests;
