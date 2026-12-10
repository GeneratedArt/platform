// /make/ Keep for own data (REL-306 #52): the shell's one Keep site, wired to S05's mountKeep
// through S09's keep-step. What is kept is the capture in use, with the recipe and D4 bands
// pinned when it was taken; an example is never offered to Keep; the consent prompt shows the
// server's texts unticked; sign-in returns to this draft and step; a reload keeps the draft
// and asks for a new capture; a file with no readings never reaches Keep. Synthetic data only:
// a generated CSV, mock consent texts and a mock POST /v1/pieces.
//
// The capture in use is saved with the draft (S06's capture_id, #243), so a lost answer, a
// reload or the email sign-in return brings the same capture back without a new one and Keep
// replays the same Idempotency-Key and body. A changed window or a draft saved before
// capture_id and signal_kind (LocalDraft v1) is never kept with a guessed signal kind. Every
// body POST /v1/pieces receives is checked with the Worker's own parseKeepRequest.
//
// Runs in Chromium and WebKit at 320 px with touch. An engine that is not installed here is
// skipped with its reason (CI installs both in the Slice A job).
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { serveSite } from "./lib/harness.mjs";
import { engineUnavailable, launchEngine } from "./slice-a/projects.mjs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chooseExample, connectRoutes, importOwn, openMake, syntheticCsv, syntheticNight } from "./lib/make-flow.mjs";

let PHONE = { viewport: { width: 320, height: 568 }, hasTouch: true, reducedMotion: "reduce" };
const CSV = (n = 300) => ({ name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(n)) });
/** The same synthetic readings under a heart-rate column header. */
const HR_CSV = (n = 300) => ({ name: "synthetic-hr.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(n).replace(/^time,value/, "time,heart_rate_bpm")) });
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

/**
 * The Worker's own Keep validator (workers/api/src/consumer/recipe.ts), bundled here with the
 * Worker's esbuild so a body the page sends is checked against what the server accepts.
 */
async function serverKeepParser() {
  const api = new URL("../../workers/api/", import.meta.url);
  const esbuild = createRequire(new URL("package.json", api))("esbuild");
  const out = await esbuild.build({ entryPoints: [fileURLToPath(new URL("src/consumer/recipe.ts", api))], bundle: true, format: "esm", platform: "neutral", write: false, logLevel: "silent" });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
  return mod.parseKeepRequest;
}
let parseKeepRequest;
/** The body is one the server accepts; returns it parsed. */
const accepted = (raw) => { const body = JSON.parse(raw); parseKeepRequest(body); return body; };
const BOTH = ["make_artwork", "keep_recipe"];
const MEMBER = { status: 200, json: { account: { id: "acct-member-synthetic", kind: "member" }, session: { expires_at: 4102444800 }, has_email: true } };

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
const keepRoutes = ({ given = ["make_artwork"], pieces = PIECE, member = false } = {}) => ({
  ...(member ? { member: true } : { guest: true }),
  "GET /v1/consents": { status: 200, json: { consents: given.map((p, i) => ({ id: `c-${i}`, purpose: p, state: "given", policy_version: TEXTS.policy_version })) } },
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

// Each case opens its own browser context (own storage, routes and IndexedDB), so cases run three
// at a time per engine and the two engines side by side: the file stays inside the CI step's
// per-file --test-timeout (120 s) with both engines.
describe("make-keep", { concurrency: true }, () => {
for (const engine of ["chromium", "webkit"]) {
  const skip = engineUnavailable(engine);
  describe(`${engine} · 320 px`, { skip: skip ?? false, concurrency: 3 }, () => {
    let browser, site;
    before(async () => {
      parseKeepRequest ??= await serverKeepParser();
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
      const body = accepted(kept[0].body);
      assert.equal(body.draft_id, id);
      assert.equal(body.provenance.source_class, "import");
      assert.equal(body.provenance.signal_kind, "other", "a column named only 'value' is not claimed to be heart rate");
      assert.equal(body.engine_version, "1.0.0");
      assert.ok(body.provenance.duration_band && body.provenance.duration_band !== "unknown", "duration band from the chosen window");
      assert.ok(body.provenance.coverage_band && body.provenance.coverage_band !== "unknown", "coverage band from the chosen window");
      assert.ok(body.recipe.points_q16.length >= 8, "the own window's recipe");
      assert.ok(kept[0].headers["idempotency-key"], "an Idempotency-Key");
      await context.close();
    });

    test("consent withdrawn after load: no prompt at first; the server refuses Keep with consent_required; the prompt comes back with focus on its first box; ticking it keeps the piece", async () => {
      const { context, page, log, routes } = await open(keepRoutes({ given: BOTH }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      assert.equal(await page.locator("[data-keep-consent-purpose]").count(), 0, "both purposes given at load: no prompt");
      await page.waitForFunction(() => !document.querySelector("[data-keep-own-host] [data-keep-own]")?.disabled);
      // Withdrawn in another tab since: the server now refuses, and the texts reload without keep_recipe.
      routes["GET /v1/consents"] = keepRoutes({ given: ["make_artwork"] })["GET /v1/consents"];
      routes["POST /v1/pieces"] = { status: 403, json: { error: "consent_required" } };
      await ownKeep(page).click();
      await page.waitForSelector('[data-keep-consent-purpose="keep_recipe"]');
      await page.waitForFunction(() => document.activeElement?.matches?.('[data-keep-consent-purpose="keep_recipe"]'), null, { timeout: 5000 });
      assert.equal(await page.isChecked('[data-keep-consent-purpose="keep_recipe"]'), false);
      routes["POST /v1/pieces"] = PIECE;
      await page.check('[data-keep-consent-purpose="keep_recipe"]');
      await page.check("[data-keep-consent-age]");
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\/\?id=pc-synthetic-1$/);
      assert.deepEqual(posts(log, "/v1/consents").map((r) => JSON.parse(r.body).purpose), ["keep_recipe"]);
      const kept = posts(log, "/v1/pieces");
      assert.equal(kept.length, 2, "the refused attempt and the kept one");
      assert.equal(kept[0].headers["idempotency-key"], kept[1].headers["idempotency-key"], "the same capture keeps the same key");
      accepted(kept[1].body);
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
      const body = accepted(posts(log, "/v1/pieces")[0].body);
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
      await importOwn(page, HR_CSV());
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
      const body = accepted(posts(log, "/v1/pieces")[0].body);
      assert.equal(body.draft_id, id);
      assert.equal(body.provenance.source_class, "import");
      assert.equal(body.provenance.signal_kind, "heart_rate", "a heart-rate column keeps as heart_rate");
      assert.ok(body.provenance.coverage_band !== "unknown");
      await context.close();
    });

    test("lost answer, then reload: the capture in use comes back without a new capture; Keep replays the same Idempotency-Key and the same body", async () => {
      const { context, page, log } = await open(keepRoutes({ given: BOTH, member: true }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      const id = draftId(page);
      await page.waitForFunction(async (id) => !!(await new Promise((res) => {
        const r = indexedDB.open("ga-make");
        r.onerror = () => res(null);
        r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").get(id); g.onsuccess = () => res(g.result?.capture_id); g.onerror = () => res(null); };
      })), id);
      // The server keeps the piece but the answer never arrives.
      const lost = [];
      await context.route("**/v1/pieces", (route) => { lost.push({ body: route.request().postData(), headers: route.request().headers() }); return route.abort("failed"); }, { times: 1 });
      await ownKeep(page).click();
      await page.locator("#ga-keep-retry").waitFor({ state: "visible" });
      assert.match(await page.textContent(".ga-keep"), /connection dropped/i);
      assert.equal(lost.length, 1);
      await page.reload();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.equal(draftId(page), id);
      assert.equal(await page.locator(".gk-cap").count(), 1, "the capture is restored, not taken again");
      assert.equal(await ownKeep(page).isDisabled(), false, "Keep is ready without a new capture");
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\/\?id=pc-synthetic-1$/);
      const kept = posts(log, "/v1/pieces");
      assert.equal(kept.length, 1, "one more request after the lost one");
      assert.equal(kept[0].headers["idempotency-key"], lost[0].headers["idempotency-key"], "the same key: the server answers with the same piece");
      assert.deepEqual(accepted(kept[0].body), accepted(lost[0].body), "the same body, image included");
      await context.close();
    });

    test("guest at Keep: member_required offers sign-in; the email return restores the same capture and Keep sends the same key as a member", async () => {
      const { context, page, log, routes, siteOrigin } = await open(keepRoutes({ given: BOTH, pieces: { status: 403, json: { error: "member_required" } } }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      await ownKeep(page).click();
      const signIn = page.locator("#ga-keep-signin");
      await signIn.waitFor({ state: "visible" });
      assert.match(await page.textContent(".ga-keep"), /needs an account/);
      const asGuest = posts(log, "/v1/pieces");
      assert.equal(asGuest.length, 1);
      const back = new URL(await signIn.getAttribute("href"), page.url()).searchParams.get("return_to");
      assert.equal(back, `/make/?d=${draftId(page)}#step-3`);
      // The email link signs the visitor in on /account/, which sends them to return_to in this browser.
      routes["GET /v1/session"] = MEMBER;
      routes["POST /v1/pieces"] = PIECE;
      await page.goto(`${siteOrigin}/account/`);
      await page.goto(new URL(back, siteOrigin).href);
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.equal(await page.locator(".gk-cap").count(), 1, "the same capture, restored");
      assert.equal(await ownKeep(page).isDisabled(), false);
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      const all = posts(log, "/v1/pieces");
      assert.equal(all.length, 2);
      assert.equal(all[1].headers["idempotency-key"], asGuest[0].headers["idempotency-key"], "a guest's key moves with the guest to the member");
      assert.deepEqual(accepted(all[1].body), accepted(asGuest[0].body));
      await context.close();
    });

    test("several captures: each has its own key; a lost answer for one is never replayed for another", async () => {
      const { context, page, log } = await open(keepRoutes({ given: BOTH, member: true }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      await capture(page);
      const lost = [];
      await context.route("**/v1/pieces", (route) => { lost.push(route.request().headers()["idempotency-key"]); return route.abort("failed"); }, { times: 1 });
      await page.click('[data-use="1"]');
      await ownKeep(page).click();
      await page.locator("#ga-keep-retry").waitFor({ state: "visible" });
      await page.click('[data-use="0"]');
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      const kept = posts(log, "/v1/pieces");
      assert.equal(kept.length, 1);
      assert.notEqual(kept[0].headers["idempotency-key"], lost[0], "another capture, another key");
      accepted(kept[0].body);
      await context.close();
    });

    test("changed input: a capture from an earlier window is not saved with the new window; after a reload Keep asks for a new capture", async () => {
      const { context, page, log } = await open(keepRoutes({ given: BOTH }));
      await importOwn(page, CSV(300));
      await toStep3(page);
      await capture(page);
      await page.click('[data-go="1"]');
      await page.getByRole("button", { name: "Choose another file" }).click();
      await importOwn(page, CSV(40));
      await toStep3(page);
      await page.click('[data-use="0"]');
      await page.waitForFunction(() => location.hash === "#step-3");
      const id = draftId(page);
      await page.waitForFunction(async (id) => await new Promise((res) => {
        const r = indexedDB.open("ga-make");
        r.onerror = () => res(false);
        r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").get(id); g.onsuccess = () => res(!!g.result && g.result.recipe.length < 300 && g.result.capture_id === undefined); g.onerror = () => res(false); };
      }), id);
      await page.reload();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.equal(await page.locator(".gk-cap").count(), 0, "the earlier window's capture is not restored over the new window");
      assert.equal(await ownKeep(page).isDisabled(), true);
      assert.match(await why(page), /Take a capture of your own data first/);
      assert.equal(posts(log, "/v1/pieces").length, 0);
      await context.close();
    });

    test("a draft saved before capture_id and signal_kind (LocalDraft v1): no capture comes back, and Keep never sends a guessed signal kind", async () => {
      const { context, page, log } = await open(keepRoutes({ given: BOTH }));
      await importOwn(page, CSV());
      await toStep3(page);
      await capture(page);
      await page.waitForFunction(() => location.hash === "#step-3");
      const id = draftId(page);
      // Rewrite the stored record as the v1 schema wrote it: no capture_id, no signal_kind.
      const ok = await page.evaluate((id) => new Promise((res) => {
        const r = indexedDB.open("ga-make");
        r.onerror = () => res(false);
        r.onsuccess = () => {
          const tx = r.result.transaction("draft", "readwrite"), st = tx.objectStore("draft");
          const g = st.get(id);
          g.onsuccess = () => {
            const d = g.result; if (!d) return res(false);
            delete d.capture_id; delete d.provenance.signal_kind; d.schema_version = 1;
            st.put(d);
          };
          tx.oncomplete = () => res(true); tx.onerror = () => res(false);
        };
      }), id);
      assert.ok(ok, "the v1 record is stored");
      await page.reload();
      await page.waitForSelector('[data-step="3"]:not([hidden])');
      assert.equal(draftId(page), id, "the v1 draft is still read");
      assert.equal(await page.locator(".gk-cap").count(), 0, "no capture to restore");
      await capture(page);
      assert.equal(await ownKeep(page).isDisabled(), true, "the signal kind was not saved: Keep does not guess it");
      assert.match(await why(page), /what kind of signal it is was not saved/);
      assert.equal(posts(log, "/v1/pieces").length, 0);
      await context.close();
    });

    test("connect: a window read from the mock provider keeps as source_class connect with the sleep night's heart_rate kind; the server accepts the body", async () => {
      const night = syntheticNight({ id: "night-keep" });
      const { context, page, log } = await open({ ...connectRoutes([night]), ...keepRoutes({ given: BOTH, member: true }) }, { query: "?connect=granted" });
      await page.waitForFunction(() => document.querySelector("#gk-panel-wear")?.dataset.connectState === "windows");
      await page.check('#gk-panel-wear input[type=radio][value="night-keep"]');
      await page.click("#gk-panel-wear button.ga-btn--primary");
      await page.waitForFunction(() => document.querySelector("[data-step]:not([hidden])")?.dataset.step === "2");
      await toStep3(page);
      await capture(page);
      assert.equal(await ownKeep(page).isDisabled(), false);
      await ownKeep(page).click();
      await page.waitForURL(/\/pieces\/view\//);
      const body = accepted(posts(log, "/v1/pieces")[0].body);
      assert.equal(body.provenance.source_class, "connect");
      assert.equal(body.provenance.signal_kind, "heart_rate");
      assert.equal(body.engine_version, "1.0.0");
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
});
