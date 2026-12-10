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

### Malformed fields, rerun and resources (node, `test/apple.resources.test.mjs`)
These run in `npm test`, so they also run in CI. Synthetic archives only.
- **Malformed fields.** 28 bad fields are each skipped:
  - heart-rate value missing, empty, blank, text, `NaN`, `Infinity`, hex, exponent, negative or with a unit;
  - start time missing, empty, ISO form or with no offset;
  - month 13, 31 February, hour 24, minute 60, second 60, or an offset past ±14:00;
  - an unknown sleep value, a sleep record ending before it starts, a zero-length workout.
- **Good records** come back exactly at 1, 3, 7 and 64-byte reads, stored and deflated. A rerun gives the same answer, and a cancelled run leaves nothing behind.
- Before `0db416a`, a missing or empty heart-rate value was read as **0 bpm**, and impossible dates were rolled over into real ones.
- **Resources**, at about 96 MB of XML in node 22, with a 64 KiB read size:

| Archive | Pass | Entry bytes read | Streams | Heap rise max | ArrayBuffer rise max | Cancel at half |
|---|---|---|---|---|---|---|
| stored (100.8 MB) | index / extract | 100 779 137 = entry, once | 1 | 3.1 / 7.6 MB | 0.7 / 0.6 MB | file stream cancelled at 52.5 MB, 0 reads after; rerun equal |
| deflated (3.3 MB) | index / extract | 3 315 809 = entry, once | 1 | 9.2 / 9.4 MB | 8.8 / 6.3 MB | inflate stopped at 54.5 MB of text, 0 reads after (the small source was already read ahead); rerun equal |

## Device acceptance (owner checklist)
Run by a person with the devices; nothing below has been run on a real device. Use synthetic archives only, except in step 6.

**Serve the page.** On a computer on the same Wi-Fi as the phone, run `cd workers/api && node test/browser/apple-device.serve.mjs --big-mb 1536`, then open the printed LAN address on the phone.
- The page mounts the real import panel and Apple worker.
- It offers synthetic archives to save to Files: small, 1.5 GB, cut off, no signal, and not a Health export.
- It makes no request off the computer.
- **What does this page keep?** lists its storage.
- Once S03's `/make/` mount (#201) is on staging, repeat the same steps at `/make/`.

Record the device, iOS and Safari versions, and pass or fail, on the issue named in each step.

1. **#75 G4, iPhone Safari, small export.** Choose `export.zip`.
   - The list shows nights and workouts.
   - Choosing one draws it.
   - The page does not scroll sideways at the phone's width.
   - **What does this page keep?** shows empty lists after the result.
2. **#75 G4, 1.5 GB export.** Choose `export-1536mb.zip`.
   - Progress rises.
   - Record the time to the list.
   - The tab is not reloaded by iOS.
   - Then lock the phone for 30 s mid-read and unlock it. Record whether the read finished, stopped with a message, or the page reloaded.
     - On a reload, the page must show **This export is too large for this phone.**, from the in-flight marker, rather than retrying silently.
3. **#75 and #51, cancel and retry.** Start the 1.5 GB read and press **Cancel** at about half.
   - Reading stops within 1 s.
   - The same file read again gives the same list.
4. **#75 and #51, honest errors.**
   - `export-cut.zip` → **We could not read this export.**
   - `photos.zip` → the same message.
   - `export-empty.zip` → **No heart rate or sleep in this export.**
   - A file over 2 GB → **too large for this phone** at once, without reading.
   - Each screen offers its next step.
5. **#51 on the phone.**
   - A CSV over 20 MB, or a JSON over 8 MB, is refused before reading, with the stated limit.
   - A quoted CSV with a time column imports.
   - VoiceOver reads the progress and status lines.
6. **#30, the owner's own export.** OWNER only; it never leaves the owner's devices.
   - Open `tools/apple-export-inspector/index.html` on the phone, or served from the owner's computer.
   - Run it on a real export and read the report before sharing it.
   - Commit only the structure report (masks and bands, no value, date or device name), with the line "I reviewed the report…".
   - Then set `APPLE_ASSUMPTIONS.verified` from the report, in a reviewed PR.
7. **WebKit on a computer (Safari, macOS).** Repeat steps 1, 3 and 4 at desktop width. CI covers Playwright WebKit, not Safari.

Owners:
- Steps 1–5 and 7: a person with an iPhone and a Mac, with OWNER approval to record the result.
- Step 6: OWNER.
- The 2 GB and 8 GB limits stay proposals until step 2 and the #30 report support them; that decision is OWNER's (#26).

## Still pending (real devices)
- **G4, manual iPhone run.** The 1.5 GB synthetic file in Safari on a real iPhone: worker memory, completion time, and whether the page survives backgrounding. It needs a person with a device and has not been run.
- **WebKit or Safari on a computer.** CI runs Chromium only.
- **Structure report from a real export (#30, REL-209a, owner).** It confirms the file layout, the field names and typical sizes. Until then the parser's assumptions are the ones listed in `APPLE_ASSUMPTIONS`.
- **Mounting in `/make/` (S03).** The module contract is the worker messages `index` and `extract`, with `progress` and `error` (codes only) coming back.
