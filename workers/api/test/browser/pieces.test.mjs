// REL-306 (#52) library and piece page in a real browser, against a
// route-mocked REL-305 API. Run with `npm run test:browser`.
// The stored preview is produced by the REL-304 engine in the same
// browser, so the match check compares like with like.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright, launch, openRef, BROWSERS } from "./harness.mjs";
import { loadWorker, caller } from "../helpers/app.mjs";
import { D1Shim, applyMigrations } from "../helpers/d1.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { buildSql } from "../../scripts/catalog_apply.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const pw = await loadPlaywright();
const bundle = (await build({ entryPoints: [join(api, "client", "pieces.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
/** The sentence Jekyll writes on the page (AS-01, #396). */
const ORDERING_CLOSED = /^  closed:\n.*\n    sentence: "([^"]+)"/m.exec(readFileSync(join(site, "_data/ga_copy.yml"), "utf8"))[1];
const css = readFileSync(join(site, "assets/css/ga-pieces.css"), "utf8");
const body = (p) => readFileSync(join(site, p), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/data-ordering-closed="[^"]*"/, `data-ordering-closed="${ORDERING_CLOSED}"`);
const shell = (p, title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${css}</style>
<script>window.GA_API_BASE="https://api.test";</script></head><body><div id="ga-status" role="status" aria-live="polite"></div><div id="ga-alert" role="alert"></div>${body(p)}<script>${bundle}</script></body></html>`;
const LIB = shell("pieces/index.html", "Your pieces"), VIEW = shell("pieces/view/index.html", "Your piece");

const ID = "0b7c3f2e-6a1d-4c8e-9f00-1234567890ab", ID2 = "1c8d4a3f-7b2e-4d9f-8a11-234567890abc";
const NUMBER = "9e".repeat(32);
const q16 = (seed) => syntheticRecipe(seed).points.map((p) => Math.round(p * 65535));
const detail = (recipeSeed = 1) => ({
  id: ID, status: "kept", is_sample: false, orderable: true, style_id: "flow", engine_version: "1.0.0", kept_number: NUMBER,
  provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
  kept_at: 1_900_000_000, preview_url: `/v1/pieces/${ID}/preview`, schema_version: 1, capture_t_ms: 12000, recipe: { points_q16: q16(recipeSeed) },
});

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });

async function storedPreview(browser) {
  const { page, close } = await openRef(browser);
  const recipe = { v: 1, points: q16(1).map((q) => q / 65535) };
  await page.evaluate((r) => window.__engineRef.render({ recipe: r, style: "flow", captureT: 12000, width: 300, height: 400 }), recipe);
  const png = Buffer.from((await page.evaluate(() => window.__engineRef.lastPng({ withBytes: true }))).png_b64, "base64");
  await close();
  return png;
}

/** A context whose site and API are both mocked. `apiFn(method, path)` returns {status, json|bytes} or "abort". */
async function open(browser, path, apiFn, { viewport = { width: 1280, height: 900 }, hasTouch = false, reducedMotion } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch, reducedMotion });
  const calls = [];
  await ctx.route("https://site.test/**", (r) => {
    const u = new URL(r.request().url());
    r.fulfill({ contentType: "text/html", body: u.pathname.startsWith("/pieces/view/") ? VIEW : LIB });
  });
  await ctx.route("https://api.test/**", async (r) => {
    const req = r.request(), u = new URL(req.url());
    const cors = { "access-control-allow-origin": "https://site.test", "access-control-allow-credentials": "true", "access-control-allow-methods": "GET, DELETE", "access-control-allow-headers": "content-type" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    calls.push(`${req.method()} ${u.pathname}${u.search}`);
    const out = await apiFn(req.method(), u.pathname + u.search);
    if (out === "abort") return r.abort("internetdisconnected");
    if (out.bytes) return r.fulfill({ status: out.status ?? 200, headers: { ...cors, "content-type": "image/png" }, body: out.bytes });
    return r.fulfill({ status: out.status ?? 200, headers: { ...cors, "content-type": "application/json" }, body: out.json === undefined ? "" : JSON.stringify(out.json) });
  });
  const page = await ctx.newPage();
  await page.goto("https://site.test" + path);
  return { page, ctx, calls };
}

const worker = await loadWorker();
/** What the real worker answers on GET /v1/catalog with the staging seed and these switches. */
async function catalogAnswer(env, change = () => {}) {
  const seed = JSON.parse(readFileSync(join(api, "catalog", "catalog.staging.json"), "utf8"));
  delete seed._comment;
  change(seed);
  const db = applyMigrations(new D1Shim());
  db.raw.exec(buildSql(seed, 1_800_000_000).join("\n"));
  const r = await caller(worker, makeEnv({ CONSUMER_DB: db, ...env }))("GET", "/v1/catalog", { origin: null });
  return { status: r.status, json: r.json };
}

for (const name of BROWSERS) {
  test(`${name}: under Make a print: open, closed and unknown are said as the server answers; closed has no link; the piece does not wait`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    const OPEN = "You choose the print and check a proof before you pay.", CLOSED = ORDERING_CLOSED, UNKNOWN = "The next page shows which prints can be made now.";
    const on = { PROOFS_ENABLED: "1" };
    const old = await catalogAnswer(on);
    delete old.json.proofs;
    for (const [what, catalog, note] of [
      ["proofs and catalogue open", await catalogAnswer(on), OPEN],
      ["proofs switched off", await catalogAnswer({}), CLOSED],
      ["no size on sale", await catalogAnswer(on, (s) => (s.variants[0].active = 0)), CLOSED],
      ["the request is refused for now", { status: 429, json: { error: "rate_limited" } }, UNKNOWN],
      ["the request does not arrive", "abort", UNKNOWN],
      ["a server that does not say yet", old, UNKNOWN],
    ]) {
      let answer;
      const held = new Promise((r) => (answer = r));
      const { page, ctx } = await open(l.browser, `/pieces/view/?id=${ID}`, async (m, p) => p.endsWith("/preview") ? { bytes: png } : p === "/v1/catalog" ? (await held, catalog) : { json: { piece: detail(1) } });
      await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
      assert.notEqual(await page.textContent("#ga-piece-print-note"), CLOSED, `${what}: nothing is claimed before the answer`);
      answer();
      await page.waitForFunction((n) => document.getElementById("ga-piece-print-note").textContent === n, note, { timeout: 5000 }).catch(async () => assert.equal(await page.textContent("#ga-piece-print-note"), note, what));
      assert.equal(await page.getAttribute("#ga-piece-print", "href"), note === CLOSED ? null : `/pieces/proof/?id=${ID}`, what);
      assert.equal(await page.getAttribute("#ga-piece-print", "aria-disabled"), note === CLOSED ? "true" : null, what);
      await ctx.close();
    }
  });

  test(`${name}: an example cannot be printed, whatever the catalogue says; it is not asked`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    const { page, ctx, calls } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => p.endsWith("/preview") ? { bytes: png } : { json: { piece: { ...detail(1), is_sample: true, orderable: false } } });
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    assert.equal(await page.textContent("#ga-piece-print-note"), "Examples can be kept but not printed.");
    assert.equal(await page.getAttribute("#ga-piece-print", "href"), null);
    assert.ok(!calls.some((c) => c.includes("/v1/catalog")));
    await ctx.close();
  });

  test(`${name}: piece page reaches data-preview-match=ok; seven provenance fields; number only as text`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    const { page, ctx } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => p.endsWith("/preview") ? { bytes: png } : { json: { piece: detail(1) } });
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    const diff = Number(await page.getAttribute("#ga-piece-art", "data-diff-ratio"));
    assert.ok(diff <= 0.02, `diff ${diff}`);
    assert.equal(await page.isHidden("#ga-piece-engine-notice"), true);
    assert.deepEqual(await page.$$eval("#ga-piece-provenance dt", (d) => d.map((x) => x.textContent)), ["Source", "Signal", "Length", "Coverage", "Style", "Engine", "Capture time"]);
    assert.equal(await page.textContent("#ga-piece-nodates"), "No dates or measured values are stored.");
    const alt = await page.getAttribute("#ga-piece-art img", "alt");
    assert.equal(alt, await page.textContent("#ga-piece-description"));
    assert.equal(await page.textContent("#ga-piece-number"), NUMBER);
    const leaks = await page.evaluate((n) => [location.href, document.title, ...Array.from(document.querySelectorAll("[href],[download]"), (e) => (e.getAttribute("href") ?? "") + (e.getAttribute("download") ?? ""))].filter((s) => s.includes(n)), NUMBER);
    assert.deepEqual(leaks, []);
    assert.equal(await page.getAttribute("#ga-piece-print", "href"), `/pieces/proof/?id=${ID}`);
    await ctx.close();
  });

  test(`${name}: a different recipe keeps the stored preview, sets mismatch and shows the engine notice`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    const { page, ctx } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => p.endsWith("/preview") ? { bytes: png } : { json: { piece: detail(2) } });
    await page.waitForSelector('#ga-piece-art[data-preview-match="mismatch"]', { timeout: 15000 });
    assert.ok(Number(await page.getAttribute("#ga-piece-art", "data-diff-ratio")) > 0.02);
    assert.match(await page.textContent("#ga-piece-engine-notice"), /renders with engine 1\.0\.0/);
    assert.equal(await page.locator("#ga-piece-art img").count(), 1);
    await ctx.close();
  });

  test(`${name}: another account's piece is one not-found state with no detail; signed-out library links to sign-in`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const nf = await open(l.browser, `/pieces/view/?id=${ID}`, () => ({ status: 404, json: { error: "not_found" } }));
    await nf.page.waitForSelector('[data-state="notfound"]:not([hidden])');
    assert.equal(await nf.page.locator("#ga-piece-art img").count(), 0);
    assert.equal(await nf.page.textContent("#ga-piece-number"), "");
    assert.equal(await nf.page.textContent("#ga-piece-description"), "");
    await nf.ctx.close();
    const so = await open(l.browser, "/pieces/", () => ({ status: 401, json: { error: "unauthorized" } }));
    await so.page.waitForSelector('[data-state="signin"]:not([hidden])');
    assert.equal(await so.page.getAttribute('[data-state="signin"] a', "href"), "/account/?next=/pieces/");
    await so.ctx.close();
  });

  test(`${name}: offline library shows the offline notice with Retry, then the grid; alt equals caption; no horizontal scroll at 320`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    let offline = true;
    const list = { pieces: [ID, ID2].map((id, i) => ({ id, is_sample: i === 1, orderable: i === 0, style_id: i ? "geo" : "flow", engine_version: "1.0.0", kept_at: 1, preview_url: `/v1/pieces/${id}/preview` })), next_cursor: null };
    const { page, ctx } = await open(l.browser, "/pieces/", (m, p) => offline ? "abort" : p.endsWith("/preview") ? { bytes: png } : { json: list }, { viewport: { width: 320, height: 700 }, hasTouch: true });
    await page.waitForSelector('[data-state="offline"]:not([hidden])');
    assert.equal(await page.locator('[data-state="list"]:not([hidden])').count(), 0);
    offline = false;
    await page.click('[data-state="offline"] [data-retry]');
    await page.waitForSelector("#ga-pieces-grid li:nth-child(2) img");
    const pairs = await page.$$eval("#ga-pieces-grid li", (li) => li.map((x) => [x.querySelector("img")?.alt, x.querySelector(".ga-piece-caption")?.textContent]));
    for (const [alt, cap] of pairs) assert.equal(alt, cap);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await ctx.close();
  });

  test(`${name}: keyboard delete: panel heading focused, Cancel returns focus, confirm deletes and announces on /pieces/`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    let deleted = false;
    const { page, ctx, calls } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => {
      if (m === "DELETE") { deleted = true; return { status: 204 }; }
      if (p.endsWith("/preview")) return { bytes: png };
      if (p.startsWith("/v1/pieces?") || p === "/v1/pieces") return { json: { pieces: [], next_cursor: null } };
      return deleted ? { status: 404, json: { error: "not_found" } } : { json: { piece: detail(1) } };
    });
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    await page.focus("#ga-piece-delete");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ga-delete-heading");
    assert.match(await page.textContent("#ga-delete-consequences"), /cannot be undone/);
    await page.focus("#ga-delete-cancel");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ga-piece-delete");
    assert.equal(await page.isHidden("#ga-delete-panel"), true);
    await page.keyboard.press("Enter");
    await page.waitForSelector("#ga-delete-ack:enabled"); await page.focus("#ga-delete-ack"); await page.keyboard.press("Space");
    await page.focus("#ga-delete-confirm");
    await Promise.all([page.waitForURL("https://site.test/pieces/"), page.keyboard.press("Enter")]);
    await page.waitForFunction(() => document.getElementById("ga-status")?.textContent === "Piece deleted.");
    assert.ok(calls.includes(`DELETE /v1/pieces/${ID}`));
    await page.goto(`https://site.test/pieces/view/?id=${ID}`);
    await page.waitForSelector('[data-state="notfound"]:not([hidden])');
    await ctx.close();
  });
  test(`${name}: delete deferred by a paid order (409 deferred_live_order): nothing deleted, the reason is announced as an alert, controls come back, a retry then deletes`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    let attempts = 0;
    const { page, ctx } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => {
      if (m === "DELETE") return ++attempts === 1 ? { status: 409, json: { error: "deferred_live_order" } } : { status: 204 };
      if (p.endsWith("/preview")) return { bytes: png };
      if (p.startsWith("/v1/pieces?") || p === "/v1/pieces") return { json: { pieces: [], next_cursor: null } };
      return { json: { piece: detail(1) } };
    });
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    await page.focus("#ga-piece-delete"); await page.keyboard.press("Enter");
    await page.waitForSelector("#ga-delete-ack:enabled"); await page.focus("#ga-delete-ack"); await page.keyboard.press("Space");
    await page.focus("#ga-delete-confirm"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => /paid order we are still preparing to print/.test(document.getElementById("ga-alert")?.textContent ?? ""));
    assert.match(await page.textContent("#ga-delete-status"), /Nothing was deleted/);
    assert.equal(new URL(page.url()).pathname, "/pieces/view/", "the page stays on the piece");
    assert.equal(await page.isDisabled("#ga-delete-confirm"), false, "the owner can try again");
    assert.equal(await page.isDisabled("#ga-delete-cancel"), false);
    await Promise.all([page.waitForURL("https://site.test/pieces/"), page.click("#ga-delete-confirm")]);
    assert.equal(attempts, 2);
    await ctx.close();
  });
  test(`${name}: delete with a paid order: the panel says the order goes on and what is kept, before anything is confirmed; a payment made meanwhile is said, not hidden`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    const { page, ctx, calls } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => {
      if (m === "DELETE") return { status: 409, json: { error: "payment_in_progress" } };
      return p.endsWith("/preview") ? { bytes: png } : { json: { piece: { ...detail(1), on_delete: { unpaid_checkout: false, kept: ["snapshot", "ordered_master"], kept_until: null } } } };
    });
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    await page.focus("#ga-piece-delete"); await page.keyboard.press("Enter");
    await page.waitForSelector("#ga-delete-ack:enabled"); // the orders are read when the panel opens
    assert.match(await page.textContent("#ga-delete-consequences li"), /has a paid order\. Deleting the piece does not cancel or refund it/);
    assert.ok(!calls.some((c) => c.startsWith("DELETE")));
    await page.waitForSelector("#ga-delete-ack:enabled"); await page.focus("#ga-delete-ack"); await page.keyboard.press("Space");
    await page.focus("#ga-delete-confirm"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => /has just been paid, so it was not deleted/.test(document.getElementById("ga-alert")?.textContent ?? ""));
    // what deleting does has changed, so it is read and asked again
    await page.waitForFunction(() => !document.getElementById("ga-delete-ack").checked && document.activeElement?.id === "ga-delete-ack");
    assert.equal(await page.isDisabled("#ga-delete-confirm"), true);
    assert.equal(calls.filter((c) => c === `GET /v1/pieces/${ID}`).length, 3, "on load, when the panel opens, after the refusal");
    await ctx.close();
  });
}

// #52 acceptance rows not covered above: the empty state, every width, reduced motion.
for (const name of BROWSERS) {
  test(`${name}: empty library offers one action, Make a piece; no sideways scroll at 1440, 390 and 320 with touch`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    const empty = await open(l.browser, "/pieces/", () => ({ json: { pieces: [], next_cursor: null } }));
    await empty.page.waitForSelector('[data-state="empty"]:not([hidden])');
    const actions = await empty.page.$$eval('[data-state="empty"] a, [data-state="empty"] button', (e) => e.map((x) => [x.textContent.trim(), x.getAttribute("href")]));
    assert.deepEqual(actions, [["Make a piece", "/make/"]]);
    await empty.ctx.close();
    const list = { pieces: [ID, ID2].map((id) => ({ id, is_sample: false, orderable: true, style_id: "flow", engine_version: "1.0.0", kept_at: 1, preview_url: `/v1/pieces/${id}/preview` })), next_cursor: null };
    for (const [w, h] of [[1440, 900], [390, 844], [320, 640]]) {
      const { page, ctx } = await open(l.browser, "/pieces/", (m, p) => p.endsWith("/preview") ? { bytes: png } : { json: list }, { viewport: { width: w, height: h }, hasTouch: w < 1000 });
      await page.waitForSelector("#ga-pieces-grid li:nth-child(2) img");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${w}: no sideways scroll`);
      await ctx.close();
    }
  });

  test(`${name}: under reduced motion the piece page draws one finished frame and runs no animation loop`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    const { page, ctx } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => p.endsWith("/preview") ? { bytes: png } : { json: { piece: detail(1) } }, { reducedMotion: "reduce" });
    assert.equal(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), true);
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    assert.equal(await page.locator("#ga-piece-art img").count(), 1, "the stored preview is the one finished frame");
    // Count animation-frame callbacks the page schedules over one second once the frame is drawn.
    const frames = await page.evaluate(() => new Promise((ok) => {
      let n = 0; const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => { n++; return raf(cb); };
      setTimeout(() => ok(n), 1000);
    }));
    assert.equal(frames, 0, "no animation loop");
    await ctx.close();
  });
}

// #52: a refresh keeps the piece's state; a preview that cannot load says so in the library and on
// the piece page; every style's caption fits at 320 px; the detail route focuses its heading.
for (const name of BROWSERS) {
  test(`${name}: refresh keeps the piece state; a missing preview reads Preview unavailable (library) and could not be loaded (piece); every caption fits at 320`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const png = await storedPreview(l.browser);
    // detail route: heading focused, state ok, and the same after a reload
    let { page, ctx, calls } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => p.endsWith("/preview") ? { bytes: png } : { json: { piece: detail(1) } });
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ga-piece-heading");
    assert.equal((await page.textContent("#ga-piece-heading")).trim(), "Your piece");
    assert.match(readFileSync(join(site, "pieces/view/index.html"), "utf8"), /^title: Your piece — GeneratedArt$/m, "the route's page title");
    await page.reload();
    await page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.activeElement?.id), "ga-piece-heading", "after a reload");
    assert.equal(calls.filter((c) => c === `GET /v1/pieces/${ID}`).length, 2, "the reload reads the piece again");
    await ctx.close();
    // the piece page when its preview fails
    ({ page, ctx } = await open(l.browser, `/pieces/view/?id=${ID}`, (m, p) => p.endsWith("/preview") ? { status: 404, json: { error: "not_found" } } : { json: { piece: detail(1) } }));
    await page.waitForSelector('#ga-piece-art[data-preview-match="unavailable"]', { timeout: 15000 });
    assert.equal((await page.textContent("#ga-piece-art")).trim(), "The preview could not be loaded.");
    assert.equal(await page.isVisible("#ga-piece-delete"), true, "the piece's actions stay usable");
    await ctx.close();
    // library at 320 px: one preview fails, the others load; every style's caption wraps inside the cell
    const styles = ["flow", "pigment", "diffuse", "light", "geo", "type"];
    const ids = styles.map((_, i) => `${i}b7c3f2e-6a1d-4c8e-9f00-1234567890ab`);
    const list = { pieces: styles.map((style_id, i) => ({ id: ids[i], is_sample: i === 5, orderable: i !== 5, style_id, engine_version: "1.0.0", kept_at: 1, preview_url: `/v1/pieces/${ids[i]}/preview` })), next_cursor: null };
    ({ page, ctx } = await open(l.browser, "/pieces/", (m, p) => p.endsWith("/preview") ? (p.includes(ids[2]) ? "abort" : { bytes: png }) : { json: list }, { viewport: { width: 320, height: 640 }, hasTouch: true }));
    // previews load as they come near the screen (#96): go down the list
    await page.waitForSelector("#ga-pieces-grid li:nth-child(6)");
    for (const li of await page.locator("#ga-pieces-grid li").all()) await li.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelectorAll("#ga-pieces-grid li img").length === 5 && document.querySelectorAll("#ga-pieces-grid .ga-piece-missing").length === 1);
    assert.equal(await page.$eval("#ga-pieces-grid li:nth-child(3) .ga-piece-missing", (e) => e.textContent), "Preview unavailable");
    const fit = await page.$$eval("#ga-pieces-grid li", (li) => li.map((x) => { const c = x.querySelector(".ga-piece-caption"); const r = c.getBoundingClientRect(), cell = x.getBoundingClientRect(); return { text: c.textContent, inside: r.left >= cell.left - 0.5 && r.right <= cell.right + 0.5 && c.scrollWidth <= c.clientWidth + 1 }; }));
    assert.equal(fit.length, 6);
    for (const f of fit) assert.ok(f.inside, `caption fits: ${f.text}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "no sideways scroll");
    assert.equal(await page.$$eval("#ga-pieces-grid a.ga-piece-link", (a) => a.every((x) => /^\/pieces\/view\/\?id=[0-9a-f-]{36}$/.test(x.getAttribute("href")))), true, "every link is the detail route with the piece id");
    await ctx.close();
  });
}
