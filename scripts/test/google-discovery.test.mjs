// REL-201 (#28): the discovery drift check. Offline; the stub below is a
// hand-made minimal document, not a copy of Google's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FACTS, checkDiscovery, citedRevision } from "../lib/google-discovery.mjs";
import { D1_SCOPES, LOCATION_SCOPE } from "../lib/provider-matrix.mjs";
import { discoveryStub } from "../lib/google-discovery-stub.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const stub = discoveryStub;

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

test("numeric drift at the edges fails: a larger page-size cap, a longer heart-rate range, a longer range for the rest", () => {
  const set = (d, path, from, to) => { const o = path(d); o.description = o.description.replace(from, to); };
  const pageSize = (d) => d.resources.users.resources.dataTypes.resources.dataPoints.methods.list.parameters.pageSize;
  for (const [id, path, from, to] of [
    ["page_size_1440_max_10000", pageSize, "page size is 10000", "page size is 100000"],
    ["page_size_1440_max_10000", pageSize, "page size is 10000", "page size is 10000.5"],
    ["page_size_1440_max_10000", pageSize, "at most 1440 data", "at most 14400 data"],
    ["rollup_14_days_heart_rate", (d) => d.schemas.Range, "is 14 days", "is 14 daysx"],
    ["rollup_90_days_others", (d) => d.schemas.Range, "is 90 days", "is 90 daysx"],
  ]) {
    const d = stub(); set(d, path, from, to);
    assert.deepEqual(checkDiscovery(d).results.filter((x) => !x.ok).map((x) => x.id), [id], `${from} → ${to}`);
  }
  // Sentence punctuation after the number still passes.
  const d = stub(); set(d, pageSize, "page size is 10000;", "page size is 10000.");
  assert.equal(checkDiscovery(d).ok, true);
});

test("the script: 0 when every fact holds, 1 on drift, 2 when the input is not a discovery document", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(resolve(tmpdir(), "disc-"));
  const run = (doc) => {
    const p = resolve(dir, `${Math.random()}.json`);
    writeFileSync(p, JSON.stringify(doc));
    try { execFileSync(process.execPath, [resolve(root, "scripts/check_google_discovery.mjs"), p], { stdio: "pipe" }); return 0; } catch (e) { return e.status; }
  };
  try {
    assert.equal(run({ kind: "discovery#restDescription", ...stub() }), 0);
    const drift = { kind: "discovery#restDescription", ...stub() };
    delete drift.auth.oauth2.scopes[D1_SCOPES[0]];
    assert.equal(run(drift), 1);
    assert.equal(run({ error: { code: 403, message: "synthetic" } }), 2, "an error body is not checked as if it were the document");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("offline report: the printed stub checks clean through the CLI, with the same output every run", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(resolve(tmpdir(), "ga-disc-"));
  try {
    const doc = execFileSync(process.execPath, [resolve(root, "scripts/lib/google-discovery-stub.mjs")], { encoding: "utf8" });
    const p = resolve(dir, "discovery.json");
    writeFileSync(p, doc);
    const once = () => execFileSync(process.execPath, [resolve(root, "scripts/check_google_discovery.mjs"), p], { encoding: "utf8", env: { PATH: process.env.PATH } });
    const a = once(), b = once();
    assert.equal(a, b, "byte-identical report");
    assert.match(a, /20261207/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
