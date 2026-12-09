# Leak-scan surface register (REL-510b, #82)

One row per surface the final leak scan (gate G5) covers. **Captured** means a recorder exists and the surface is scanned in CI today. **Pending** means the code that produces the surface, or its fake client, is not merged yet. The scan treats a registered surface with zero bytes captured as a failure, so a pending surface cannot pass silently once it is wired in.

Sentinel classes are defined in `workers/api/test/leak/scan.mjs` (`SENTINEL_CLASS`):
- **H** (health-derived) is allowed only in the browser draft store before Keep, in the recipe field of `POST /v1/pieces`, and inside the AES-GCM recipe object.
- **P** (personal or secret) is allowed only in the sinks listed below. Tokens, codes and cookie values are allowed nowhere at rest or in logs in clear form; HMAC or hash forms are fine.

| # | Surface | Owner issue | Capture method | Status | Class P allowed here |
|---|---|---|---|---|---|
| 1 | Browser requests to our API (HAR: URLs, headers) | #69 | Playwright `recordHar` in the Slice A journey | pending (#69 part 2) | none |
| 2a | Outbound payment calls (session create, expire, refund) | #57, #60 | fake `PaymentClient` recorder | pending | customer email on the session; name and address only if D8 passes shipping |
| 2b | Supplier calls (quote, order, cancel) | #62 | fake `SupplierClient` recorder; structural check: keys are exactly file, spec, name, address, reference | pending | name, address in the order payload |
| 2c | Mail messages (headers, text, HTML, attachments) | #33 | mock mail transport | pending (on #158) | recipient field |
| 2d | Alert messages | #41, #81 | `mockAlerts` (ALERT_MOCK=1) | captured in unit tests (#164) | none |
| 2e | Analytics datapoints | #41 | mock sink (`ANALYTICS_MOCK=1`) | captured (#146) | none |
| 2f | Error-report envelopes, client error sink | #40, #132 | worker log `client_error` lines | captured (known leaks until #132) | none |
| 3 | Consumer D1 dump; nightly export | #23, #80 | `wrangler d1 export --local`; backup manifest | captured (dump); export pending (#80 part 2) | `identities.subject` (email), order contact (email, name, address); kept number in its one column |
| 4 | R2 listing (keys, custom metadata, content-disposition) and image metadata of previews, proofs, masters | #23, #53, #54 | R2 listing; `test/leak/imageMeta.mjs` (PNG text/zTXt/iTXt/eXIf, JPEG APPn/COM); recipe objects checked as ciphertext | keys captured; image metadata scanner ready, images pending | none; images carry an ICC profile only |
| 5 | Workflow instance params and step outputs | #53, #62 | Workflow test harness | pending | none (ids and R2 keys only) |
| 6 | Worker console output and access lines | #40 | `wrangler dev` stdout through `workerLines` | captured | none; consumer access lines carry a truncated IP |
| 7 | Client error-sink payloads | #40, #132 | as 2f | captured | none |
| 8 | Browser: address bar history, referrer at payment and carrier hops, download names, titles, alt text, storage after Keep | #69 | Playwright page state | pending (#69 part 2) | none; kept number on the owner's piece page only |
| 9 | Admin, order lookup, certificate and `/verify/`, support intake, notices | #76, #78, #86, #85, #84 | added by each issue when it ships | pending | per issue, added here by that issue |

## Quarantine

None. A surface that gives false positives may be quarantined only by an entry in this section, signed by the owner. G5 is not green while any entry is listed.
