# Leak-scan surface register (REL-510b, #82)

One row per surface the final leak scan (gate G5) covers. **Captured** means a recorder exists and the surface is scanned in CI today. **Pending** means the code that produces the surface, or its fake client, is not merged yet. The scan treats a registered surface with zero bytes captured as a failure, so a pending surface cannot pass silently once it is wired in.

Sentinel classes are defined in `workers/api/test/leak/scan.mjs` (`SENTINEL_CLASS`):
- **H** (health-derived) is allowed only in the browser draft store before Keep, in the recipe field of `POST /v1/pieces`, and inside the AES-GCM recipe object.
- **P** (personal or secret) is allowed only in the sinks listed below. Tokens, codes and cookie values are allowed nowhere at rest or in logs in clear form; HMAC or hash forms are fine.

| # | Surface | Owner issue | Capture method | Status | Class P allowed here |
|---|---|---|---|---|---|
| 1 | Browser requests to our API (HAR: URLs, headers) | #69 | Playwright `recordHar` in the Slice A journey | pending (#69 part 2) | none |
| 2a | Outbound payment calls (session create, expire, refund) | #57, #60 | fake `PaymentClient` recorder; `test/leak/commerce.mjs` | captured with fakes (Slice A commerce run) | customer email on the session; name and address only if D8 passes shipping |
| 2b | Supplier calls (quote, order, cancel) | #62 | fake `SupplierClient` recorder; structural check: keys are exactly file, spec, name, address, reference | captured with fakes (Slice A commerce run) | name, address in the order payload |
| 2c | Mail messages (headers, text, HTML, attachments) | #33 | mock mail transport | order mail captured and scanned after rendering (Slice A commerce run); other templates pending | recipient field |
| 2d | Alert messages | #41, #81 | `mockAlerts` (ALERT_MOCK=1) | captured in unit tests (#164) | none |
| 2e | Analytics datapoints | #41 | mock sink (`ANALYTICS_MOCK=1`) | captured (#146) | none |
| 2f | Error-report envelopes, client error sink | #40, #132 | worker log `client_error` lines | captured; consumer pages keep the error name, frames and page id only | none |
| 2g | Wearable provider calls (token exchange, read, revoke) | #70, #73, #74 | fake provider in `test/connect.conformance.test.mjs` and `test/connect.disconnect.test.mjs`: a sentinel token reaches the provider and appears in no table, KV entry, log line or redirect | captured in unit tests; not in the journey scan | the provider's own token and code, to that provider only |
| 3 | Consumer D1 dump; nightly export | #23, #80 | `wrangler d1 export --local`; backup manifest | captured (dump); export pending (#80 part 2) | `identities.subject` (email), order contact (email, name, address); kept number in its one column |
| 3a | Maker D1 dump and KV key listing | #40 | `scripts/leak_capture.sh` (`maker.sql`, `kv_keys.txt`) | captured | none of the consumer sentinels |
| 4 | R2 listing (keys, custom metadata, content-disposition) and image metadata of previews, proofs, masters | #23, #53, #54 | R2 listing; `test/leak/imageMeta.mjs` (PNG text/zTXt/iTXt/eXIf, JPEG APPn/COM); recipe objects checked as ciphertext | keys captured; image metadata scanner ready, images pending | none; images carry an ICC profile only |
| 5 | Workflow instance params, step outputs and stored step errors | #53, #62 | `test/leak.workflow.test.mjs`: the real run body on a recorder that keeps what the engine would, with a sentinel buyer and supplier errors that quote the address | captured in unit tests; the engine's own store on staging pending (G5) | none (ids and R2 keys only) |
| 6 | Worker console output and access lines | #40 | `wrangler dev` stdout through `workerLines` | captured | none; consumer access lines carry a truncated IP |
| 7 | Client error-sink payloads | #40, #132 | as 2f | captured | none |
| 8 | Browser: address bar history, referrer at payment and carrier hops, download names, titles, alt text, storage after Keep | #69 | Playwright page state | pending (#69 part 2) | none; kept number on the owner's piece page only |
| 9 | Admin, order lookup, certificate and `/verify/`, support intake, notices | #76, #78, #86, #85, #84 | added by each issue when it ships | pending | per issue, added here by that issue |
| 9a | Certificate lookup response and logs (`POST /v1/certificates/lookup`) | #86 | `test/certificates.test.mjs` leak test: the keys are exactly status, certificate_id, title, product, order_month; a sentinel ship name and the order number, piece, email, country, master sha and proof id are absent; no certificate id in log lines or analytics | captured (server); `/verify/` page pending (S05) | none |
| 9b | Support intake: logs, alerts, analytics, `support_received` mail, stored photos | #85 | `test/support.intake.test.mjs`: a sentinel description and email in no log, alert or analytics; the mail params are exactly request_ref, reply_within_days, support_url; JPEG and PNG metadata sentinels absent from the stored bytes | captured (server); `/support/` page pending (S05) | contact email stored in `support_requests` only |
| 9c | Order notices (5 kinds) | #84 | `test/notify.outbox.test.mjs` template test: no address, postal code, name, email or tracking host; the status link carries no token | captured | none |
| 9d | Ops workbench responses, rendered pages and audit rows | #76 | `test/admin.orders.test.mjs` and `admin.separation.test.mjs`: support sees masked contact; audit rows carry no email (`admin.operations.test.mjs`: the admin-only audit list adds the sign-in email of the operator, and of the account whose role changed, when read). `test/e2e/admin.leak.e2e.mjs`: every workbench page as each role, with its title, address, storage and console | captured | admin sees the full contact on the order detail, a general request's contact email on the support detail, and operators' sign-in emails in the audit list |

## Routes

Every `/v1/` route of the Worker with the surfaces above it can write to, besides its own response. `node scripts/leak_routes.mjs` (in `workers/api/`, `npm run leak:routes`) compares this list with the built router, and `test/leak.routes.test.mjs` runs the same check in CI: a new, renamed or removed route fails until its row here is right. Row 6 is on every route, because every request writes an access line. The check proves that a route is listed. It does not prove that the surfaces named are complete: whoever adds the row reads the handler.

| Route | Surfaces |
|---|---|
| `DELETE /v1/account` | 2a, 2b, 2c, 3, 4, 6 |
| `DELETE /v1/account/wallet` | 3, 6 |
| `DELETE /v1/auth/passkeys/:id` | 3, 6 |
| `DELETE /v1/cart/items/:proof_id` | 3, 6 |
| `DELETE /v1/connect/:provider` | 2e, 2g, 3, 6 |
| `DELETE /v1/datasets/:slug{[a-z0-9-]+}/items/:itemId{[0-9]+}` | 3a, 6 |
| `DELETE /v1/drafts/current` | 3, 6 |
| `DELETE /v1/orders/link/session` | 3, 6 |
| `DELETE /v1/pieces/:id` | 2a, 2e, 3, 4, 6 |
| `DELETE /v1/session` | 3, 6 |
| `DELETE /v1/users/:handle/follow` | 3a, 6 |
| `GET /v1/account/deletion-preview` | 6 |
| `GET /v1/account/exports` | 3, 6 |
| `GET /v1/account/exports/:id/files/:n{[0-9]+}` | 3, 6 |
| `GET /v1/account/exports/:id/manifest` | 3, 6 |
| `GET /v1/admin/audit` | 3, 6, 9d |
| `GET /v1/admin/me` | 3, 6, 9d |
| `GET /v1/admin/orders` | 3, 6, 9d |
| `GET /v1/admin/orders/:id` | 3, 6, 9d |
| `GET /v1/admin/reconciliation` | 3, 6, 9d |
| `GET /v1/admin/support` | 3, 6, 9d |
| `GET /v1/admin/support/:ref` | 3, 6, 9d |
| `GET /v1/admin/support/:ref/photos/:n` | 3, 6, 9d |
| `GET /v1/auth/passkeys` | 3, 6 |
| `GET /v1/briefs` | 6 |
| `GET /v1/briefs/:id{[0-9]+}` | 6 |
| `GET /v1/captures/:rest{.+}` | 6 |
| `GET /v1/cart` | 6 |
| `GET /v1/catalog` | 6 |
| `GET /v1/certificates/status` | 6 |
| `GET /v1/connect` | 6 |
| `GET /v1/connect/:provider/callback` | 2g, 3, 6 |
| `GET /v1/connect/:provider/start` | 2g, 3, 6 |
| `GET /v1/connect/mock/provider/authorize` | 6 |
| `GET /v1/connect/mock/provider/windows` | 6 |
| `GET /v1/connect/mock/provider/windows/:id` | 6 |
| `GET /v1/consents` | 6 |
| `GET /v1/consents/:id/receipt` | 6 |
| `GET /v1/consents/texts` | 6 |
| `GET /v1/datasets/:slug{[a-z0-9-]+}` | 6 |
| `GET /v1/datasets/:slug{[a-z0-9-]+}/items` | 6 |
| `GET /v1/datasets/:slug{[a-z0-9-]+}/items/:itemId{[0-9]+}/file` | 6 |
| `GET /v1/datasets/:slug{[a-z0-9-]+}/training` | 6 |
| `GET /v1/datasets/mine` | 6 |
| `GET /v1/drafts/current` | 6 |
| `GET /v1/explore` | 6 |
| `GET /v1/feed` | 6 |
| `GET /v1/galleries` | 6 |
| `GET /v1/galleries/:slug{[a-z0-9-]+}` | 6 |
| `GET /v1/internal/_throw` | 6 |
| `GET /v1/internal/audit` | 6 |
| `GET /v1/internal/mail-mock` | 6 |
| `GET /v1/internal/orders/attention` | 6, 9d |
| `GET /v1/internal/stats` | 6 |
| `GET /v1/internal/test/captures` | 6 |
| `GET /v1/jobs` | 6 |
| `GET /v1/jobs/:id{[0-9]+}` | 6 |
| `GET /v1/jobs/:id{[0-9]+}/output` | 6 |
| `GET /v1/me` | 6 |
| `GET /v1/mint/config` | 6 |
| `GET /v1/models` | 6 |
| `GET /v1/models/:slug{[a-z0-9-]+}` | 6 |
| `GET /v1/models/mine` | 6 |
| `GET /v1/notifications` | 6 |
| `GET /v1/og/projects/:id{[0-9]+}` | 6 |
| `GET /v1/og/projects/:id{[0-9]+}/data` | 6 |
| `GET /v1/orders` | 6 |
| `GET /v1/orders/:id` | 2a, 2c, 2e, 3, 5, 6 |
| `GET /v1/orders/:id/certificate` | 6 |
| `GET /v1/orders/:id/issues` | 6 |
| `GET /v1/orders/:id/receipt` | 6 |
| `GET /v1/pieces` | 6 |
| `GET /v1/pieces/:id` | 6 |
| `GET /v1/pieces/:id/masters/:mid` | 6 |
| `GET /v1/pieces/:id/masters/:mid/preview` | 6 |
| `GET /v1/pieces/:id/preview` | 6 |
| `GET /v1/pieces/:id/proofs` | 6 |
| `GET /v1/pieces/:id/proofs/:pid` | 6 |
| `GET /v1/pieces/:id/proofs/:pid/preview` | 6 |
| `GET /v1/projects/:id{[0-9]+}` | 6 |
| `GET /v1/projects/:id{[0-9]+}/file` | 6 |
| `GET /v1/projects/:id{[0-9]+}/frozen` | 6 |
| `GET /v1/projects/:id{[0-9]+}/galleries` | 6 |
| `GET /v1/projects/:id{[0-9]+}/mint/state` | 6 |
| `GET /v1/projects/:id{[0-9]+}/mints` | 6 |
| `GET /v1/projects/:id{[0-9]+}/mints/:tokenId{[0-9]+}` | 6 |
| `GET /v1/projects/:id{[0-9]+}/traits` | 6 |
| `GET /v1/projects/mine` | 6 |
| `GET /v1/quotes/:id` | 6 |
| `GET /v1/search` | 6 |
| `GET /v1/session` | 3, 6 |
| `GET /v1/supplier/assets/:token` | 6 |
| `GET /v1/support/requests/:ref` | 6, 9b |
| `GET /v1/tokens/account` | 6 |
| `GET /v1/tokens/ledger` | 6 |
| `GET /v1/tokens/packs` | 6 |
| `GET /v1/training` | 6 |
| `GET /v1/training/:id{[0-9]+}` | 6 |
| `GET /v1/users/:handle` | 6 |
| `GET /v1/users/:handle/followers` | 6 |
| `GET /v1/users/:handle/following` | 6 |
| `GET /v1/users/:handle/projects` | 6 |
| `HEAD /v1/supplier/assets/:token` | 6 |
| `PATCH /v1/datasets/:slug{[a-z0-9-]+}` | 3a, 6 |
| `PATCH /v1/galleries/:slug{[a-z0-9-]+}` | 3a, 6 |
| `PATCH /v1/me` | 3a, 6 |
| `PATCH /v1/models/:slug{[a-z0-9-]+}` | 3a, 6 |
| `PATCH /v1/orders/:id/certificate` | 3, 6 |
| `PATCH /v1/projects/:id{[0-9]+}` | 3a, 6 |
| `POST /v1/account/exports` | 2c, 3, 4, 6 |
| `POST /v1/account/wallet/link` | 3, 6 |
| `POST /v1/account/wallet/nonce` | 3, 6 |
| `POST /v1/admin/certificates/:order/revoke` | 3, 6, 9d |
| `POST /v1/admin/orders/:id/actions` | 2a, 2b, 2c, 2e, 3, 5, 6, 9d |
| `POST /v1/admin/reconciliation/:id/resolve` | 3, 6, 9d |
| `POST /v1/admin/reconciliation/run` | 3, 6, 9d |
| `POST /v1/admin/roles` | 3, 6, 9d |
| `POST /v1/admin/support/:ref/state` | 3, 6, 9d |
| `POST /v1/auth/email/start` | 2c, 3, 6 |
| `POST /v1/auth/email/verify` | 2c, 3, 6 |
| `POST /v1/auth/logout` | 3a, 6 |
| `POST /v1/auth/logout-all` | 3a, 6 |
| `POST /v1/auth/passkey/login/options` | 3, 6 |
| `POST /v1/auth/passkey/login/verify` | 3, 6 |
| `POST /v1/auth/passkey/register/options` | 3, 6 |
| `POST /v1/auth/passkey/register/verify` | 3, 6 |
| `POST /v1/auth/siwe/nonce` | 3a, 6 |
| `POST /v1/auth/siwe/verify` | 3a, 6 |
| `POST /v1/briefs` | 3a, 6 |
| `POST /v1/certificates/lookup` | 3, 6, 9a |
| `POST /v1/connect/:provider/invite` | 2g, 3, 6 |
| `POST /v1/connect/:provider/token` | 2g, 3, 6 |
| `POST /v1/connect/mock/provider/revoke` | 6 |
| `POST /v1/consents` | 2c, 3, 6 |
| `POST /v1/consents/:id/withdraw` | 3, 6 |
| `POST /v1/datasets` | 3a, 6 |
| `POST /v1/datasets/:slug{[a-z0-9-]+}/items` | 3a, 6 |
| `POST /v1/datasets/:slug{[a-z0-9-]+}/items/import-urls` | 3a, 6 |
| `POST /v1/datasets/:slug{[a-z0-9-]+}/train` | 3a, 6 |
| `POST /v1/events` | 2e, 6 |
| `POST /v1/galleries` | 3a, 6 |
| `POST /v1/galleries/:slug{[a-z0-9-]+}/projects` | 3a, 6 |
| `POST /v1/galleries/cover` | 3a, 6 |
| `POST /v1/internal/client-error` | 2f, 6, 7 |
| `POST /v1/internal/csp-report` | 6 |
| `POST /v1/internal/models/:slug{[a-z0-9-]+}/visibility` | 3a, 6 |
| `POST /v1/internal/orders/:id/actions` | 2a, 2b, 2c, 2e, 3, 5, 6 |
| `POST /v1/internal/test/fault` | 6 |
| `POST /v1/internal/test/payment/complete` | 2a, 2c, 3, 5, 6 |
| `POST /v1/internal/test/supplier/script` | 2b, 3, 6 |
| `POST /v1/internal/test/tick` | 2a, 2b, 2c, 2d, 3, 4, 5, 6 |
| `POST /v1/internal/users/:id{[0-9]+}/curator` | 3a, 6 |
| `POST /v1/models` | 3a, 6 |
| `POST /v1/models/:slug{[a-z0-9-]+}/render` | 3a, 6 |
| `POST /v1/models/:slug{[a-z0-9-]+}/versions` | 3a, 6 |
| `POST /v1/notifications/read` | 3a, 6 |
| `POST /v1/orders` | 2a, 2e, 3, 6 |
| `POST /v1/orders/:id/address` | 2b, 3, 5, 6 |
| `POST /v1/orders/:id/cancel` | 2a, 2b, 2c, 3, 6 |
| `POST /v1/orders/:id/checkout` | 2a, 2e, 3, 6 |
| `POST /v1/orders/:id/issues` | 2c, 2d, 2e, 3, 6 |
| `POST /v1/orders/link/exchange` | 3, 6 |
| `POST /v1/orders/lookup` | 2c, 3, 6, 9 |
| `POST /v1/orders/lookup/verify` | 3, 6, 9 |
| `POST /v1/pieces` | 2e, 3, 4, 6 |
| `POST /v1/pieces/:id/masters` | 3, 4, 6 |
| `POST /v1/pieces/:id/proofs` | 3, 6 |
| `POST /v1/pieces/:id/proofs/:pid/approve` | 2e, 3, 6 |
| `POST /v1/projects` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/ai/edit` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/ai/explain` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/ai/generate` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/ai/params` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/archive` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/captures` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/commit` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/freeze` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/frozen/:fid{[0-9]+}/activate` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/frozen/:fid{[0-9]+}/retry-pin` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/mint/confirm-deploy` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/mint/confirm-mint` | 3a, 6 |
| `POST /v1/projects/:id{[0-9]+}/mint/prepare` | 3a, 6 |
| `POST /v1/quotes` | 2b, 3, 6 |
| `POST /v1/session/guest` | 3, 6 |
| `POST /v1/session/logout` | 3, 6 |
| `POST /v1/support/requests` | 2c, 2d, 2e, 3, 6, 9b |
| `POST /v1/support/uploads` | 4, 6, 9b |
| `POST /v1/tokens/purchase/confirm` | 3a, 6 |
| `POST /v1/users/:handle/follow` | 3a, 6 |
| `POST /v1/webhooks/mail/:transport` | 3, 6 |
| `POST /v1/webhooks/payments` | 2a, 2c, 2d, 2e, 3, 5, 6 |
| `POST /v1/webhooks/supplier/:token` | 2a, 2b, 2c, 2e, 3, 5, 6 |
| `PUT /v1/cart/items/:proof_id` | 3, 6 |
| `PUT /v1/drafts/current` | 3, 6 |

## Quarantine

None. A surface that gives false positives may be quarantined only by an entry in this section, signed by the owner. G5 is not green while any entry is listed.
