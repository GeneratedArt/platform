// REL-201 (#28): the discovery drift check. Offline; the stub below is a
// hand-made minimal document, not a copy of Google's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FACTS, checkDiscovery, citedRevision } from "../lib/google-discovery.mjs";
import { D1_SCOPES, LOCATION_SCOPE } from "../lib/provider-matrix.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const method = (m) => ({ id: `health.users.dataTypes.dataPoints.${m}`, description: "stub" });
const stub = () => ({
  revision: "20261207",
  auth: { oauth2: { scopes: Object.fromEntries([...D1_SCOPES, LOCATION_SCOPE].map((s) => [s, { description: "stub" }])) } },
  resources: { users: { resources: { dataTypes: { resources: { dataPoints: { methods: {
    list: { ...method("list"), parameters: { pageSize: { description: "Optional. If unspecified, at most 1440 data points will be returned. The maximum page size is 10000; values above that will be truncated." } } },
    reconcile: method("reconcile"), dailyRollUp: method("dailyRollUp"),
    rollUp: method("rollUp"),
  } } } } } } },
  schemas: { Range: { description: "The maximum range for `heart-rate` and `total-calories` is 14 days. The maximum range for all other data types is 90 days." } },
});

test("a document carrying every fact passes", () => {
  const r = checkDiscovery(stub());
  assert.equal(r.ok, true, JSON.stringify(r.results));
  assert.equal(r.revision, "20261207");
});

test("each fact fails on its own when the document drops it", () => {
  const breaks = {
    d1_scopes_exist: (d) => delete d.auth.oauth2.scopes[D1_SCOPES[1]],
    location_scope_exists: (d) => delete d.auth.oauth2.scopes[LOCATION_SCOPE],
    page_size_1440_max_10000: (d) => { d.resources.users.resources.dataTypes.resources.dataPoints.methods.list.parameters.pageSize.description = "at most 500 data points. The maximum page size is 1000."; },
    rollup_14_days_heart_rate: (d) => { d.schemas.Range.description = d.schemas.Range.description.replace("14 days", "7 days"); },
    rollup_90_days_others: (d) => { d.schemas.Range.description = d.schemas.Range.description.replace("90 days", "30 days"); },
    datapoints_methods: (d) => delete d.resources.users.resources.dataTypes.resources.dataPoints.methods.reconcile,
  };
  assert.deepEqual(Object.keys(breaks).sort(), FACTS.map((f) => f.id).sort());
  for (const [id, mutate] of Object.entries(breaks)) {
    const d = stub(); mutate(d);
    const r = checkDiscovery(d);
    assert.deepEqual(r.results.filter((x) => !x.ok).map((x) => x.id), [id], id);
  }
});

test("every fact backs an A-graded Google cell, and the matrix cites a revision", () => {
  const m = JSON.parse(readFileSync(resolve(root, "docs/release/provider-matrix.json"), "utf8"));
  const g = m.groups.flatMap((x) => x.providers ?? []).find((p) => p.id === "google-health-api");
  for (const f of FACTS) {
    const cell = g.fields[f.field];
    assert.ok(cell.sources.includes("google-health-discovery-v4"), `${f.field} cites the discovery document`);
  }
  assert.match(citedRevision(m) ?? "", /^\d{8}$/);
});
