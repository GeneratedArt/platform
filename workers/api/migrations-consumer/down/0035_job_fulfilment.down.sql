-- REL-503 (#63). Run only with no workflow instance running.
DROP INDEX IF EXISTS job_fulfilment_order;
DROP TABLE IF EXISTS job_fulfilment;
