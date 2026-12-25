// REL-603 (#96): a full library page on a phone. Twenty kept pieces, each preview 800 kB (a 600 × 800
// Flow preview is that size), on a simulated 1.6 Mbit/s link that parallel downloads share. The page
// downloads only previews within one screen of the viewport, so the first ones are not held up by
// eighteen nobody has scrolled to.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, mockApi, openPage, serveSite, PROD_HOST } from "./lib/harness.mjs";
import { makeRoutes } from "./lib/make-flow.mjs";

const N = 20, BYTES = 800_000, LINK = (1.6 * 1024 * 1024) / 8, TICK_MS = 50;
const IDS = Array.from({ length: N }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
let browser, site, png;
const origin = () => `http://${PROD_HOST}:${site.port}`;
before(async () => {
  site = await serveSite(); browser = await launch();
  const page = await browser.newPage();
  png = Buffer.from(await page.evaluate(() => { const c = Object.assign(document.createElement("canvas"), { width: 600, height: 800 }); c.getContext("2d").fillRect(100, 100, 300, 300); return c.toDataURL("image/png").split(",")[1]; }), "base64");
  await page.close();
});
after(async () => { await browser?.close(); await site?.close(); });

/** Each open download gets an equal share of the link. */
function slowLink() {
  const open = new Set();
  const timer = setInterval(() => {
    const share = (LINK * TICK_MS) / 1000 / open.size;
    for (const d of [...open]) if ((d.left -= share) <= 0) { open.delete(d); d.done(); }
  }, TICK_MS);
  timer.unref(); // a failed test must not keep the process open
  return { download: (bytes) => new Promise((done) => open.add({ left: bytes, done })), stop: () => clearInterval(timer) };
}

async function library({ slow = false } = {}) {
  const pieces = IDS.map((id, i) => ({ id, is_sample: i === 1, orderable: i !== 1, style_id: "flow", engine_version: "1.0.0", kept_at: 1_900_000_000 - i, preview_url: `/v1/pieces/${id}/preview` }));
  const { context, page } = await openPage(browser, { siteOrigin: origin(), api: mockApi(makeRoutes({ guest: true, "GET /v1/pieces": { status: 200, json: { pieces, next_cursor: null } } })), viewport: { width: 390, height: 844 }, hasTouch: true });
  const asked = [], link = slowLink();
  await context.route("**/v1/pieces/*/preview", async (route) => {
    asked.push(new URL(route.request().url()).pathname.split("/")[3]);
    if (slow) await link.download(BYTES);
    await route.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": origin(), "access-control-allow-credentials": "true" }, body: png }).catch(() => {});
  });
  const t0 = Date.now();
  await page.goto(origin() + "/pieces/");
  await page.waitForSelector(`#ga-pieces-grid li:nth-child(${N})`);
  return { page, asked, t0, close: async () => { link.stop(); await context.close(); } };
}

test("only previews near the screen are downloaded; scrolling loads the rest, each once; every link has a name before its picture", async () => {
  const { page, asked, close } = await library();
  await page.waitForSelector("#ga-pieces-grid li:nth-child(1) img");
  await page.waitForTimeout(500);
  assert.ok(asked.length < 8, `${asked.length} of ${N} previews were asked for before scrolling`);
  const last = page.locator("#ga-pieces-grid a.ga-piece-link").last();
  assert.equal(await last.locator("img").count(), 0);
  const names = await page.$$eval("#ga-pieces-grid li", (li) => li.map((x) => [x.querySelector("a").getAttribute("aria-label"), x.querySelector(".ga-piece-caption").textContent, x.querySelector(".ga-piece-fact").textContent]));
  names.forEach(([name, caption, kept], i) => assert.equal(name, `${i === 1 ? "Example. " : ""}${kept}. ${caption} Open`));
  // keyboard: focus alone brings the last one in
  await last.focus();
  await last.locator("img").waitFor();
  for (let i = 0; i < N; i++) await page.locator("#ga-pieces-grid li").nth(i).scrollIntoViewIfNeeded();
  await page.waitForFunction((n) => document.querySelectorAll("#ga-pieces-grid img").length === n, N);
  assert.deepEqual([...asked].sort(), IDS);
  await close();
});

test("on slow 4G the first preview shows within 25 s", { timeout: 120_000 }, async (t) => {
  // all twenty at once share the link and finish together, after about 76 s
  const { page, asked, t0, close } = await library({ slow: true });
  await page.waitForSelector("#ga-pieces-grid img", { timeout: 100_000 });
  const ms = Date.now() - t0;
  t.diagnostic(`first preview after ${ms} ms, ${asked.length} downloads open`);
  assert.ok(ms <= 25_000, `${ms} ms`);
  await close();
});
