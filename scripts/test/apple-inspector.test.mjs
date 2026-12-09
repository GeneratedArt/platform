// REL-209a (#30): the offline inspector's core, run in Node on synthetic archives built here.
// The archives are generated in a temp directory and deleted; nothing is committed.
import assert from "node:assert/strict";
import { mkdtempSync, openAsBlob, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { SENTINELS, writeAppleFixture, writeZip, exportXml } from "../fixtures/apple-export-fixture.mjs";
import { lintStructureReport, loadInspectorCore, lintFile } from "../lib/apple-structure.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const html = join(root, "tools/apple-export-inspector/index.html");
const core = loadInspectorCore(html);
const tmp = mkdtempSync(join(tmpdir(), "ga-apple-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

async function inspect(opts = {}, inspectOpts = {}) {
  const p = join(tmp, `f${Math.random().toString(36).slice(2)}.zip`);
  await writeAppleFixture(p, opts);
  return core.inspectArchive(await openAsBlob(p), { source: "synthetic", ...inspectOpts });
}

test("privacy: the report holds no sentinel value, date, source, device or free text", async () => {
  const r = await inspect({ records: 3000 });
  const s = JSON.stringify(r);
  for (const v of Object.values(SENTINELS)) assert.ok(!s.includes(v), `sentinel ${v} leaked`);
  assert.ok(!/2031|173|0\.97|41\.5/.test(s));
  assert.deepEqual(lintStructureReport(r), []);
});

test("structure: masks, bands, allow-listed types, sleep values, HRV children, offsets, density", async () => {
  const r = await inspect({ records: 3000 });
  const x = r.main_xml;
  assert.equal(r.run.completed, true);
  assert.deepEqual(x.time_format_masks, ["9999-99-99 99:99:99 +9999"]);
  assert.equal(x.root_element, "HealthData");
  assert.equal(x.inline_dtd_present, true);
  assert.equal(x.record_types.heart_rate.count_band, "1k-9k");
  assert.deepEqual(x.record_types.heart_rate.units, ["count/min"]);
  assert.ok(x.sleep_category_values.includes("HKCategoryValueSleepAnalysisAsleepUnspecified"));
  assert.ok(x.sleep_category_values.includes("HKCategoryValueSleepAnalysisAsleep"));
  assert.deepEqual(x.hrv_child_elements, ["HeartRateVariabilityMetadataList", "InstantaneousBeatsPerMinute"]);
  assert.equal(x.multiple_utc_offsets, true);
  assert.equal(x.other_record_types.distinct_count_band, "1-9");
  assert.ok(!JSON.stringify(x).includes("BodyMass") && !JSON.stringify(x).includes("Mindful"), "non-allow-listed types are never named");
  assert.equal(x.workout_hr_density.computed, true);
  assert.equal(x.workout_hr_density.differs, true);
  for (const e of r.archive.entries) assert.ok(!/[0-8]/.test(e.pattern) && !/[ap]m\./.test(e.pattern), e.pattern);
  assert.equal(r.archive.cda_xml_present, true);
  assert.equal(r.archive.zip64, false);
});

test("zip64 and stored (uncompressed) archives are read", async () => {
  const a = await inspect({ records: 500, zip64: true });
  assert.equal(a.archive.zip64, true);
  assert.equal(a.run.completed, true);
  const b = await inspect({ records: 500, store: true });
  assert.deepEqual(b.archive.compression_methods, ["store"]);
  assert.equal(b.main_xml.record_types.heart_rate.present, true);
});

test("scanner: feeding the XML one small chunk at a time gives the same result as one chunk", () => {
  const xml = [...exportXml({ records: 300 })].join("");
  const one = core.makeXmlAnalyzer({ maxMinuteKeys: 1e6 });
  one.push(xml);
  const many = core.makeXmlAnalyzer({ maxMinuteKeys: 1e6 });
  for (let i = 0; i < xml.length; i += 7) many.push(xml.slice(i, i + 7));
  assert.deepEqual(many.result(), one.result());
});

test("cancel: an aborted signal stops processing with code cancelled", async () => {
  const p = join(tmp, "cancel.zip");
  await writeAppleFixture(p, { records: 60000 });
  const ctl = new AbortController();
  const t0 = Date.now();
  const run = core.inspectArchive(await openAsBlob(p), { signal: ctl.signal, onProgress: (d, t, stage) => { if (stage === "export_xml" && d > 0) ctl.abort(); } });
  await assert.rejects(run, (e) => e.code === "cancelled");
  assert.ok(Date.now() - t0 < 5000);
});

test("not a zip, and a zip without export.xml, give typed outcomes", async () => {
  await assert.rejects(core.inspectArchive(new Blob(["hello, not a zip at all"])), (e) => e.code === "not_zip");
  const p = join(tmp, "noxml.zip");
  await writeZip(p, [{ name: "something/readme.txt", data: "x" }]);
  const r = await core.inspectArchive(await openAsBlob(p));
  assert.equal(r.run.completed, false);
  assert.equal(r.run.error_code, "no_export_xml");
});

test("entry names: personal-looking or capitalised names are replaced, digits masked", () => {
  assert.equal(core.entryPattern("apple_health_export/workout-routes/route_2024-01-02_7.12pm.gpx"), "apple_health_export/workout-routes/route_9999-99-99_9.99xm.gpx");
  assert.equal(core.entryPattern("Jane Doe export/Jane's Watch.xml"), "(other name)/(other name).xml");
});

test("lint: a date-like or number-like string anywhere except the masks fails", async () => {
  const r = await inspect({ records: 200 });
  const variants = [
    (x) => (x.main_xml.elements[0].attributes.push("2031-02-03")),
    (x) => (x.archive.entries[0].pattern = "apple_health_export/route_2031-02-03.gpx"),
    (x) => (x.main_xml.record_types.heart_rate.units = ["173.31"]),
    (x) => (x.main_xml.count = 42),
    (x) => (x.main_xml.sleep_category_values.push("SENTINEL-WATCH")),
    (x) => (x.main_xml.time_format_masks.push("2031-02-03 01:02:03 +0100")),
    (x) => (x.owner_context = { ios_version: "27.1 on Jane's phone" }),
  ];
  for (const [i, mutate] of variants.entries()) {
    const copy = structuredClone(r);
    mutate(copy);
    assert.notDeepEqual(lintStructureReport(copy), [], `variant ${i} should fail`);
  }
  const ok = structuredClone(r);
  ok.owner_context = { ios_version: "27.1", export_duration_band: "5-15 min", ran_on: "phone", notes_by_owner: "Took a while; phone stayed unlocked." };
  assert.deepEqual(lintStructureReport(ok), []);
});

test("committed reports pass the lint; no owner report is committed yet", () => {
  assert.deepEqual(lintFile(join(root, "docs/release/spikes/apple-export-structure.synthetic.json")), []);
  const s = JSON.parse(readFileSync(join(root, "docs/release/spikes/apple-export-structure.synthetic.json"), "utf8"));
  assert.equal(s.source, "synthetic");
});

test("tool: one self-contained file whose CSP forbids every connection", () => {
  const h = readFileSync(html, "utf8");
  assert.match(h, /connect-src 'none'/);
  assert.match(h, /default-src 'none'/);
  // Checked on the raw file (comments included): no script or stylesheet by URL, no absolute URL at all.
  assert.ok(!/<script[^>]+src=|<link[^>]+href=|https?:\/\//.test(h), "no external resource");
});
