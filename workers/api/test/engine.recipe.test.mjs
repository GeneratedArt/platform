// REL-304 (#35) engine v1: recipe bytes, recipeFromSignal, seeds, the
// forbidden-identifier rule, and the example recipes. Pixel tests live in
// test/browser/engine.test.mjs (Playwright).

import { build } from "esbuild";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, relative } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engineDir = join(root, "client", "engine");
const tmp = mkdtempSync(join(tmpdir(), "ga-engine-"));
const entry = join(tmp, "entry.ts");
writeFileSync(entry, `
export * from ${JSON.stringify(join(engineDir, "v1", "index"))};
export { EXAMPLES, exampleById } from ${JSON.stringify(join(engineDir, "examples"))};
export { boxDownscale, diffMetrics } from ${JSON.stringify(join(engineDir, "compare"))};
`);
const metafile = (await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", target: "es2020", outfile: join(tmp, "engine.mjs"), metafile: true, logLevel: "silent" })).metafile;
const E = await import(pathToFileURL(join(tmp, "engine.mjs")).href);

function walk(dir) {
  return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
}

test("no forbidden identifier under client/engine/", () => {
  const forbidden = ["Math.random", "Date", "performance.now", "devicePixelRatio", "clientWidth", "clientHeight", "getBoundingClientRect"];
  const hits = [];
  for (const f of walk(engineDir).filter((p) => p.endsWith(".ts"))) {
    const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const id of forbidden) {
      const re = new RegExp("\\b" + id.replace(".", "\\.") + "\\b");
      if (re.test(src)) hits.push(relative(root, f) + ": " + id);
    }
  }
  assert.deepEqual(hits, []);
});

// REL-005 (#29) option B: getContext applies settings only on a canvas's first acquisition, so the
// engine's context settings hold only if every engine path takes its context from context2d().
test("engine contexts come from context2d() only (option B)", () => {
  const strip = (f) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const raw = [];
  for (const f of walk(engineDir).filter((p) => p.endsWith(".ts"))) {
    for (const line of strip(f).split("\n")) if (/\.getContext\(/.test(line) && !/getContext\("2d", CONTEXT_2D_SETTINGS\)/.test(line)) raw.push(relative(root, f) + ": " + line.trim());
  }
  assert.deepEqual(raw, []);
  const idx = strip(join(engineDir, "v1", "index.ts"));
  assert.match(idx, /CONTEXT_2D_SETTINGS[^=]*=\s*\{\s*willReadFrequently:\s*true\s*\}/);
  // the harness: engine renders use context2d(); raw getContext only in the read-back helper,
  // the pre-option-B diagnostic, and the canvas micro-repros (which do not run the engine)
  const ref = strip(join(root, "client", "engine-ref.ts"));
  // engine callers outside client/engine (piece-page match, /make/ capture, ...): any file that
  // imports the v1 engine takes its canvases' contexts from context2d(), or asks for the same
  // CPU-backed canvas itself (a read-back canvas that never runs the engine)
  const clientDir = join(root, "client");
  const callers = walk(clientDir).filter((p) => p.endsWith(".ts") && !p.startsWith(engineDir) && !p.endsWith("engine-ref.ts") && /from "(\.\.?\/)+(engine\/)?v1\/index"|from "\.\.?\/engine\/v1\/index"/.test(readFileSync(p, "utf8")));
  assert.ok(callers.some((p) => p.endsWith(join("art", "preview-match.ts"))), "the piece-page match check is an engine caller");
  const off = [];
  for (const f of callers) for (const line of strip(f).split("\n")) if (/\.getContext\(/.test(line) && !/willReadFrequently:\s*true/.test(line)) off.push(relative(root, f) + ": " + line.trim());
  assert.deepEqual(off, [], "engine callers acquire contexts through context2d()");
  for (const call of ["render(context2d(cv)!", "const c = context2d(cv)!", "real = context2d(cv)!", "c = context2d(cv)! as CanvasRenderingContext2D", "job.legacyContext ? cv.getContext(\"2d\") : context2d(cv)"]) assert.ok(ref.includes(call), call);
});

test("the engine bundle does not pull in the moment renderers or the old engine", () => {
  const inputs = Object.keys(metafile.inputs);
  assert.ok(!inputs.some((p) => /client\/art\/(moments|bioart)\.ts$/.test(p)), inputs.join("\n"));
});

test("the /make/ bundle draws with the engine alone: no moment renderers, no old engine", async () => {
  const m = (await build({ entryPoints: [join(root, "client", "make.ts")], bundle: true, format: "esm", target: "es2020", outfile: join(tmp, "make.js"), write: false, metafile: true, logLevel: "silent" })).metafile;
  const inputs = Object.keys(m.inputs);
  assert.ok(inputs.some((p) => p.endsWith("client/engine/v1/painters.ts")), "the engine is in the bundle");
  assert.deepEqual(inputs.filter((p) => /client\/art\/(moments|bioart|sketches|ridges)\.ts$/.test(p)), []);
});

test("encodeRecipeV1 / decodeRecipeV1 round-trip is exact and byte layout is as specified", () => {
  const r = E.validateRecipeV1(syntheticRecipe(1));
  const bytes = E.encodeRecipeV1(r);
  assert.equal(bytes[0], 1);
  assert.equal((bytes[1] << 8) | bytes[2], 600);
  assert.equal(bytes.length, 3 + 600 * 2);
  const back = E.decodeRecipeV1(bytes);
  assert.deepEqual(back.points, r.points);
  assert.deepEqual(E.encodeRecipeV1(back), bytes);
  const two = E.encodeRecipeV1({ v: 1, points: [0, 1] });
  assert.deepEqual(Array.from(two), [1, 0, 2, 0, 0, 0xff, 0xff]);
});

test("validateRecipeV1 rejects bad recipes with codes", () => {
  const code = (fn) => { try { fn(); } catch (e) { return e.code; } return "ok"; };
  assert.equal(code(() => E.validateRecipeV1({ v: 2, points: [0, 1] })), "recipe_version");
  assert.equal(code(() => E.validateRecipeV1({ v: 1, points: [0.5] })), "recipe_points");
  assert.equal(code(() => E.validateRecipeV1({ v: 1, points: new Array(601).fill(0) })), "recipe_points");
  assert.equal(code(() => E.validateRecipeV1({ v: 1, points: [0, 1.01] })), "recipe_value");
  assert.equal(code(() => E.validateRecipeV1({ v: 1, points: [0, NaN] })), "recipe_value");
  assert.equal(code(() => E.decodeRecipeV1(new Uint8Array([1, 0, 3, 0, 0]))), "recipe_bytes");
});

test("recipeFromSignal on a generated 100,000-sample series: ≤ 600 points in [0, 1], exact round-trip", () => {
  const vals = syntheticRecipe(7, 100000).points.map((p) => 50 + p * 120);
  const samples = vals.map((v, i) => ({ t: 1700000000 + i, v }));
  const r = E.recipeFromSignal({ shape: "time_series", samples });
  assert.ok(r.points.length <= 600 && r.points.length >= 2);
  assert.ok(r.points.every((p) => p >= 0 && p <= 1));
  assert.deepEqual(E.decodeRecipeV1(E.encodeRecipeV1(r)).points, r.points);
});

test("recipeFromSignal on an interval series samples 600 state levels; flat series give null", () => {
  const states = ["awake", "light", "deep", "rem", "light", "awake"];
  const intervals = states.map((state, i) => ({ start: 1700000000 + i * 3600, end: 1700000000 + (i + 1) * 3600, state }));
  const r = E.recipeFromSignal({ shape: "interval_series", intervals });
  assert.equal(r.points.length, 600);
  assert.equal(r.points[0], 1);
  assert.equal(r.points[250], E.quantise(E.STATE_LEVEL_V1.deep));
  assert.equal(E.recipeFromSignal({ shape: "time_series", samples: [{ t: 1, v: 5 }, { t: 2, v: 5 }, { t: 3, v: 5 }] }), null);
});

test("seed depends on recipe and style; frameIndex follows the fixed 30 fps step", () => {
  const a = syntheticRecipe(1), b = syntheticRecipe(2);
  assert.notEqual(E.seedFor(a, "flow"), E.seedFor(b, "flow"));
  assert.notEqual(E.seedFor(a, "flow"), E.seedFor(a, "geo"));
  assert.equal(E.seedFor(a, "flow"), E.seedFor(E.decodeRecipeV1(E.encodeRecipeV1(a)), "flow"));
  assert.equal(E.frameIndex(0), 0);
  assert.equal(E.frameIndex(500), 15);
  assert.equal(E.frameIndex(12000), 360);
  assert.throws(() => E.frameIndex(-1), RangeError);
  assert.equal(E.ENGINE_VERSION, "1.0.0");
});

test("examples and own data share one list of six painters; every example recipe validates", () => {
  assert.deepEqual([...E.STYLE_IDS].sort(), ["diffuse", "flow", "geo", "light", "pigment", "type"]);
  assert.equal(E.EXAMPLES.length, 6);
  for (const ex of E.EXAMPLES) {
    assert.ok(E.STYLE_IDS.includes(ex.painter), ex.id);
    assert.equal(ex.synthetic, true);
    E.validateRecipeV1(ex.recipe);
  }
  assert.equal(E.exampleById("marathon").painter, "flow");
});

test("diffMetrics and boxDownscale", () => {
  const img = (w, h, f) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { const v = f(i); d.set([v, v, v, 255], i * 4); } return { width: w, height: h, data: d }; };
  const a = img(4, 4, () => 100), b = img(4, 4, (i) => (i < 4 ? 140 : 100));
  const m = E.diffMetrics(a, b);
  assert.equal(m.max_diff, 40);
  assert.equal(m.diff_ratio, 0.25);
  const ds = E.boxDownscale(img(4, 4, (i) => (i % 2 ? 200 : 0)), 2, 2);
  assert.equal(ds.data[0], 100);
});
