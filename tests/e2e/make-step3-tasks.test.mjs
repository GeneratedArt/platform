// REL-603 (#96): step 3 of /make/ at 4× CPU slowdown. The frame at 20 s is 600 engine steps. Opening
// the step with reduced motion, moving the time slider and Capture each draw it, and none may hold
// the page for more than 200 ms at a time. Splitting the work must not change a pixel: after a
// reload the page draws the capture again in one go, and the two PNGs must be the same bytes.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite, settle } from "./lib/harness.mjs";
import { importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";

const LIMIT_MS = 200;
const CSV = { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) };
let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const idle = (page) => page.waitForSelector("[data-gen][data-painter]:not([aria-busy])", { timeout: 60_000 });

for (const reducedMotion of ["reduce", "no-preference"]) {
  test(`4× CPU, ${reducedMotion}: opening step 3, the time slider and Capture leave no task over ${LIMIT_MS} ms; the capture's bytes do not change`, { timeout: 120_000 }, async (t) => {
    const { context, page } = await openMake(browser, site, { routes: { guest: true }, reducedMotion });
    await importOwn(page, CSV);
    await page.waitForFunction(() => [...document.querySelectorAll("canvas[data-example]")].every((c) => c.dataset.painted === "110"), null, { timeout: 60_000 });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.evaluate(() => { window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: "longtask" }); });
    const longest = async (what) => {
      const d = await page.evaluate(() => { const x = window.__long; window.__long = []; return x; });
      t.diagnostic(`${what}: longest task ${Math.max(0, ...d)} ms`);
      assert.ok(Math.max(0, ...d) <= LIMIT_MS, `${what}: tasks ${d.join(", ")} ms`);
    };
    await page.click('[data-next="3"]');
    if (reducedMotion === "reduce") {
      // nothing half drawn: until the finished frame arrives the canvas is empty and says it is busy
      const early = await page.$eval("[data-gen]", (cv) => ({ busy: cv.getAttribute("aria-busy"), ink: cv.getContext("2d").getImageData(0, 0, 600, 800).data.some((v) => v) }));
      if (early.busy) assert.equal(early.ink, false, "no unfinished frame is shown under reduced motion");
    }
    await idle(page); await settle(page, 200);
    await longest("opening step 3");
    await page.locator("[data-scrub]").fill("15");
    await idle(page); await settle(page, 200);
    await longest("slider to 15 s");
    await page.click("[data-capture]");
    await page.waitForSelector(".gk-cap img", { timeout: 60_000 });
    await settle(page, 200);
    await longest("Capture");
    assert.equal(await page.textContent("[data-capture]"), "Capture this instant");
    const src = await page.getAttribute(".gk-cap img", "src");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await page.reload();
    await page.waitForSelector(".gk-cap img", { timeout: 60_000, state: "attached" });
    assert.ok(src.length > 10_000 && src === await page.getAttribute(".gk-cap img", "src"), "drawn in slices and in one go: the same PNG");
    await context.close();
  });
}

test("leaving step 3 while a capture is being drawn does not lose it, and two quick taps give two captures", async () => {
  const { context, page } = await openMake(browser, site, { routes: { guest: true }, reducedMotion: "reduce" });
  await importOwn(page, CSV);
  await page.click('[data-next="3"]');
  await page.evaluate(() => { const b = document.querySelector("[data-capture]"); b.click(); b.click(); document.querySelector('[data-go="2"]').click(); });
  assert.equal(await page.isVisible('[data-step="2"]'), true);
  await page.waitForFunction(() => document.querySelectorAll(".gk-cap img").length === 2, null, { timeout: 60_000 });
  assert.equal(await page.isVisible('[data-step="2"]'), true, "the step does not change when they arrive");
  assert.equal(await page.getAttribute("[data-capture]", "aria-busy"), null);
  await context.close();
});
