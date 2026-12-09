# Certificates (REL-508, #86)

**Settings.** `CERTIFICATES_ENABLED=1` turns on issuing at the first shipment and the public lookup. The setting has no secret.

**Issue.** The certificate row commits in the same batch as the order's first `→ shipped` transition, guarded on that transition applying. `ON CONFLICT(order_id)` keeps one row per order, so repeated callbacks and reprints don't add more.

**Revoke.**
- Automatic: a full refund after shipment, in the same batch as the refund that completes it (`revoked_reason = full_refund`).
- Manual: `POST /v1/admin/certificates/:order/revoke` (admin, needs a reason and an idempotency key). The audit row targets the order id, so the certificate id is not copied into the audit log.

**Privacy.**
- The table holds no piece, account, kept or preview number, hash, window, device or provider.
- The lookup selects named columns from `certificates` alone.
- Certificate ids and titles are never logged.
- On account deletion, the REL-309 (#77) orders participant (`src/account/orderParticipant.ts`, step 2) runs `clearTitlesStatement(db, accountId)` from `src/certificates/issue.ts` in the same batch that removes the account's order grants: titles go back to NULL and certificates stay valid.

**Rollback.**
- Turning `CERTIFICATES_ENABLED` off stops new issues, and lookups return 404.
- Once a real certificate exists, keep the table, because buyers hold the ids.
- Before running `down/0046` in a non-production environment, export the rows:
  ```
  wrangler d1 execute CONSUMER_DB --env <env> --command "SELECT id, order_id, status, issued_at FROM certificates" --json
  ```
  Store the output in the private ops bucket under `ops/certificates-export/`.

## Who can read the certificate on the order page

`GET /v1/orders/:id/certificate` uses the same order access as the order page (`requireOrderAccess("404")`):
- **The owner's session** can read and set the title.
- **An order-grant session** (#78 lookup) can read only. The grant must be unexpired and unrevoked.
- **The email status link** (`__Host-ga_o`, one order, one hour) can read only.

Every other case returns the same 404: another order, a revoked or expired link or grant, or no credentials. `PATCH` stays with the owner's member session. Tests: `test/certificates.test.mjs`, the two "read via" tests.
