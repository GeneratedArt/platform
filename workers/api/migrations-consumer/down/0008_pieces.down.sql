-- Down path for 0008_pieces.sql (REL-305 #46). Run only after every object
-- under recipes/ and previews/ has been deleted: these rows are the only
-- index to them.
DROP TABLE IF EXISTS piece_inputs;
DROP TABLE IF EXISTS pieces;
