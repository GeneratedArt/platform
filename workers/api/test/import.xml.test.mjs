// REL-208 (#51): GPX/TCX scanner never reads position (D14).
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleClient } from "./helpers/bundle-client.mjs";
import { hrRuns, T0, toGpx, toTcx, streamOf } from "./fixtures/import/generate.mjs";

const { TrackScanner, XmlError, scanFile, readFile } = await bundleClient({
  "client/import/xml": ["TrackScanner", "XmlError"],
  "client/import/engine": ["scanFile", "readFile"],
});

const rows = hrRuns([{ start: T0, seconds: 600, every: 5 }]);

for (const [name, text, kind] of [["GPX", toGpx(rows), "gpx"], ["TCX", toTcx(rows), "tcx"]]) {
  test(`${name}: heart rate, cadence and time; no latitude, longitude or position anywhere`, async () => {
    const pts = [];
    const sc = new TrackScanner((p) => pts.push(p));
    for (let i = 0; i < text.length; i += 13) sc.push(text.slice(i, i + 13));
    sc.end();
    assert.equal(pts.length, rows.length);
    assert.equal(pts[0].hr, rows[0].hr);
    assert.equal(pts[0].cad, rows[0].cad);
    assert.ok(pts[0].time);
    const s = JSON.stringify(pts);
    for (const bad of ["47.3769", "8.5417", "408", "lat", "lon", "Latitude", "Position"]) assert.ok(!s.includes(bad), `${bad} leaked`);

    const scan = await scanFile(streamOf(text, 997), kind);
    assert.deepEqual(scan.columns.map((c) => c.name), ["time", "heart rate", "cadence"]);
    assert.equal(scan.suggestedValue, 1);
    assert.equal(scan.suggestedTime, 0);
    const r = await readFile(streamOf(text, 997), kind, 1, 0);
    assert.equal(r.n, rows.length);
    assert.equal(r.t[0], T0);
    const all = JSON.stringify({ scan, t: [...r.t], v: [...r.v] });
    for (const bad of ["47.3769", "8.5417", "408.2"]) assert.ok(!all.includes(bad), `${bad} leaked into result`);
  });
}

test("a Health app export.xml is refused with health_export_unsupported", () => {
  const sc = new TrackScanner(() => {});
  assert.throws(() => sc.push('<?xml version="1.0"?><!DOCTYPE HealthData [ ]><HealthData locale="en"><Record/></HealthData>'), (e) => e instanceof XmlError && e.code === "health_export_unsupported");
});

test("malformed or foreign XML is not_xml", () => {
  const a = new TrackScanner(() => {});
  assert.throws(() => a.push("<html><body>hi</body></html>"), (e) => e.code === "not_xml");
  const b = new TrackScanner(() => {});
  b.push("just text, no tags");
  assert.throws(() => b.end(), (e) => e.code === "not_xml");
});

test("a file cut off before its root closes is not_xml, not a shorter workout (#51)", () => {
  const pt = (i) => `<trkpt lat="1" lon="2"><time>2026-01-01T00:00:${String(i).padStart(2, "0")}Z</time><extensions><hr>${60 + i}</hr></extensions></trkpt>`;
  const whole = `<?xml version="1.0"?><gpx><trk><trkseg>${[0, 1, 2].map(pt).join("")}</trkseg></trk></gpx>`;
  const ok = new TrackScanner(() => {});
  ok.push(whole);
  ok.end();
  assert.equal(ok.points, 3);
  for (const cut of [whole.length - 6, whole.indexOf("</trkseg>"), whole.indexOf("<trkpt", 60) + 3]) {
    const sc = new TrackScanner(() => {});
    sc.push(whole.slice(0, cut));
    assert.throws(() => sc.end(), (e) => e.code === "not_xml", `cut at ${cut}`);
  }
  const selfClosed = new TrackScanner(() => {});
  selfClosed.push('<?xml version="1.0"?><gpx/>');
  selfClosed.end();
});
