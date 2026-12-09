-- REL-502b (#62). Forbidden once a supplier order exists: fix forward.
DROP TABLE IF EXISTS shipments;
DROP TABLE IF EXISTS supplier_events;
DROP TRIGGER IF EXISTS supplier_jobs_order_id_fixed;
DROP TRIGGER IF EXISTS supplier_jobs_stage_monotonic;
DROP TABLE IF EXISTS supplier_jobs;
