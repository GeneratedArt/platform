# Slice B state-by-method matrix (REL-608b, #74)

Every `connect_attempts` status and every B2 screen variant has one row. Each row names how the state is induced in CI (mock provider with `CONNECT_MOCK=1`, mock data scenarios, a fake clock or fault) and the tests that reach it. The machine-readable form is `docs/release/slice-b-matrix.json`. `workers/api/test/matrix.slice-b.test.mjs` fails when a status of `TRANSITIONS` (`workers/api/src/db/connect.ts`), a `PanelState` (`workers/api/client/connect/panel.ts`) or a `RowKind` (`workers/api/client/connections.ts`) has no test, or when a named test does not exist.

Status on 2026-12-09:
- Every row is covered on the mock provider in Chromium. Paths are relative to `workers/api/`.
- Staging cells are UNVERIFIED: staging does not exist yet (#23), and the staging Google client (#31) is not delivered. The mock provider is never enabled there.
- The steps after Keep, WebKit and the live run are listed under "Not covered" with the issue that unblocks each.

## connect_attempts statuses
| Status | CI method (mock) | Tests |
|---|---|---|
| `started` | Worker in-process, mock provider; mock provider as invite_only; scenario not_listed; four mock scenarios, then the connect_expire sweep past expiry | `test/connect.framework.test.mjs` · mock smoke: start 302<br>`test/e2e/connect-make.e2e.mjs` · invite-only: invite screen<br>`test/e2e/slice-b.e2e.mjs` · [B:sweep_expiry] |
| `returned` | Worker in-process, mock provider; fake clock at 601 s and 121 s | `test/connect.framework.test.mjs` · mock smoke: start 302<br>`test/connect.framework.test.mjs` · expiry (fake clock): |
| `exchanging` | Worker in-process, mock provider; seeded rows, sweep at a fixed time | `test/connect.framework.test.mjs` · mock smoke: start 302<br>`test/connect.framework.test.mjs` · expiry sweep (REL-608b #74) |
| `granted` | mock provider, scenario granted; counting mock revoke; mock data rate_limited (429, Retry-After) | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only:<br>`test/e2e/slice-b.e2e.mjs` · [B:disconnect_mid_flow]<br>`test/e2e/slice-b.e2e.mjs` · [B:rate_limited] |
| `denied` | mock provider, scenarios denied, error, partial; four mock scenarios, then the connect_expire sweep past expiry | `test/e2e/connect-make.e2e.mjs` · failure states: denied, error and partial<br>`test/e2e/slice-b.e2e.mjs` · [B:sweep_expiry] |
| `error` | mock provider, scenarios denied, error, partial; altered state parameter; seeded rows, sweep at a fixed time | `test/e2e/connect-make.e2e.mjs` · failure states: denied, error and partial<br>`test/connect.framework.test.mjs` · state mismatch:<br>`test/connect.framework.test.mjs` · expiry sweep (REL-608b #74) |
| `expired` | mock provider, the spent code replayed by a reload; fake clock at 601 s and 121 s; four mock scenarios, then the connect_expire sweep past expiry | `test/e2e/connect-make.e2e.mjs` · reload after a grant:<br>`test/connect.framework.test.mjs` · expiry (fake clock):<br>`test/e2e/slice-b.e2e.mjs` · [B:sweep_expiry] |
| `revoked` | mock provider, scenario granted; mock data revoked_401; counting mock revoke; POST /v1/consents/:id/withdraw with a live mock grant | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only:<br>`test/e2e/connect-make.e2e.mjs` · a 401 while reading (mock revoked_401)<br>`test/e2e/slice-b.e2e.mjs` · [B:disconnect_mid_flow]<br>`test/connect.disconnect.test.mjs` · revoke with token + keep:<br>`test/connect.disconnect.test.mjs` · consent withdrawal (REL-608b #74) |

## B2 screen variants
`panel:` is the connect panel on /make/ (`data-connect-state`); `connections:` is a provider row on /account/connections/ (`data-kind`).

| Variant | CI method (mock) | Tests |
|---|---|---|
| `panel:loading` | mock provider, scenario granted | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only: |
| `panel:no_session` | an invalid session cookie, no ensureSession | `test/e2e/slice-b.e2e.mjs` · [B:no_session] |
| `panel:not_open` | google_health with no client configured | `test/e2e/slice-b.e2e.mjs` · [B:not_open] |
| `panel:abandoned` | mock provider as invite_only; scenario not_listed | `test/e2e/connect-make.e2e.mjs` · invite-only: invite screen |
| `panel:consent` | mock provider, scenario granted; 1440 px, prefers-reduced-motion: reduce, keyboard only; 390 and 320 px with touch | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only:<br>`test/e2e/slice-b.e2e.mjs` · [B:keyboard_reduced_motion]<br>`test/e2e/connect-make.e2e.mjs` · narrow ${width}px (Chromium, touch) |
| `panel:consent_declined` | no consent; Not now | `test/e2e/connect-make.e2e.mjs` · consent declined: Not now |
| `panel:invite` | mock provider as invite_only; scenario not_listed | `test/e2e/connect-make.e2e.mjs` · invite-only: invite screen |
| `panel:leaving` | mock provider, scenario granted; 390 and 320 px with touch | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only:<br>`test/e2e/connect-make.e2e.mjs` · narrow ${width}px (Chromium, touch) |
| `panel:returning` | mock provider, scenario granted | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only: |
| `panel:partial` | mock provider, scenarios denied, error, partial | `test/e2e/connect-make.e2e.mjs` · failure states: denied, error and partial |
| `panel:denied` | mock provider, scenarios denied, error, partial | `test/e2e/connect-make.e2e.mjs` · failure states: denied, error and partial |
| `panel:error` | mock provider, scenarios denied, error, partial; mock data rate_limited (429, Retry-After) | `test/e2e/connect-make.e2e.mjs` · failure states: denied, error and partial<br>`test/e2e/slice-b.e2e.mjs` · [B:rate_limited] |
| `panel:expired` | mock provider, the spent code replayed by a reload; mock data revoked_401 | `test/e2e/connect-make.e2e.mjs` · reload after a grant:<br>`test/e2e/connect-make.e2e.mjs` · a 401 while reading (mock revoked_401) |
| `panel:nodevice` | mock data scenarios | `test/e2e/connect-make.e2e.mjs` · data states: no_device, empty, stale, timezone and partial_data |
| `panel:empty` | mock data scenarios | `test/e2e/connect-make.e2e.mjs` · data states: no_device, empty, stale, timezone and partial_data |
| `panel:stale` | mock data scenarios; 390 and 320 px with touch | `test/e2e/connect-make.e2e.mjs` · data states: no_device, empty, stale, timezone and partial_data<br>`test/e2e/connect-make.e2e.mjs` · narrow ${width}px (Chromium, touch) |
| `panel:windows` | mock provider, scenario granted; 1440 px, prefers-reduced-motion: reduce, keyboard only; 390 and 320 px with touch | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only:<br>`test/e2e/slice-b.e2e.mjs` · [B:keyboard_reduced_motion]<br>`test/e2e/connect-make.e2e.mjs` · narrow ${width}px (Chromium, touch) |
| `panel:windows:timezone` | mock data scenarios | `test/e2e/connect-make.e2e.mjs` · data states: no_device, empty, stale, timezone and partial_data |
| `panel:windows:partial_data` | mock data scenarios | `test/e2e/connect-make.e2e.mjs` · data states: no_device, empty, stale, timezone and partial_data |
| `panel:reading` | mock provider, scenario granted | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only: |
| `panel:done` | mock provider, scenario granted; 1440 px, prefers-reduced-motion: reduce, keyboard only; request capture, D1 dump and log capture over the granted journey | `test/e2e/connect-make.e2e.mjs` · granted, keyboard only:<br>`test/e2e/slice-b.e2e.mjs` · [B:keyboard_reduced_motion]<br>`test/e2e/slice-b.e2e.mjs` · [B:privacy_capture] |
| `panel:disconnected` | counting mock revoke | `test/e2e/slice-b.e2e.mjs` · [B:disconnect_mid_flow] |
| `connections:not_connected` | unit | `test/connect.disconnect.test.mjs` · client page helpers: row kinds |
| `connections:pending` | unit | `test/connect.disconnect.test.mjs` · client page helpers: row kinds |
| `connections:connected` | built /account/connections/, seeded grant and pieces | `test/e2e/connections.e2e.mjs` · keyboard only at ${width}px: no preselected choice |
| `connections:ended_choose` | POST /v1/consents/:id/withdraw with a live mock grant; unit | `test/connect.disconnect.test.mjs` · consent withdrawal (REL-608b #74)<br>`test/connect.disconnect.test.mjs` · client page helpers: row kinds |
| `connections:lost_access` | mock data revoked_401 | `test/e2e/connections.e2e.mjs` · provider-side loss of access (mock revoked_401) |
| `connections:disconnected` | built /account/connections/, seeded grant and pieces; fake provider with deletePiecesOnDisconnect | `test/e2e/connections.e2e.mjs` · keyboard only at ${width}px: no preselected choice<br>`test/e2e/connections.e2e.mjs` · provider that requires deletion: |

## Not covered
| Item | Why | Planned |
|---|---|---|
| journey after Keep: render, keep with email code, proof, sandbox payment, order | the /make/ shell (S03, REL-106 #48) does not mount the connect panel yet, and the Slice A commerce specs (#58 to #68) are not on main | journey-connect (#48, #69) |
| WebKit project at 1440, 390 and 320 px | WebKit is not installed in this runner; tests/e2e/slice-a/projects.mjs reports it unavailable | slice-b in the REL-003 (#24) project |
| Google fixtures on a stubbed health.googleapis.com through the browser | covered at adapter level in workers/api/test/connect.google.test.mjs; the browser run needs a Google authorise stub | privacy-capture-google (#74) |
| REL-510a (#40) leak-scan harness over the connect outputs | the harness is not on main; privacy_capture does the same checks inline | leak-scan connect outputs (#40) |
| disconnect with delete while an order is paid | needs REL-309 (#77) | disconnect-paid-order (#77) |
| live run on a consenting staff account | manual, owner only; real health data | docs/release/slice-b-live-run.md |

## Commands
```bash
cd workers/api && node --test test/matrix.slice-b.test.mjs test/connect.*.test.mjs
```
```bash
cd workers/api && node --test --test-concurrency=1 test/e2e/connect-make.e2e.mjs test/e2e/slice-b.e2e.mjs
```
