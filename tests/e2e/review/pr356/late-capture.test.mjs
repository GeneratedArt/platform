// Review of #356: a capture that arrives after the visitor moved on. Synthetic data only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite } from "../../lib/harness.mjs";
import { importOwn, openMake, syntheticCsv } from "../../lib/make-flow.mjs";
const CSV = { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) };
let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

async function first() {
  const { context, page } = await openMake(browser, site, { routes: { guest: true }, reducedMotion: "reduce" });
  await importOwn(page, CSV);
  await page.click('[data-next="3"]');
  await page.waitForSelector("[data-gen][data-painter]");
  await page.click("[data-capture]");
  await page.waitForFunction(() => document.querySelectorAll(".gk-cap img").length === 1, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  await page.locator("[data-scrub]").fill("8");
  return { context, page };
}
const caps = (page) => page.evaluate(() => [...document.querySelectorAll(".gk-cap")].map((c) => ({ use: c.querySelector("[data-use]").textContent, preview: c.querySelector(".ga-mono div").textContent.replace("preview ", ""), src: c.querySelector("img").src })));

test("#356: the visitor picks capture 1 while capture 2 is being drawn: capture 1 stays in use (it is what Keep sends)", async () => {
  const { context, page } = await first();
  await page.click("[data-capture]"); // capture 2, at 8 s
  await page.waitForTimeout(60);
  await page.click('[data-use="0"]');
  await page.waitForFunction(() => document.querySelectorAll(".gk-cap img").length === 2, null, { timeout: 30000 });
  assert.deepEqual((await caps(page)).map((c) => c.use), ["using", "use"]);
  await context.close();
});

test("#356: step 4 and 5 show capture 1 while capture 2 arrives: what is shown is what Download gives", async () => {
  const { context, page } = await first();
  await page.click("[data-capture]");
  await page.waitForTimeout(60);
  await page.click('[data-next="4"]'); // enabled: capture 1 exists
  const shown = await page.textContent("[data-use-seed]");
  await page.waitForFunction(() => document.querySelectorAll(".gk-cap img").length === 2, null, { timeout: 30000 });
  await page.waitForTimeout(200);
  assert.equal(await page.isVisible('[data-step="4"]'), true);
  const using = (await caps(page)).find((c) => c.use === "using");
  assert.equal(await page.textContent("[data-use-seed]"), using.preview, `the page still says it is drawn from ${shown}`);
  await context.close();
});
