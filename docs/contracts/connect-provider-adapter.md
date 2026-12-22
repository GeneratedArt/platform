# Connect provider adapter contract (REL-211, #93)

What any provider adapter on the REL-203 (#70) connect framework must satisfy before it can be offered. The executable form is `workers/api/test/connect.conformance.test.mjs`: every adapter the Worker can serve is listed there and runs the same cases. A last test fails if an adapter is served without being on that list.

This contract does not choose a provider. The choice, its evidence and the four terms questions live in `docs/release/decisions/second-provider.md`; no adapter for a second provider starts until a decision is recorded there.

## Interface

An adapter implements `ProviderAdapter` (`workers/api/src/connect/providers/index.ts`): `key`, `scopes`, `access`, `deleteOnRevoke`, `apiBase`, `isConfigured`, `authorizeUrl`, `exchangeCode`, `revoke`. No new route and no framework change: the framework's `start`, `callback` and `token` routes serve the new key.

## Cases (each one runs for every adapter)

| # | Case | Expected |
|---|---|---|
| 1 | Start | 302 to the provider. `state` and `code_challenge` are 43 base64url characters, `code_challenge_method=S256`, `redirect_uri` is exactly `{CONNECT_CALLBACK_BASE}/v1/connect/{key}/callback`. The scope list has exactly the adapter's scopes; no `openid`, `email`, `profile` or `offline_access`, and `access_type` is never `offline`. One `started` attempt row. |
| 2 | State mismatch | Callback redirects to `?connect=error`, the row moves to `error`, no code exchange, token answers 409 `connect_error`. |
| 3 | One-shot token and replay | Token answers 200 once with `Cache-Control: no-store`, `token_type` Bearer, the adapter's `api_base` and no `refresh_token`. Again: 409. The original callback replayed with the start cookie or without any flow cookie redirects to `?connect=error`, and there is still exactly one exchange. |
| 4 | Expiry | Callback more than 600 s after start → `?connect=expired`. Token more than 120 s after the callback → 409 `connect_expired`. No exchange in either case. |
| 5 | Unconfigured | Without the adapter's client settings, start and token answer 503 `connect_unconfigured`, the callback redirects to `?connect=error`, and no row is written. Removing the client id and secret is the rollback. |
| 6 | Refresh token (adapters whose provider can send one) | The framework revokes it, answers 502 `provider_misconfigured`, hands no token to the browser and keeps nothing of it. |
| 7 | No storage, no leak | After a full journey, the code, the state (raw and URL-encoded) and the access token appear in no D1 table, KV entry, log line or redirect. `connect_attempts` has no column that could hold a token, code, verifier or secret. |

| 8 | Disconnect with the page's token | `DELETE /v1/connect/{key}` with `user_disconnect`. Exactly one provider revoke, the attempt is `revoked`, and one connection event is written. A replay without the token makes no revoke call, writes no second event and answers `already_disconnected: true`. |
| 9 | Failed revoke | The provider refuses. The answer says `provider_revoked: false` and `provider_action: "manual"`, with no automatic retry (a later request that carries the token makes one more attempt; see 12). Local state still ends with one event. |
| 10 | After a disconnect | The old callback, with or without the original flow cookie, gets a 303 to `?connect=error` with no exchange, and the old token route answers 409. A fresh connect then works through the same redirect contract: new state, a 303 to `?connect=returned`, one more exchange and a new one-shot token. |
| 11 | Disconnect edge cases | No connection, or another account's connection: 404 `no_connection`. A `user_disconnect` without the keep-or-delete choice: 400. `after_import` ends the grant with no disconnect event. |
| 12 | Two accounts, integrated | A and B both connected. A's failed revoke (`manual`, choice `delete`) leaves B's grant untouched. A repeats: without a token, no provider call; with the token, exactly one more provider attempt; either way `already_disconnected`, the stored choice and no event. A connects again (303 `?connect=returned`, token 200) while B stays granted. B disconnects with its own token: one revoke, one event of its own. Events and attempts are counted per account. |

Cases 8 to 12 run where the disconnect route exists (REL-207, #73). Until #211 and #223 reach main, they run in the stacked conformance branch.

### Wording difference from the issue

The issue's API contract says the callback answers 400 on state mismatch, replay or expiry. The framework on main answers a browser navigation with a 303 to `/make/?connect=error` (or `expired`) and records the reason on the attempt, so the person lands on a page rather than a bare error. The suite checks the 303 behaviour. If a literal 400 is wanted, that is a framework change for REL-203 (#70), not something an adapter does.

## Not in this suite yet

- Browser side: the window list and reading one window, mapped to signal schema v1. That needs fixtures hand-built from the chosen provider's published schema, so it waits for the decision. The Google Health client adapter (`workers/api/client/connect/adapter.ts`, `connect.google.test.mjs`) is the reference.
- A 401 from the provider leading to re-consent with focus on the Connect card: covered for the mock provider by the connect panel tests. A new provider reuses that by mapping its 401 to the same code.

## Adding an adapter

1. Record the decision in `docs/release/decisions/second-provider.json`. Its check refuses a choice resting on grade B or C evidence, or one without written answers to the four terms questions.
2. Implement `ProviderAdapter` in `workers/api/src/connect/providers/{key}.ts`. Add it to `defaultProviders`, and add its client id and secret names to `wrangler.toml` and `types.ts`.
3. Add one entry to `ADAPTERS` in `connect.conformance.test.mjs`. It needs the configured and unconfigured settings, how to obtain a code its exchange accepts, and a synthetic upstream `fetch` for confidential clients.
4. Add the browser adapter, with its fixtures and mapping tests, in `workers/api/client/connect/`.
