// REL-306 (#52) Keep on /make/ (client/make/keep.ts) against the REAL worker
// in-process (REL-305 #46 POST /v1/pieces with the D1 and R2 shims): save
// progress, a 503 then Retry with the same Idempotency-Key, offline before
// Keep, a reload after a lost answer, consent and sign-in failures, the
// example guard; the IndexedDB draft survives a failure and is cleared after
// success. Synthetic recipe and preview only.
// Run with `npm run test:browser` (ENGINE_BROWSERS=chromium,webkit).
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { build } from "esbuild";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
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
const entry = `import { mountKeep } from "./client/make/keep.ts"; import { saveDraft } from "./client/consumer/draft-store.ts"; import { renderKeepCapture } from "./client/make/keep-capture.ts"; import { context2d, render } from "./client/engine/v1/index.ts"; window.__mountKeep = mountKeep; window.__saveDraft = saveDraft; window.__renderKeepCapture = renderKeepCapture; window.__renderV1 = render; window.__context2d = context2d;`;
const bundle = (await build({ stdin: { contents: entry, resolveDir: api, loader: "ts" }, bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-ui.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Make · Keep</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" class="ga-live" role="status" aria-live="polite" aria-atomic="true"></div><div id="ga-alert" class="ga-live" role="alert" aria-live="assertive" aria-atomic="true"></div>
<main class="ga-wrap ga-main"><h1>3 · Render and keep</h1><p><label><input type="checkbox" id="keep-consent"> Keep the recipe of this piece in my library</label></p><button type="button" class="ga-btn ga-btn--ink" id="keep-btn">Keep this piece</button><div id="keep-box"></div></main>
<script>${bundle}</script></body></html>`;
const AXE = (() => { try { return readFileSync(process.env.AXE_CORE || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; } })();
const SIZES = { 1440: { width: 1440, height: 900 }, 390: { width: 390, height: 844 }, 320: { width: 320, height: 640 } };
const RECIPE = syntheticRecipe(1).points;

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
const quietly = async (fn) => { const o = [console.log, console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { [console.log, console.error, console.warn] = o; } };

async function member({ consent = true } = {}) {
  const env = makeEnv({ CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1", SITE_ORIGIN: ORIGIN });
  const call = caller(worker, env);
  const acct = seedMember(env.CONSUMER_DB, `k${randomBytes(4).toString("hex")}@example.test`);
  const { cookie } = seedSession(env.CONSUMER_DB, acct);
  if (consent) {
    const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
    for (const purpose of ["make_artwork", "keep_recipe"]) {
      const text = t.texts.find((x) => x.purpose === purpose);
      await quietly(() => call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } }));
    }
  }
  const pieces = () => env.CONSUMER_DB.raw.prepare("SELECT id, status, idempotency_key FROM pieces WHERE account_id = ?").all(acct);
  return { env, call, acct, cookie, pieces };
}

/** The page with the real worker behind the API. `once(path, reply)`: next request → [status, body] | "offline" | "lose" (the worker runs, the answer is lost). */
async function open(browser, s, { viewport = SIZES[1440], signedIn = true } = {}) {
  const ctx = await browser.newContext({ viewport });
  const sent = [];
  const overrides = new Map();
  const wctx = makeCtx();
  await ctx.route(ORIGIN + "/**", (r) => r.fulfill({ contentType: "text/html", body: new URL(r.request().url()).pathname === "/make/" ? PAGE : "<!doctype html><title>Piece</title><h1>Your piece</h1>" }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request(), u = new URL(req.url());
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    sent.push({ method: req.method(), path: u.pathname, key: req.headers()["idempotency-key"] ?? null, body: req.postData() ?? null });
    const o = overrides.get(u.pathname);
    if (o) overrides.delete(u.pathname);
    if (o === "offline") return r.abort("internetdisconnected");
    if (Array.isArray(o)) return r.fulfill({ status: o[0], headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(o[1]) });
    const headers = { Origin: ORIGIN, "content-type": "application/json", ...(signedIn ? { Cookie: s.cookie } : {}), ...(req.headers()["idempotency-key"] ? { "Idempotency-Key": req.headers()["idempotency-key"] } : {}) };
    const res = await quietly(() => worker.fetch(new Request(req.url(), { method: req.method(), headers, body: req.postData() ?? undefined }), s.env, wctx));
    await wctx.flush();
    if (o === "lose") return r.abort("connectionreset");
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + "/make/");
  return { page, ctx, sent, once: (k, v) => overrides.set(k, v) };
}

/** Mounts Keep for one synthetic capture (a canvas PNG) and wires the button. */
async function mount(page, { captureId = "cap-1", example = false, consentHook = true, draft = true, bind = false, signInHref = null } = {}) {
  await page.evaluate(async ({ RECIPE, captureId, example, consentHook, draft, bind, signInHref }) => {
    const cv = document.createElement("canvas"); cv.width = 300; cv.height = 400;
    const c = cv.getContext("2d"); c.fillStyle = "#1a3a6b"; c.fillRect(0, 0, 300, 400); c.fillStyle = "#e63946"; c.fillRect(40, 60, 120, 200);
    if (draft) await window.__saveDraft({ draft_id: "draft-1", entry_path: "import", is_sample: false, style_id: "flow", step: 3, recipe: RECIPE, provenance: { source_class: "file_import", duration_band: "7–8 h", coverage_band: "most" }, capture_time: 12, engine_version: "1.0.0" });
    window.__kept = null;
    const input = { capture: { capture_id: captureId, source_class: example ? "sample" : "file_import", is_example: example, style: "flow", engine_version: "1.0.0", t_ms: 12000, src: cv.toDataURL("image/png") }, recipe: RECIPE, provenance: { signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" } };
    const box = document.getElementById("keep-box"), consent = document.getElementById("keep-consent");
    // bind: a stand-in for S06's bindKeepKeys (#243): logs the call and, when told the member changed, forgets every ga.keep.* key.
    const bindKeys = bind ? async () => { window.__binds = (window.__binds || 0) + 1; if (window.__memberChanged) { for (const k of Object.keys(sessionStorage)) if (k.startsWith("ga.keep.")) sessionStorage.removeItem(k); window.__memberChanged = false; } } : undefined;
    const view = window.__mountKeep(box, input, { ensureConsent: consentHook ? async () => true : undefined, consentControl: () => consent, onKept: (id) => { window.__kept = id; }, bindKeys, signInHref: signInHref ? () => signInHref : undefined });
    document.getElementById("keep-btn").onclick = () => view.start();
  }, { RECIPE, captureId, example, consentHook, draft, bind, signInHref });
}
const drafts = (page) => page.evaluate(() => new Promise((ok) => { const r = indexedDB.open("ga-make"); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains("draft")) return ok(0); const q = db.transaction("draft").objectStore("draft").count(); q.onsuccess = () => ok(q.result); }; r.onerror = () => ok(-1); }));
const state = (page, s) => page.waitForSelector(`[data-keep="${s}"]`);
const stepWords = (page) => page.$$eval(".ga-keep-state", (e) => e.map((x) => x.textContent));
const said = (page, re, id = "ga-status") => page.waitForFunction(([id, src]) => new RegExp(src).test(document.getElementById(id)?.textContent || ""), [id, re.source]);
const active = (p) => p.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const axe = async (p) => { await p.addScriptTag({ content: AXE }); return p.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }).then((r) => r.violations.flatMap((v) => v.nodes.map((x) => `${v.id}: ${x.target.join(" ")}`)))); };
const pressKeep = async (p) => { await p.focus("#keep-btn"); await p.keyboard.press("Enter"); };

for (const name of BROWSERS) {
  test(`${name}: Keep: four steps reach done, said once; one piece; the draft is cleared; the piece page opens`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent } = await open(l.browser, s);
    await mount(page);
    assert.equal(await drafts(page), 1);
    await pressKeep(page);
    await state(page, "kept");
    assert.deepEqual(await stepWords(page), ["done", "done", "done", "done"]);
    await said(page, /Kept\. Opening your piece\./);
    assert.equal(s.pieces().length, 1);
    assert.equal(s.pieces()[0].status, "kept");
    assert.equal(await page.evaluate(() => window.__kept), s.pieces()[0].id);
    assert.equal(await drafts(page), 0, "draft cleared after success");
    const post = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces");
    assert.equal(post.length, 1);
    assert.match(post[0].key, /^[0-9a-f-]{36}$/);
    const body = JSON.parse(post[0].body);
    assert.deepEqual(Object.keys(body).sort(), ["capture_t_ms", "engine_version", "preview", "provenance", "recipe", "schema_version", "style_id"]);
    assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage)), ["ga_just_kept"], "the key is forgotten once kept");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ga_just_kept")), s.pieces()[0].id, "the piece page will show Kept once");
    await ctx.close();
  });

  test(`${name}: one click and a double click: idle → saving → kept in that order, one request each; Retry after a 503 resends the same capture; no recipe value on screen`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent, once } = await open(l.browser, s, { viewport: SIZES[320] });
    const watch = () => page.evaluate(() => {
      const box = document.querySelector(".ga-keep");
      window.__states = [box.dataset.keep];
      new MutationObserver(() => { if (window.__states.at(-1) !== box.dataset.keep) window.__states.push(box.dataset.keep); }).observe(box, { attributes: true, attributeFilter: ["data-keep"] });
    });
    const posts = () => sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces");
    // one click
    await mount(page); await watch();
    await page.click("#keep-btn");
    await state(page, "kept");
    assert.deepEqual(await page.evaluate(() => window.__states), ["idle", "saving", "kept"], "states in order");
    assert.equal(posts().length, 1);
    // a double click on a new capture: still one request and one piece for it
    await mount(page, { captureId: "cap-2", draft: false }); await watch();
    await page.dblclick("#keep-btn");
    await state(page, "kept");
    assert.deepEqual(await page.evaluate(() => window.__states), ["idle", "saving", "kept"], "a double click does not restart Keep");
    assert.equal(posts().length, 2, "the second click of a double click sends nothing");
    assert.equal(s.pieces().length, 2);
    // 503 then Retry: the pending state ends, and the retry carries the same body (the selected capture stays pinned)
    await mount(page, { captureId: "cap-3", draft: false }); await watch();
    once("/v1/pieces", [503, { error: "keep_unavailable" }]);
    await page.click("#keep-btn");
    await state(page, "failed");
    assert.doesNotMatch(await page.textContent("#ga-keep-status"), /Keeping your piece/, "the pending text is gone after the error");
    await page.click("#ga-keep-retry");
    await state(page, "kept");
    assert.deepEqual(await page.evaluate(() => window.__states), ["idle", "saving", "failed", "saving", "kept"]);
    const [a, b] = posts().slice(2);
    assert.equal(a.key, b.key, "the same Idempotency-Key");
    assert.equal(a.body, b.body, "the retry resends the identical capture, recipe and preview");
    assert.equal(s.pieces().length, 3);
    // what the component shows holds no recipe value and no measured value
    const shown = await page.evaluate(() => { const b = document.querySelector(".ga-keep"); return b.textContent + " " + [...b.querySelectorAll("*")].flatMap((e) => [...e.attributes].map((x) => x.value)).join(" "); });
    for (const v of RECIPE.slice(0, 16)) assert.ok(!shown.includes(String(v)) && !shown.includes(String(Math.round(v * 65535))), "no recipe value on screen");
    assert.doesNotMatch(shown, /heart_rate|bpm|\d+\.\d{3,}/, "no signal kind code or measured number on screen");
    await ctx.close();
  });

  test(`${name}: 503 then Retry: says nothing was lost, Retry focused, the same Idempotency-Key, exactly one piece; the draft survives the failure`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent, once } = await open(l.browser, s, { viewport: SIZES[390] });
    await mount(page);
    once("/v1/pieces", [503, { error: "keep_unavailable" }]);
    await pressKeep(page);
    await state(page, "failed");
    await said(page, /nothing was lost/, "ga-alert");
    assert.deepEqual(await stepWords(page), ["done", "not done", "not done", "not done"]);
    assert.equal(await active(page), "ga-keep-retry");
    assert.equal(await drafts(page), 1, "the draft is intact after the failure");
    assert.equal(s.pieces().length, 0);
    assert.ok(await noSideScroll(page));
    if (AXE) assert.deepEqual(await axe(page), [], "axe: failed");
    await page.keyboard.press("Enter");
    await state(page, "kept");
    const keys = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").map((r) => r.key);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1], "Retry carries the same key");
    const list = await quietly(() => s.call("GET", "/v1/pieces", { cookie: s.cookie, origin: null }));
    assert.equal(list.json.pieces.length, 1);
    assert.equal(await drafts(page), 0);
    await ctx.close();
  });

  test(`${name}: answer lost, then a reload: the same key replays to the one piece; nothing is kept twice`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent, once } = await open(l.browser, s);
    await mount(page);
    once("/v1/pieces", "lose");
    await pressKeep(page);
    await state(page, "failed");
    assert.equal(s.pieces().length, 1, "the worker kept it; the answer was lost");
    await page.reload();
    await mount(page, { draft: false });
    await pressKeep(page);
    await state(page, "kept");
    const keys = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").map((r) => r.key);
    assert.equal(new Set(keys).size, 1, "the key outlives the reload");
    assert.equal(s.pieces().length, 1);
    assert.equal(await page.evaluate(() => window.__kept), s.pieces()[0].id);
    await ctx.close();
  });

  test(`${name}: the kept capture is engine v1 and versioned: the same (recipe, style, time) redraws the same PNG; the server keeps it`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent } = await open(l.browser, s);
    const r = await page.evaluate((RECIPE) => {
      const a = window.__renderKeepCapture({ recipe: RECIPE, style: "flow", tMs: 33000.4 });
      const b = window.__renderKeepCapture({ recipe: RECIPE, style: "flow", tMs: 33000 });
      const later = window.__renderKeepCapture({ recipe: RECIPE, style: "flow", tMs: 34000 });
      const cv = document.createElement("canvas"); cv.width = 600; cv.height = 800;
      window.__renderV1(window.__context2d(cv), { recipe: { v: 1, points: RECIPE.map((p) => Math.round(p * 65535) / 65535) }, style: "flow", captureT: 33000 }, { width: 600, height: 800 });
      // a recipe off the 16-bit grid draws as its stored (quantised) form: what the master decodes
      const off = RECIPE.map((p, i) => Math.min(1, Math.max(0, p + (i % 2 ? 3e-6 : -3e-6))));
      const offSame = window.__renderKeepCapture({ recipe: off, style: "flow", tMs: 33000 }).src === window.__renderKeepCapture({ recipe: off.map((p) => Math.round(p * 65535) / 65535), style: "flow", tMs: 33000 }).src;
      return { offSame, a, same: a.src === b.src, direct: a.src === cv.toDataURL("image/png"), later: later.src !== a.src, none: window.__renderKeepCapture({ recipe: RECIPE, style: "make-preview", tMs: 0 }), short: window.__renderKeepCapture({ recipe: [0.5], style: "flow", tMs: 0 }) };
    }, RECIPE);
    assert.equal(r.a.engine_version, "1.0.0");
    assert.equal(r.a.t_ms, 33000);
    assert.ok(r.same, "a redraw from the same inputs is byte-identical (restore after a reload)");
    assert.ok(r.direct, "it is the engine's own render of the stored (16-bit) recipe at 600×800");
    assert.ok(r.offSame, "drawn from the canonical 16-bit recipe");
    assert.ok(r.later, "control: another capture time draws another image");
    assert.equal(r.none, null); assert.equal(r.short, null);
    // Keep it: the server accepts the engine and the preview
    await page.evaluate(async ({ RECIPE, a }) => {
      const input = { capture: { capture_id: "cap-v1", source_class: "file_import", is_example: false, style: a.style, engine_version: a.engine_version, t_ms: a.t_ms, src: a.src }, recipe: RECIPE, provenance: { signal_kind: "value", duration_band: "7–8 h", coverage_band: "most" } };
      const view = window.__mountKeep(document.getElementById("keep-box"), input, { ensureConsent: async () => true, onKept: (id) => { window.__kept = id; } });
      document.getElementById("keep-btn").onclick = () => view.start();
    }, { RECIPE, a: r.a });
    await pressKeep(page);
    await state(page, "kept");
    const body = JSON.parse(sent.find((x) => x.method === "POST" && x.path === "/v1/pieces").body);
    assert.equal(body.engine_version, "1.0.0");
    assert.equal(body.provenance.signal_kind, "other", "an imported column of another kind is sent as other");
    assert.deepEqual([body.preview.width, body.preview.height], [600, 800]);
    assert.equal(s.pieces().length, 1);
    await ctx.close();
  });

  test(`${name}: keys follow #243 §2: one per capture_id; the owner binding runs before the key is read; a forgotten key is never sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent } = await open(l.browser, s);
    const stale = "0b7c3f2e-6a1d-4c8e-9f00-123456789000";
    // a key left by another member in this tab: the binding forgets it before Keep reads it
    await page.evaluate((k) => { sessionStorage.setItem("ga.keep.cap-1", k); window.__memberChanged = true; }, stale);
    await mount(page, { bind: true });
    await pressKeep(page);
    await state(page, "kept");
    let keys = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").map((r) => r.key);
    assert.equal(keys.length, 1);
    assert.notEqual(keys[0], stale, "the forgotten key is not sent");
    assert.equal(await page.evaluate(() => window.__binds), 1, "bound once, before the request");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ga.keep.cap-1")), null, "forgotten once kept");
    // a new capture of the same window and style is a new capture: its own key, its own piece
    await mount(page, { bind: true, captureId: "cap-2", draft: false });
    await pressKeep(page);
    await state(page, "kept");
    keys = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").map((r) => r.key);
    assert.equal(new Set(keys).size, 2);
    assert.equal(s.pieces().length, 2);
    await ctx.close();
  });

  test(`${name}: offline before Keep: the offline notice in role=status, draft intact, nothing sent; back online, Retry keeps it`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent } = await open(l.browser, s, { viewport: SIZES[320] });
    await mount(page);
    await ctx.setOffline(true);
    await pressKeep(page);
    await state(page, "offline");
    assert.equal(await page.getAttribute("#ga-keep-status", "role"), "status");
    assert.match(await page.textContent("#ga-keep-status"), /You are offline, so the piece was not kept yet\. Your piece is still here in this browser; nothing was lost\./);
    assert.equal(sent.filter((r) => r.method === "POST").length, 0);
    assert.equal(await drafts(page), 1);
    assert.ok(await noSideScroll(page));
    if (AXE) assert.deepEqual(await axe(page), [], "axe: offline");
    await ctx.setOffline(false);
    await page.waitForFunction(() => /You are back online/.test(document.getElementById("ga-keep-status").textContent));
    await page.focus("#ga-keep-retry");
    await page.keyboard.press("Enter");
    await state(page, "kept");
    assert.equal(s.pieces().length, 1);
    await ctx.close();
  });

  test(`${name}: refusals: no keep_recipe consent → focus on the consent box; signed out → Sign in again; an example is never sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    let s = await member({ consent: false });
    let { page, ctx, sent } = await open(l.browser, s);
    await mount(page, { consentHook: false });
    await pressKeep(page);
    await state(page, "failed");
    assert.match(await page.textContent("#ga-keep-status"), /agreement to keep its recipe/);
    assert.equal(await active(page), "keep-consent");
    assert.equal(s.pieces().length, 0);
    await ctx.close();

    s = await member();
    ({ page, ctx, sent } = await open(l.browser, s, { signedIn: false }));
    await mount(page);
    await pressKeep(page);
    await state(page, "failed");
    assert.equal(await page.isVisible("#ga-keep-signin"), true);
    assert.equal(await page.getAttribute("#ga-keep-signin", "href"), "/account/?return_to=%2Fmake%2F", "the default returns to /make/ (account.ts reads only return_to)");
    assert.equal(await active(page), "ga-keep-signin");
    assert.equal(await page.isVisible("#ga-keep-retry"), false);
    await ctx.close();

    // the shell's sign-in target is read when the link is shown, so it carries the draft
    ({ page, ctx, sent } = await open(l.browser, s, { signedIn: false }));
    await mount(page, { signInHref: "/account/?return_to=%2Fmake%2F%3Fd%3Ddraft-1%23step-3" });
    await pressKeep(page);
    await state(page, "failed");
    assert.equal(await page.getAttribute("#ga-keep-signin", "href"), "/account/?return_to=%2Fmake%2F%3Fd%3Ddraft-1%23step-3");
    await ctx.close();

    ({ page, ctx, sent } = await open(l.browser, s));
    await mount(page, { example: true, captureId: "cap-ex" });
    await pressKeep(page);
    await state(page, "failed");
    assert.match(await page.textContent("#ga-keep-status"), /An example cannot be kept or ordered/);
    assert.equal(sent.filter((r) => r.method === "POST").length, 0, "no request for an example");
    await ctx.close();
  });
}
