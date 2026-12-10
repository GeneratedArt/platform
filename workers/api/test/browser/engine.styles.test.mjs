// REL-005 (#29) / REL-304 (#35): which WebKit styles exceed the same-image threshold, measured
// under identical dimensions and input, with repeatability inside each engine and both controls.
// Diagnostics only: thresholds are read from client/engine/thresholds.json and never changed.
//   For every browser and style (recipe synthetic-01, capture 12 s):
//   - repeat: the same render twice in one page, and once more in a fresh context → same pixels?
//   - same dimensions: 900×1200 against Chromium's 900×1200 (native, no downscale) and at the
//     pass rule's 300×400 (both box-downscaled from 900×1200);
//   - against the master: Chromium 3600×4800 box-downscaled to 300×400 (the pass rule as run);
//   - positive control: synthetic-01 vs synthetic-02 in the same engine (must exceed different_min);
//   - negative control: a second Chromium browser against the first (must be 0).
//   Then one-segment stroke and fill micro-repros, to name the stroke parameter that differs.
//   ENGINE_BROWSERS=chromium,firefox,webkit STYLES_OUT=styles.json node --test test/browser/engine.styles.test.mjs
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { BROWSERS, THRESHOLDS, launch, loadPlaywright, openRef } from "./harness.mjs";

const fx = (id) => JSON.parse(readFileSync(new URL(`../../../render-spike/fixtures/recipe.${id}.json`, import.meta.url), "utf8")).recipe;
const R1 = fx("synthetic-01"), R2 = fx("synthetic-02");
const STYLES = (process.env.STYLES || "flow,pigment,diffuse,light,geo,type").split(",");
const T = 12000;
const MASTER = { width: Number(process.env.MASTER_W || 3600), height: Number(process.env.MASTER_H || 4800) };
const { compare_w: CW, compare_h: CH, channel: CHANNEL, same_max: SAME_MAX, different_min: DIFF_MIN } = THRESHOLDS;
const pw = await loadPlaywright();
const names = ["chromium", ...BROWSERS.filter((b) => b !== "chromium"), "chromium#control"];
const open = {};
const closers = [];
after(async () => { for (const c of closers) await c(); });

const shot = async (page, recipe, style, size, down) => {
  const r = await page.evaluate((j) => window.__engineRef.render(j), { recipe, style, captureT: T, ...size });
  const d = await page.evaluate(([w, h]) => window.__engineRef.lastDownscaled(w, h), down);
  return { sha: r.sha256_pixels, d };
};
const cmp = (page, a, b) => page.evaluate(([x, y, ch]) => window.__engineRef.compare(x, y, ch), [a, b, CHANNEL]);
const round = (m) => ({ diff_ratio: Number(m.diff_ratio.toFixed(6)), max_diff: m.max_diff });

/** Stroke and fill micro-repro variants (64 px canvases). */
function variants() {
  const out = [];
  for (const scale of [1, 0.5]) for (const lineWidth of [1, 2.5, 7.28]) for (const cap of ["butt", "round"]) for (const alpha of [1, 0.784])
    for (const [dir, from, to] of [["axis-int", [20, 64], [100, 64]], ["diag-frac", [20.3, 30.7], [97.9, 88.2]]])
      out.push({ kind: "stroke", label: `stroke s${scale} w${lineWidth} ${cap} a${alpha} ${dir}`, size: 64, scale, lineWidth, cap, alpha, from, to });
  for (const scale of [1, 0.5]) for (const alpha of [1, 0.784]) {
    out.push({ kind: "fill", label: `fill s${scale} a${alpha} int`, size: 64, scale, lineWidth: 1, cap: "butt", alpha, from: [20, 20], to: [100, 100], fill: true });
    out.push({ kind: "fill", label: `fill s${scale} a${alpha} frac`, size: 64, scale, lineWidth: 1, cap: "butt", alpha, from: [20.3, 20.7], to: [99.4, 98.9], fill: true });
  }
  return out;
}
const pxDiff = (a, b) => {
  const x = Buffer.from(a, "base64"), y = Buffer.from(b, "base64");
  let n = 0, max = 0;
  for (let p = 0; p < x.length; p += 4) { let d = 0; for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(x[p + c] - y[p + c])); if (d) { n++; max = Math.max(max, d); } }
  return { pixels: n, max };
};

test(`same-dimension metrics, repeatability and controls: ${names.join(", ")} · ${STYLES.join(",")}`, { timeout: 3_000_000 }, async (t) => {
  for (const name of names) {
    const { browser, skip } = await launch(pw, name.split("#")[0]);
    if (skip) { t.diagnostic(`skip ${name}: ${skip}`); continue; }
    const ref = await openRef(browser);
    open[name] = { browser, ...ref };
    closers.push(async () => { await ref.close(); await browser.close(); });
  }
  // like engine.probe: no launchable Chromium (a job without the engine browsers) is a skip, not a failure
  if (!open.chromium || !open["chromium#control"]) return t.skip("chromium did not launch");
  const ref = open.chromium.page;
  const rows = [];
  for (const style of STYLES) {
    const master = await shot(ref, R1, style, MASTER, [CW, CH]);
    const base900 = await shot(ref, R1, style, { width: 900, height: 1200 }, [900, 1200]);
    const base300 = await ref.evaluate(([w, h]) => window.__engineRef.lastDownscaled(w, h), [CW, CH]);
    for (const name of Object.keys(open)) {
      const page = open[name].page;
      const a = await shot(page, R1, style, { width: 900, height: 1200 }, [900, 1200]);
      const a300 = await page.evaluate(([w, h]) => window.__engineRef.lastDownscaled(w, h), [CW, CH]);
      const again = await shot(page, R1, style, { width: 900, height: 1200 }, [CW, CH]);
      const fresh = await openRef(open[name].browser);
      const freshShot = await shot(fresh.page, R1, style, { width: 900, height: 1200 }, [CW, CH]);
      await fresh.close();
      // same logical input on other devices of the same engine: DPR 2 desktop, and a phone viewport at DPR 3
      const dev = {};
      for (const [k, o] of [["dpr2", { deviceScaleFactor: 2 }], ["phone_390_dpr3", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 }]]) {
        const d = await openRef(open[name].browser, o);
        const ds = await shot(d.page, R1, style, { width: 900, height: 1200 }, [CW, CH]);
        dev[k] = ds.sha === a.sha;
        await d.close();
      }
      // option B diagnostic: the same render with the context as acquired before option B (no settings), against the master
      const legacy = await shot(page, R1, style, { width: 900, height: 1200, legacyContext: true }, [CW, CH]);
      const pair = await shot(page, R2, style, { width: 900, height: 1200 }, [CW, CH]);
      const row = {
        browser: `${name} ${open[name].browser.version()}`, style,
        repeat_same_page: again.sha === a.sha, repeat_fresh_context: freshShot.sha === a.sha,
        same_at_dpr2: dev.dpr2, same_on_phone_390_dpr3: dev.phone_390_dpr3,
        vs_chromium_900_native: round(await cmp(ref, a.d, base900.d)),
        vs_chromium_300: round(await cmp(ref, a300, base300)),
        vs_master_300: round(await cmp(ref, a300, master.d)),
        positive_01_vs_02_300: round(await cmp(ref, a300, pair.d)),
        legacy_context_vs_master_300: round(await cmp(ref, legacy.d, master.d)),
        legacy_context_same_as_default: legacy.sha === a.sha,
      };
      row.over_same_max = row.vs_master_300.diff_ratio > SAME_MAX;
      rows.push(row);
      t.diagnostic(`styles ${JSON.stringify(row)}`);
    }
  }
  // the controls hold, whatever the browsers show
  for (const r of rows) {
    assert.ok(r.repeat_same_page && r.repeat_fresh_context, `${r.browser} ${r.style}: repeatable in its own engine`);
    assert.ok(r.same_at_dpr2 && r.same_on_phone_390_dpr3, `${r.browser} ${r.style}: the device pixel ratio and viewport do not change the pixels`);
    assert.ok(r.positive_01_vs_02_300.diff_ratio >= DIFF_MIN, `${r.browser} ${r.style}: 01 vs 02 is told apart`);
    if (r.browser.startsWith("chromium#control")) assert.equal(r.vs_chromium_900_native.diff_ratio, 0, `${r.style}: a second Chromium is identical`);
  }
  // stroke and fill micro-repros against Chromium
  const vs = variants();
  const base = await ref.evaluate((v) => window.__engineRef.strokeProbe(v), vs);
  const micro = [];
  for (const name of Object.keys(open)) {
    if (name === "chromium") continue;
    const got = await open[name].page.evaluate((v) => window.__engineRef.strokeProbe(v), vs);
    vs.forEach((v, i) => micro.push({ browser: name, variant: v.label, ...pxDiff(got[i], base[i]) }));
  }
  // ablation of flow's first differing op (engine.ops: frame 1, op 13) on the engine's own canvas
  const F = [649.7809674739838, 1313.2294262945652], TO = [656.4333045666995, 1318.2415213049828], COL = "hsla(117,75%,39%,0.784)", LW = 7.279215381094073;
  const ab = [
    ["as recorded: fade 0.011, short segment", { fade: true, from: F, to: TO, lineWidth: LW, color: COL }],
    ["no fade", { fade: false, from: F, to: TO, lineWidth: LW, color: COL }],
    ["fade alpha 0.5", { fade: true, fadeAlpha: 0.5, from: F, to: TO, lineWidth: LW, color: COL }],
    ["fade alpha 1", { fade: true, fadeAlpha: 1, from: F, to: TO, lineWidth: LW, color: COL }],
    ["fade, opaque colour", { fade: true, from: F, to: TO, lineWidth: LW, color: "hsla(117,75%,39%,1)" }],
    ["fade, long segment (×6)", { fade: true, from: F, to: [F[0] + (TO[0] - F[0]) * 6, F[1] + (TO[1] - F[1]) * 6], lineWidth: LW, color: COL }],
    ["fade, integer endpoints", { fade: true, from: [650, 1314], to: [656, 1318], lineWidth: LW, color: COL }],
    ["fade, width 2", { fade: true, from: F, to: TO, lineWidth: 2, color: COL }],
    ["fade, round cap", { fade: true, from: F, to: TO, lineWidth: LW, color: COL, cap: "round" }],
    ["as recorded on a 64x64 canvas (same device pixels)", { fade: true, from: F, to: TO, lineWidth: LW, color: COL, small: true }],
    ["as recorded, 600x800 with willReadFrequently (software canvas)", { fade: true, from: F, to: TO, lineWidth: LW, color: COL, willReadFrequently: true }],
    ["as recorded, 64x64 with willReadFrequently", { fade: true, from: F, to: TO, lineWidth: LW, color: COL, small: true, willReadFrequently: true }],
  ];
  const abBase = await ref.evaluate((v) => window.__engineRef.flowOpAblation(v), ab.map((x) => x[1]));
  for (const name of Object.keys(open)) {
    if (name === "chromium") continue;
    const got = await open[name].page.evaluate((v) => window.__engineRef.flowOpAblation(v), ab.map((x) => x[1]));
    ab.forEach(([label], i) => micro.push({ browser: name, variant: `flow op 13 ablation: ${label}`, ...pxDiff(got[i], abBase[i]) }));
  }
  for (const m of micro.filter((x) => x.browser === "chromium#control")) assert.equal(m.pixels, 0, `control ${m.variant}`);
  for (const m of micro) t.diagnostic(`micro ${JSON.stringify(m)}`);
  if (process.env.STYLES_OUT) writeFileSync(process.env.STYLES_OUT, JSON.stringify({ thresholds: THRESHOLDS, rows, micro }, null, 2));
});
