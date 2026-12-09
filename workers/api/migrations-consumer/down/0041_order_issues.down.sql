-- Rollback of 0041_order_issues.sql (REL-504 #68). Export open issues
-- first: they are the only record of what customers reported.
DROP INDEX IF EXISTS order_issues_order_state;
DROP TABLE IF EXISTS order_issues;
