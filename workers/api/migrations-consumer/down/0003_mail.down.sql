-- Down path for 0003_mail.sql (REL-110 #33).
-- Export mail_suppressions first: re-mailing a bounced address harms the
-- sending reputation.
DROP TABLE IF EXISTS mail_mock_outbox;
DROP TABLE IF EXISTS mail_events;
DROP TABLE IF EXISTS mail_suppressions;
DROP TABLE IF EXISTS mail_messages;
