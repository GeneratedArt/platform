-- Down for 0048. Deploy a Worker from before 0048 first: the catalogue read
-- selects both columns. The values stay in the reviewed catalogue file.
ALTER TABLE variants DROP COLUMN sheet_h_mm;
ALTER TABLE variants DROP COLUMN sheet_w_mm;
