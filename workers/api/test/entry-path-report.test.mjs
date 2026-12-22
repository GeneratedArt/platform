// REL-210 (#92): the decision measure. Synthetic events only, through the
// real emit() path; the report has exactly three columns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./helpers/app.mjs";
import { captureLogs } from "./helpers/env.mjs";
import { COLUMNS, aggregate, reportSql, shape } from "../scripts/entry_path_report.mjs";

const em = await loadModule("src/analytics/emit.ts", "emit");
const recorder = () => { const dps = []; return { dps, write: (dp) => dps.push(dp) }; };

test("synthetic events through emit() aggregate to entry paths and source classes with counts only", async () => {
  const sink = recorder();
  const send = (e, p) => em.emit({}, e, p, sink);
  for (const path of ["import", "import", "sample", "connect"]) send("entry_path_chosen", { path });
  send("window_selected", { source_class: "import", coverage_band: "most" });
  send("window_selected", { source_class: "sample", coverage_band: "full" });
  send("render_completed", { style: "flow" });
  const rows = aggregate(sink.dps);
  assert.deepEqual(rows, [
    { measure: "entry_path", value: "connect", count: 1 },
    { measure: "entry_path", value: "import", count: 2 },
    { measure: "entry_path", value: "sample", count: 1 },
    { measure: "source_class", value: "import", count: 1 },
    { measure: "source_class", value: "sample", count: 1 },
  ]);
  for (const r of rows) assert.deepEqual(Object.keys(r), COLUMNS);
});

test("an event carrying a value or a time is rejected by the allow-list and never counted", async () => {
  const sink = recorder();
  const { result: r1 } = await captureLogs(() => em.emit({}, "entry_path_chosen", { path: "import", value: "72" }, sink));
  const { result: r2 } = await captureLogs(() => em.emit({}, "window_selected", { source_class: "import", coverage_band: "most", start: "2026-03-14T22:00:00Z" }, sink));
  const { result: r3 } = await captureLogs(() => em.emit({}, "entry_path_chosen", { path: "2026-03-14T22:00:00Z" }, sink));
  assert.deepEqual([r1, r2, r3], ["invalid_props", "invalid_props", "invalid_props"]);
  assert.deepEqual(aggregate(sink.dps), []);
});

test("the SQL selects exactly measure, value, count; no timestamp, index or other blob column", () => {
  const sql = reportSql("ga_events_staging", 30);
  const select = sql.split("FROM")[0];
  assert.match(select, /AS measure,/);
  assert.match(select, /blob2 AS value,/);
  assert.match(select, /SUM\(_sample_interval\) AS count/);
  assert.ok(!/timestamp|index1|blob[3-9]|double/.test(select), select);
  assert.match(sql, /FROM ga_events_staging\n/);
  // Live and offline keep the same rows: the SQL filters blob2 to the closed list aggregate() keeps.
  assert.match(sql, /AND blob2 IN \('connect', 'import', 'sample'\)\n/);
  assert.deepEqual(aggregate([{ blobs: ["entry_path_chosen", "elsewhere"], doubles: [1] }]), [], "offline drops a value outside the list");
  assert.throws(() => reportSql("ga_events; DROP", 30));
  assert.throws(() => reportSql("ga_events", 365));
  assert.deepEqual(shape([{ measure: "entry_path", value: "import", count: "3", timestamp: "x" }]), [{ measure: "entry_path", value: "import", count: 3 }]);
});

// ---------------------------------------------------------------- reproducible synthetic run
// test/fixtures/entry-path-synthetic.json is what the real emit() writes for a seeded sequence of
// synthetic visits (valid events, other events, and events the allow-list rejects). Regenerate it
// with GA_WRITE_FIXTURES=1 when the datapoint layout changes on purpose.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { apiDir } from "./helpers/d1.mjs";

const FIXTURE = join(apiDir, "test/fixtures/entry-path-synthetic.json");
const EXPECTED = [
  { measure: "entry_path", value: "connect", count: 34 },
  { measure: "entry_path", value: "import", count: 82 },
  { measure: "entry_path", value: "sample", count: 84 },
  { measure: "source_class", value: "connect", count: 19 },
  { measure: "source_class", value: "import", count: 49 },
  { measure: "source_class", value: "sample", count: 49 },
];

async function syntheticDatapoints(seed = 2101) {
  let s = seed >>> 0;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pick = (xs, w) => { let x = r() * w.reduce((a, b) => a + b, 0); for (let i = 0; i < xs.length; i++) if ((x -= w[i]) < 0) return xs[i]; return xs.at(-1); };
  const sink = recorder();
  await captureLogs(async () => {
    for (let visit = 0; visit < 200; visit++) {
      const path = pick(["import", "sample", "connect"], [45, 40, 15]);
      em.emit({}, "entry_path_chosen", { path }, sink);
      if (r() < 0.6) em.emit({}, "window_selected", { source_class: path, coverage_band: pick(["full", "most", "partial", "sparse"], [3, 3, 2, 1]) }, sink);
      if (r() < 0.05) em.emit({}, "window_selected", { source_class: path, coverage_band: "part" }, sink); // rejected: not on the list
      if (r() < 0.3) em.emit({}, "render_completed", { style: "flow" }, sink);
      if (r() < 0.05) em.emit({}, "entry_path_chosen", { path, value: "72" }, sink); // rejected: carries a value
    }
  });
  return JSON.parse(JSON.stringify(sink.dps));
}

test("the committed synthetic fixture is what emit() writes today (layout drift fails here)", async () => {
  const dps = await syntheticDatapoints();
  if (process.env.GA_WRITE_FIXTURES === "1") writeFileSync(FIXTURE, JSON.stringify(dps, null, 1) + "\n");
  assert.deepEqual(JSON.parse(readFileSync(FIXTURE, "utf8")), dps);
});

test("reproducible run: the CLI on the synthetic fixture prints the same three-column rows every time, no token needed", () => {
  const run = () => execFileSync(process.execPath, [join(apiDir, "scripts/entry_path_report.mjs"), "--input", FIXTURE], { env: { PATH: process.env.PATH }, encoding: "utf8" });
  const a = run(), b = run();
  assert.equal(a, b, "byte-identical output");
  const rows = JSON.parse(a);
  assert.deepEqual(rows, EXPECTED);
  for (const row of rows) assert.deepEqual(Object.keys(row), COLUMNS);
});

test("sampling: a datapoint with _sample_interval n counts n, as SUM(_sample_interval) does in the SQL", () => {
  const dp = (e, v, n) => ({ blobs: [e, v], doubles: [1], ...(n === undefined ? {} : { _sample_interval: n }) });
  assert.deepEqual(aggregate([dp("entry_path_chosen", "import"), dp("entry_path_chosen", "import", 10), dp("entry_path_chosen", "import", 0), dp("entry_path_chosen", "import", "3")]),
    [{ measure: "entry_path", value: "import", count: 13 }], "missing, 0 or non-integer intervals count as 1");
});

test("live SQL vs offline table (S04 item 82): the report SQL run in SQLite over sampled rows gives exactly aggregate()'s rows", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE ds (timestamp INTEGER, blob1 TEXT, blob2 TEXT, blob3 TEXT, double1 REAL, _sample_interval INTEGER)");
  const NOW = 1_900_000_000, DAY = 86400;
  // Seeded synthetic rows: both measures, all classes, values outside the closed list, other
  // events, Analytics Engine sample intervals 1..20, and rows older than the window.
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const rows = [];
  for (let i = 0; i < 2000; i++) {
    rows.push({ timestamp: NOW - Math.floor(rnd() * 40 * DAY), blob1: pick(["entry_path_chosen", "window_selected", "provider_auth_result", "artwork_rendered"]), blob2: pick(["connect", "import", "sample", "granted", "demo", ""]), blob3: pick([null, "x"]), _sample_interval: 1 + Math.floor(rnd() * 20) });
  }
  const ins = db.prepare("INSERT INTO ds VALUES (?, ?, ?, ?, 1, ?)");
  for (const r of rows) ins.run(r.timestamp, r.blob1, r.blob2, r.blob3, r._sample_interval);
  // The only rewrites are dialect: if() is iif() in SQLite and the window bound is a parameter.
  const sql = reportSql("ds", 30);
  const lite = sql.replace("if(blob1", "iif(blob1").replace("NOW() - INTERVAL '30' DAY", "?");
  assert.equal(lite.split("\n").length, sql.split("\n").length);
  const live = shape(db.prepare(lite).all(NOW - 30 * DAY));
  const inWindow = rows.filter((r) => r.timestamp > NOW - 30 * DAY);
  const offline = aggregate(inWindow.map((r) => ({ blobs: [r.blob1, r.blob2, r.blob3], doubles: [1], _sample_interval: r._sample_interval })));
  assert.deepEqual(live, offline);
  assert.ok(live.length === 6 && live.every((r) => r.count > 20), "every measure × class present, weighted by sample interval");
  assert.ok(rows.length - inWindow.length > 0, "older rows existed and the SQL left them out");
  for (const r of live) assert.deepEqual(Object.keys(r), COLUMNS);
});
