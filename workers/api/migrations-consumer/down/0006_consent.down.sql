-- Down path for 0006_consent.sql (REL-302 #44).
-- STAGING, or a production database whose tables are still empty, ONLY:
-- once real events exist, dropping them destroys proof of consent. The
-- production rollback is forward-only (see the issue).
DROP TRIGGER IF EXISTS consent_events_no_delete;
DROP TRIGGER IF EXISTS consent_events_no_update;
DROP TABLE IF EXISTS consent_receipt_mail;
DROP TABLE IF EXISTS consent_events;
DROP TABLE IF EXISTS consent_principals;
