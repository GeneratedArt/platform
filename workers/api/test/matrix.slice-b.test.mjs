// The Slice B manifest covers every connect_attempts status and every B2 screen variant
// (REL-608b #74). Reads docs/release/slice-b-matrix.json; fails when a status or screen
// variant has no test, when an id names a spec file or test title that does not exist, or
// when a [B:id] test in the slice-b spec is not in the manifest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadModule } from "./helpers/app.mjs";

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(apiDir, "..", "..");
const M = JSON.parse(readFileSync(join(repo, "docs/release/slice-b-matrix.json"), "utf8"));
const md = readFileSync(join(repo, "docs/release/slice-b-matrix.md"), "utf8");

/** The string members of a TypeScript union type alias, following aliases in the same file. */
export function unionMembers(src, name) {
  const m = new RegExp(`export type ${name}\\s*=([^;]+);`).exec(src);
  assert.ok(m, `type ${name} not found`);
  const out = [];
  for (const part of m[1].split("|").map((s) => s.trim()).filter(Boolean)) {
    const lit = /^"([a-z_]+)"$/.exec(part);
    if (lit) out.push(lit[1]);
    else out.push(...unionMembers(src, part));
  }
  return out;
}

const read = (p) => readFileSync(join(apiDir, p), "utf8");
const panelSrc = read("client/connect/panel.ts");
const flowSrc = read("client/connect/flow.ts");
const panelStates = unionMembers(panelSrc + "\n" + flowSrc, "PanelState");
const rowKinds = unionMembers(read("client/connections.ts"), "RowKind");

test("every test id names an existing spec and a test title in it", () => {
  for (const [id, t] of Object.entries(M.tests)) {
    assert.ok(existsSync(join(repo, t.spec)), `${id}: ${t.spec} does not exist`);
    const src = readFileSync(join(repo, t.spec), "utf8");
    assert.ok(src.includes(t.title), `${id}: no test titled "${t.title}" in ${t.spec}`);
    assert.ok(t.method, `${id}: no method`);
  }
});

test("every connect_attempts status has at least one test", async () => {
  const { TRANSITIONS } = await loadModule("src/db/connect.ts", "matrix-b-db");
  const statuses = Object.keys(TRANSITIONS);
  assert.equal(statuses.length, 8);
  assert.deepEqual(statuses.filter((s) => !(M.statuses[s]?.length)), [], "statuses without a test");
  assert.deepEqual(Object.keys(M.statuses).filter((s) => !statuses.includes(s)), [], "manifest names a status that does not exist");
  for (const [s, ids] of Object.entries(M.statuses)) for (const id of ids) assert.ok(M.tests[id], `${s}: unknown test id ${id}`);
});

test("every B2 screen variant (panel states, connections row kinds) has at least one test", () => {
  const variants = [...panelStates.map((s) => `panel:${s}`), ...rowKinds.map((k) => `connections:${k}`)];
  assert.ok(panelStates.includes("disconnected") && panelStates.includes("not_open"), panelStates.join(","));
  assert.deepEqual(variants.filter((v) => !(M.screens[v]?.length)), [], "screen variants without a test");
  const known = new Set(variants);
  for (const key of Object.keys(M.screens)) {
    const base = key.split(":").slice(0, 2).join(":");
    assert.ok(known.has(base), `manifest names a screen that does not exist: ${key}`);
  }
  for (const [v, ids] of Object.entries(M.screens)) for (const id of ids) assert.ok(M.tests[id], `${v}: unknown test id ${id}`);
});

test("every panel state the code renders is a PanelState, and every [B:id] test is in the manifest", () => {
  const rendered = new Set([...panelSrc.matchAll(/screen\("([a-z_]+)"/g)].map((m) => m[1]));
  rendered.add("windows");
  for (const s of rendered) assert.ok(panelStates.includes(s), `screen("${s}") is not a PanelState`);
  const spec = read("test/e2e/slice-b.e2e.mjs");
  const tagged = [...spec.matchAll(/test\("\[B:([a-z_]+)\]/g)].map((m) => m[1]);
  assert.ok(tagged.length >= 7);
  for (const id of tagged) assert.ok(M.tests[id], `[B:${id}] is not in the manifest`);
});

test("the markdown table names every status and screen variant of the manifest, and lists what is not covered", () => {
  for (const s of Object.keys(M.statuses)) assert.ok(md.includes(`\`${s}\``), `status ${s} missing from slice-b-matrix.md`);
  for (const v of Object.keys(M.screens)) assert.ok(md.includes(`\`${v}\``), `screen ${v} missing from slice-b-matrix.md`);
  for (const n of M.not_covered) assert.ok(md.includes(n.item), `not-covered item missing: ${n.item}`);
});
