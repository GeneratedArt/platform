// REL-202 (#37): fonts are served from the site, consumer pages reach no
// third-party host, /verify/ says certificates are not issued, and /make/
// offers no wearable brand it cannot connect. All network mocked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, mockApi, openPage, serveSite, settle, PROD_HOST } from "./lib/harness.mjs";
import { importOwn, openMake, SYNTHETIC_PROVIDER } from "./lib/make-flow.mjs";

const API = "https://api.generatedart.com";
const FONTS = [
  "inter-latin-400-normal.woff2", "inter-latin-500-normal.woff2", "inter-latin-600-normal.woff2",
  "jetbrains-mono-latin-400-normal.woff2", "jetbrains-mono-latin-500-normal.woff2", "jetbrains-mono-latin-700-normal.woff2",
  "space-grotesk-latin-600-normal.woff2", "space-grotesk-latin-700-normal.woff2",
];

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

test("the eight font files are served from /assets/fonts/ as woff2", async () => {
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
    assert.ok(loaded.includes("Space Grotesk"), `headings in Space Grotesk on ${path}`);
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

test("/make/ connect: no Apple Health or Google Fit; the connect sentence comes from the page, on the card and on the leaving screen", async () => {
  const { context, page } = await openMake(browser, site, { viewport: { width: 390, height: 844 }, routes: { provider: { ...SYNTHETIC_PROVIDER, invited: true } } });
  await page.click('button[data-path="connect"]');
  const panel = page.locator("#gk-panel-wear");
  await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "leaving");
  const text = await panel.textContent();
  assert.doesNotMatch(text, /Apple Health|Google Fit/);
  const connect = await page.evaluate(() => document.querySelector("[data-ga-make]").dataset.copyConnect);
  assert.ok(connect.length > 20);
  assert.ok(text.includes(connect), "leaving screen carries the page's connect sentence (S04 panel reads data-copy-connect)");
  assert.ok((await page.locator('button[data-path="connect"]').textContent()).includes(connect));
  assert.doesNotMatch(await page.locator('button[data-path="connect"]').textContent(), /Apple Health|Google Fit/);
  assert.match(await page.locator('button[data-path="connect"]').textContent(), /Invite-only preview/i);
  // S04's leaving screen offers "Stay here" back to the cards; Import is offered on the screens before it.
  assert.equal(await panel.getByRole("button", { name: "Stay here" }).count(), 1);
  await context.close();
});

test("/make/ import uses the before-keep statement from the page, not a copy in the bundle", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin() });
  await page.goto(origin() + "/make/");
  const csv = "time,heart_rate\n" + Array.from({ length: 120 }, (_, i) => `2026-01-01T00:${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}Z,${60 + (i % 17)}`).join("\n");
  const before = await page.evaluate(() => document.querySelector("[data-ga-make]").dataset.copyBeforeKeep);
  await importOwn(page, { name: "night.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.click('[data-go="1"]');
  assert.ok((await page.locator("[data-cont1]").textContent()).includes(before));
  await context.close();
});
