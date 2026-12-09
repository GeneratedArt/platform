-- Rollback of 0044_notifications_outbox.sql (REL-505 #84). Receipt and
-- shipped mail (#65) do not use this table and keep working.
DROP INDEX IF EXISTS notifications_due;
DROP TABLE IF EXISTS notifications;
