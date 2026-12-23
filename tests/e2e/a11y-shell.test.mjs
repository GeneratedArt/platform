// REL-602 (#38), shared shell: skip link, live regions, target sizes in the
// header and footer, no sideways scroll on narrow phones.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, mockApi, openPage, serveSite, settle, PROD_HOST } from "./lib/harness.mjs";
import { smallTargets } from "./lib/a11y-probes.mjs";
import { axeSource } from "./lib/axe.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

for (const path of ["/", "/make/", "/privacy/"]) {
  test(`${path}: first Tab lands on a visible skip link; Enter moves focus into #ga-content`, async () => {
    const { context, page } = await openPage(browser, { siteOrigin: origin(), viewport: { width: 1440, height: 900 } });
    await page.goto(origin() + path);
    await settle(page);
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      const r = el.getBoundingClientRect();
      return { cls: el.className, text: el.textContent.trim(), w: r.width, h: r.height, x: r.x, y: r.y, vw: innerWidth, vh: innerHeight };
    });
    assert.match(info.cls, /ga-skip/);
    assert.equal(info.text, "Skip to content");
    assert.ok(info.w > 1 && info.h >= 44, `skip link box ${info.w}×${info.h}`);
    assert.ok(info.x >= 0 && info.y >= 0 && info.x + info.w <= info.vw && info.y + info.h <= info.vh, "inside the viewport");
    await page.keyboard.press("Enter");
    const inContent = await page.evaluate(() => {
      const c = document.getElementById("ga-content");
      return c.contains(document.activeElement);
    });
    assert.ok(inContent, "focus moved into #ga-content");
    await context.close();
  });
}

test("every ga page has exactly one polite status and one alert live region from the layout", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin() });
  for (const path of ["/", "/make/", "/orders/", "/verify/", "/privacy/"]) {
    await page.goto(origin() + path);
    const n = await page.evaluate(() => ({
      status: document.querySelectorAll("#ga-status[role=status][aria-live=polite]").length,
      alert: document.querySelectorAll("#ga-alert[role=alert]").length,
    }));
    assert.deepEqual(n, { status: 1, alert: 1 }, path);
  }
  await context.close();
});

for (const width of [390, 320]) {
  for (const path of ["/", "/make/", "/privacy/", "/orders/", "/verify/"]) {
    test(`${path} at ${width}px with touch: header, drawer and footer targets ≥ 44×44, no sideways scroll`, async () => {
      const { context, page } = await openPage(browser, { siteOrigin: origin(), viewport: { width, height: 800 }, hasTouch: true });
      await page.goto(origin() + path);
      await settle(page);
      const menu = page.locator("[data-ga-menu]");
      if (await menu.isVisible()) await menu.tap();
      await settle(page, 150);
      const bad = await page.evaluate(smallTargets, ".ga-header, .ga-footer");
      assert.deepEqual(bad, [], `targets under 44px: ${JSON.stringify(bad)}`);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideways <= 0, `page scrolls sideways by ${sideways}px`);
      await context.close();
    });
  }
}

// axe-core colour-contrast over the consumer pages (the /make/ steps are
// re-checked step by step in a11y-make.test.mjs).

for (const path of ["/", "/make/", "/orders/", "/verify/", "/privacy/"]) {
  test(`axe: no color-contrast violation on ${path}`, { timeout: 60_000 }, async () => {
    const { context, page } = await openPage(browser, { siteOrigin: origin(), viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", bypassCSP: true });
    await page.goto(origin() + path);
    await settle(page);
    await page.addScriptTag({ content: axeSource });
    const result = await page.evaluate(() => window.axe.run({ exclude: [["canvas"]] }, { runOnly: { type: "rule", values: ["color-contrast"] } }));
    const nodes = result.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(" ")} — ${n.any.map((a) => a.message).join("; ")}`));
    assert.deepEqual(nodes, []);
    await context.close();
  });
}

test("/orders/ signed out asks to sign in, with no example order; /verify/ has no inline handler and says Not open yet when the registry is closed", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin(), api: mockApi({ "GET /v1/orders": { status: 401, json: { error: "unauthenticated" } }, "/v1/certificates/status": { json: { issuing: false } } }) });
  await page.goto(origin() + "/orders/");
  await page.waitForSelector('#ga-orders[data-view="signin"]');
  assert.equal(await page.getAttribute('#ga-orders [data-view-only="signin"] a', "href"), "/account/?next=/orders/");
  assert.doesNotMatch(await page.content(), /GA-EXAMPLE-0001|signature on delivery/);
  await page.goto(origin() + "/verify/");
  assert.equal(await page.locator("[onsubmit]").count(), 0);
  await page.waitForSelector('#ga-verify[data-state="notissued"]');
  assert.equal(await page.textContent("#ga-vf-h"), "Certificates are not issued yet.");
  assert.equal(await page.getAttribute("#ga-vf-check", "aria-disabled"), "true");
  assert.equal(await page.isDisabled("#ga-vf-id"), true);
  await page.waitForFunction(() => /Certificates are not issued yet/.test(document.getElementById("ga-status")?.textContent || ""));
  await context.close();
});
