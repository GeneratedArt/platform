# Slice B live run: runbook and record (REL-608b, #74)

One run of the connect journey on the real provider, on a consenting staff member's own account. **Owner only.** This is real health data, and it sits outside the automated phase: nobody runs it from CI, an agent session or a shared machine. It closes gate G9a once the record below is filled and `workers/api/scripts/check_live_run_record.mjs` passes.

Status on 2026-12-09: **not run.** It needs these first:
- REL-212 (#31): the staging Google Cloud project, in Testing status, with the staff account on its test-user list.
- Staging (#23).
- A signed staff consent, held by the owner.

Nothing in this file is evidence that any of these exist.

## Rules
- The record holds no measured value, no window date or time, no device model, no email address, no name and no token. The lint enforces this. Times are allowed in three fields only: the run date, the time the piece was deleted and the time the grant was revoked.
- No recording of a real response is kept, and none becomes a fixture. The browser capture (HAR or DevTools export) is used once, for step 9, and is then destroyed.
- The staff member can stop at any step. A stop is recorded as `fail` with the step it stopped at; the deletion steps still run.

## Before the run (owner)
1. The staff member signs the staff consent. The owner keeps it and gives it a reference, for example `SC-2027-01`. The signed document never goes into the repository.
2. Confirm the staging Google client is in Testing status and the staff account is a test user (#31).
3. Deploy the commit under test to staging with `CONNECT_MOCK` unset. Note the commit.
4. Use a fresh browser profile on the staff member's own device. Turn on network capture.

## Steps
| # | Step | Pass when |
|---|---|---|
| 1 | Open /make/ as a guest and choose Connect | the consent screen shows; no request to the provider yet |
| 2 | Give the make_artwork consent (18+) | the consent event id is shown on /account/ |
| 3 | Read the leaving notice and continue | the address bar shows the provider's consent page |
| 4 | Grant the three scopes | /make/ shows the window list; the address bar has no `connect` parameter |
| 5 | Choose one window and make the artwork | the artwork renders; the panel says the connection has ended |
| 6 | Keep the piece with an email code | the piece appears in /pieces/ with source class connect |
| 7 | Disconnect on /account/connections/ and choose Delete | the result says the piece was deleted |
| 8 | Check the provider's own connected-apps page | GeneratedArt is not listed, or the manual removal is done and noted |
| 9 | Search the capture for any request to our API that carries a provider payload | none found |
| 10 | Destroy the capture file and clear site data in the browser | the file is gone; storage for the site is empty |

## Record

Fill in each field, then run `node workers/api/scripts/check_live_run_record.mjs docs/release/slice-b-live-run.md` from the repository root. While the run has not happened, the lint reports every empty field and exits 1.

<!-- live-run-record:start -->
- Date of the run: <fill: YYYY-MM-DD>
- Environment: <fill: staging>
- Commit: <fill: 40-character commit id>
- Staff member's role: <fill: owner, engineer, designer, operations or other staff>
- Consent event id: <fill: the make_artwork consent event id, a UUID>
- Signed staff consent reference: <fill: the owner's reference, e.g. SC-2027-01>
- Provider requests: <fill: number of requests the browser sent to the provider>
- No provider payload sent to our API: <fill: confirmed or not confirmed>
- Capture file destroyed: <fill: confirmed or not confirmed>
- Piece deleted at: <fill: YYYY-MM-DDTHH:MMZ>
- Grant revoked at: <fill: YYYY-MM-DDTHH:MMZ>
- Browser storage cleared: <fill: confirmed or not confirmed>

| # | Result |
|---|---|
| 1 | <fill: pass or fail> |
| 2 | <fill: pass or fail> |
| 3 | <fill: pass or fail> |
| 4 | <fill: pass or fail> |
| 5 | <fill: pass or fail> |
| 6 | <fill: pass or fail> |
| 7 | <fill: pass or fail> |
| 8 | <fill: pass or fail> |
| 9 | <fill: pass or fail> |
| 10 | <fill: pass or fail> |
<!-- live-run-record:end -->
