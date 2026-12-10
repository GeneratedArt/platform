// REL-202 (#37): fonts are served from the site, consumer pages reach no
// third-party host, /verify/ says certificates are not issued, and /make/
// offers no wearable brand it cannot connect. All network mocked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, mockApi, openPage, serveSite, settle, PROD_HOST } from "./lib/harness.mjs";

const API = "https://api.generatedart.com";
const FONTS = [
  "inter-latin-400-normal.woff2", "inter-latin-500-normal.woff2", "inter-latin-600-normal.woff2",
  "jetbrains-mono-latin-400-normal.woff2", "jetbrains-mono-latin-500-normal.woff2", "jetbrains-mono-latin-700-normal.woff2",
];

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

test("the six font files are served from /assets/fonts/ as woff2", async () => {
  for (const f of FONTS) {
    const r = await fetch(`http://127.0.0.1:${site.port}/assets/fonts/${f}`);
    assert.equal(r.status, 200, f);
    const b = new Uint8Array(await r.arrayBuffer());
    assert.equal(String.fromCharCode(...b.slice(0, 4)), "wOF2", f);
  }
});

for (const path of ["/", "/make/", "/privacy/", "/privacy/health-data/", "/verify/"]) {
  test(`${path} requests nothing but the site and the API, and body text renders in Inter`, async () => {
    const { context, page, log, siteLog } = await openPage(browser, { siteOrigin: origin() });
    await page.goto(origin() + path, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await settle(page);
    const hosts = [...new Set(log.map((r) => r.origin))].filter((o) => o !== API);
    assert.deepEqual(hosts, [], `third-party requests from ${path}`);
    const family = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
    assert.match(family, /^"?Inter"?/);
    assert.equal(await page.evaluate(() => document.fonts.check('400 16px "Inter"')), true);
    const loaded = await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "")));
    assert.ok(loaded.includes("Inter"), `Inter loaded on ${path}`);
    assert.ok(siteLog.some((r) => r.path.startsWith("/assets/fonts/")), "fonts fetched from the site");
    await context.close();
  });
}

test("/verify/ says certificates are not issued yet and offers no lookup while the registry is closed", async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: origin(), api: mockApi({ "/v1/certificates/status": { json: { issuing: false } } }) });
  await page.goto(origin() + "/verify/");
  await assert.doesNotReject(page.getByText("Certificates are not issued yet").first().waitFor());
  assert.equal(await page.isDisabled("#ga-vf-id"), true);
  await page.focus("#ga-vf-check");
  await page.keyboard.press("Enter");
  assert.equal(log.filter((r) => r.path === "/v1/certificates/lookup").length, 0, "no lookup is sent");
  assert.match(await page.locator(".ga-example").getAttribute("data-label"), /^Example/);
  await context.close();
});

test("/make/ connect panel names no Apple Health or Google Fit, and its sentence about connecting is in .ga-unavail", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin(), viewport: { width: 390, height: 844 } });
  await page.goto(origin() + "/make/");
  await page.click("#gk-tab-wear");
  const panel = page.locator("#gk-panel-wear");
  await assert.doesNotReject(panel.waitFor({ state: "visible" }));
  const text = await panel.textContent();
  assert.doesNotMatch(text, /Apple Health|Google Fit/);
  const connect = await page.evaluate(() => document.querySelector("[data-ga-make]").dataset.copyConnect);
  assert.ok(connect.length > 20);
  assert.equal(await panel.locator(".ga-unavail", { hasText: connect }).count(), 1);
  assert.doesNotMatch(await page.locator("#gk-tab-wear").textContent(), /Apple Health|Google Fit/);
  await context.close();
});

test("/make/ import result uses the before-keep statement from the page, not a copy in the bundle", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin() });
  await page.goto(origin() + "/make/");
  const csv = "time,heart_rate\n" + Array.from({ length: 120 }, (_, i) => `2026-01-01T00:${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}Z,${60 + (i % 17)}`).join("\n");
  await page.setInputFiles("[data-file]", { name: "night.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const before = await page.evaluate(() => document.querySelector("[data-ga-make]").dataset.copyBeforeKeep);
  await assert.doesNotReject(page.locator("[data-file-result] .ga-notice--ok").waitFor());
  assert.ok((await page.locator("[data-file-result]").textContent()).includes(before));
  await context.close();
});
