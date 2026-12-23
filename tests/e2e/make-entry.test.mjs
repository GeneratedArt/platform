// REL-106 (#48): /make/ entry — three ways in with nothing chosen, the example label on
// every step and capture, the example guard, capture from the first frame, no voice and no
// token balance. Synthetic input only: a generated CSV and the page's own examples.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, openPage, serveSite, settle, PROD_HOST, ROOT } from "./lib/harness.mjs";
import { chooseExample, importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;
const CSV = () => ({ name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });

/** The real /make/ through the shared mounted-page entry point (lib/make-flow.mjs). */
const open = (opts = {}, q = "") => openMake(browser, site, { query: q, ...opts });
const bandVisible = (page) => page.isVisible("[data-example-band]");

test("fresh /make/: three cards, none pressed, no window chosen, Continue disabled with a visible reason", async () => {
  const { context, page } = await open();
  assert.deepEqual(await page.$$eval("button[data-path]", (b) => b.map((x) => [x.dataset.path, x.getAttribute("aria-pressed")])), [["connect", "false"], ["import", "false"], ["example", "false"]]);
  assert.equal(await page.locator('[aria-selected="true"]').count(), 0);
  assert.equal(await page.isDisabled('[data-next="2"]'), true);
  assert.match(await page.textContent("[data-cont1]"), /Choose one of the three ways in first\./);
  assert.equal(await bandVisible(page), false);
  assert.match(await page.textContent("#gk-h1"), /Choose how to begin\./);
  await context.close();
});

test("?style= preselects a style only: no path, no window, no example", async () => {
  const { context, page } = await open({}, "?style=sleepless");
  assert.equal(await page.locator('button[data-path][aria-pressed="true"]').count(), 0);
  assert.equal(await page.isDisabled('[data-next="2"]'), true);
  await chooseExample(page, "sleepless");
  await page.click('[data-next="2"]');
  assert.equal(await page.getAttribute('[data-style="geo"]', "aria-pressed"), "true", "the example's own painter (#35)");
  await context.close();
});

test("example path: the band shows on steps 1 to 4 and on the capture; Keep and Make a print are refused; Use your own data returns to the cards", async () => {
  const { context, page } = await open({ reducedMotion: "reduce" });
  await chooseExample(page);
  assert.equal(await bandVisible(page), true, "step 1");
  assert.match(await page.textContent("[data-example-band]"), /Example · not real data/i);
  await page.click('[data-next="2"]');
  assert.equal(await bandVisible(page), true, "step 2");
  await page.click('[data-next="3"]');
  assert.equal(await bandVisible(page), true, "step 3");
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap.is-example .gk-cap-tag");
  assert.match(await page.getAttribute(".gk-cap img", "alt"), /example, not real data/);
  for (const g of ["keep", "print"]) {
    const b = page.locator(`[data-guarded="${g}"]`);
    assert.equal(await b.getAttribute("aria-disabled"), "true");
    const why = await page.textContent("#" + (await b.getAttribute("aria-describedby")));
    assert.match(why, /An example cannot be kept or ordered/);
  }
  await page.click('[data-next="4"]');
  assert.equal(await bandVisible(page), true, "step 4");
  assert.equal(await page.isDisabled('[data-next="5"]'), true, "an example cannot be ordered");
  await page.click('[data-go="5"]');
  assert.equal(await page.isVisible('[data-step="5"]'), false);
  // Use your own data, from the band: back to the cards, focus on the step heading.
  await page.click("[data-example-band] [data-own-data]");
  assert.equal(await page.isVisible('[data-step="1"]'), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), "gk-h1");
  assert.equal(await page.locator('button[data-path][aria-pressed="true"]').count(), 0);
  assert.equal(await bandVisible(page), false);
  assert.equal(await page.isDisabled('[data-next="2"]'), true);
  await context.close();
});

test("mixed captures: the example capture keeps its label and cannot be ordered; the own capture can", async () => {
  const { context, page } = await open({ reducedMotion: "reduce" });
  await chooseExample(page);
  await page.click('[data-next="2"]');
  await page.click('[data-next="3"]');
  await page.click("[data-capture]");
  await page.click("[data-example-guard] [data-own-data]");
  await importOwn(page, CSV());
  assert.equal(await bandVisible(page), false, "own data has no example band");
  await page.click('[data-next="3"]');
  await page.click("[data-capture]");
  await page.waitForFunction(() => document.querySelectorAll(".gk-cap").length === 2);
  assert.deepEqual(await page.$$eval(".gk-cap", (c) => c.map((x) => x.dataset.capSource)), ["sample", "file_import"]);
  assert.equal(await page.locator(".gk-cap").nth(0).locator(".gk-cap-tag").count(), 1);
  assert.equal(await page.locator(".gk-cap").nth(1).locator(".gk-cap-tag").count(), 0);
  await page.click('[data-next="4"]');
  assert.equal(await page.isDisabled('[data-next="5"]'), false, "own capture can go on");
  await page.click('[data-go="3"]');
  await page.click('[data-use="0"]');
  await page.click('[data-next="4"]');
  assert.equal(await page.isDisabled('[data-next="5"]'), true, "example capture cannot");
  await context.close();
});

test("Choose another file: after an import, step 1 offers a fresh file input with focus on the import heading; the first window stays chosen until a new one is read", async () => {
  const { context, page } = await open({ reducedMotion: "reduce" });
  await importOwn(page, CSV());
  await page.click('[data-go="1"]');
  await page.waitForSelector("[data-own-chosen]:not([hidden])");
  const first = await page.textContent("[data-chosen-words]");
  assert.equal(await page.locator("#gk-import-file").count(), 0, "the panel shows the file it read");
  await page.getByRole("button", { name: "Choose another file" }).click();
  assert.equal(await page.locator("#gk-import-file").count(), 1, "a file input again");
  assert.equal(await page.evaluate(() => document.activeElement?.matches("[data-import-heading]")), true, "focus on the import heading");
  assert.equal(await page.isDisabled('[data-next="2"]'), false, "the first window is still chosen");
  assert.equal(await page.textContent("[data-chosen-words]"), first);
  await importOwn(page, { name: "shorter.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(40)) });
  await page.click('[data-go="1"]');
  assert.notEqual(await page.textContent("[data-chosen-words]"), first, "the new window replaced it");
  await context.close();
});

test("an own capture is the engine v1 image (600×800, what Keep sends and the master renders), and so is an example capture (#35)", async () => {
  const { context, page } = await open({ reducedMotion: "reduce" });
  await importOwn(page, CSV());
  await page.click('[data-next="3"]');
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap img");
  const size = await page.$eval(".gk-cap img", async (img) => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; });
  assert.deepEqual(size, [600, 800]);
  await context.close();
  const ex = await open({ reducedMotion: "reduce" });
  await chooseExample(ex.page);
  await ex.page.click('[data-next="2"]');
  await ex.page.click('[data-next="3"]');
  await ex.page.click("[data-capture]");
  await ex.page.waitForSelector(".gk-cap img");
  const exSize = await ex.page.$eval(".gk-cap img", async (img) => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; });
  assert.deepEqual(exSize, [600, 800], "examples are drawn by the same engine");
  await ex.context.close();
});

for (const reducedMotion of ["no-preference", "reduce"]) {
  test(`capture is enabled within 1 s of step 3 (${reducedMotion}); a capture taken at once is a finished frame`, async () => {
    const { context, page } = await open({ reducedMotion });
    await importOwn(page, CSV());
    await page.click('[data-next="3"]');
    const t0 = Date.now();
    await page.locator("[data-capture]:not([disabled])").waitFor({ timeout: 1000 });
    assert.ok(Date.now() - t0 <= 1000);
    await page.click("[data-capture]");
    await page.waitForSelector(".gk-cap img");
    const flat = await page.evaluate(async () => {
      const img = document.querySelector(".gk-cap img");
      await img.decode();
      const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext("2d"); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data, first = d.slice(0, 4).join();
      for (let i = 0; i < d.length; i += 4 * 97) if (d.slice(i, i + 4).join() !== first) return false;
      return true;
    });
    assert.equal(flat, false, "the captured frame is not one flat colour");
    await context.close();
  });
}

test("network and build: no token-balance call, no balance element; the only event carries the path alone; voice is gone", async () => {
  const { context, page, log } = await open();
  await page.click('button[data-path="connect"]');
  await page.click('button[data-path="example"]');
  await settle(page, 300);
  assert.equal(log.filter((r) => r.path === "/v1/tokens/account").length, 0);
  assert.equal(await page.locator("[data-balance], [data-balance-short]").count(), 0);
  const events = log.filter((r) => r.path === "/v1/events").map((r) => JSON.parse(r.body));
  assert.deepEqual(events, [{ event: "entry_path_chosen", props: { path: "connect" } }, { event: "entry_path_chosen", props: { path: "sample" } }]);
  for (const r of log) assert.notEqual(r.method + r.path, "GET/v1/tokens/account");
  const bundle = readFileSync(join(ROOT, "assets/js/ga-make.js"), "utf8");
  assert.doesNotMatch(bundle, /getUserMedia|data-entry="voice"/);
  await context.close();
});

test("connect card at 320 px with touch, keyboard only: S04's panel opens on its invite-only screen; Import a file instead moves to the import card; no horizontal scroll", async () => {
  const { context, page } = await open({ viewport: { width: 320, height: 640 }, hasTouch: true });
  let reached = false;
  for (let i = 0; i < 60 && !reached; i++) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(() => document.activeElement?.dataset?.path === "connect");
  }
  assert.ok(reached, "Tab reaches the Connect card");
  assert.match(await page.textContent('button[data-path="connect"]'), /Invite-only preview/i);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "invite");
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-connect-heading"));
  assert.match(await page.evaluate(() => document.activeElement.textContent), /invite-only preview/i);
  assert.equal(await page.isDisabled('[data-next="2"]'), true);
  assert.match(await page.textContent("[data-cont1]"), /invite-only preview/);
  let onImport = false;
  for (let i = 0; i < 8 && !onImport; i++) {
    await page.keyboard.press("Tab");
    onImport = await page.evaluate(() => document.activeElement?.hasAttribute("data-import-instead"));
  }
  assert.ok(onImport, "Tab reaches Import a file instead inside the panel");
  await page.keyboard.press("Enter");
  assert.equal(await page.getAttribute('button[data-path="import"]', "aria-pressed"), "true");
  await page.waitForSelector("[data-import-heading]");
  assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-import-heading")), true, "focus on the import panel heading");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "no horizontal scroll");
  await context.close();
});
