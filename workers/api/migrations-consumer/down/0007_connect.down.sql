-- Down path for 0007_connect.sql (REL-203 #70). Safe at any time: the tables
-- hold no token and no health-derived value, and open attempts expire in 10 minutes.
DROP TABLE IF EXISTS connect_invites;
DROP TABLE IF EXISTS connect_attempts;
