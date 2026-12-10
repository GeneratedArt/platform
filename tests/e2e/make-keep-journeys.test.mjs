// /make/ Keep journeys across the shell (REL-106 #48, REL-306 #52): switching between the three
// ways in, declining consent, Back from sign-in then the email return, and that a restored or
// re-taken capture shows the same pixels it had (no visual drift). Shell wiring only: S05's
// keep.ts / keep-model.ts and S09's keep-step are used as they are. Synthetic data and mocks
// only; every body POST /v1/pieces receives is checked with the Worker's parseKeepRequest.
//
// Chromium and WebKit at 320 px with touch; an engine that is not installed is skipped with
// its reason (CI installs both in the Slice A job).
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { serveSite } from "./lib/harness.mjs";
import { engineUnavailable, launchEngine } from "./slice-a/projects.mjs";
import { chooseExample, connectRoutes, importOwn, openMake, syntheticNight } from "./lib/make-flow.mjs";
import { CSV, BOTH, MEMBER, PIECE, accepted, capture, draftId, keepControls, keepRoutes, loadKeepParser, ownKeep, posts, toStep3, why } from "./lib/keep-flow.mjs";

let PHONE = { viewport: { width: 320, height: 568 }, hasTouch: true, reducedMotion: "reduce" };

/** The image of each capture in the list, in order. */
const capImages = (page) => page.$$eval(".gk-cap img", (imgs) => imgs.map((i) => i.getAttribute("src")));
const capSources = (page) => page.$$eval(".gk-cap", (els) => els.map((e) => e.dataset.capSource));
/** Waits until the draft record holds a capture_id (the capture in use is saved). */
const captureSaved = (page) => page.waitForFunction(async (id) => !!(await new Promise((res) => {
  const r = indexedDB.open("ga-make");
  r.onerror = () => res(null);
  r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").get(id); g.onsuccess = () => res(g.result?.capture_id); g.onerror = () => res(null); };
})), draftId(page));
const toStep1 = async (page) => { await page.click('[data-go="1"]'); await page.waitForSelector('[data-step="1"]:not([hidden])'); };

describe("make-keep-journeys", { concurrency: true }, () => {
for (const engine of ["chromium", "webkit"]) {
  const skip = engineUnavailable(engine);
  describe(`${engine} · 320 px`, { skip: skip ?? false, concurrency: 3 }, () => {
    let browser, site;
    before(async () => {
      await loadKeepParser();
      site = await serveSite(); browser = await launchEngine(engine);
      PHONE = { ...PHONE, host: engine === "chromium" ? undefined : "localhost" };
    });
    after(async () => { await browser?.close(); await site?.close(); });
    const open = (routes, opts = {}) => openMake(browser, site, { ...PHONE, routes, ...opts });

    test("switching connect → import → example → connect capture: each capture keeps its own source; the example never reaches Keep; images do not change while switching", async () => {
      const night = syntheticNight({ id: "night-switch" });
      const { context, page, log } = await open({ ...connectRoutes([night]), ...keepRoutes({ given: BOTH, member: true }) }, { query: "?connect=granted" });
      await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "windows");
      await page.check('#gk-panel-wear input[type=radio][value="night-switch"]');
      await page.click("#gk-panel-wear button.ga-btn--primary");
      await page.waitForSelector('[data-step="2"]:not([hidden])');
      await toStep3(page);
      await capture(page);
      const [connectImg] = await capImages(page);
      // Import a file: a second way in, a second capture.
      await toStep1(page);
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      // The example: Keep is not offered for it.
      await toStep1(page);
      await chooseExample(page);
      await page.click('[data-next="2"]');
      await toStep3(page);
      await capture(page);
      assert.deepEqual(await capSources(page), ["oauth_api", "file_import", "sample"], "each capture keeps the provenance of its way in");
      assert.equal(await page.isVisible("[data-keep-own-host]"), false, "no own Keep on the example path");
      assert.equal(await keepControls(page).count(), 1, "only the refused control");
      // Back to own data: the connect capture is used and kept as connect.
      // "Use your own data": the import panel still holds the file read earlier, with its picker.
      await page.click("[data-example-guard] [data-own-data]");
      await page.click('button[data-path="import"]');
      await page.locator("[data-picker-host] button", { hasText: "Make the artwork" }).click();
      await page.waitForSelector('[data-step="2"]:not([hidden])');
      await toStep3(page);
      assert.equal((await capImages(page))[0], connectImg, "the connect capture's image is unchanged after switching paths");
      await page.click('[data-use="2"]');
      assert.equal(await ownKeep(page).isDisabled(), true);
      assert.match(await why(page), /An example cannot be kept or ordered/);
      await page.click('[data-use="0"]');
      assert.equal(await ownKeep(page).isDisabled(), false);
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      const kept = posts(log, "/v1/pieces");
      assert.equal(kept.length, 1);
      const body = accepted(kept[0].body);
      assert.equal(body.provenance.source_class, "connect");
      assert.equal(body.provenance.signal_kind, "heart_rate");
      await context.close();
    });

    test("consent declined: Keep stays off while keep_recipe is unticked (age alone is not enough, unticking turns it off again); nothing is posted; a reload asks again, unticked", async () => {
      const { context, page, log } = await open(keepRoutes({ given: ["make_artwork"] }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      const box = '[data-keep-consent-purpose="keep_recipe"]';
      await page.waitForSelector(box);
      await page.check("[data-keep-consent-age]");
      assert.equal(await ownKeep(page).isDisabled(), true, "age alone does not consent");
      assert.match(await why(page), /Tick both boxes and confirm your age/);
      await page.check(box);
      assert.equal(await ownKeep(page).isDisabled(), false);
      await page.uncheck(box);
      assert.equal(await ownKeep(page).isDisabled(), true, "unticking declines again");
      await captureSaved(page);
      await page.reload();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      await page.waitForSelector(box);
      assert.equal(await page.isChecked(box), false, "a declined box is not remembered as ticked");
      assert.equal(await ownKeep(page).isDisabled(), true);
      assert.equal(posts(log, "/v1/consents").length, 0, "no consent recorded");
      assert.equal(posts(log, "/v1/pieces").length, 0, "nothing kept");
      await context.close();
    });

    test("Back from sign-in, then the email return: the same capture and image come back both times, and every Keep attempt sends the same key and body", async () => {
      const { context, page, log, routes, siteOrigin } = await open(keepRoutes({ given: BOTH, pieces: { status: 403, json: { error: "member_required" } } }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      const [img] = await capImages(page);
      await captureSaved(page);
      await ownKeep(page).click();
      const signIn = page.locator("#ga-keep-signin");
      await signIn.waitFor({ state: "visible" });
      const back = new URL(await signIn.getAttribute("href"), page.url()).searchParams.get("return_to");
      await signIn.click();
      await page.waitForURL(/\/account\//);
      // The visitor changes their mind: Back to /make/.
      await page.goBack();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.deepEqual(await capImages(page), [img], "Back: the same capture, same pixels");
      assert.equal(await ownKeep(page).isDisabled(), false);
      await ownKeep(page).click();
      await signIn.waitFor({ state: "visible" });
      // Now the email link signs them in; /account/ returns to the draft.
      routes["GET /v1/session"] = MEMBER;
      routes["POST /v1/pieces"] = PIECE;
      await page.goto(`${siteOrigin}/account/`);
      await page.goto(new URL(back, siteOrigin).href);
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.deepEqual(await capImages(page), [img], "email return: the same capture, same pixels");
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      const all = posts(log, "/v1/pieces");
      assert.equal(all.length, 3, "guest, guest after Back, member");
      assert.equal(new Set(all.map((r) => r.headers["idempotency-key"])).size, 1, "one key for one capture");
      const bodies = all.map((r) => accepted(r.body));
      assert.deepEqual(bodies[1], bodies[0]);
      assert.deepEqual(bodies[2], bodies[0]);
      await context.close();
    });

    test("a draft restored with a signal kind Keep would refuse ('unknown'): Keep is off with 'choose your window again', not a failing Keep; choosing the window again keeps it with a real kind", async () => {
      const { context, page, log } = await open(keepRoutes({ given: BOTH, member: true }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      await captureSaved(page);
      const ok = await page.evaluate((id) => new Promise((res) => {
        const r = indexedDB.open("ga-make");
        r.onerror = () => res(false);
        r.onsuccess = () => {
          const tx = r.result.transaction("draft", "readwrite"), st = tx.objectStore("draft");
          const g = st.get(id);
          g.onsuccess = () => { const d = g.result; if (!d) return res(false); d.provenance.signal_kind = "unknown"; st.put(d); };
          tx.oncomplete = () => res(true); tx.onerror = () => res(false);
        };
      }), draftId(page));
      assert.ok(ok, "the stored kind is now 'unknown'");
      await page.reload();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.equal(await page.locator(".gk-cap").count(), 1, "the capture is restored");
      assert.equal(await ownKeep(page).isDisabled(), true, "Keep does not try a kind the server refuses");
      assert.match(await why(page), /Choose your window again/);
      assert.equal(posts(log, "/v1/pieces").length, 0, "nothing is sent");
      // Choosing the window again (the same file) gives the capture a real kind.
      await toStep1(page);
      await page.getByRole("button", { name: "Choose another file" }).click();
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      assert.equal(await ownKeep(page).isDisabled(), false);
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      assert.equal(accepted(posts(log, "/v1/pieces")[0].body).provenance.signal_kind, "other");
      await context.close();
    });

    test("no visual drift: a capture restored by reload has the same pixels; after the input changes, a new capture differs and the earlier one is unchanged", async () => {
      const { context, page } = await open(keepRoutes({ given: BOTH, member: true }));
      await importOwn(page, CSV(300));
      await toStep3(page);
      await capture(page);
      const [a] = await capImages(page);
      await captureSaved(page);
      await page.reload();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.deepEqual(await capImages(page), [a], "restored, byte-identical image");
      await toStep1(page);
      await page.getByRole("button", { name: "Choose another file" }).click();
      await importOwn(page, CSV(40));
      await toStep3(page);
      await capture(page);
      const [a2, b] = await capImages(page);
      assert.equal(a2, a, "the earlier capture is unchanged");
      assert.notEqual(b, a, "the new input makes a new image");
      await context.close();
    });

    test("leaving step 3 and coming back: still one Keep control; a slow answer keeps it disabled, a second tap sends nothing; one request, one piece", async () => {
      const { context, page, log } = await open(keepRoutes({ given: BOTH, member: true }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      for (const step of ["2", "3", "2", "3"]) { await page.click(`[data-go="${step}"]`); await page.waitForSelector(`[data-step="${step}"]:not([hidden])`); }
      assert.equal(await keepControls(page).count(), 1, "one visible Keep control after the step 3 host is shown again");
      await context.route("**/v1/pieces", async (route) => { await new Promise((r) => setTimeout(r, 1500)); return route.fallback(); });
      await ownKeep(page).click();
      await page.waitForFunction(() => { const b = document.querySelector("[data-keep-own-host] [data-keep-own]"); return !b || b.disabled || b.getAttribute("aria-disabled") === "true"; });
      await ownKeep(page).click({ force: true, timeout: 1000 }).catch(() => {});
      await ownKeep(page).dispatchEvent("click").catch(() => {});
      await page.waitForURL(/\/pieces\/view\/\?id=pc-synthetic-1$/);
      assert.equal(posts(log, "/v1/pieces").length, 1, "one POST /v1/pieces: no second handler, no second submit");
      await context.close();
    });

    test("server error at Keep: the error is said, focus moves to Retry, and Retry keeps the piece with the same key and body", async () => {
      const { context, page, log, routes } = await open(keepRoutes({ given: BOTH, member: true, pieces: { status: 503, json: { error: "unavailable" } } }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      await ownKeep(page).click();
      await page.locator("#ga-keep-retry").waitFor({ state: "visible" });
      await page.waitForFunction(() => document.activeElement?.id === "ga-keep-retry");
      assert.equal(new URL(page.url()).pathname, "/make/", "still on /make/ with the capture");
      assert.equal(await page.locator(".gk-cap").count(), 1);
      routes["POST /v1/pieces"] = PIECE;
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/pieces\/view\/\?id=pc-synthetic-1$/);
      const sent = posts(log, "/v1/pieces");
      assert.equal(sent.length, 2);
      assert.equal(sent[1].headers["idempotency-key"], sent[0].headers["idempotency-key"], "Retry carries the same key");
      assert.deepEqual(accepted(sent[1].body), accepted(sent[0].body));
      await context.close();
    });
  });
}
});
