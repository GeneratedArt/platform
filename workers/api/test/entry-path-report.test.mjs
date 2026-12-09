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
  assert.throws(() => reportSql("ga_events; DROP", 30));
  assert.throws(() => reportSql("ga_events", 365));
  assert.deepEqual(shape([{ measure: "entry_path", value: "import", count: "3", timestamp: "x" }]), [{ measure: "entry_path", value: "import", count: 3 }]);
});
