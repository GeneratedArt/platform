// /make/ Keep for own data (REL-306 #52): the shell's one Keep site, wired to S05's mountKeep
// through S09's keep-step. What is kept is the capture in use, with the recipe and D4 bands
// pinned when it was taken; an example is never offered to Keep; the consent prompt shows the
// server's texts unticked; sign-in returns to this draft and step; a reload keeps the draft
// and asks for a new capture; a file with no readings never reaches Keep. Synthetic data only:
// a generated CSV, mock consent texts and a mock POST /v1/pieces.
//
// Runs in Chromium and WebKit at 320 px with touch. An engine that is not installed here is
// skipped with its reason (CI installs both in the Slice A job).
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { serveSite } from "./lib/harness.mjs";
import { engineUnavailable, launchEngine } from "./slice-a/projects.mjs";
import { chooseExample, importOwn, openMake, syntheticCsv } from "./lib/make-flow.mjs";

let PHONE = { viewport: { width: 320, height: 568 }, hasTouch: true, reducedMotion: "reduce" };
const CSV = (n = 300) => ({ name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(n)) });
const draftId = (page) => new URL(page.url()).searchParams.get("d");
/** The local draft record; settles (null) on any IndexedDB error so a test fails rather than hangs. */
const storedDraft = (page, id) => page.evaluate((id) => new Promise((res) => {
  if (!id) return res(null);
  const r = indexedDB.open("ga-make");
  r.onerror = () => res(null);
  r.onsuccess = () => {
    try {
      const g = r.result.transaction("draft").objectStore("draft").get(id);
      g.onsuccess = () => res(g.result ?? null);
      g.onerror = () => res(null);
    } catch { res(null); }
  };
}), id);
const posts = (log, path) => log.filter((r) => r.method === "POST" && r.path === path);

const TEXTS = {
  policy_version: "synthetic-1",
  age_statement: { text: "I am 18 or older.", text_hash: "h-age" },
  texts: [
    { purpose: "make_artwork", title: "Make artwork from my data (synthetic)", body: "Synthetic consent text.", text_hash: "h-make" },
    { purpose: "keep_recipe", title: "Keep the recipe of this piece (synthetic)", body: "Synthetic consent text.", text_hash: "h-keep" },
  ],
};
const PIECE = { status: 201, json: { piece: { id: "pc-synthetic-1", is_sample: false } } };
/** Routes for Keep: `given` purposes already recorded; POST /v1/pieces answers `pieces`. */
const keepRoutes = ({ given = ["make_artwork"], pieces = PIECE } = {}) => ({
  guest: true,
  "GET /v1/consents": { status: 200, json: { consents: given.map((p, i) => ({ id: `c-${i}`, purpose: p, state: "given" })) } },
  "GET /v1/consents/texts": { status: 200, json: TEXTS },
  "POST /v1/consents": { status: 201, json: { ok: true } },
  "POST /v1/pieces": pieces,
});

/** Visible buttons labelled "Keep this piece" (the own Keep and the refused example control). */
const keepControls = (page) => page.locator("button:visible", { hasText: "Keep this piece" });
const ownKeep = (page) => page.locator("[data-keep-own-host] [data-keep-own]");
const why = (page) => page.textContent("[data-keep-own-host] [data-keep-why]");

async function toStep3(page) {
  await page.click('[data-next="3"]');
  await page.waitForSelector('[data-step="3"]:not([hidden])');
}
async function capture(page) {
  const n = await page.locator(".gk-cap").count();
  await page.click("[data-capture]");
  await page.waitForFunction((n) => document.querySelectorAll(".gk-cap").length === n + 1, n);
}

for (const engine of ["chromium", "webkit"]) {
  const skip = engineUnavailable(engine);
  describe(`${engine} · 320 px`, { skip: skip ?? false }, () => {
    let browser, site;
    before(async () => {
      site = await serveSite(); browser = await launchEngine(engine);
      PHONE = { ...PHONE, host: engine === "chromium" ? undefined : "localhost" };
    });
    after(async () => { await browser?.close(); await site?.close(); });
    const open = (routes, opts = {}) => openMake(browser, site, { ...PHONE, routes, ...opts });

    test("own data: one Keep control; the server's keep_recipe text unticked; Keep waits for it and the age box; one consent, one piece with the pinned recipe, bands and draft id; the piece page opens", async () => {
      const { context, page, log } = await open(keepRoutes());
      await importOwn(page, CSV());
      await toStep3(page);
      assert.equal(await page.isVisible("[data-example-guard]"), false);
      assert.equal(await ownKeep(page).isDisabled(), true, "no capture yet");
      assert.match(await why(page), /Take a capture of your own data first/);
      await capture(page);
      assert.equal(await keepControls(page).count(), 1, "one Keep control on the page");
      // make_artwork was given at import: only keep_recipe is asked, with the age statement.
      await page.waitForSelector('[data-keep-consent-purpose="keep_recipe"]');
      assert.equal(await page.locator("[data-keep-consent-purpose]").count(), 1);
      assert.equal(await page.isChecked('[data-keep-consent-purpose="keep_recipe"]'), false);
      assert.equal(await ownKeep(page).isDisabled(), true);
      assert.match(await why(page), /Tick both boxes and confirm your age/);
      await page.check('[data-keep-consent-purpose="keep_recipe"]');
      assert.equal(await ownKeep(page).isDisabled(), true, "still waits for the age box");
      await page.check("[data-keep-consent-age]");
      assert.equal(await ownKeep(page).isDisabled(), false);
      const id = draftId(page);
      assert.ok(id, "a draft exists");
      assert.equal(posts(log, "/v1/pieces").length, 0, "nothing is posted before Keep");
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\/\?id=pc-synthetic-1$/);
      const consents = posts(log, "/v1/consents").map((r) => JSON.parse(r.body));
      assert.deepEqual(consents.map((c) => c.purpose), ["keep_recipe"]);
      assert.equal(consents[0].age_18, true);
      const kept = posts(log, "/v1/pieces");
      assert.equal(kept.length, 1, "exactly one piece");
      const body = JSON.parse(kept[0].body);
      assert.equal(body.draft_id, id);
      assert.equal(body.provenance.source_class, "import");
      assert.ok(body.provenance.duration_band && body.provenance.duration_band !== "unknown", "duration band from the chosen window");
      assert.ok(body.provenance.coverage_band && body.provenance.coverage_band !== "unknown", "coverage band from the chosen window");
      assert.ok(body.recipe.points_q16.length >= 8, "the own window's recipe");
      assert.ok(kept[0].headers["idempotency-key"], "an Idempotency-Key");
      await context.close();
    });

    test("switching: an example hides Keep (only the refused control); back on own data an example capture is refused with the reason; the own capture keeps its own window, never the example", async () => {
      const { context, page, log } = await open(keepRoutes({ given: ["make_artwork", "keep_recipe"] }));
      await chooseExample(page);
      await page.click('[data-next="2"]');
      await toStep3(page);
      await capture(page);
      assert.equal(await page.isVisible("[data-keep-own-host]"), false, "no own Keep on an example");
      assert.equal(await keepControls(page).count(), 1, "only the refused control");
      assert.equal(await page.getAttribute('[data-guarded="keep"]', "aria-disabled"), "true");
      // Use your own data: back to the cards; import and come back to step 3.
      await page.click("[data-example-guard] [data-own-data]");
      await importOwn(page, CSV());
      await toStep3(page);
      assert.equal(await page.isVisible("[data-example-guard]"), false);
      assert.equal(await keepControls(page).count(), 1);
      // The example capture is still in the list and in use: refused, with the reason.
      assert.equal(await ownKeep(page).isDisabled(), true);
      assert.match(await why(page), /An example cannot be kept or ordered/);
      await capture(page);
      assert.equal(await ownKeep(page).isDisabled(), false, "own capture in use, consent already given");
      assert.equal(await page.locator("[data-keep-consent-purpose]").count(), 0, "consent given: not asked again");
      // Back to the example capture, then the own one again: Keep follows the capture in use.
      await page.click('[data-use="0"]');
      assert.equal(await ownKeep(page).isDisabled(), true);
      await page.click('[data-use="1"]');
      assert.equal(await ownKeep(page).isDisabled(), false);
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      assert.equal(posts(log, "/v1/consents").length, 0, "no consent posted again");
      const kept = posts(log, "/v1/pieces").map((r) => JSON.parse(r.body));
      assert.equal(kept.length, 1);
      assert.equal(kept[0].provenance.source_class, "import", "never the example");
      await context.close();
    });

    test("a pinned capture: choosing another own window after capturing does not change what Keep sends", async () => {
      const { context, page, log } = await open(keepRoutes({ given: ["make_artwork", "keep_recipe"] }));
      await importOwn(page, CSV(300));
      await toStep3(page);
      await page.waitForFunction(() => location.hash === "#step-3");
      const first = (await storedDraft(page, draftId(page)))?.recipe.length;
      assert.ok(first >= 8, "the first window is saved");
      await capture(page);
      // Back to step 1 and import a shorter file: a new window becomes the chosen window.
      await page.click('[data-go="1"]');
      await page.getByRole("button", { name: "Choose another file" }).click();
      await importOwn(page, CSV(40));
      await toStep3(page);
      await page.waitForFunction(() => location.hash === "#step-3");
      const second = (await storedDraft(page, draftId(page)))?.recipe.length;
      assert.notEqual(second, first, "the second window differs");
      // The first capture, taken from the first window, keeps the first window.
      await page.click('[data-use="0"]');
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      const body = JSON.parse(posts(log, "/v1/pieces")[0].body);
      assert.equal(body.recipe.points_q16.length, first, "the pinned recipe, not the window shown");
      await context.close();
    });

    test("signed out at Keep: Sign in again returns to this draft at step 3, and focus moves to it", async () => {
      const { context, page } = await open(keepRoutes({ given: ["make_artwork", "keep_recipe"], pieces: { status: 401, json: { error: "unauthenticated" } } }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      await ownKeep(page).click();
      const signIn = page.locator("#ga-keep-signin");
      await signIn.waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => document.activeElement?.id), "ga-keep-signin");
      const href = await signIn.getAttribute("href");
      const back = new URL(href, page.url()).searchParams.get("return_to");
      assert.equal(back, `/make/?d=${draftId(page)}#step-3`);
      await context.close();
    });

    test("reload at step 3: the draft and its window come back; Keep waits for a new capture; then keeps with the same draft id", async () => {
      const { context, page, log } = await open(keepRoutes({ given: ["make_artwork", "keep_recipe"] }));
      await importOwn(page, CSV());
      await toStep3(page);
      await page.waitForFunction(() => location.hash === "#step-3");
      const id = draftId(page);
      await page.reload();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.equal(draftId(page), id);
      assert.equal(await ownKeep(page).isDisabled(), true);
      assert.match(await why(page), /Take a capture of your own data first/);
      await capture(page);
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      const body = JSON.parse(posts(log, "/v1/pieces")[0].body);
      assert.equal(body.draft_id, id);
      assert.equal(body.provenance.source_class, "import");
      assert.ok(body.provenance.coverage_band !== "unknown");
      await context.close();
    });

    test("no data: a file with no readings never reaches step 2 or Keep; nothing is posted", async () => {
      const { context, page, log } = await open(keepRoutes());
      await page.click('button[data-path="import"]');
      await page.setInputFiles("#gk-import-file", { name: "empty.csv", mimeType: "text/csv", buffer: Buffer.from("time,value\n") });
      await page.waitForFunction(() => /no readings|could not|nothing|empty|too few/i.test(document.querySelector("[data-import-host]")?.textContent ?? ""), null, { timeout: 15000 });
      assert.equal(await page.isDisabled('[data-next="2"]'), true);
      assert.equal(await page.isVisible("[data-keep-own-host]"), false);
      assert.equal(posts(log, "/v1/pieces").length, 0);
      await context.close();
    });
  });
}
