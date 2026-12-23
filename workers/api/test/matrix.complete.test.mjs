// The Slice A matrix covers the whole order state machine (REL-608a #69).
// Reads docs/release/slice-a-matrix.md and, once REL-400 (#58) is on this
// branch, the exported TRANSITIONS of src/orders/state.ts. Fails when a
// transition or state has no row, when a row names a transition that does
// not exist, or when a row names a spec file that does not exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(apiDir, "..", "..");
const md = readFileSync(join(repo, "docs/release/slice-a-matrix.md"), "utf8");

export function parseMatrix(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const m = /^\|\s*`([a-z_*]+)`\s*\|\s*`([a-z_]+)`\s*\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|\s*$/.exec(line);
    if (m) rows.push({ from: m[1], to: m[2], ciMethod: m[3].trim(), ciSpec: m[4].trim(), stagingMethod: m[5].trim(), stagingSpec: m[6].trim() });
  }
  return rows;
}

const rows = parseMatrix(md);

test("every matrix row has a CI method and a spec cell", () => {
  assert.ok(rows.length >= 30, `only ${rows.length} rows parsed`);
  for (const r of rows) {
    assert.ok(r.ciMethod && r.ciMethod !== "—", `${r.from} → ${r.to}: no CI method`);
    assert.ok(r.ciSpec, `${r.from} → ${r.to}: empty CI spec cell`);
  }
});

test("every spec named by path exists", () => {
  const paths = [...md.matchAll(/`((?:tests|workers\/api\/test)\/[^`]+\.(?:mjs|ts))`/g)].map((m) => m[1]);
  assert.ok(paths.length >= 1);
  for (const p of paths) assert.ok(existsSync(join(repo, p)), `${p} named in the matrix does not exist`);
  for (const r of rows) {
    for (const cell of [r.ciSpec, r.stagingSpec]) {
      assert.ok(cell === "—" || /^planned: /.test(cell) || /^`[^`]+`$/.test(cell), `${r.from} → ${r.to}: spec cell "${cell}" is neither a path, planned: nor —`);
    }
  }
});

const statePath = join(apiDir, "src/orders/state.ts");
test("the matrix covers every transition of REL-400's state machine", { todo: existsSync(statePath) ? false : "REL-400 (#58) src/orders/state.ts is not on this branch yet" }, async () => {
  const { loadModule } = await import("./helpers/app.mjs");
  const S = await loadModule("src/orders/state.ts", "orderstate");
  const disputable = S.ORDER_STATUSES.filter((s) => s !== "awaiting_payment" && s !== "disputed");
  const covered = new Set();
  for (const r of rows) {
    const froms = r.from === "*" ? disputable : [r.from];
    for (const f of froms) {
      assert.ok(S.isAllowed(f, r.to), `matrix row ${f} → ${r.to} is not a REL-400 transition`);
      covered.add(`${f}>${r.to}`);
    }
  }
  const missing = S.TRANSITIONS.map((t) => `${t.from}>${t.to}`).filter((k) => !covered.has(k));
  assert.deepEqual(missing, [], "transitions without a matrix row");
  const states = new Set(rows.flatMap((r) => (r.from === "*" ? [...disputable, r.to] : [r.from, r.to])));
  assert.deepEqual(S.ORDER_STATUSES.filter((s) => !states.has(s)), [], "states without a row");
});

// A row may stay `planned:` in CI only while no code path writes its
// transition. Give a new trigger a test and name it in the row, then take the
// entry off this list.
const UNWRITTEN = ["needs_attention > shipped", "refund_failed > refunded"];
test("every order transition with a code path names the CI spec that drives it", () => {
  assert.deepEqual(rows.filter((r) => r.ciSpec.startsWith("planned:")).map((r) => `${r.from} > ${r.to}`).sort(), UNWRITTEN);
});
