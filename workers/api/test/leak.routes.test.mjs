// Every /v1/ route has a row in docs/release/leak-scan-register.md
// (REL-510b #82, gate G5). The table comes from the built router.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { diffRegister, loadApp, parseRegister, REGISTER, routeTable } from "../scripts/leak_routes.mjs";

const md = readFileSync(REGISTER, "utf8");
const routes = routeTable(await loadApp());

test("the register lists exactly the /v1/ routes of the Worker, each with known surfaces", () => {
  assert.ok(routes.length > 150, `only ${routes.length} routes read`);
  // One from each way a route is mounted: direct, over several lines, by
  // v1.on(), and in the two sub-routers.
  for (const r of ["POST /v1/pieces", "HEAD /v1/supplier/assets/:token", "GET /v1/connect/:provider/callback", "POST /v1/internal/test/tick"]) assert.ok(routes.includes(r), r);
  assert.deepEqual(diffRegister(routes, parseRegister(md)), []);
});

test("every route names the access log (row 6)", () => {
  for (const r of parseRegister(md).rows) assert.ok(r.surfaces.includes("6"), r.route);
});

test("a new, removed, repeated or unassigned route and an unknown surface are each reported", () => {
  const reg = parseRegister(md);
  const rows = (f) => ({ surfaces: reg.surfaces, rows: f(structuredClone(reg.rows)) });
  const first = reg.rows[0].route;
  assert.deepEqual(diffRegister([...routes, "GET /v1/planted"], reg), ["not in the register: GET /v1/planted"]);
  assert.deepEqual(diffRegister(routes.filter((r) => r !== first), reg), [`in the register, not in the Worker: ${first}`]);
  assert.deepEqual(diffRegister(routes, rows((r) => [...r, r[0]])), [`listed twice: ${first}`]);
  assert.deepEqual(diffRegister(routes, rows((r) => ((r[0].surfaces = []), r))), [`no surface named: ${first}`]);
  assert.deepEqual(diffRegister(routes, rows((r) => ((r[0].surfaces = ["99"]), r))), [`unknown surface 99: ${first}`]);
  assert.throws(() => parseRegister(md.replace("\n## Routes\n", "\n## Elsewhere\n")), /no "## Routes" section/);
});
