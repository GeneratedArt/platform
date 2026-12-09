-- Down path for 0010_connect_disconnect.sql (REL-207 #73). Dropping
-- connection_events removes the record of every disconnect: export it first
-- (it is proof of the visitor's choice). The two columns are neither indexed
-- nor constrained, so DROP COLUMN is allowed.
DROP TRIGGER IF EXISTS connection_events_no_delete;
DROP TRIGGER IF EXISTS connection_events_no_update;
DROP TABLE IF EXISTS connection_events;
ALTER TABLE connect_attempts DROP COLUMN pieces_choice;
ALTER TABLE connect_attempts DROP COLUMN disconnected_at;
