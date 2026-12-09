# REL-209b (#75): Apple export parser, recorded runs

Synthetic archives only, generated at test time by `test/browser/apple-parse.browser.test.mjs`. No real Health export was requested, received or used. Field names and limits stay **unverified** (`APPLE_ASSUMPTIONS.verified = false`) until the REL-209a owner structure report (#30) exists.

## Runs

| Where | Commit | Command | export.xml (zip) | Worker heap max | Samples | Click latency max | Result |
|---|---|---|---|---|---|---|---|
| Local, Chromium (Linux, Playwright 1.63.0) | `528fd02` | `APPLE_XML_MB=1536 node --test --test-name-pattern="is indexed" test/browser/apple-parse.browser.test.mjs` | 1536 MB (64 MB) | 35.6 MB | 58 | 1 ms | pass |
| CI `picker + import · chromium` ([job 148400520515](https://github.com/GeneratedArt/platform/actions/runs/48331380790/job/148400520515)) | `528fd02` | `npm run test:browser` with `APPLE_XML_MB: "1536"` | 1536 MB (64 MB) | 39.6 MB | 57 | 1 ms | pass, 10/10 in the file |
| Local, Chromium | before `528fd02` | `APPLE_XML_MB=300` (the default while developing was 400) | 300 MB | 15.2 MB | – | 5 ms | pass |

The test's pass bar is a worker heap under 96 MB and clicks answered within 100 ms during the index pass. It also requires that no request is made. The heap is read through CDP `Runtime.getHeapUsage` on the worker target. Same-file checks in both runs:
- Cancel (terminate) ends the parse within 1 s, and the in-flight marker is found after a reload mid-parse.
- Extracting one window returns columns only.

## Limits (proposals, not settled)

| Device | Largest archive accepted | Source |
|---|---|---|
| Computer | 8 GB | `client/import/apple/limits.ts` `APPLE_LIMITS.computer` |
| Phone | 2 GB | `APPLE_LIMITS.phone` |

The limits are stated on the page before a file is chosen. A larger file is refused unread as `applelarge`.

## Still pending (real devices)
- **G4, manual iPhone run.** The 1.5 GB synthetic file in Safari on a real iPhone: worker memory, completion time, and whether the page survives backgrounding. It needs a person with a device and has not been run.
- **WebKit or Safari on a computer.** CI runs Chromium only.
- **Structure report from a real export (#30, REL-209a, owner).** It confirms the file layout, the field names and typical sizes. Until then the parser's assumptions are the ones listed in `APPLE_ASSUMPTIONS`.
- **Mounting in `/make/` (S03).** The module contract is the worker messages `index` and `extract`, with `progress` and `error` (codes only) coming back.
