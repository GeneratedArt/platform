-- Export admin_audit first: this drops the audit history.
DROP TABLE IF EXISTS retired_handles;
DROP TRIGGER IF EXISTS admin_audit_no_delete;
DROP TRIGGER IF EXISTS admin_audit_no_update;
DROP TABLE IF EXISTS admin_audit;
