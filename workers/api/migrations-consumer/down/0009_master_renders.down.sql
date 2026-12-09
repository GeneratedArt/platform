-- Down path for 0009_master_renders.sql (REL-307 #53). Delete the objects
-- under masters/draft/ first; never run once masters/ordered/ holds copies
-- that an order references.
DROP TABLE IF EXISTS master_renders;
