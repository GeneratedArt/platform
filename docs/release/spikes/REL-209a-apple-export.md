# REL-209a (#30): Apple Health export structure check

Status: **tooling ready, owner run not done.** Nothing in this document comes from a real export yet. The decision section stays empty until the owner has run the check on their own phone.

Never send, attach, upload or commit a Health export, or any extract of one, to GitHub, chat, email or a ticket. The only thing that leaves the owner's devices is the structure report, and only after the owner has read it. CI fails if an archive or `export.xml` is tracked (`scripts/check_no_health_exports.mjs`).

## What is ready

| Piece | Where | Evidence |
|---|---|---|
| Offline inspector, one self-contained file | `tools/apple-export-inspector/index.html` | Its CSP is `default-src 'none'` with `connect-src 'none'`. No external resource. |
| Synthetic archive generator (layout as reported by third parties, values generated, sentinels planted) | `scripts/fixtures/apple-export-fixture.mjs` | Writes deflate, store and zip64 archives. Output is never committed. |
| Report lint (no numbers, dates, names or free text except the owner's notes and the iOS version) | `scripts/lib/apple-structure.mjs` | `scripts/test/apple-inspector.test.mjs` |
| Report schema | `docs/release/schemas/apple-export-structure.schema.json` | Same rules as the lint. |
| Example report from a synthetic archive (shape only) | `docs/release/spikes/apple-export-structure.synthetic.json` | `"source": "synthetic"` |
| Browser acceptance (Chromium): sentinels, offline with zero requests, heap bound, Cancel within 1 s | `scripts/test/apple-inspector.browser.test.mjs` | Run results are in PR. |

**REL-209b (#75) depends on this report.** Its parser (`workers/api/client/import/apple/`) is built to the synthetic layout below. The names it relies on are listed in `APPLE_ASSUMPTIONS` in `parse.ts`, with `verified: false`. When the owner's report lands, compare it with that list. Only then may `verified` become `true`.

The synthetic layout (`apple_health_export/export.xml`, `export_cda.xml`, `workout-routes/`, `electrocardiograms/`) comes from third-party reports (grade B/C). The inspector does not depend on it. It reports whatever the archive holds, as masked patterns.

## Owner-only verification step

Only the owner does this, on their own phone and data. Nobody else should be asked for an export.

1. **Prepare (computer).** Copy `tools/apple-export-inspector/index.html` to the phone, for example with AirDrop to Files. There are two other options. One is to serve the folder from your own computer on your home network (`python3 -m http.server --bind <your LAN address> 8000` in `tools/apple-export-inspector/`) and open it in Safari on the phone. The other is to run the inspector on a computer after moving the export there yourself.
2. **Make the export (phone).** Health app → your profile picture → *Export All Health Data*. Note how long it takes (band only) and the iOS version (Settings → General → About). If the menu is missing or named differently, write down exactly what you see. That is a finding.
3. **Go offline (phone).** Switch on aeroplane mode before you open the inspector page.
4. **Inspect.** Open the page, choose `export.zip` from Files, and press *Inspect structure*. Fill in the iOS version, the duration band and where it ran. If it stops, record the stage it shows (`zip_directory` or `export_xml`) and whether the tab reloaded.
5. **Read the report yourself.** Check that it holds no measured value, no date or time, no source or device name and nothing you wrote, apart from your own notes. If you find one, do not share the report. Report only the field name on #30.
6. **Share the report only.** Save it as `apple-export-structure.json` and send it to whoever commits it as `docs/release/spikes/apple-export-structure.json`. The committer runs `node --test scripts/test/apple-inspector.test.mjs` and `node -e "import('./scripts/lib/apple-structure.mjs').then(m=>console.log(m.lintFile('docs/release/spikes/apple-export-structure.json')))"`. The output must be `[]`.
7. **Delete the export** from Files and from any computer you moved it to, if you do not want to keep it.
8. **Sign the run record below.**

### Owner run record (to be filled by the owner)

| Field | Value |
|---|---|
| iOS version | _pending_ |
| Export menu present and its exact label | _pending_ |
| Export duration band | _pending_ |
| Archive size band | _pending_ |
| Inspector outcome on the phone (completed / stopped at stage / tab reloaded) | _pending_ |
| Inspector outcome on a computer, if also run | _pending_ |
| Statement | `I reviewed the report; it contains no values, dates or device names`: _name, date pending_ |

## Shortcuts single-window route: checklist

The goal is to learn whether a Shortcut can hand the web page one window, for example one night of heart rate, as a small file instead of the whole export. Everything here is grade C until the owner tries it. Record what the device shows, not what this list expects.

| # | Question | Record |
|---|---|---|
| S1 | Name of the Health action in Shortcuts, exactly as shown (expected something like *Find Health Samples*) | _pending_ |
| S2 | Filter fields offered: type, start date, end date, source, sort and limit | _pending_ |
| S3 | Can it select heart rate for one night (e.g. start is after 22:00 yesterday, end is before 08:00 today)? | _pending_ |
| S4 | Output: which actions turn the samples into text or a file (e.g. *Get Details of Health Sample*, *Combine Text*, *Save File*), and which fields each sample exposes (value, unit, start, end, source) | _pending_ |
| S5 | Output format the route can produce: CSV with a header `start,end,value,unit`? Does it include the UTC offset? | _pending_ |
| S6 | Limits met: sample count cap, time taken for one night, any truncation | _pending_ |
| S7 | Sleep stages: can sleep analysis samples be read with their category value? | _pending_ |
| S8 | How a shortcut is shared: iCloud link, file, or *Add Shortcut* from a link; any "untrusted shortcut" setting needed on the current iOS | _pending_ |
| S9 | Permission prompts shown (Health read per type, Files, and so on), with their wording | _pending_ |
| S10 | Does the produced file import on `/make/` today? This needs REL-208 (#51). Until it lands, record only the file's header and row count band | _pending_ |
| Verdict | Viable / not viable as a single-window import, with reasons | _pending_ |

Do not share the produced file itself. Share only the header line and a row-count band.

## Decision (after the owner run; owner, recorded in REL-004b #26)

- Path REL-209b (#75) builds: full export / Shortcut file / both. _Pending._
- Size limits to state: on a computer _pending_, on a phone _pending_. The inspector's heap measurements below are the input.
- Handling of `asleepUnspecified` and legacy `asleep`: _pending_. The proposal is to treat both as one "asleep (stage not given)" class, never as a specific stage.
- Wording constraint, flagged for REL-004c (#27): "Import an export from the Health app". Never "Apple Health data", and no "Works with Apple Health" badge.

## Measurements from synthetic archives (Chromium, desktop, CI session)

See the PR for this issue. Heap is the page's peak `Runtime.getHeapUsage.usedSize`, sampled every 200 ms.
