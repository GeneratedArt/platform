// REL-306 (#52): the /make/ Keep step for own data (client/make/keep-step.ts),
// the bridge from the shell's capture, recipe and bands to keep.ts, against the
// REAL worker in-process (POST /v1/consents, POST /v1/pieces with the D1 and R2
// shims). Covers: an example capture and no capture are refused with a written
// reason and send nothing; a member without consent sees the server's own
// make_artwork and keep_recipe texts unticked, and Keep stays disabled until
// both and the age statement are ticked; then exactly two consents and one
// piece are written; a member who already agreed is not asked again.
// Synthetic recipe and preview only. Run with `npm run test:browser`.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { build } from "esbuild";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { loadWorker, makeCtx, caller, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { R2Shim } from "../helpers/r2.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const pw = await loadPlaywright();
const worker = await loadWorker();
const entry = `import { mountKeepStep } from "./client/make/keep-step.ts"; window.__mountKeepStep = mountKeepStep;`;
const bundle = (await build({ stdin: { contents: entry, resolveDir: api, loader: "ts" }, bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-ui.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Make · Keep</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" class="ga-live" role="status" aria-live="polite" aria-atomic="true"></div><div id="ga-alert" class="ga-live" role="alert" aria-live="assertive" aria-atomic="true"></div>
<main class="ga-wrap ga-main"><h1>3 · Render and keep</h1><div id="host" data-keep-own-host></div></main>
<script>${bundle}</script></body></html>`;
const RECIPE = syntheticRecipe(1).points;
const EXAMPLE_GUARD = "An example cannot be kept or ordered. If one were sent to us anyway, our server would refuse it.";

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
const quietly = async (fn) => { const o = [console.log, console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { [console.log, console.error, console.warn] = o; } };

async function member({ consent }) {
  const env = makeEnv({ CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1", SITE_ORIGIN: ORIGIN });
  const call = caller(worker, env);
  const acct = seedMember(env.CONSUMER_DB, `ks${randomBytes(4).toString("hex")}@example.test`);
  const { cookie } = seedSession(env.CONSUMER_DB, acct);
  if (consent) {
    const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
    for (const purpose of ["make_artwork", "keep_recipe"]) {
      const text = t.texts.find((x) => x.purpose === purpose);
      await quietly(() => call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } }));
    }
  }
  const pieces = () => env.CONSUMER_DB.raw.prepare("SELECT id, status FROM pieces WHERE account_id = ?").all(acct);
  return { env, cookie, pieces };
}

async function open(browser, s) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sent = [];
  const wctx = makeCtx();
  await ctx.route(ORIGIN + "/**", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request(), u = new URL(req.url());
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    sent.push({ method: req.method(), path: u.pathname, body: req.postData() ?? null });
    const headers = { Origin: ORIGIN, "content-type": "application/json", Cookie: s.cookie, ...(req.headers()["idempotency-key"] ? { "Idempotency-Key": req.headers()["idempotency-key"] } : {}) };
    const res = await quietly(() => worker.fetch(new Request(req.url(), { method: req.method(), headers, body: req.postData() ?? undefined }), s.env, wctx));
    await wctx.flush();
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + "/make/");
  return { page, ctx, sent };
}

/** Mounts the step with a mutable source: window.__set({capture: "own"|"example"|null}). */
async function mount(page) {
  await page.evaluate(({ RECIPE }) => {
    const cv = document.createElement("canvas"); cv.width = 300; cv.height = 400;
    const c = cv.getContext("2d"); c.fillStyle = "#1a3a6b"; c.fillRect(0, 0, 300, 400);
    const cap = (example) => ({ capture_id: example ? "cap-ex" : "cap-own", source_class: example ? "sample" : "file_import", is_example: example, style: "flow", engine_version: "1.0.0", t_ms: 12000, src: cv.toDataURL("image/png"), preview: "ab12cd34", desc: "Flow" });
    let cur = null;
    let bands = { signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" };
    window.__kept = null;
    const step = window.__mountKeepStep(document.getElementById("host"), {
      capture: () => cur,
      recipe: () => (cur && !cur.is_example ? RECIPE : null),
      provenance: () => bands,
    }, { onKept: (id) => { window.__kept = id; } });
    window.__set = (k) => { cur = k === null ? null : cap(k === "example"); step.refresh(); };
    window.__bands = (b) => { bands = b; step.refresh(); };
  }, { RECIPE });
}
const why = (p) => p.textContent("[data-keep-why]");
const disabled = (p) => p.$eval("[data-keep-own]", (b) => b.disabled);
const posts = (sent, path) => sent.filter((x) => x.method === "POST" && x.path === path);

for (const name of BROWSERS) {
  test(`${name}: no capture and an example capture: Keep is disabled with the reason, and nothing is posted`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForFunction(() => document.querySelector("[data-keep-consent]")?.hidden === true);
    assert.equal(await disabled(page), true);
    assert.equal(await why(page), "Take a capture of your own data first.");
    await page.evaluate(() => window.__set("example"));
    assert.equal(await disabled(page), true);
    assert.equal(await why(page), EXAMPLE_GUARD);
    await page.$eval("[data-keep-own]", (b) => b.click());
    assert.equal(posts(sent, "/v1/pieces").length, 0, "an example is never sent");
    assert.equal(s.pieces().length, 0);
    await ctx.close();
  });

  test(`${name}: without consent: the server's two texts, unticked; Keep waits for both and the age box; then two consents and one piece`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: false });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForSelector('[data-keep-consent-purpose="keep_recipe"]');
    await page.evaluate(() => window.__set("own"));
    const boxes = await page.$$eval("[data-keep-consent] input[type=checkbox]", (e) => e.map((x) => [x.dataset.keepConsentPurpose || "age", x.checked]));
    assert.deepEqual(boxes, [["make_artwork", false], ["keep_recipe", false], ["age", false]]);
    assert.equal(await disabled(page), true);
    assert.match(await why(page), /Tick both boxes/);
    await page.check('[data-keep-consent-purpose="make_artwork"]');
    await page.check('[data-keep-consent-purpose="keep_recipe"]');
    assert.equal(await disabled(page), true, "the age statement is still unticked");
    await page.check("[data-keep-consent-age]");
    assert.equal(await disabled(page), false);
    assert.equal(posts(sent, "/v1/consents").length, 0, "nothing is posted before Keep");
    await page.focus("[data-keep-own]"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__kept);
    assert.deepEqual(posts(sent, "/v1/consents").map((x) => JSON.parse(x.body).purpose), ["make_artwork", "keep_recipe"]);
    assert.equal(posts(sent, "/v1/pieces").length, 1);
    assert.equal(s.pieces().length, 1);
    assert.equal(await page.evaluate(() => window.__kept), s.pieces()[0].id);
    await ctx.close();
  });

  test(`${name}: consent already given: no checkboxes, Keep keeps at once, no consent is posted`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForFunction(() => document.querySelector("[data-keep-consent]")?.hidden === true);
    await page.evaluate(() => window.__set("own"));
    assert.equal(await disabled(page), false);
    assert.equal(await why(page), "");
    await page.click("[data-keep-own]");
    await page.waitForFunction(() => window.__kept);
    assert.equal(posts(sent, "/v1/consents").length, 0);
    assert.equal(s.pieces().length, 1);
    await ctx.close();
  });

  test(`${name}: a window whose signal kind was not kept: Keep is disabled with the reason, no guess is sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForFunction(() => document.querySelector("[data-keep-consent]")?.hidden === true);
    await page.evaluate(() => { window.__set("own"); window.__bands({ duration_band: "7–8 h", coverage_band: "most" }); });
    assert.equal(await disabled(page), true);
    assert.match(await why(page), /Choose your window again/);
    await page.$eval("[data-keep-own]", (b) => b.click());
    assert.equal(posts(sent, "/v1/pieces").length, 0);
    await page.evaluate(() => window.__bands({ signal_kind: "other", duration_band: "7–8 h", coverage_band: "most" }));
    assert.equal(await disabled(page), false);
    assert.equal(await why(page), "");
    await ctx.close();
  });

  test(`${name}: consent withdrawn after the page loaded: Keep is refused, the prompt returns and focus is on its first box`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    await page.waitForFunction(() => document.querySelector("[data-keep-consent]")?.hidden === true);
    await page.evaluate(() => window.__set("own"));
    const call = caller(worker, s.env);
    const mine = (await call("GET", "/v1/consents", { cookie: s.cookie })).json;
    const rows = (mine.consents ?? mine.items ?? mine).filter((c) => c.purpose === "keep_recipe" && !c.withdrawn_at);
    assert.ok(rows.length, "a keep_recipe consent to withdraw");
    for (const c of rows) assert.ok((await quietly(() => call("POST", `/v1/consents/${c.id}/withdraw`, { cookie: s.cookie }))).status < 300);
    await page.click("[data-keep-own]");
    await page.waitForFunction(() => document.querySelector("[data-keep-consent]")?.hidden === false);
    await page.waitForFunction(() => document.activeElement?.matches("[data-keep-consent-purpose]"));
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("data-keep-consent-purpose")), "keep_recipe");
    assert.equal(s.pieces().length, 0);
    assert.equal(posts(sent, "/v1/pieces").length, 1);
    await ctx.close();
  });
}
