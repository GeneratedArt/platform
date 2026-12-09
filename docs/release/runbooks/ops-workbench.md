# Operations workbench (REL-509 #76): server side

The workbench is the API under `/v1/admin/*`. The pages under `/admin/*` are a separate UI slice.

## Switching it on (OPS)

1. Create a Cloudflare Access application that covers `/admin/*` and `/v1/admin/*`, with a second factor at the identity provider.
2. Set these vars on the environment:
   - `CF_ACCESS_TEAM_DOMAIN`, for example `team.cloudflareaccess.com`
   - `CF_ACCESS_AUD`, the application's audience tag
   - `ADMIN_WORKBENCH_ENABLED=1`

   None of them is a secret.
3. The first admin signs in once as a customer, so that a verified email identity exists. Then run:

   ```bash
   ./workers/api/scripts/grant_role.sh --env staging --email <their email> --role admin --reason "first admin for staging" --remote
   ```

   This writes the role row and its audit row together. Every later grant goes through `POST /v1/admin/roles`.

Until all of that is in place, every `/v1/admin/*` route answers `404`. That is also the rollback: unset `ADMIN_WORKBENCH_ENABLED`.

## Roles

The permission table lives in `src/admin/permissions.ts`.

| Role | Can do |
|---|---|
| `support` | Read the queue and orders; `resend_mail`, `note`, `open_issue` |
| `admin` | Everything `support` can, plus `cancel`, `refund`, `reprint`, `resubmit`, `resolve_issue`, roles and the audit list |

- A forbidden action answers `403 role_forbidden` and writes one `denied` audit row.
- Roles are read from D1 on every request, so a revoke applies at once.
- The last active admin cannot be revoked.

## Audit

- `audit_log` is append-only, enforced by triggers.
- **Money and supplier actions** write a `requested` row first. A refund writes this row in the same D1 batch as its `refunds` row. The outcome (`applied` or `failed`) is a second row.
- **If a refund answers `502 provider_error`,** only the `requested` row exists and the refund row stays `created`. The sweeper (#64) retries it with the same provider key.
- `before` and `after` hold statuses, amounts, ids and field names only. The reason is the operator's own text.

## Rollback of the tables

Run `down/0042_ops_roles_audit.down.sql` only while no audited action exists.

Before dropping, export `audit_log` with `wrangler d1 export` to the private bucket under `ops/audit-export/`.

## Interim route

`/v1/internal/orders/*`, with a bearer token and `order_actions`, is from #67 and stays until the pages ship. New work uses `/v1/admin/*`.

## Retries and replays

Every action carries an `idempotency_key`. Sending the same key again with the same operator, reason and params returns the first result and writes nothing, even when the copies arrive in parallel.

The same key with a different operator, reason or params is refused with 409 `idempotency_key_reused`. Use a new key for a new decision.

A replay goes through the role check again, so an operator whose role was revoked gets the 404 that any non-operator gets.
