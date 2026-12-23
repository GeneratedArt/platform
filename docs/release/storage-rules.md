# Storage rules: locks and lifecycles (REL-605, #80)

`workers/api/scripts/check_storage_rules.mjs` reads the table below. With `--api` it compares the table against the rules each bucket actually has, and fails on a missing lock, an extra lock or a wrong lifecycle. Change a rule here first, in a reviewed PR, then apply it with `wrangler r2 bucket lock|lifecycle`, then re-run the check.

Status on 2026-12-09: **no bucket below exists yet.** Every rule is intended and not applied. Staging is created first (#23), and production only after one green restore drill.

- `ORDERED_MASTER_LOCK_DAYS` is an owner decision (D12 gives the rule, not the number). Until the owner sets it, the lock row for `masters/ordered/` reads `lock: days(ORDERED_MASTER_LOCK_DAYS)`, and the check refuses to pass while the variable is unset.
- A lock overrides a lifecycle rule on the same objects (grade A).
- Two behaviours are grade C and must be shown in staging before any production lock exists: whether a lock duration counts from upload, and whether deleting a lock rule releases the objects.

| Bucket | Prefix | Lock | Lifecycle | Reason |
|---|---|---|---|---|
| generatedart-consumer-backups{env} | `d1/consumer/` | none | delete after 30 days | nightly consumer D1 export and manifest; holds emails and addresses (D12: 30 days); no public access, no custom domain, no presigned URL |
| generatedart-consumer{env} | `masters/ordered/` | days(ORDERED_MASTER_LOCK_DAYS) | none | the print master of an ordered piece must survive until the reprint window ends |
| generatedart-consumer{env} | `masters/draft/` | none | per REL-307 (#53) | proof masters that were never ordered; deletable |
| generatedart-consumer{env} | `recipes/` | none | none | encrypted recipes; deleted only through the deletion module (REL-309 #77) |
| generatedart-consumer{env} | `previews/` | none | none | the preview and its small library copy (`.small.jpg`), deleted with their piece |
| generatedart-consumer{env} | `support/` | none | none | support attachments (REL-507 #85) |
| generatedart-consumer{env} | `ops/` | none | none | the deletion ledger (`ops/deletion-ledger/`) is replayed after a restore |

`{env}` is `-staging` for staging and empty for production. All of these buckets are created with `jurisdiction = "eu"`, which can't be changed after creation.

**Not backed up in the first release:** recipe and preview objects. A second copy would have to be deleted together with the original, and R2-to-R2 copy tooling is unverified. They are protected by immutable keys and a single deletion module instead. This needs the owner's acceptance (#80).
