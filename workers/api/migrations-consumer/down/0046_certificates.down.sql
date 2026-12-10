-- Down for 0046. Once a real certificate exists, roll back with
-- CERTIFICATES_ENABLED alone (buyers hold the ids). Export first:
-- docs/release/runbooks/certificates.md.
DROP TABLE IF EXISTS certificates;
