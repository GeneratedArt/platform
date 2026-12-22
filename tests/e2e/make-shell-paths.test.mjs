// /make/ shell paths and steps (REL-106 #48): the order step prices only from the catalogue, a
// capture of your own data at a frame other than the first, Back from an entry or the picker,
// unknown step addresses, two tabs, Back after switching paths, and reloads that never turn the
// example on by themselves. Synthetic data and mocks only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launch, serveSite, settle } from "./lib/harness.mjs";
import { chooseExample, importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";
import { savedAt } from "./lib/keep-flow.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const CSV = (n = 300) => ({ name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(n)) });
/** One synthetic product with one available print variant (REL-401 shape). */
const CATALOG = {
  status: 200,
  json: {
    version: "synthetic-1", currency: "EUR", shippable_countries: ["FR"], destination: null,
    products: [{ id: "prd-synthetic", slug: "print", name: "Synthetic print", description: null, variants: [
      { id: "var-synthetic", sku: "SYN-30x40", name: "30 × 40 cm", paper: "cotton rag", size_label: "30 × 40", aspect: "3:4", price: { amount_minor: 4500, currency: "EUR", tax_included: true }, available: true },
    ] }],
  },
};
const state = (page) => page.evaluate(() => ({
  step: document.querySelector("[data-step]:not([hidden])")?.dataset.step,
  pressed: [...document.querySelectorAll("button[data-path]")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.path),
  panels: [...document.querySelectorAll("[data-path-panel]")].filter((p) => !p.hidden).map((p) => p.dataset.pathPanel),
  example: document.querySelectorAll(".gk-example-tag:not([hidden]), [data-example-band]:not([hidden])").length > 0 && !!document.querySelector("button[data-path=example][aria-pressed=true]"),
  d: new URL(location.href).searchParams.get("d"),
}));
async function toCapture(page) {
  await page.click('[data-next="3"]');
  await page.waitForSelector('[data-step="3"]:not([hidden])');
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap");
}

test("step 5 prices only the print, from GET /v1/catalog; the other forms say preview and not in our catalogue; no catalogue, no invented price", async () => {
  for (const [catalog, price] of [[CATALOG, /45/], [{ status: 503, json: { error: "unavailable" } }, /Price unavailable/]]) {
    const { context, page, log } = await openMake(browser, site, { routes: { guest: true, "GET /v1/catalog": catalog } });
    await importOwn(page, CSV());
    await toCapture(page);
    await page.click('[data-next="4"]');
    await page.waitForSelector('[data-step="4"]:not([hidden])');
    // The print and one other form.
    for (const id of ["print", "pendant"]) {
      const b = page.locator(`[data-form-toggle="${id}"]`);
      if ((await b.getAttribute("aria-pressed")) !== "true") await b.click();
    }
    await page.click('[data-next="5"]');
    await page.waitForSelector('[data-step="5"]:not([hidden])');
    await page.waitForFunction(() => !/loading price/.test(document.querySelector("[data-print-price]")?.textContent || "loading price"));
    assert.match(await page.textContent("[data-print-price]"), price);
    const rows = await page.$$eval("[data-items] .ga-box", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ")));
    const others = rows.filter((t) => !/Synthetic print|Print/.test(t.split("·")[0]));
    assert.ok(others.length >= 1, "a form other than the print is listed");
    for (const t of others) {
      assert.match(t, /Preview · cannot be ordered/);
      assert.match(t, /not in our catalogue/);
      assert.doesNotMatch(t, /€|EUR|\$|£/, "no price on a preview form");
    }
    assert.ok(log.some((r) => r.method === "GET" && r.path === "/v1/catalog"), "the price comes from the catalogue");
    await context.close();
  }
});

test("step 5 with the catalogue down: no price, Retry asks again and keeps focus; when it answers, the server's name and price show and are announced", async () => {
  const { context, page, log, routes } = await openMake(browser, site, { routes: { guest: true, "GET /v1/catalog": { status: 503, json: { error: "unavailable" } } }, viewport: { width: 320, height: 640 }, hasTouch: true });
  await importOwn(page, CSV());
  await toCapture(page);
  await page.click('[data-next="4"]');
  const b = page.locator('[data-form-toggle="print"]');
  if ((await b.getAttribute("aria-pressed")) !== "true") await b.click();
  await page.click('[data-next="5"]');
  const retry = page.locator("[data-catalog-retry]");
  await retry.waitFor();
  assert.match(await page.textContent("[data-catalog-down]"), /Print options are not available right now/);
  assert.doesNotMatch(await page.textContent('[data-step="5"]'), /[€$£]\s?\d|\d\s?(€|EUR)/, "no price anywhere on the step");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), "no sideways scroll");
  const asked = () => log.filter((r) => r.path === "/v1/catalog").length;
  const n = asked();
  await retry.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /still not available/.test(document.body.textContent));
  assert.equal(asked(), n + 1, "one request per Retry");
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-catalog-retry")), true, "focus stays on Retry");
  routes["GET /v1/catalog"] = { status: 200, json: { ...CATALOG.json, products: CATALOG.json.products.map((p) => ({ ...p, name: "Another print", variants: p.variants.map((v) => ({ ...v, price: { ...v.price, amount_minor: 6700 } })) })) } };
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /67/.test(document.querySelector("[data-print-price]")?.textContent || ""));
  assert.equal(await retry.count(), 0);
  assert.match(await page.textContent("[data-items]"), /Another print/);
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-print-price")), true, "focus moves to the price");
  await context.close();
});

test("own data captured at 8 s: the capture says 0:08, its engine v1 image differs from a capture at 0 s, and the draft stores 8000 ms", async () => {
  const { context, page } = await openMake(browser, site, { routes: { guest: true }, reducedMotion: "reduce" });
  await importOwn(page, CSV());
  await page.click('[data-next="3"]');
  await page.waitForSelector('[data-step="3"]:not([hidden])');
  await page.click("[data-capture]");
  await page.waitForFunction(() => document.querySelectorAll(".gk-cap").length === 1);
  await page.locator("[data-scrub]").fill("8");
  await settle(page, 100);
  await page.click("[data-capture]");
  await page.waitForFunction(() => document.querySelectorAll(".gk-cap").length === 2);
  const caps = await page.$$eval(".gk-cap", (els) => els.map((e) => ({ text: e.textContent, src: e.querySelector("img").getAttribute("src") })));
  assert.match(caps[1].text, /captured at 0:08/);
  assert.notEqual(caps[1].src, caps[0].src, "a different frame, a different image");
  const id = new URL(page.url()).searchParams.get("d");
  const t = await page.waitForFunction((id) => new Promise((res) => {
    const r = indexedDB.open("ga-make");
    r.onerror = () => res(null);
    r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").get(id); g.onsuccess = () => res(g.result?.capture_time === 8000 ? 8000 : null); g.onerror = () => res(null); };
  }), id);
  assert.equal(await t.jsonValue(), 8000);
  await context.close();
});

test("Back from the connect entry or the import picker leaves /make/ (step 1 choices are not history entries); coming back starts with nothing chosen", async () => {
  for (const open of ["connect", "import"]) {
    const { context, page, siteOrigin } = await openMake(browser, site, { routes: { guest: true } });
    await page.goto(siteOrigin + "/");
    await page.goto(siteOrigin + "/make/");
    await settle(page, 200);
    await page.click(`button[data-path="${open}"]`);
    if (open === "import") {
      await page.setInputFiles("#gk-import-file", CSV());
      await page.locator("[data-picker-host] button", { hasText: "Make the artwork" }).waitFor();
    }
    assert.deepEqual((await state(page)).pressed, [open]);
    await page.goBack();
    await page.waitForURL(siteOrigin + "/");
    await page.goForward();
    await page.waitForSelector('[data-step="1"]:not([hidden])');
    await settle(page, 200);
    const s = await state(page);
    assert.deepEqual(s.pressed, [], `${open}: no path chosen on return`);
    assert.deepEqual(s.panels, []);
    assert.equal(s.example, false);
    await context.close();
  }
});

test("unknown step addresses fall back to step 1 with nothing chosen; a step asked for without a draft is not opened", async () => {
  for (const q of ["#step-9", "#step-x", "#step-0", "#step-3", "?d=not-a-draft#step-4"]) {
    const { context, page } = await openMake(browser, site, { routes: { guest: true }, query: q });
    const s = await state(page);
    assert.equal(s.step, "1", q);
    assert.deepEqual(s.pressed, [], q);
    assert.equal(s.example, false, q);
    await context.close();
  }
});

test("two tabs keep separate drafts: own data in one, the example in the other; each reloads as it was", async () => {
  const { context, page: a, siteOrigin } = await openMake(browser, site, { routes: { guest: true } });
  const b = await context.newPage();
  await b.goto(siteOrigin + "/make/");
  await settle(b, 200);
  await importOwn(a, CSV());
  await chooseExample(b);
  await b.click('[data-next="2"]');
  await a.waitForFunction(() => new URL(location.href).searchParams.get("d"));
  await b.waitForFunction(() => new URL(location.href).searchParams.get("d"));
  const [sa, sb] = [await state(a), await state(b)];
  assert.notEqual(sa.d, sb.d, "one draft per tab");
  await a.reload(); await b.reload();
  await a.waitForSelector('[data-step="2"]:not([hidden])');
  await b.waitForSelector('[data-step="2"]:not([hidden])');
  const [ra, rb] = [await state(a), await state(b)];
  assert.deepEqual(ra.pressed, ["import"]);
  assert.equal(ra.example, false, "the own-data tab never shows the example");
  assert.deepEqual(rb.pressed, ["example"]);
  assert.equal(ra.d, sa.d); assert.equal(rb.d, sb.d);
  await context.close();
});

test("Back after switching from own data to the example moves between steps of the current draft; it never switches the path on its own", async () => {
  const { context, page } = await openMake(browser, site, { routes: { guest: true } });
  await importOwn(page, CSV());
  await page.click('[data-go="1"]');
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await savedAt(page, 2);
  const seen = [];
  for (let i = 0; i < 2; i++) {
    await page.goBack();
    await settle(page, 300);
    const s = await state(page);
    if (!new URL(page.url()).pathname.startsWith("/make/")) break;
    seen.push(s);
  }
  assert.ok(seen.length >= 1);
  for (const s of seen) assert.deepEqual(s.pressed, ["example"], "Back keeps the path the visitor chose last");
  await context.close();
});

test("reload never turns the example on by itself: a fresh /make/ and an own-data draft both reload without it", async () => {
  const { context, page } = await openMake(browser, site, { routes: { guest: true } });
  await page.reload();
  await settle(page, 300);
  let s = await state(page);
  assert.deepEqual(s.pressed, []);
  assert.equal(s.example, false);
  await importOwn(page, CSV());
  await savedAt(page, 2);
  await page.reload();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  s = await state(page);
  assert.deepEqual(s.pressed, ["import"]);
  assert.equal(s.example, false);
  assert.equal(await page.locator(".gk-example-tag:visible").count(), 0);
  await context.close();
});

/** Storage blocked (as in some private windows): every indexedDB.open fails, while the flag is set. */
const BLOCK_IDB = () => {
  if (sessionStorage.getItem("__blockIdb") !== "1") return;
  IDBFactory.prototype.open = function () {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, addEventListener() {} };
    setTimeout(() => { req.error = new DOMException("The operation failed for reasons unrelated to the database itself.", "UnknownError"); req.onerror?.({ target: req }); }, 0);
    return req;
  };
};

test("storage blocked: the flow carries on to a capture, and one notice above the steps says progress is not being saved", async () => {
  const { context, page } = await openMake(browser, site, { routes: { guest: true }, viewport: { width: 320, height: 640 }, hasTouch: true, reducedMotion: "reduce" });
  await context.addInitScript(BLOCK_IDB);
  await page.evaluate(() => sessionStorage.setItem("__blockIdb", "1"));
  await page.reload();
  await settle(page, 200);
  await importOwn(page, CSV());
  const notice = page.locator("[data-save-off]");
  await notice.waitFor({ state: "visible" });
  assert.match(await notice.textContent(), /not saving your progress/);
  assert.equal(await page.isVisible('[data-step="2"]'), true, "the step change is not blocked");
  await toCapture(page);
  assert.equal(await page.locator(".gk-cap").count(), 1, "a capture still works");
  assert.equal(await page.locator("[data-save-off]").count(), 1, "said once, not on every step");
  assert.equal(await notice.isVisible(), true, "visible on step 3 as well");
  await context.close();
});

test("a draft read that fails on load does not lose the draft: the next load restores it", async () => {
  const { context, page } = await openMake(browser, site, { routes: { guest: true }, viewport: { width: 320, height: 640 }, reducedMotion: "reduce" });
  await context.addInitScript(BLOCK_IDB);
  await importOwn(page, CSV());
  await page.waitForFunction(() => location.hash === "#step-2" && /[?&]d=/.test(location.search));
  const url = page.url();
  await page.evaluate(() => sessionStorage.setItem("__blockIdb", "1"));
  await page.reload();
  await settle(page, 300);
  assert.equal(await page.locator(".gk-cap, [data-step='2']:not([hidden])").count(), 0, "nothing invented while the draft cannot be read");
  assert.equal(new URL(page.url()).searchParams.get("d"), new URL(url).searchParams.get("d"), "the draft address is kept");
  await page.evaluate(() => sessionStorage.removeItem("__blockIdb"));
  await page.reload();
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await page.waitForSelector("[data-own-chosen]", { state: "attached" });
  assert.equal(await page.evaluate(() => location.hash), "#step-2", "the draft comes back at its step");
  await context.close();
});

test("the example path with no consent given: a capture of the example records no consent and keeps nothing", async () => {
  const { context, page, log } = await openMake(browser, site, { routes: { guest: true, consentGiven: false }, viewport: { width: 320, height: 640 }, reducedMotion: "reduce" });
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await page.waitForSelector('[data-step="2"]:not([hidden])');
  await toCapture(page);
  await settle(page, 300);
  const writes = log.filter((r) => r.method !== "GET" && /^\/v1\/(consents|pieces)/.test(r.path));
  assert.deepEqual(writes.map((r) => `${r.method} ${r.path}`), [], "no consent or piece write for an example");
  await context.close();
});
