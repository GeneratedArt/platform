-- Rollback of 0042_ops_roles_audit.sql (REL-509 #76). Run only while no
-- audited action exists; otherwise roll back with ADMIN_WORKBENCH_ENABLED
-- alone. Before dropping, export audit_log to the private bucket under
-- ops/audit-export/ (docs/release/runbooks/ops-workbench.md).
DROP TRIGGER IF EXISTS audit_log_no_delete;
DROP TRIGGER IF EXISTS audit_log_no_update;
DROP INDEX IF EXISTS audit_log_actor;
DROP INDEX IF EXISTS audit_log_target;
DROP TABLE IF EXISTS audit_log;
DROP INDEX IF EXISTS roles_one_active;
DROP TABLE IF EXISTS roles;
