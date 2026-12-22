#!/usr/bin/env node
// REL-210 (#92): the measure for the native-companion decision. Counts of
// entry paths and source classes, and nothing else: no time, device, id or
// value column. Datapoint layout (src/analytics/emit.ts): blob1 = event,
// blob2 = the closed-list property (path or source_class), double1 = 1.
//
// Usage (OPS, against staging first; needs an Analytics Engine read token):
//   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... \
//     node scripts/entry_path_report.mjs --dataset ga_events_staging --days 30
// Prints the SQL only with --sql.
//
// Reproducible synthetic run (no token, no network):
//   node scripts/entry_path_report.mjs --input test/fixtures/entry-path-synthetic.json
// aggregates a file of datapoints the way the SQL does (SUM(_sample_interval), default 1) and
// prints the three-column rows as JSON. The committed fixture is regenerated from the real
// emit() by test/entry-path-report.test.mjs, so it follows the datapoint layout.
export const MEASURES = { entry_path_chosen: "entry_path", window_selected: "source_class" };
export const COLUMNS = ["measure", "value", "count"];
const CLASSES = ["connect", "import", "sample"];

export function reportSql(dataset, days) {
  if (!/^[a-z0-9_]{1,64}$/.test(dataset)) throw new Error("dataset must be [a-z0-9_]");
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("days must be 1..90");
  return [
    "SELECT",
    "  if(blob1 = 'entry_path_chosen', 'entry_path', 'source_class') AS measure,",
    "  blob2 AS value,",
    "  SUM(_sample_interval) AS count",
    `FROM ${dataset}`,
    "WHERE blob1 IN ('entry_path_chosen', 'window_selected')",
    // The same closed list aggregate() keeps, so the live and the offline table drop the same rows.
    `  AND blob2 IN (${CLASSES.map((c) => `'${c}'`).join(", ")})`,
    `  AND timestamp > NOW() - INTERVAL '${days}' DAY`,
    "GROUP BY measure, value",
    "ORDER BY measure, value",
  ].join("\n");
}

/** Same table from datapoints ({indexes, blobs, doubles}); rows outside the closed lists are dropped. */
export function aggregate(datapoints) {
  const counts = new Map();
  for (const dp of datapoints) {
    const measure = MEASURES[dp.blobs?.[0]];
    const value = dp.blobs?.[1];
    if (!measure || !CLASSES.includes(value)) continue;
    const k = `${measure}\u0000${value}`;
    // As the SQL: each datapoint stands for _sample_interval events (Analytics Engine sampling).
    const w = Number.isInteger(dp._sample_interval) && dp._sample_interval > 0 ? dp._sample_interval : 1;
    counts.set(k, (counts.get(k) ?? 0) + w);
  }
  return [...counts].map(([k, count]) => { const [measure, value] = k.split("\u0000"); return { measure, value, count }; })
    .sort((a, b) => (a.measure + a.value).localeCompare(b.measure + b.value));
}

/** Keep only the three columns, whatever the API returns. */
export function shape(rows) {
  return rows.map((r) => ({ measure: String(r.measure), value: String(r.value), count: Number(r.count) }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const input = arg("input");
  if (input) {
    const { readFileSync } = await import("node:fs");
    const dps = JSON.parse(readFileSync(input, "utf8"));
    if (!Array.isArray(dps)) { console.error("--input must be a JSON array of datapoints"); process.exit(2); }
    console.log(JSON.stringify(aggregate(dps), null, 2));
    process.exit(0);
  }
  const sql = reportSql(arg("dataset", "ga_events_staging"), Number(arg("days", "30")));
  if (process.argv.includes("--sql")) { console.log(sql); process.exit(0); }
  const { CLOUDFLARE_ACCOUNT_ID: acct, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!acct || !token) { console.error("set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or pass --sql"); process.exit(2); }
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acct}/analytics_engine/sql`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: `${sql}\nFORMAT JSON`,
  });
  if (!res.ok) { console.error(`analytics engine: HTTP ${res.status}`); process.exit(1); }
  console.table(shape((await res.json()).data ?? []));
}
