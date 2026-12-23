// REL-401 (#36): the object configurators, once their scripts have run, are
// labelled previews with no price and no order button. The source check is
// workers/api/test/client.noprices.test.mjs; this reads the rendered page,
// after every option has been chosen once.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, openPage, serveSite, settle, PROD_HOST } from "./lib/harness.mjs";

/** A currency code or symbol next to a digit, either way round. */
const MONEY = /\b(?:CHF|EUR|USD|GBP|AUD|CAD)\s?\d|[€£$]\s?\d|\d\s?(?:CHF|EUR|USD|GBP|€|£)/;

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

for (const kind of ["jewellery", "cloth"]) {
  test(`/objects/${kind}/ is a labelled preview: no amount and no order button, whatever is configured`, async () => {
    const { context, page } = await openPage(browser, { siteOrigin: `http://${PROD_HOST}:${site.port}` });
    await page.goto(`http://${PROD_HOST}:${site.port}/objects/${kind}/`);
    await settle(page);
    const check = async (when) => {
      const text = await page.innerText("main");
      assert.match(text, /Preview · cannot be ordered/i, when);
      assert.doesNotMatch(text, MONEY, when);
      const order = await page.$$eval("main button", (b) => b.map((x) => x.textContent.trim()).filter((t) => /order|buy|cart|checkout/i.test(t)));
      assert.deepEqual(order, [], when);
    };
    await check("on load");
    const options = await page.locator("[data-groups] button").count();
    assert.ok(options > 3, `the configurator rendered (${options} options)`);
    for (let i = 0; i < options; i++) {
      await page.locator("[data-groups] button").nth(i).click();
      await check(`after option ${i + 1}`);
    }
    await context.close();
  });
}
