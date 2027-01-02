// /make/ steps 2 and 3 are drawn by engine v1 (REL-304 #35): what is on screen is what is captured.
// Built page, synthetic data and mocks only, in Chromium and WebKit (Playwright's, not Safari on a phone).
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { serveSite, settle } from "./lib/harness.mjs";
import { engineUnavailable, launchEngine } from "./slice-a/projects.mjs";
import { chooseExample, importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";

const STYLES = ["flow", "pigment", "diffuse", "light", "geo", "type"];
const CSV = { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) };

/**
 * Pixels that differ between two pictures on the page (a canvas or an image) of the same size.
 * An image is read from its own PNG bytes: in WebKit, painting an <img> right after decode() can
 * give an empty picture. A picture that is really empty is named, not counted.
 */
const diff = (page, a, b) => page.evaluate(async ([a, b]) => {
  const read = async (sel) => {
    const el = document.querySelector(sel), cv = document.createElement("canvas");
    const src = el.src ? await createImageBitmap(new Blob([Uint8Array.from(atob(el.src.split(",")[1]), (ch) => ch.charCodeAt(0))], { type: "image/png" })) : el;
    cv.width = src.width; cv.height = src.height;
    const c = cv.getContext("2d", { willReadFrequently: true });
    c.drawImage(src, 0, 0);
    return c.getImageData(0, 0, cv.width, cv.height);
  };
  const x = await read(a), y = await read(b);
  if (x.width !== 600 || y.width !== 600 || x.height !== 800 || y.height !== 800) return `sizes ${x.width}×${x.height}, ${y.width}×${y.height}`;
  for (const [sel, p] of [[a, x], [b, y]]) if (!p.data.some((v) => v)) return `${sel} is empty`;
  let n = 0;
  for (let i = 0; i < x.data.length; i += 4) if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) n++;
  return n;
}, [a, b]);
const painted = (page) => page.waitForFunction(() => { const c = [...document.querySelectorAll("canvas[data-example]")]; return c.length === 6 && c.every((x) => x.dataset.painted === "110"); }, null, { timeout: 60000 });
const toStep3 = async (page, style) => {
  await page.click(`[data-style="${style}"]`);
  await page.click('[data-next="3"]');
  // The drawing starts a frame after the step is shown.
  await page.waitForSelector(`[data-step="3"]:not([hidden]) [data-gen][data-painter="${style}"]`);
};
const capture = async (page, n) => {
  await page.click("[data-capture]");
  await page.waitForFunction((n) => document.querySelectorAll(".gk-cap img").length === n, n);
};
const cap = (n) => `.gk-cap:nth-child(${n}) img`;

for (const engine of ["chromium", "webkit"]) {
  const unavailable = engineUnavailable(engine), host = engine === "chromium" ? undefined : "localhost";
  describe(`[${engine}]`, { skip: unavailable || false }, () => {
    let site, browser;
    before(async () => { site = await serveSite(); browser = await launchEngine(engine); });
    after(async () => { await browser?.close(); await site?.close(); });

    test("own data, reduced motion: every painter's picture is its capture, at 20 s and scrubbed back to 8 s", async () => {
      const { context, page } = await openMake(browser, site, { host, routes: { guest: true }, reducedMotion: "reduce", deviceScaleFactor: 2 });
      await importOwn(page, CSV);
      let n = 0;
      for (const style of STYLES) {
        await toStep3(page, style);
        await capture(page, ++n);
        const at20 = await diff(page, "[data-gen]", cap(n));
        assert.equal(at20, 0, `${style} at 20 s`);
        await page.locator("[data-scrub]").fill("8");
        await capture(page, ++n);
        const at8 = await diff(page, "[data-gen]", cap(n));
        assert.equal(at8, 0, `${style} at 8 s`);
        await page.click('[data-go="2"]');
        await page.waitForSelector('[data-step="2"]:not([hidden])');
      }
      // Control: the same check tells two painters, and two times of one painter, apart.
      assert.ok(await diff(page, cap(1), cap(3)) > 1000, "flow against pigment");
      assert.ok(await diff(page, cap(1), cap(2)) > 1000, "flow at 20 s against 8 s");
      await context.close();
    });

    test("render_completed (#41): one event for each drawing shown, with the style alone; coming back to it adds none", async () => {
      const { context, page, log } = await openMake(browser, site, { host, routes: { guest: true }, reducedMotion: "reduce" });
      const sent = () => log.filter((r) => r.path === "/v1/events").map((r) => JSON.parse(r.body)).filter((e) => e.event === "render_completed");
      await importOwn(page, CSV);
      await painted(page);
      assert.deepEqual(sent(), [], "the small previews of step 2 are not counted");
      for (const style of ["flow", "flow", "geo"]) {
        await toStep3(page, style);
        await settle(page, 200);
        await page.click('[data-go="2"]');
        await page.waitForSelector('[data-step="2"]:not([hidden])');
      }
      assert.deepEqual(sent(), [{ event: "render_completed", props: { style: "flow" } }, { event: "render_completed", props: { style: "geo" } }]);
      await context.close();
    });

    test("own data, live: paused part-way, the picture stands still and is the capture", async () => {
      const { context, page } = await openMake(browser, site, { host, routes: { guest: true }, deviceScaleFactor: 2 });
      await importOwn(page, CSV);
      await toStep3(page, "flow");
      const px = () => page.evaluate(() => document.querySelector("[data-gen]").toDataURL());
      const first = await px();
      await page.waitForFunction((f) => document.querySelector("[data-gen]").toDataURL() !== f, first);
      await settle(page, 1200);
      await page.click("[data-pause]");
      const still = await px();
      await settle(page, 400);
      assert.equal(await px(), still, "Pause holds the frame");
      await capture(page, 1);
      const d = await diff(page, "[data-gen]", cap(1));
      assert.equal(d, 0, "the paused frame is the capture");
      await page.click("[data-pause]");
      await page.waitForFunction((f) => document.querySelector("[data-gen]").toDataURL() !== f, still);
      await context.close();
    });

    test("Capture pressed before the drawing's first frame records the picture it opens with, not blank paper", async () => {
      const { context, page } = await openMake(browser, site, { host, routes: { guest: true } });
      await importOwn(page, CSV);
      // Step 3 and Capture in one task: no animation frame can run in between.
      await page.evaluate(() => { document.querySelector('[data-next="3"]').click(); document.querySelector("[data-capture]").click(); });
      await page.waitForSelector(cap(1));
      assert.match(await page.textContent(".gk-cap"), /captured at 0:01/);
      const colours = await page.$eval(cap(1), async (img) => {
        // from the PNG's own bytes, as in diff() above
        const png = await createImageBitmap(new Blob([Uint8Array.from(atob(img.src.split(",")[1]), (ch) => ch.charCodeAt(0))], { type: "image/png" }));
        const c = document.createElement("canvas"); c.width = png.width; c.height = png.height;
        const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(png, 0, 0);
        return new Set(new Uint32Array(x.getImageData(0, 0, c.width, c.height).data.buffer)).size;
      });
      assert.ok(colours > 50, `${colours} colours`);
      await context.close();
    });

    test("an example offers the same six painters, and its picture is its capture too", async () => {
      const { context, page } = await openMake(browser, site, { host, reducedMotion: "reduce", deviceScaleFactor: 2, query: "?style=dive" });
      await chooseExample(page, "wedding");
      await page.click('[data-next="2"]');
      assert.deepEqual(await page.$$eval("[data-style]", (b) => b.map((x) => x.dataset.style)), STYLES);
      await painted(page);
      await toStep3(page, "diffuse");
      await capture(page, 1);
      const d = await diff(page, "[data-gen]", cap(1));
      assert.equal(d, 0, "the example's picture is its capture");
      assert.match(await page.getAttribute(cap(1), "alt"), /example, not real data/);
      await context.close();
    });

    test("390 px touch: pictures keep the print's 3:4 and are not stretched to their box; nothing scrolls sideways", async () => {
      const { context, page } = await openMake(browser, site, { host, routes: { guest: true }, reducedMotion: "reduce", viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
      await importOwn(page, CSV);
      await painted(page);
      await toStep3(page, "geo");
      const shapes = await page.$$eval("canvas[data-example], [data-gen]", (c) => c.map((x) => ({ r: x.width / x.height, fit: getComputedStyle(x).objectFit })));
      assert.equal(shapes.length, 7);
      for (const s of shapes) { assert.ok(Math.abs(s.r - 0.75) < 0.01, `ratio ${s.r}`); assert.equal(s.fit, "contain"); }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
      await context.close();
    });
  });
}
