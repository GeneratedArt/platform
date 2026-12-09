// REL-209b (#75): the Apple export parser on synthetic archives from the REL-209a generator
// (scripts/fixtures/apple-export-fixture.mjs). Archives are written to a temp dir and removed;
// nothing is committed. The layout is the generator's (grade B/C) until #30's owner report.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync, openAsBlob, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { apiDir } from "./helpers/d1.mjs";

const repo = join(apiDir, "..", "..");
const G = await import(join(repo, "scripts/fixtures/apple-export-fixture.mjs"));
const A = await bundleClient({
  "client/import/apple/parse": ["indexExport", "extractHeartRate", "sleepState", "appleTime", "tagScanner", "APPLE_ASSUMPTIONS"],
  "client/import/apple/zip": ["readDirectory", "mainEntry", "AppleError"],
  "client/import/apple/limits": ["appleEntryState", "APPLE_LIMITS", "APPLE_COPY", "INFLIGHT_KEY"],
});

const dir = mkdtempSync(join(tmpdir(), "apple-parse-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let k = 0;
async function archive(entries, o = {}) {
  const p = join(dir, `a${k++}.zip`);
  await G.writeZip(p, entries, o);
  return { path: p, blob: await openAsBlob(p) };
}
const xmlText = (opts) => [...G.exportXml(opts)].join("");
const withXml = (xml) => [{ name: "apple_health_export/", dir: true }, { name: "apple_health_export/export.xml", data: xml }, { name: "apple_health_export/export_cda.xml", data: "<x/>" }];
const code = (c) => (e) => e instanceof A.AppleError && e.code === c;

const OPTS = { records: 600, sentinels: true };
const NOW = Date.parse(G.SENTINELS.date + "T08:00:00Z") / 1000;
const RECENT = NOW - 7 * 86400, OLD = NOW - 400 * 86400, W_RECENT = RECENT + 3 * 3600;

test("index: one night from the sleep records, two workouts with boundaries and offsets; heart rate only counted", async () => {
  for (const o of [{}, { zip64: true }, { store: true }]) {
    const { blob } = await archive(G.defaultEntries(OPTS), o);
    const ix = await A.indexExport(blob);
    const nights = ix.windows.filter((w) => w.kind === "night");
    const workouts = ix.windows.filter((w) => w.kind === "workout");
    assert.equal(nights.length, 1);
    assert.deepEqual([nights[0].start, nights[0].end, nights[0].offset_start, nights[0].offset_end], [RECENT, RECENT + 1800, 3600, 3600]);
    // Seven sleep records of 30 min: unspecified and legacy asleep both map to asleep_unspecified.
    assert.deepEqual(nights[0].sleep, { in_bed: 1800, core: 1800, deep: 1800, rem: 1800, awake: 1800, asleep_unspecified: 3600 });
    assert.deepEqual(workouts.map((w) => [w.id, w.start, w.end, w.offset_start, w.activity]), [["w1", OLD, OLD + 1800, 3600, "running"], ["w2", W_RECENT, W_RECENT + 1800, 3600, "running"]]);
    assert.equal(ix.sleep_records, 7);
    assert.equal(ix.heart_rate_records, 600 + 360 + 30);
    const s = JSON.stringify(ix);
    for (const v of [G.SENTINELS.source, G.SENTINELS.device, G.SENTINELS.freeText, G.SENTINELS.value]) assert.ok(!s.includes(v), `index carries ${v}`);
  }
});

test("extract: the window's heart rate equals the generator's records, time-sorted, with offsets", async () => {
  const xml = xmlText(OPTS);
  const { blob } = await archive(withXml(xml));
  const ix = await A.indexExport(blob);
  const w = ix.windows.find((x) => x.id === "w2");
  const got = await A.extractHeartRate(blob, w);
  // Independent expectation: every HR record of the generated text whose start is in the window.
  const exp = [];
  for (const m of xml.matchAll(/<Record type="HKQuantityTypeIdentifierHeartRate"[^>]*?startDate="([^"]+)"[^>]*?value="([^"]+)"/g)) {
    const t = A.appleTime(m[1]);
    if (t.t >= w.start && t.t <= w.end) exp.push([t.t, Number(m[2]), t.offset]);
  }
  exp.sort((a, b) => a[0] - b[0]);
  assert.ok(exp.length >= 360);
  assert.equal(got.n, exp.length);
  assert.deepEqual(Array.from({ length: got.n }, (_, i) => [got.t[i], got.v[i], got.offset[i]]), exp);
});

test("sleep values and Apple times", () => {
  assert.equal(A.sleepState("HKCategoryValueSleepAnalysisAsleepUnspecified"), "asleep_unspecified");
  assert.equal(A.sleepState("HKCategoryValueSleepAnalysisAsleep"), "asleep_unspecified", "legacy value");
  assert.equal(A.sleepState("HKCategoryValueSleepAnalysisAsleepREM"), "rem");
  assert.equal(A.sleepState("HKCategoryValueSleepAnalysisSomethingNew"), null);
  assert.deepEqual(A.appleTime("2027-03-28 03:00:00 +0200"), { t: Date.UTC(2027, 2, 28, 1) / 1000, offset: 7200 });
  assert.deepEqual(A.appleTime("2027-03-28 03:00:00 -0530"), { t: Date.UTC(2027, 2, 28, 8, 30) / 1000, offset: -19800 });
  assert.equal(A.appleTime("2027-03-28T03:00:00Z"), null);
  assert.equal(A.APPLE_ASSUMPTIONS.verified, false, "flips only with the owner's #30 report");
});

test("a malformed inline DTD still parses (the subset is skipped whole)", async () => {
  const xml = xmlText(OPTS).replace(/<!DOCTYPE HealthData \[[\s\S]*?\]>/, `<!DOCTYPE HealthData [\n<!ATTLIST Record type CDATA #REQUIRED\n<!ELEMENT broken ( >\n<!ATTLIST ExportDate value CDATA "unterminated>\n]>`);
  assert.match(xml, /ELEMENT broken/);
  const { blob } = await archive(withXml(xml));
  const ix = await A.indexExport(blob);
  assert.equal(ix.windows.length, 3);
});

test("archive reads: only the end records, the central directory and the main entry's bytes (ZIP64, other entries present)", async () => {
  const { blob } = await archive(G.defaultEntries({ records: 3000 }), { zip64: true });
  const { entries } = await A.readDirectory(blob);
  const main = A.mainEntry(entries);
  const others = entries.filter((e) => !e.dir && e !== main);
  assert.ok(others.some((e) => /cda/.test(e.name)) && others.some((e) => /workout-routes\//.test(e.name)) && others.some((e) => /electrocardiograms\//.test(e.name)));
  const ranges = [];
  const orig = Blob.prototype.slice;
  Blob.prototype.slice = function (s = 0, e = this.size) { if (this.size === blob.size) ranges.push([s, e]); return orig.call(this, s, e); };
  try { await A.indexExport(blob); } finally { Blob.prototype.slice = orig; }
  // Every other entry's local header and data, by its directory offset and the next entry's offset.
  const sorted = entries.filter((e) => !e.dir).sort((a, b) => a.offset - b.offset);
  const cdStart = Math.min(...ranges.filter(([s, e]) => e - s > 42 && s > main.offset + main.csize).map(([s]) => s));
  for (const o of others) {
    const i = sorted.indexOf(o);
    const end = i + 1 < sorted.length ? sorted[i + 1].offset : cdStart;
    for (const [s, e] of ranges) assert.ok(e <= o.offset || s >= end, `read [${s}, ${e}) overlaps ${o.name.replace(/\d/g, "#")}`);
  }
  assert.ok(ranges.length <= 6, `${ranges.length} reads`);
});

test("errors: no main entry and a cut-off archive are unreadable; no heart rate or sleep is nosignal", async () => {
  const noMain = await archive([{ name: "apple_health_export/", dir: true }, { name: "apple_health_export/export_cda.xml", data: "<x/>" }]);
  await assert.rejects(A.indexExport(noMain.blob), code("unreadable"));
  const full = await archive(G.defaultEntries(OPTS));
  const bytes = readFileSync(full.path);
  for (const cut of [Math.floor(bytes.length * 0.6), bytes.length - 10]) {
    const p = join(dir, `cut${cut}.zip`);
    writeFileSync(p, bytes.subarray(0, cut));
    await assert.rejects(A.indexExport(await openAsBlob(p)), code("unreadable"), `cut at ${cut}`);
  }
  // A whole archive whose export.xml stops before </HealthData>.
  const xml = xmlText(OPTS);
  const half = await archive(withXml(xml.slice(0, Math.floor(xml.length / 2))));
  await assert.rejects(A.indexExport(half.blob), code("unreadable"));
  const none = await archive(withXml(`<?xml version="1.0"?>\n<HealthData locale="en_GB">\n <Record type="HKQuantityTypeIdentifierBodyMass" unit="kg" value="70" startDate="2030-01-01 08:00:00 +0100" endDate="2030-01-01 08:00:00 +0100"/>\n</HealthData>\n`));
  await assert.rejects(A.indexExport(none.blob), code("nosignal"));
  const notZip = join(dir, "plain.zip");
  writeFileSync(notZip, "not a zip at all, just text");
  await assert.rejects(A.indexExport(await openAsBlob(notZip)), code("unreadable"));
});

test("cancel: an aborted signal stops the read with cancelled", async () => {
  const { blob } = await archive(G.defaultEntries({ records: 20000 }));
  const sig = { aborted: false };
  await assert.rejects(A.indexExport(blob, { signal: sig, onProgress: () => { sig.aborted = true; } }), code("cancelled"));
});

test("too large: applelarge at once over the phone limit, and after a reload that found the in-flight marker", () => {
  assert.equal(A.appleEntryState({ size: A.APPLE_LIMITS.phone + 1, phone: true, inflight: null }), "applelarge");
  assert.equal(A.appleEntryState({ size: A.APPLE_LIMITS.phone + 1, phone: false, inflight: null }), "ready");
  assert.equal(A.appleEntryState({ size: 1000, phone: true, inflight: "1" }), "applelarge");
  assert.equal(A.appleEntryState({ size: 1000, phone: true, inflight: null }), "ready");
  assert.equal(A.INFLIGHT_KEY, "ga.apple.inflight");
  assert.match(A.APPLE_COPY.applelarge.body(true), /On a phone we read exports up to 2 GB\. Nothing was uploaded/);
  for (const s of Object.values(A.APPLE_COPY)) assert.ok(s.actions.length >= 1);
});

export function wholeReads(src) {
  const out = [];
  const banned = [/\.text\s*\(\s*\)/, /\barrayBuffer\s*\(\s*\)/, /readAsText|readAsArrayBuffer|readAsDataURL|readAsBinaryString/, /\bDOMParser\b/];
  const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  for (const re of banned) for (const m of code.matchAll(new RegExp(re.source, "g"))) {
    if (re.source.includes("arrayBuffer") && /\.slice\([^)]*\)\s*\.\s*$/.test(code.slice(Math.max(0, m.index - 80), m.index))) continue;
    out.push(m[0]);
  }
  return out;
}

test("static rule: the scan catches each banned call and allows a bounded slice", () => {
  assert.deepEqual(wholeReads("await file.text();"), [".text()"]);
  assert.deepEqual(wholeReads("await file.arrayBuffer();"), ["arrayBuffer()"]);
  assert.deepEqual(wholeReads("r.readAsText(f)"), ["readAsText"]);
  assert.deepEqual(wholeReads("new DOMParser()"), ["DOMParser"]);
  assert.deepEqual(wholeReads("await blob.slice(a, b).arrayBuffer();"), []);
  assert.deepEqual(wholeReads("// file.text() in a comment"), []);
});

test("static rule: no whole-file read under client/import/apple/", () => {
  const root = join(apiDir, "client/import/apple");
  const files = readdirSync(root).filter((f) => statSync(join(root, f)).isFile());
  assert.ok(files.length >= 3);
  for (const f of files) assert.deepEqual(wholeReads(readFileSync(join(root, f), "utf8")), [], `${relative(apiDir, join(root, f))} reads a whole file`);
});
