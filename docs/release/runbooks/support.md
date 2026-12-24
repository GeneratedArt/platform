# Support intake (REL-507, #85)

The contract is in `commerce-contract.md` (Support intake). The S05 client is `/support/`.

| Setting | Meaning | Default |
| --- | --- | --- |
| `SUPPORT_INTAKE_ENABLED=1` | Mounts the three public routes; they 404 otherwise | off |
| `SUPPORT_CLAIM_WINDOW_DAYS` | Days after delivery for damaged, wrong-item, quality and return requests (#56 owner value) | unset, so `not_applicable` |
| `SUPPORT_RETURNS_ACCEPTED` | `1` or `0` (#56) | unset |
| `SUPPORT_REPLY_DAYS` | Reply time shown and mailed | unset, so no number is shown |
| `SUPPORT_PHOTO_RETENTION_DAYS` | Days after resolution before photos are deleted | unset, so photos are kept until the owner sets a value |
| `TURNSTILE_SECRET_KEY` (secret) | Turnstile check for general questions; set with `wrangler secret put` | none |
| `TURNSTILE_MOCK=1` | Shared helper `src/lib/turnstile.ts` (also used by guest sessions and email sign-in): accepts `mock-pass` or `mock-pass:support_request`. With `ENVIRONMENT` production every token fails closed with 503 `turnstile_unconfigured`, and `check_prod_config` refuses the var | tests only |

## Ops

The page is `/admin/support/` (see `ops-workbench.md`). It uses these routes:

| Route | Who | Purpose |
| --- | --- | --- |
| `GET /v1/admin/support` | support and admin | Queue, oldest first, 100 a page (`next_cursor`) |
| `GET /v1/admin/support/:ref` | support and admin | Detail. Support sees the contact email masked |
| `GET /v1/admin/support/:ref/photos/:n` | support and admin | Photo bytes, `private, no-store` |
| `POST /v1/admin/support/:ref/state` | support may set `in_review`; admin may set `resolved` or `closed` | Change the state; every call is audited |

Each order-bound request also opens an `order_issues` row, so the order shows under Issues in the order queue.

Resolving with `reprint` or `refund` is refused with `409 resolution_not_applied` until that order action (#76) has been applied after the request was made. Money and production move only through the audited order actions. The page says so in the dialog and links to the order. A request without an order can only be resolved as answered.

## Privacy

- The description, contact email and photo bytes are never written to logs, alerts, analytics or mail.
- Analytics records `order_issue {type}` only.
- Photos live in the private consumer bucket under `support/`, never under `captures/`.
- The daily `support_purge` job deletes uploads left unattached for 24 h, and photos of resolved requests once the retention period ends.

## Rollback

1. Unset `SUPPORT_INTAKE_ENABLED`. The routes return 404, and the order page's Report a problem (#68) keeps working without photos.
2. Export open requests: `wrangler d1 execute CONSUMER_DB --env <env> --command "SELECT ref, category, order_id, state, created_at FROM support_requests WHERE state IN ('received','in_review')" --json > support-export.json`. Keep the file in the private ops bucket under `ops/support-export/`.
3. Run `down/0045`.
4. Purge the prefix: `wrangler r2 object delete` for each key listed under `support/`. The owner runs this.
