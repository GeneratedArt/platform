// REL-408 (#56): /terms/, /returns/ and /shipping/ as a reader meets them.
// Countries come from _data/commerce.json; the text itself is checked by
// scripts/check_commerce_data.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, openPage, serveSite, settle, PROD_HOST, ROOT } from "./lib/harness.mjs";
import { axeSource } from "./lib/axe.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;
const PAGES = ["/terms/", "/returns/", "/shipping/"];
const COUNTRIES = JSON.parse(readFileSync(join(ROOT, "_data/commerce.json"), "utf8")).shippable_countries.list.map((c) => c.name);

for (const width of [1440, 390, 320]) {
  test(`policy pages at ${width}px: one heading, a draft notice, readable without sideways scroll; /shipping/ lists exactly the countries in the data file`, async () => {
    const { context, page } = await openPage(browser, { siteOrigin: origin(), viewport: { width, height: 900 }, hasTouch: width < 1000 });
    for (const path of PAGES) {
      await page.goto(origin() + path);
      await settle(page);
      assert.equal(await page.locator("h1").count(), 1, path);
      assert.match(await page.locator("main[data-policy]").innerText(), /draft/i, path);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(over <= 0, `${path} scrolls sideways by ${over}px`);
    }
    assert.ok(COUNTRIES.length > 0);
    assert.deepEqual((await page.locator("[data-countries] > li").allInnerTexts()).map((t) => t.trim()), COUNTRIES);
    for (const li of await page.locator("[data-countries] > li").all()) assert.ok(await li.isVisible());
    await context.close();
  });
}

for (const path of PAGES) {
  test(`axe: no color-contrast violation on ${path}`, { timeout: 60_000 }, async () => {
    const { context, page } = await openPage(browser, { siteOrigin: origin(), viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", bypassCSP: true });
    await page.goto(origin() + path);
    await settle(page);
    await page.addScriptTag({ content: axeSource });
    const r = await page.evaluate(() => window.axe.run(document, { runOnly: { type: "rule", values: ["color-contrast"] } }));
    assert.deepEqual(r.violations.flatMap((v) => v.nodes.map((n) => n.target.join(" "))), []);
    await context.close();
  });
}

test("each policy page opens from the links on /checkout/, by keyboard, and Back returns to /checkout/", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin(), viewport: { width: 1440, height: 900 } });
  for (const path of PAGES) {
    await page.goto(origin() + "/checkout/");
    await settle(page);
    assert.equal(await page.locator(`.ga-co-links a[href="${path}"]`).count(), 1, `${path} on the price screen`);
    await page.locator(`footer a[href="${path}"]`).focus(); // on every checkout screen
    await page.keyboard.press("Enter");
    await page.waitForURL(origin() + path);
    await page.goBack();
    await page.waitForURL(/\/checkout\//);
  }
  await context.close();
});
