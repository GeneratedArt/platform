// REL-304 (#35) acceptance, browser part. Run: npm run test:browser
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test, after } from "node:test";
import { BROWSERS, THRESHOLDS, compare, launch, loadPlaywright, openRef, renderDown } from "./harness.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";

const STYLES = ["flow", "pigment", "diffuse", "light", "geo", "type"];
const pw = await loadPlaywright();
const R1 = syntheticRecipe(1), R2 = syntheticRecipe(2);
const T = 12000;
export const results = [];

for (const name of BROWSERS) {
  const { browser, skip } = await launch(pw, name);
  after(() => browser?.close());

  test(`[${name}] same input twice in fresh pages gives the same RGBA hash, every style`, { skip }, async () => {
    for (const style of STYLES) {
      const hs = [];
      for (let k = 0; k < 2; k++) {
        const { page, close } = await openRef(browser);
        hs.push((await page.evaluate((j) => window.__engineRef.render(j), { recipe: R1, style, captureT: T, width: 1200, height: 1600 })).sha256_pixels);
        await close();
      }
      assert.equal(hs[0], hs[1], style);
    }
  });

  test(`[${name}] two generated series differ by at least different_min, every style`, { skip }, async () => {
    const { page, close } = await openRef(browser);
    for (const style of STYLES) {
      const a = await renderDown(page, { recipe: R1, style, captureT: T, width: 600, height: 800 });
      const b = await renderDown(page, { recipe: R2, style, captureT: T, width: 600, height: 800 });
      const m = await compare(page, a.down, b.down);
      results.push({ browser: name, test: "series-1-vs-2", style, ...m });
      assert.ok(m.diff_ratio >= THRESHOLDS.different_min, `${style}: diff_ratio ${m.diff_ratio.toFixed(4)} < ${THRESHOLDS.different_min}`);
    }
    await close();
  });

  test(`[${name}] 600×800 @1x, 1200×1600 @2x and a 390 px viewport agree within same_max, every style`, { skip }, async () => {
    const shots = {};
    const variants = [
      { key: "600@1x", ctx: { deviceScaleFactor: 1 }, size: [600, 800] },
      { key: "1200@2x", ctx: { deviceScaleFactor: 2 }, size: [1200, 1600] },
      { key: "390vw@3x", ctx: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 }, size: [1170, 1560] },
    ];
    for (const v of variants) {
      const { page, close } = await openRef(browser, v.ctx);
      for (const style of STYLES) shots[v.key + style] = (await renderDown(page, { recipe: R1, style, captureT: T, width: v.size[0], height: v.size[1] })).down;
      await close();
    }
    const { page, close } = await openRef(browser);
    const fails = [];
    for (const style of STYLES) for (const [x, y] of [["600@1x", "1200@2x"], ["600@1x", "390vw@3x"], ["1200@2x", "390vw@3x"]]) {
      const m = await compare(page, shots[x + style], shots[y + style]);
      results.push({ browser: name, test: `size ${x} vs ${y}`, style, ...m });
      if (m.diff_ratio > THRESHOLDS.same_max) fails.push(`${style} ${x}/${y}: ${m.diff_ratio.toFixed(4)}`);
    }
    await close();
    assert.deepEqual(fails, []);
  });

  test(`[${name}] live play to 12.0 s at ~10 fps equals a direct render at 12.0 s`, { skip }, async (t) => {
    // throttle requestAnimationFrame to ~10 fps before the engine loads
    // every callback in an allowed frame runs; frames closer than 95 ms to the last allowed one are skipped
    const init = () => { const raf = window.requestAnimationFrame.bind(window); let allowed = -1e9; window.requestAnimationFrame = (cb) => raf(function tick(now) { if (now !== allowed && now - allowed < 95) return raf(tick); allowed = now; cb(now); }); };
    const { page, close } = await openRef(browser, { init });
    const job = { recipe: R1, style: "flow", width: 600, height: 800 };
    const live = await page.evaluate(([j, t]) => window.__engineRef.playUntil(j, t), [job, 12000]);
    const liveD = await page.evaluate(() => window.__engineRef.lastDownscaled(600, 800));
    const direct = await page.evaluate((j) => window.__engineRef.render(j), { ...job, captureT: 12000 });
    const directD = await page.evaluate(() => window.__engineRef.lastDownscaled(600, 800));
    // on a mismatch, say how far apart the two are before failing
    if (live.sha256_pixels !== direct.sha256_pixels) t.diagnostic(`live vs direct: ${JSON.stringify(await page.evaluate(([a, b]) => window.__engineRef.compare(a, b, 0), [liveD, directD]))}`);
    await close();
    assert.equal(live.frame, 360);
    assert.equal(live.sha256_pixels, direct.sha256_pixels);
  });

  test(`[${name}] live play on a detached canvas to 12.0 s equals a direct render at 12.0 s`, { skip }, async () => {
    // same as above without adding the canvas to the page, to tell a
    // presentation (attached-canvas) effect from an accumulation one
    const init = () => { const raf = window.requestAnimationFrame.bind(window); let allowed = -1e9; window.requestAnimationFrame = (cb) => raf(function tick(now) { if (now !== allowed && now - allowed < 95) return raf(tick); allowed = now; cb(now); }); };
    const { page, close } = await openRef(browser, { init });
    const job = { recipe: R1, style: "flow", width: 600, height: 800 };
    const live = await page.evaluate(([j, t]) => window.__engineRef.playUntil(j, t, { attach: false }), [job, 12000]);
    const direct = await page.evaluate((j) => window.__engineRef.render(j), { ...job, captureT: 12000 });
    await close();
    assert.equal(live.frame, 360);
    assert.equal(live.sha256_pixels, direct.sha256_pixels);
  });

  test(`[${name}] a capture at 0.5 s records the contract fields and replays to the same pixels`, { skip }, async () => {
    const { page, close } = await openRef(browser);
    const out = await page.evaluate(([j, t]) => window.__engineRef.captureAndReplay(j, t), [{ recipe: R1, style: "geo", width: 600, height: 800 }, 500]);
    assert.equal(out.record.engine_version, "1.0.0");
    assert.equal(out.record.style, "geo");
    assert.equal(out.record.capture_t_ms, 500);
    assert.equal(out.sha_capture, out.sha_replay);
    await close();
  });
}

after(() => { if (process.env.ENGINE_RESULTS) writeFileSync(process.env.ENGINE_RESULTS, JSON.stringify(results, null, 1)); });
