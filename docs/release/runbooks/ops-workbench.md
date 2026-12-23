# Operations workbench (REL-509 #76)

The workbench is the API under `/v1/admin/*` and four pages that call it:

| Page | What it shows |
|---|---|
| `/admin/` | Who is signed in and with which role |
| `/admin/orders/` | The queues: needs attention, issues, refund failed, disputes, stuck, reconciliation, all. Masked recipient, country, age, flags |
| `/admin/orders/view/#<order id>` | One order: status, product, payment and refunds, production jobs, issues, contact (masked for support), events, and the action list |
| `/admin/audit/` | The audit log, admin only, filterable by target id |

Page rules:
- The server decides every permission. An action the role may not take stays on the page, disabled, with "Needs the admin role." beside it.
- Each action opens a dialog that needs a reason (10 to 500 characters). The dialog keeps one idempotency key while it is open, so a double submit or a retry after a network error is applied once.
- Errors from the server show inside the dialog in a `role=alert` that takes focus. On success the dialog closes, the result is announced, and focus returns to the action's button.
- Without an active role, with no Access token, or with the switch off, every page shows the same "Page not found".
- "Stuck" lists orders that have not moved for two hours, and orders with a refund the payment provider has not received after two hours. A refund that waits for an open dispute is under "disputes" instead.
- Each operator can make 120 requests a minute over the whole workbench; after that the answer is `429` with `Retry-After`. The number is a proposal for the owner.
- The access log names the operator by account id on every `/v1/admin/*` line, never by email.
- No image, recipe or piece data is requested or shown. The order id is in the URL fragment only, which is never sent to a server.
- The pages are noindex and get the consumer CSP (`_headers.tmpl`); `/admin/stats/` is unchanged.

Browser test: `test/e2e/admin.e2e.mjs` (keyboard only, 1440 and 390 px, both roles), run in `site-tests.yml`.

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
