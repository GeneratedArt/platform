-- Down for 0015_data_exports. Delete objects under exports/ in the consumer
-- bucket first (the scheduled purge, or `wrangler r2 object delete`); this
-- file only drops the table.
DROP INDEX IF EXISTS idx_data_exports_status;
DROP INDEX IF EXISTS idx_data_exports_account;
DROP INDEX IF EXISTS idx_data_exports_open;
DROP TABLE IF EXISTS data_exports;
