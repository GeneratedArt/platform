// REL-005 (#29) option B, diagnostics only: what the engine's CPU-backed context (willReadFrequently)
// costs against the context as acquired before option B, in each browser.
//   ENGINE_BROWSERS=chromium,firefox,webkit COST_OUT=cost.json node --test test/browser/engine.cost.test.mjs
// Per browser and context: live preview ms per frame (900x1200, 120 frames = 4 s, the player's
// draw-then-copy pattern on an attached canvas), direct render ms at 900x1200 (every style) and at
// the 3600x4800 master (flow only), each including the pixel read-back, since an accelerated canvas
// can defer its drawing until it is read; and the browser's processes' resident memory (Linux ps; a whole-browser
// figure, sampled before and after, so it is indicative only). Nothing is asserted beyond the
// run completing and both contexts drawing the same frame count.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { BROWSERS, launch, loadPlaywright, openRef } from "./harness.mjs";

const R1 = JSON.parse(readFileSync(new URL("../../../render-spike/fixtures/recipe.synthetic-01.json", import.meta.url), "utf8")).recipe;
const STYLES = (process.env.COST_STYLES || "flow,light").split(",");
const PROC = { chromium: /chrom|headless_shell/i, firefox: /firefox|Web Content|Isolated Web|RDD|Socket Process/i, webkit: /WebKit|MiniBrowser|pw_run/i };
const pw = await loadPlaywright();
const rows = [];

function rssMb(name) {
  try {
    const lines = execFileSync("ps", ["-eo", "rss=,args="], { encoding: "utf8" }).split("\n");
    return Math.round(lines.filter((l) => PROC[name].test(l) && !/node --test/.test(l)).reduce((a, l) => a + (parseInt(l, 10) || 0), 0) / 1024);
  } catch { return null; }
}
const r2 = (x) => Math.round(x * 100) / 100;

for (const name of BROWSERS) {
  test(`[${name}] live and direct cost, engine context vs before option B`, { timeout: 600000 }, async (t) => {
    const { browser, skip } = await launch(pw, name);
    if (skip) return t.skip(skip);
    try {
      for (const style of STYLES) for (const legacyContext of [true, false]) {
        const { page, close } = await openRef(browser);
        try {
          const rss0 = rssMb(name);
          const live = await page.evaluate(([j, o]) => window.__engineRef.liveCost(j, 120, o), [{ recipe: R1, style, width: 900, height: 1200 }, { legacyContext }]);
          const d900 = await page.evaluate((j) => window.__engineRef.render(j), { recipe: R1, style, captureT: 12000, width: 900, height: 1200, legacyContext });
          const dMaster = style === "flow" ? await page.evaluate((j) => window.__engineRef.render(j), { recipe: R1, style, captureT: 12000, width: 3600, height: 4800, legacyContext }) : null;
          const rss1 = rssMb(name);
          const row = { browser: `${name} ${browser.version()}`, style, context: legacyContext ? "before option B" : "engine (willReadFrequently)", live_ms_median: r2(live.ms_median), live_ms_p95: r2(live.ms_p95), live_ms_max: r2(live.ms_max), live_frames: live.frames, direct_900_ms: r2(d900.ms_total), direct_master_ms: dMaster ? r2(dMaster.ms_total) : null, rss_mb_before: rss0, rss_mb_after: rss1 };
          rows.push(row);
          t.diagnostic(JSON.stringify(row));
          assert.equal(live.frames, 120);
        } finally { await close().catch(() => {}); }
      }
    } finally { await browser.close().catch(() => {}); }
  });
}

after(() => { if (process.env.COST_OUT) writeFileSync(process.env.COST_OUT, JSON.stringify(rows, null, 1)); });
