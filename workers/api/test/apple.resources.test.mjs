// REL-209b (#75, #51): malformed fields, rerun and resources for the Apple export parser, on
// synthetic archives only (scripts/fixtures/apple-export-fixture.mjs and hand-written XML). Nothing
// is committed; archives live in a temp dir. Prints APPLE-RESOURCES lines for the PR record.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync, openAsBlob, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { apiDir } from "./helpers/d1.mjs";
import { chunkedBlob } from "./fixtures/apple-chunks.mjs";

const G = await import(join(apiDir, "..", "..", "scripts/fixtures/apple-export-fixture.mjs"));
const A = await bundleClient({
  "client/import/apple/parse": ["indexExport", "extractHeartRate", "appleTime", "attr", "HR_UNIT"],
  "client/import/apple/zip": ["AppleError", "readDirectory", "mainEntry"],
});
const dir = mkdtempSync(join(tmpdir(), "apple-res-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let k = 0;
async function zipOf(xml, o = {}) {
  const p = join(dir, `r${k++}.zip`);
  await G.writeZip(p, [{ name: "apple_health_export/", dir: true }, { name: "apple_health_export/export.xml", data: xml }], o);
  return { path: p, blob: await openAsBlob(p) };
}
const code = (c) => (e) => e instanceof A.AppleError && e.code === c;
const hr = (r) => ({ n: r.n, t: Array.from(r.t), v: Array.from(r.v), o: Array.from(r.offset) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The real Blob, with its ranged stream() counted: reads, bytes, cancel, reads after cancel. Nothing buffered. */
function countedBlob(blob) {
  const state = { streams: 0, pulls: 0, bytes: 0, cancelled: false, pullsAfterCancel: 0 };
  const view = (a, b) => ({
    size: b - a,
    arrayBuffer: () => blob.slice(a, b).arrayBuffer(),
    slice: (s = 0, e = b - a) => view(a + s, a + Math.min(e, b - a)),
    stream() {
      state.streams++;
      const src = blob.slice(a, b).stream().getReader();
      return new ReadableStream({
        async pull(ctl) {
          if (state.cancelled) state.pullsAfterCancel++;
          const { value, done } = await src.read();
          if (done) { ctl.close(); return; }
          state.pulls++; state.bytes += value.byteLength;
          ctl.enqueue(value);
        },
        cancel() { state.cancelled = true; return src.cancel(); },
      }, { highWaterMark: 0 });
    },
  });
  return { blob: view(0, blob.size), state, reset() { Object.assign(state, { streams: 0, pulls: 0, bytes: 0, cancelled: false, pullsAfterCancel: 0 }); } };
}

const HR = "HKQuantityTypeIdentifierHeartRate";
const SLEEP = "HKCategoryTypeIdentifierSleepAnalysis";
// A synthetic night, 2030-01-01 23:00 to 2030-01-02 01:00 at +0100.
const D = (hms, day = "01") => `2030-01-${day} ${hms} +0100`;
const START = Date.UTC(2030, 0, 1, 22, 0, 0) / 1000;

/** One night of two sleep records, 4 good heart-rate readings, and one bad field per other record. */
const GOOD = [["23:10:00", "61"], ["23:40:00", "58.5"], ["00:20:00", "55", "02"], ["00:50:00", "57", "02"]];
const BAD_HR = [
  ["value missing", `startDate="${D("23:15:00")}"`],
  ["value empty", `startDate="${D("23:16:00")}" value=""`],
  ["value blank", `startDate="${D("23:17:00")}" value="  "`],
  ["value text", `startDate="${D("23:18:00")}" value="fast"`],
  ["value NaN", `startDate="${D("23:19:00")}" value="NaN"`],
  ["value Infinity", `startDate="${D("23:20:00")}" value="Infinity"`],
  ["value hex", `startDate="${D("23:21:00")}" value="0x3C"`],
  ["value exponent", `startDate="${D("23:22:00")}" value="6e1"`],
  ["value negative", `startDate="${D("23:23:00")}" value="-60"`],
  ["value with unit", `startDate="${D("23:24:00")}" value="60 bpm"`],
  ["startDate missing", `value="60"`],
  ["startDate empty", `startDate="" value="60"`],
  ["startDate ISO form", `startDate="2030-01-01T23:25:00+0100" value="60"`],
  ["startDate no offset", `startDate="2030-01-01 23:26:00" value="60"`],
  ["month 13", `startDate="2030-13-01 23:27:00 +0100" value="60"`],
  ["31 February", `startDate="2030-02-31 23:28:00 +0100" value="60"`],
  ["hour 24", `startDate="2030-01-01 24:00:00 +0100" value="60"`],
  ["minute 60", `startDate="2030-01-01 23:60:00 +0100" value="60"`],
  ["second 60", `startDate="2030-01-01 23:29:60 +0100" value="60"`],
  ["offset +2500", `startDate="2030-01-01 23:30:00 +2500" value="60"`],
  ["offset minutes 75", `startDate="2030-01-01 23:31:00 +0175" value="60"`],
  ["type misspelt", `startDate="${D("23:32:00")}" value="60"`, "HKQuantityTypeIdentifierHeartrate"],
  // Units, each with a good time and value, so a unit failure is tested on its own (S04 item 56).
  ["unit count/s", `startDate="${D("23:33:00")}" value="1"`, undefined, "count/s"],
  ["unit missing", `startDate="${D("23:34:00")}" value="60"`, undefined, null],
  ["unit empty", `startDate="${D("23:35:00")}" value="60"`, undefined, ""],
];
const BAD_SLEEP = [
  ["sleep value unknown", `startDate="${D("23:00:00")}" endDate="${D("23:30:00")}" value="HKCategoryValueSleepAnalysisDozing"`],
  ["sleep end before start", `startDate="${D("23:30:00")}" endDate="${D("23:00:00")}" value="HKCategoryValueSleepAnalysisAsleepDeep"`],
  ["sleep month 13", `startDate="2030-13-01 23:00:00 +0100" endDate="${D("23:30:00")}" value="HKCategoryValueSleepAnalysisAsleepDeep"`],
  ["sleep endDate missing", `startDate="${D("23:00:00")}" value="HKCategoryValueSleepAnalysisAsleepDeep"`],
];
const BAD_WORKOUT = [
  ["workout 31 February", `startDate="2030-02-31 10:00:00 +0100" endDate="2030-02-31 10:30:00 +0100"`],
  ["workout zero length", `startDate="${D("10:00:00", "03")}" endDate="${D("10:00:00", "03")}"`],
];
function malformedXml({ bad = true } = {}) {
  let x = `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_GB">\n <ExportDate value="${D("09:00:00", "05")}"/>\n`;
  x += `  <Record type="${SLEEP}" sourceName="Synthetic" startDate="${D("23:00:00")}" endDate="${D("00:00:00", "02")}" value="HKCategoryValueSleepAnalysisAsleepCore"/>\n`;
  x += `  <Record type="${SLEEP}" sourceName="Synthetic" startDate="${D("00:00:00", "02")}" endDate="${D("01:00:00", "02")}" value="HKCategoryValueSleepAnalysisAsleepREM"/>\n`;
  for (const [hms, v, day] of GOOD) x += `  <Record type="${HR}" sourceName="Synthetic" unit="count/min" startDate="${D(hms, day)}" endDate="${D(hms, day)}" value="${v}"/>\n`;
  if (bad) {
    for (const [, a, type, unit = "count/min"] of BAD_HR) x += `  <Record type="${type ?? HR}" sourceName="Synthetic"${unit === null ? "" : ` unit="${unit}"`} ${a}/>\n`;
    for (const [, a] of BAD_SLEEP) x += `  <Record type="${SLEEP}" sourceName="Synthetic" ${a}/>\n`;
    for (const [, a] of BAD_WORKOUT) x += `  <Workout workoutActivityType="HKWorkoutActivityTypeRunning" sourceName="Synthetic" ${a}/>\n`;
  }
  x += `  <Workout workoutActivityType="HKWorkoutActivityTypeRunning" sourceName="Synthetic" startDate="${D("10:00:00", "03")}" endDate="${D("10:30:00", "03")}"/>\n`;
  return x + `</HealthData>\n`;
}

test("appleTime: only real calendar times in Health's form; impossible fields are null, not rolled over", () => {
  assert.deepEqual(A.appleTime("2030-01-01 23:10:00 +0100"), { t: START + 600, offset: 3600 });
  assert.deepEqual(A.appleTime("2030-01-01 23:10:00 -0530"), { t: Date.UTC(2030, 0, 2, 4, 40) / 1000, offset: -19800 });
  assert.deepEqual(A.appleTime("2028-02-29 12:00:00 +0000"), { t: Date.UTC(2028, 1, 29, 12) / 1000, offset: 0 }, "a leap day is real");
  for (const s of ["2030-13-01 00:00:00 +0100", "2030-00-10 00:00:00 +0100", "2030-02-31 00:00:00 +0100", "2029-02-29 00:00:00 +0100",
    "2030-01-00 00:00:00 +0100", "2030-01-01 24:00:00 +0100", "2030-01-01 23:60:00 +0100", "2030-01-01 23:59:60 +0100",
    "2030-01-01 23:00:00 +2500", "2030-01-01 23:00:00 +0175", "2030-01-01T23:00:00+0100", "2030-01-01 23:00:00", ""]) {
    assert.equal(A.appleTime(s), null, s);
  }
});

test("attributes as XML allows them: either quote, any whitespace, spaces around =; a name inside a value is not an attribute", () => {
  assert.equal(A.HR_UNIT, "count/min");
  const a = ` type="HR" sourceName='Ann unit="count/s"'\n\tunit = 'count/min'  value="6\'1" `;
  assert.equal(A.attr(a, "unit"), "count/min", "not the text inside sourceName");
  assert.equal(A.attr(a, "sourceName"), `Ann unit="count/s"`);
  assert.equal(A.attr(a, "value"), "6'1", "the other quote inside a value is text");
  assert.equal(A.attr(a, "type"), "HR");
  assert.equal(A.attr(a, "name"), null);
  assert.equal(A.attr(` value=""`, "value"), "");
  assert.equal(A.attr(` value="cut`, "value"), null, "an unclosed value is no value");
  assert.equal(A.attr(` xunit="count/min"`, "unit"), null, "whole names only");
});

test("malformed fields: each bad record is skipped, the good ones are kept exactly, at every read size and on rerun", async () => {
  const clean = await zipOf(malformedXml({ bad: false }));
  const dirty = await zipOf(malformedXml());
  const dirtyStored = await zipOf(malformedXml(), { store: true });
  const ixClean = await A.indexExport(clean.blob);
  const ix = await A.indexExport(dirty.blob);
  // The bad records change nothing but the count of heart-rate records seen (a count, not values).
  assert.deepEqual(ix.windows, ixClean.windows);
  assert.equal(ix.sleep_records, 2);
  // Counted: right type and unit, whatever the time or value. Not counted: the misspelt type and the three bad units.
  assert.equal(ix.heart_rate_records, GOOD.length + BAD_HR.filter(([, , type, unit = "count/min"]) => !type && unit === "count/min").length);
  const night = ix.windows.find((w) => w.kind === "night");
  assert.deepEqual(night.sleep, { core: 3600, rem: 3600 });
  assert.equal(ix.windows.filter((w) => w.kind === "workout").length, 1);
  const want = { n: 4, t: GOOD.map(([h, , d]) => A.appleTime(D(h, d)).t), v: [61, 58.5, 55, 57], o: [3600, 3600, 3600, 3600] };
  const got = hr(await A.extractHeartRate(dirty.blob, night));
  assert.deepEqual(got, want, "no 0 bpm from a missing or empty value, no reading from a rolled-over date");
  // Malformed fields split across reads, stored and deflated: same answer.
  for (const [name, src] of [["deflated", dirty.blob], ["stored", dirtyStored.blob]]) {
    for (const c of [1, 3, 7, 64]) {
      const cb = chunkedBlob(src, c);
      assert.deepEqual(await A.indexExport(cb.blob), ix, `${name} index at ${c}-byte reads`);
      assert.deepEqual(hr(await A.extractHeartRate(cb.blob, night)), want, `${name} extract at ${c}-byte reads`);
    }
  }
  // Rerun: the same file again, a clean file after a dirty one, and the dirty one after that.
  assert.deepEqual(await A.indexExport(dirty.blob), ix);
  assert.deepEqual(hr(await A.extractHeartRate(clean.blob, night)), want);
  assert.deepEqual(hr(await A.extractHeartRate(dirty.blob, night)), want);
  console.log(`APPLE-RESOURCES malformed ${JSON.stringify({ bad_records: BAD_HR.length + BAD_SLEEP.length + BAD_WORKOUT.length, kept_hr: got.n, read_sizes: [1, 3, 7, 64] })}`);
});

test("malformed export after a cancelled run: the cancel leaves nothing behind and the rerun matches", async () => {
  const dirty = await zipOf(malformedXml(), { store: true });
  const ix = await A.indexExport(dirty.blob);
  const night = ix.windows.find((w) => w.kind === "night");
  const want = hr(await A.extractHeartRate(dirty.blob, night));
  const sig = { aborted: false };
  const cb = chunkedBlob(dirty.blob, 64, { onPull: (i) => { if (i === 5) sig.aborted = true; } });
  await assert.rejects(A.extractHeartRate(cb.blob, night, { signal: sig }), code("cancelled"));
  assert.ok(cb.state.cancelled, "the file stream was cancelled");
  assert.equal(cb.state.pullsAfterCancel, 0);
  cb.reset();
  assert.deepEqual(hr(await A.extractHeartRate(cb.blob, night)), want);
});

test("resources: one sequential read of the entry per pass, bounded heap, cancel at half stops reading, rerun equal (stored and deflated)", async () => {
  // A synthetic export of ~96 MB of XML. Big enough that holding the text would show in the heap,
  // small enough for CI. Stored: the parser pulls the file itself. Deflated: through DecompressionStream.
  const XML = 96 * 1024 * 1024;
  const report = [];
  for (const kind of ["stored", "deflated"]) {
    const p = join(dir, `big-${kind}.zip`);
    await G.writeAppleFixture(p, { xmlBytes: XML, sentinels: false, store: kind === "stored" });
    const blob = await openAsBlob(p);
    const { entries } = await A.readDirectory(blob);
    const main = A.mainEntry(entries);
    const out = { kind, zip_bytes: statSync(p).size, xml_bytes: main.usize, entry_bytes: main.csize, passes: [] };
    const full = await A.indexExport(blob);
    const w = full.windows.find((x) => x.kind === "night");

    for (const op of ["index", "extract"]) {
      const cb = countedBlob(blob);
      globalThis.gc?.();
      const base = process.memoryUsage();
      let peakHeap = 0, peakAb = 0, progressCalls = 0, lastBytes = 0, monotone = true;
      const sample = () => { const m = process.memoryUsage(); peakHeap = Math.max(peakHeap, m.heapUsed - base.heapUsed); peakAb = Math.max(peakAb, m.arrayBuffers - base.arrayBuffers); };
      const timer = setInterval(sample, 5);
      const t0 = performance.now();
      const onProgress = (b, total) => { progressCalls++; if (b < lastBytes || total !== main.usize) monotone = false; lastBytes = b; sample(); };
      const r = op === "index" ? await A.indexExport(cb.blob, { onProgress }) : await A.extractHeartRate(cb.blob, w, { onProgress });
      clearInterval(timer); sample();
      out.passes.push({ op, ms: Math.round(performance.now() - t0), streams: cb.state.streams, file_reads: cb.state.pulls, file_bytes: cb.state.bytes, peak_heap_mb: +(peakHeap / 2 ** 20).toFixed(1), peak_array_buffers_mb: +(peakAb / 2 ** 20).toFixed(1), progress_calls: progressCalls, n: op === "extract" ? r.n : r.heart_rate_records });
      assert.equal(cb.state.streams, 1, `${kind} ${op}: the entry is streamed once`);
      assert.equal(cb.state.bytes, main.csize, `${kind} ${op}: every byte of the entry read once, nothing more`);
      assert.ok(monotone && progressCalls > 0, `${kind} ${op}: progress rises against the entry's uncompressed size`);
      // The text is ~96 MB; a parser that held it, or a whole decoded string, would pass 96 MB here.
      assert.ok(peakHeap < 48 * 2 ** 20, `${kind} ${op}: heap rose ${(peakHeap / 2 ** 20).toFixed(1)} MB`);
      assert.ok(peakAb < 48 * 2 ** 20, `${kind} ${op}: array buffers rose ${(peakAb / 2 ** 20).toFixed(1)} MB`);
    }

    // Cancel halfway through the text, then rerun the same Blob.
    const sig = { aborted: false };
    const cb = countedBlob(blob);
    let at = 0, textAtStop = 0;
    await assert.rejects(A.indexExport(cb.blob, { signal: sig, onProgress: (b, total) => { textAtStop = b; if (b > total / 2 && !sig.aborted) { sig.aborted = true; at = b; } } }), code("cancelled"));
    for (let i = 0; i < 50 && !cb.state.cancelled; i++) await new Promise((r) => setTimeout(r, 10));
    out.cancel = { at_xml_byte: at, xml_bytes_at_stop: textAtStop, file_bytes: cb.state.bytes, of: main.csize, stream_cancelled: cb.state.cancelled, reads_after_cancel: cb.state.pullsAfterCancel };
    assert.equal(cb.state.pullsAfterCancel, 0, `${kind}: no read after the cancel`);
    assert.ok(textAtStop < main.usize * 0.75, `${kind}: text stopped near the cancel (${textAtStop}/${main.usize})`);
    if (kind === "stored") {
      assert.ok(cb.state.cancelled, "stored: the file stream itself is cancelled");
      assert.ok(cb.state.bytes < main.csize * 0.75, `stored: stopped at ${cb.state.bytes}/${main.csize} bytes`);
    } else {
      // The compressed entry is small and the pipe reads ahead; either it is cancelled or already fully read.
      assert.ok(cb.state.cancelled || cb.state.bytes === main.csize, "deflated: the source is cancelled or already fully read");
    }
    cb.reset();
    assert.deepEqual(await A.indexExport(cb.blob), full, `${kind}: rerun after cancel gives the same index`);
    out.rerun_equal = true;
    report.push(out);
    rmSync(p);
  }
  console.log(`APPLE-RESOURCES ${JSON.stringify(report)}`);
});
