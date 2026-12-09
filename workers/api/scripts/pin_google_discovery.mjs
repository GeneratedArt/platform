#!/usr/bin/env node
// REL-204 (#71): pin the part of Google's Health API v4 discovery document the adapter uses.
//
// Input: the full document, saved by hand from
//   https://health.googleapis.com/$discovery/rest?version=v4
// Output: test/fixtures/google-health/discovery-v4.subset.json — the two methods the adapter
// calls (dataPoints.list, dataPoints.rollUp), the scope names, and the closure of schemas
// they reference, with DataPoint and RollupDataPoint cut to the members we read. Fixtures
// are validated against this file, so they can only use what Google defines.
//
// Usage: node scripts/pin_google_discovery.mjs <full-discovery.json> [retrieved-on YYYY-MM-DD]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "test", "fixtures", "google-health", "discovery-v4.subset.json");
const KEEP_PROPS = { DataPoint: ["name", "sleep", "exercise", "heartRate"], RollupDataPoint: ["startTime", "endTime", "heartRate"], Exercise: ["interval", "exerciseType", "displayName", "exerciseMetadata", "activeDuration", "createTime", "updateTime"] };
const ROOTS = ["ListDataPointsResponse", "RollUpDataPointsRequest", "RollUpDataPointsResponse"];

const [src, retrieved] = process.argv.slice(2);
if (!src) { console.error("usage: pin_google_discovery.mjs <full-discovery.json> [YYYY-MM-DD]"); process.exit(2); }
const d = JSON.parse(readFileSync(src, "utf8"));
const S = d.schemas;
const keep = {};
const visit = (name) => {
  if (keep[name] || !S[name]) return;
  const s = structuredClone(S[name]);
  if (KEEP_PROPS[name]) s.properties = Object.fromEntries(Object.entries(s.properties).filter(([k]) => KEEP_PROPS[name].includes(k)));
  keep[name] = s;
  const refs = (o) => { if (!o || typeof o !== "object") return; if (o.$ref) visit(o.$ref); for (const v of Object.values(o)) refs(v); };
  refs(s.properties);
};
ROOTS.forEach(visit);
const m = d.resources.users.resources.dataTypes.resources.dataPoints.methods;
const pinned = {
  note: "Subset of Google's Health API v4 discovery document, for fixture validation only. Regenerate with scripts/pin_google_discovery.mjs.",
  source: "https://health.googleapis.com/$discovery/rest?version=v4",
  revision: d.revision,
  retrieved_on: retrieved ?? null,
  rootUrl: d.rootUrl,
  scopes: Object.keys(d.auth.oauth2.scopes).filter((s) => /googlehealth\.(health_metrics_and_measurements|sleep|activity_and_fitness|location)\.readonly$/.test(s)).sort(),
  methods: { list: { httpMethod: m.list.httpMethod, flatPath: m.list.flatPath, parameters: Object.keys(m.list.parameters).sort() }, rollUp: { httpMethod: m.rollUp.httpMethod, flatPath: m.rollUp.flatPath } },
  trimmed: KEEP_PROPS,
  schemas: Object.fromEntries(Object.keys(keep).sort().map((k) => [k, keep[k]])),
};
writeFileSync(out, JSON.stringify(pinned, null, 2) + "\n");
console.log(`pinned ${Object.keys(keep).length} schemas, revision ${d.revision} → ${out}`);
