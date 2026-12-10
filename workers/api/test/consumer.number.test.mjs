// REL-303 (#45): kept number, strict Keep schema, sample recognition,
// fail-closed salt, and the import-graph guard. All inputs synthetic.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { loadModule } from "./helpers/app.mjs";
import { apiDir } from "./helpers/d1.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const N = await loadModule("src/consumer/number.ts", "number");
const R = await loadModule("src/consumer/recipe.ts", "recipe");
const D = await loadModule("src/consumer/derive.ts", "derive");
const Ex = await loadModule("client/engine/examples.ts", "examples");

const SALT = "test-salt-0123456789abcdef0123456789abcdef"; // test only
const q16 = (r) => r.points.map((p) => Math.round(p * 65535));
const base = (seed = 1, o = {}) => ({ schema_version: 1, engine_version: "1.0.0", style_id: "flow", points_q16: q16(syntheticRecipe(seed)), ...o });
const keep = (o = {}, prov = {}) => ({
  schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
  recipe: { points_q16: q16(syntheticRecipe(1)) },
  provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most", ...prov },
  ...o,
});
const code = async (fn) => { try { await fn(); return "ok"; } catch (e) { return e.code; } };

test("known-answer vectors (committed; computed independently with node:crypto createHmac)", async () => {
  assert.equal((await N.deriveKeptNumber(SALT, base(1))).kept_number, "1527864522655c45168da067aad787646c707bd71df2fa00b32c80b923c3aee0");
  assert.equal((await N.deriveKeptNumber(SALT, base(2))).kept_number, "c6217475d92152217709338ec73d6ba09750639c74c01296ec2c863b5d12ece5");
  assert.equal((await N.deriveKeptNumber(SALT, { schema_version: 1, engine_version: "1.0.0", style_id: "geo", points_q16: [0, 65535] })).kept_number, "d0542ea02ef85cc278d35130c089382775af7c3bcd34d8cd14367afe7ce567c4");
  const r = await N.deriveKeptNumber(SALT, base(1));
  assert.deepEqual([r.number_version, r.salt_version], [1, 1]);
  assert.match(r.kept_number, /^[0-9a-f]{64}$/);
});

test("each input changes the number; same input twice is stable", async () => {
  const k = async (salt, i) => (await N.deriveKeptNumber(salt, i)).kept_number;
  const ref = await k(SALT, base());
  assert.equal(await k(SALT, base()), ref);
  const pts = base().points_q16.slice(); pts[17] = pts[17] === 65535 ? 65534 : pts[17] + 1;
  const variants = [
    await k(SALT, base(1, { points_q16: pts })),
    await k(SALT, base(1, { style_id: "geo" })),
    await k(SALT, base(1, { engine_version: "1.0.1" })),
    await k(SALT, base(1, { schema_version: 2 })),
    await k(SALT + "x", base()),
    await k(SALT, base(2)),
  ];
  for (const v of variants) assert.notEqual(v, ref);
  assert.equal(new Set(variants).size, variants.length);
});

test("missing or 31-character salt fails closed", async () => {
  assert.equal(await code(() => N.deriveKeptNumber(undefined, base())), "salt_unconfigured");
  assert.equal(await code(() => N.deriveKeptNumber("x".repeat(31), base())), "salt_unconfigured");
  assert.equal(await code(() => N.deriveKeptNumber("x".repeat(32), base())), "ok");
  const e = await D.deriveAtKeep(undefined, keep()).catch((x) => x);
  assert.equal(e.code, "derivation_unconfigured");
  assert.equal(e.status, 503);
});

test("every forbidden extra key, at any depth, is 400 unknown_field", () => {
  const forbidden = ["bpm", "mean", "min", "max", "window_start", "window_end", "timestamps", "unit", "timezone", "device", "features", "samples", "preview_number", "is_sample", "number"];
  for (const f of forbidden) {
    for (const where of ["top", "recipe", "provenance"]) {
      const body = keep();
      const target = where === "top" ? body : body[where];
      target[f] = 1;
      let got;
      try { R.parseKeepRequest(body); got = "ok"; } catch (e) { got = `${e.status} ${e.code}`; }
      assert.equal(got, "400 unknown_field", `${f} in ${where}`);
    }
  }
});

test("schema table: version, engine, style, recipe size and normalisation", () => {
  const t = (body) => { try { R.parseKeepRequest(body); return "ok"; } catch (e) { return `${e.status} ${e.code}`; } };
  assert.equal(t(keep()), "ok");
  assert.equal(t(keep({ schema_version: 2 })), "400 unsupported_schema");
  assert.equal(t(keep({ engine_version: "0.9.0" })), "400 unsupported_engine");
  assert.equal(t(keep({ style_id: "marathon" })), "400 unknown_style");
  assert.equal(t(keep({ recipe: { points_q16: new Array(601).fill(0).map((_, i) => (i ? 65535 : 0)) } })), "400 invalid_recipe");
  assert.equal(t(keep({ recipe: { points_q16: [0, 65536] } })), "400 invalid_recipe");
  assert.equal(t(keep({ recipe: { points_q16: [0, 0.5, 65535] } })), "400 invalid_recipe");
  // a raw series of integers between 48 and 171 (bpm sent by mistake)
  const raw = Array.from({ length: 400 }, (_, i) => 48 + ((i * 37) % 124));
  assert.equal(t(keep({ recipe: { points_q16: raw } })), "422 recipe_not_normalised");
  // sleep stages are state levels: exempt from the full-range rule
  assert.equal(t(keep({ recipe: { points_q16: [39321, 9830, 26214] } }, { signal_kind: "sleep_stage" })), "ok");
  assert.equal(t(keep({}, { signal_kind: "respiration" })), "400 invalid_body");
  assert.equal(t(keep({}, { source_class: "sample" })), "400 invalid_body");
  assert.equal(t(keep({}, { duration_band: "2026-12-09" })), "400 invalid_body");
  assert.equal(t(keep({ capture_t_ms: 1.5 })), "400 invalid_body");
});

test("every shipped example sent as 'import' is stamped sample; a generated recipe is not", async () => {
  for (const ex of Ex.EXAMPLES) {
    const d = await D.deriveAtKeep(SALT, keep({ style_id: ex.painter, recipe: { points_q16: q16(ex.recipe) } }, { signal_kind: "other" }));
    assert.equal(d.source_class, "sample", ex.id);
  }
  const own = await D.deriveAtKeep(SALT, keep());
  assert.equal(own.source_class, "import");
  assert.equal(own.point_count, 600);
});

test("sample-recipes.ts matches gen_sample_digests.mjs output", () => {
  execFileSync("node", [join(apiDir, "scripts", "gen_sample_digests.mjs"), "--check"], { stdio: "pipe" });
});

test("import graph: consumer and consent code never imports signals/features or signals/derive", () => {
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const hits = [];
  for (const dir of ["src/consumer", "src/consent"]) {
    const abs = join(apiDir, dir);
    if (!existsSync(abs)) continue;
    for (const f of walk(abs).filter((p) => p.endsWith(".ts"))) {
      if (/from\s+["'][^"']*signals\/(features|derive)["']/.test(readFileSync(f, "utf8"))) hits.push(f);
    }
  }
  assert.deepEqual(hits, []);
});
