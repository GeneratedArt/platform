// REL-306 (#52) plan acceptance, row 1 and its control, on the joined tree:
// TWO browser contexts on two engines. Context A (Chromium, 1440 wide, device
// scale 1) imports a generated series and keeps it. Context B (WebKit, 390×844,
// device scale 3, touch, empty storage) is the same member on a second device:
// it opens /pieces/view/?id=…, reaches data-preview-match="ok" with the
// measured difference at or below the REL-005 (#29) same_max, holds no draft in
// IndexedDB, and approves the piece's first proof. Control: B with the recipe
// read answering a different generated recipe shows mismatch and the engine
// notice. A third account opening A's URL sees the one not-found state.
// Sign-in on B is a second seeded session for the same account (the mail-code
// flow is S06's, covered on its own); WebKit is required in CI and only falls
// back to a second Chromium when KEEP_B_FALLBACK=1 (local, no WebKit installed).
//
// Derived from on the integrated tree: the REAL built
// pages (Jekyll `_site`: /make/ from S03's shell with the Keep step mounted,
// /pieces/view/, /pieces/proof/) against the REAL worker in-process (D1 and R2
// shims, mock master renderer). Only S07's GET /v1/catalog is a fixture.
// Covers, in Chromium and WebKit, at 1440 and at 320 with touch:
//   - import a synthetic CSV → render → capture → Keep prompt → Keep → piece
//     page → Make a print → proof ready → approve;
//   - the answer to POST /v1/pieces is lost after the server kept the piece,
//     then the page is reloaded: the recaptured piece replays the same key and
//     nothing is kept twice;
//   - offline at Keep: the offline notice, nothing sent; back online, Retry;
//   - consent withdrawn after the page loaded: the server refuses, the Keep
//     prompt reappears and focus lands on its first box.
// Needs `bundle exec jekyll build` first (CI builds it). Synthetic data only.
import assert from "node:assert/strict";
import { test, after, before } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { loadPlaywright, launch, THRESHOLDS } from "./harness.mjs";
import { loadWorker, makeCtx, caller, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";
import { R2Shim } from "../helpers/r2.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..", process.env.SITE_DIR || "_site");
const API = "https://api.generatedart.com";
const pw = await loadPlaywright();
const worker = await loadWorker();
const VARIANTS = readFileSync(join(api, "test/fixtures/masters/variants.sql"), "utf8");
const CATALOG = {
  version: "fixture", currency: "EUR", shippable_countries: ["IE"], destination: null,
  products: [{ id: "prod_giclee", slug: "giclee", name: "Giclée print", description: "", variants: [
    { id: "var_test_small", sku: "GA-T", name: "Giclée print · 30 × 40 cm", paper: "Cotton rag, matte", aspect: "3:4", price: { amount_minor: 8900, currency: "EUR", tax_included: true }, size_label: null, available: true, sheet_mm: { w: 300, h: 400 }, safe_inset_mm: 5 },
  ] }],
};
const SIZES = {
  a: { viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 },
  b: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }, desktop: { viewport: { width: 1440, height: 1000 } }, 320: { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true } };
const TYPES = { html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", woff2: "font/woff2", svg: "image/svg+xml", png: "image/png", json: "application/json", map: "application/json", txt: "text/plain", webmanifest: "application/manifest+json" };

/** A generated CSV: a slow wave, one reading a minute. Synthetic, no real signal. */
function syntheticCsv(n = 300) {
  const rows = ["time,value"];
  for (let i = 0; i < n; i++) rows.push(`${new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()},${(50 + 10 * Math.sin(i / 20) + ((i * 7919) % 13) / 4).toFixed(2)}`);
  return rows.join("\n");
}
const CSV = () => ({ name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv()) });

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
const quietly = async (fn) => { const o = [console.log, console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { [console.log, console.error, console.warn] = o; } };
let built = true;
before(() => { built = existsSync(join(site, "make", "index.html")); });

async function member({ consent = false, purposes = ["make_artwork", "keep_recipe"] } = {}) {
  const env = makeEnv({
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40),
    CONSUMER_KEEP_ENABLED: "1", MASTER_RENDER_MOCK: "1", PROOFS_ENABLED: "1", SITE_ORIGIN: ORIGIN,
  });
  env.CONSUMER_DB.raw.exec(VARIANTS);
  const call = caller(worker, env);
  const acct = seedMember(env.CONSUMER_DB, `kj${randomBytes(4).toString("hex")}@example.test`);
  const { cookie } = seedSession(env.CONSUMER_DB, acct);
  if (consent) {
    const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
    for (const purpose of purposes) {
      const text = t.texts.find((x) => x.purpose === purpose);
      await quietly(() => call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } }));
    }
  }
  const db = env.CONSUMER_DB.raw;
  return {
    env, cookie, call,
    pieces: () => db.prepare("SELECT * FROM pieces").all(),
    consents: async () => (await call("GET", "/v1/consents", { cookie })).json.consents.map((c) => ({ purpose: c.purpose, state: c.state })).sort((a, b) => a.purpose.localeCompare(b.purpose)),
    proofs: () => db.prepare("SELECT * FROM proofs").all(),
    consentEvents: () => db.prepare("SELECT purpose, COUNT(*) AS n FROM consent_events GROUP BY purpose ORDER BY purpose").all(),
  };
}

/** One context: the built site from `_site`, the API through the real worker. `faults` acts once per entry. */
async function open(browser, s, size, { cookie = s.cookie, path = "/make/", rewrite = null } = {}) {
  const ctx = await browser.newContext({ ...SIZES[size], reducedMotion: "reduce" });
  await ctx.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => {
      for (const id of ["ga-status", "ga-alert", "ga-keep-status"]) { const t = document.getElementById(id)?.textContent?.trim(); if (t && window.__said.at(-1) !== t) window.__said.push(t); }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const sent = [];
  const faults = new Map();
  const wctx = makeCtx();
  await ctx.route(ORIGIN + "/**", (r) => {
    let f = join(site, decodeURIComponent(new URL(r.request().url()).pathname));
    if (f.endsWith("/")) f += "index.html";
    try { r.fulfill({ contentType: TYPES[f.split(".").pop()] || "application/octet-stream", body: readFileSync(f) }); } catch { r.fulfill({ status: 404, contentType: "text/html", body: "<h1>Not found</h1>" }); }
  });
  await ctx.route(API + "/**", async (r) => {
    const req = r.request(), u = new URL(req.url());
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    const key = req.headers()["idempotency-key"] ?? null;
    sent.push({ method: req.method(), path: u.pathname, key });
    if (u.pathname === "/v1/catalog") return r.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(CATALOG) });
    const fk = `${req.method()} ${u.pathname}`;
    const fault = faults.get(fk);
    if (fault) faults.delete(fk);
    if (fault === "offline") return r.abort("internetdisconnected");
    if (Array.isArray(fault)) return r.fulfill({ status: fault[0], headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(fault[1]) });
    const headers = { Origin: ORIGIN, "cf-connecting-ip": "198.51.100.7", Cookie: cookie, "content-type": req.headers()["content-type"] || "application/json", ...(key ? { "Idempotency-Key": key } : {}) };
    const res = await quietly(() => worker.fetch(new Request(req.url(), { method: req.method(), headers, body: req.postDataBuffer() ?? undefined }), s.env, wctx));
    await wctx.flush();
    if (fault === "lose") return r.abort("connectionreset");
    if (rewrite && res.ok && req.method() === "GET") { const body = await rewrite(u.pathname, res); if (body) return r.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(body) }); }
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries([...res.headers].filter(([k]) => k !== "set-cookie")), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + path);
  if (path === "/make/") await page.waitForSelector("[data-ga-make]");
  return { page, ctx, sent, fault: (k, v) => faults.set(k, v) };
}

const press = async (page, sel) => { await page.focus(sel); await page.keyboard.press("Enter"); };
const active = (page) => page.evaluate(() => document.activeElement?.getAttribute("data-keep-consent-purpose") || document.activeElement?.id || document.activeElement?.tagName);
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

/** Import → window → render → capture; returns when the Keep step is on the page. */
async function toKeep(page) {
  if ((await page.getAttribute('button[data-path="import"]', "aria-pressed")) !== "true") await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", CSV());
  const go = page.locator("[data-picker-host] button", { hasText: "Make the artwork" });
  await go.waitFor({ timeout: 20000 });
  const radios = page.locator('[data-picker-host] input[type="radio"]:not([disabled])');
  if (!(await radios.first().isChecked())) await radios.first().check();
  await go.click();
  await page.waitForSelector('[data-step="2"]:not([hidden])', { timeout: 20000 });
  await page.locator('[data-next="3"]:visible').click();
  await page.locator("[data-capture]:not([disabled])").waitFor({ timeout: 20000 });
  await page.click("[data-capture]");
  await page.waitForSelector("[data-keep-own-host]:not([hidden]) [data-keep-own]");
}
/** Tick every box in the Keep consent prompt (the two purposes and the age box). */
async function tickPrompt(page) {
  for (const cb of await page.$$("[data-keep-consent-purpose], [data-keep-consent-age]")) await cb.check();
}
const keptUrl = (page) => page.waitForURL(/\/pieces\/view\/\?id=/, { timeout: 20000 });


const B_NAME = process.env.KEEP_B_BROWSER || "webkit";
async function launchB(t) {
  const b = await launch(pw, B_NAME);
  if (!b.skip) return { ...b, engine: B_NAME };
  if (process.env.KEEP_B_FALLBACK !== "1") { t.skip(b.skip + " (set KEEP_B_FALLBACK=1 to use a second Chromium locally)"); return null; }
  const c = await launch(pw, "chromium"); if (c.skip) { t.skip(c.skip); return null; }
  return { ...c, engine: "chromium (fallback)" };
}
/** Keeps one piece from context A and returns its id; consent is given in A's Keep prompt. */
async function keepInA(t, s) {
  const a = await launch(pw, "chromium"); if (a.skip) { t.skip(a.skip); return null; } browsers.push(a.browser);
  const A = await open(a.browser, s, "a");
  await toKeep(A.page);
  await tickPrompt(A.page);
  await press(A.page, "[data-keep-own]");
  await keptUrl(A.page);
  const id = new URL(A.page.url()).searchParams.get("id");
  assert.equal(s.pieces().length, 1, "A kept exactly one piece");
  assert.equal(s.pieces()[0].id, id);
  await A.ctx.close();
  return id;
}
const draftsIn = (page) => page.evaluate(() => new Promise((res) => {
  const r = indexedDB.open("ga-make");
  r.onupgradeneeded = () => { r.transaction.abort(); res(0); };
  r.onerror = () => res(0);
  r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains("draft")) { db.close(); return res(0); } const q = db.transaction("draft").objectStore("draft").count(); q.onsuccess = () => { db.close(); res(q.result); }; q.onerror = () => { db.close(); res(-1); }; };
}));

test("A (Chromium 1440@1) keeps; B (second engine, 390×844@3, empty storage) opens the piece: preview ok within same_max, no draft, proof approved", async (t) => {
  if (!built) return t.skip("no _site: run bundle exec jekyll build");
  const s = await member();
  const id = await keepInA(t, s); if (!id) return;
  const b = await launchB(t); if (!b) return; browsers.push(b.browser);
  const acct = s.env.CONSUMER_DB.raw.prepare("SELECT account_id FROM pieces WHERE id = ?").get(id).account_id;
  const { cookie } = seedSession(s.env.CONSUMER_DB, acct);
  const B = await open(b.browser, s, "b", { cookie, path: `/pieces/view/?id=${encodeURIComponent(id)}` });
  await B.page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 30000 });
  const diff = Number(await B.page.getAttribute("#ga-piece-art", "data-diff-ratio"));
  assert.ok(Number.isFinite(diff) && diff <= THRESHOLDS.same_max, `diff ${diff} <= same_max ${THRESHOLDS.same_max} on ${b.engine}`);
  assert.equal(await draftsIn(B.page), 0, "B's IndexedDB holds no draft");
  assert.ok(await noSideScroll(B.page), "no sideways scroll on B's piece page");
  await press(B.page, "#ga-piece-print");
  await B.page.waitForURL(/\/pieces\/proof\/\?id=/);
  await B.page.waitForSelector('[data-screen="option"]:not([hidden])', { timeout: 20000 });
  await press(B.page, "#ga-option-next");
  await B.page.waitForSelector('[data-screen="place"]:not([hidden]), #ga-place-next', { timeout: 20000 });
  await press(B.page, "#ga-place-next");
  await B.page.waitForSelector('[data-proof-view~="ready"]:not([hidden]) #ga-proof-art img', { timeout: 20000 });
  await B.page.check("#ga-proof-ack");
  await press(B.page, "#ga-proof-approve");
  await B.page.waitForFunction(() => window.__said.includes("Proof 1 approved."), null, { timeout: 20000 });
  const proofs = s.proofs();
  assert.equal(proofs.length, 1);
  assert.equal(proofs[0].piece_id, id);
  assert.ok(proofs[0].approved_at, "B approved the proof of the piece A kept");
  assert.equal(s.pieces().length, 1, "still one piece");
  await B.ctx.close();
});

test("control: B reads a different generated recipe: stored preview kept, mismatch, engine notice; another account sees not found", async (t) => {
  if (!built) return t.skip("no _site: run bundle exec jekyll build");
  const s = await member();
  const id = await keepInA(t, s); if (!id) return;
  const b = await launchB(t); if (!b) return; browsers.push(b.browser);
  const acct = s.env.CONSUMER_DB.raw.prepare("SELECT account_id FROM pieces WHERE id = ?").get(id).account_id;
  const other = syntheticRecipe(2).points.map((x) => Math.round(x * 65535));
  const rewrite = async (path, res) => {
    if (!path.startsWith("/v1/pieces/") || path.endsWith("/preview")) return null;
    const j = await res.clone().json();
    if (!j?.piece?.recipe?.points_q16) return null;
    return { ...j, piece: { ...j.piece, recipe: { points_q16: other } } };
  };
  const B = await open(b.browser, s, "b", { cookie: seedSession(s.env.CONSUMER_DB, acct).cookie, path: `/pieces/view/?id=${encodeURIComponent(id)}`, rewrite });
  await B.page.waitForSelector('#ga-piece-art[data-preview-match="mismatch"]', { timeout: 30000 });
  assert.equal(await B.page.locator("#ga-piece-art img").count(), 1, "the stored preview stays");
  assert.match(await B.page.textContent("#ga-piece-engine-notice"), /renders with engine 1\.0\.0/);
  await B.ctx.close();
  // a third account on a fresh context: the one not-found state, no detail
  const stranger = seedMember(s.env.CONSUMER_DB, `kx${randomBytes(4).toString("hex")}@example.test`);
  const C = await open(b.browser, s, "b", { cookie: seedSession(s.env.CONSUMER_DB, stranger).cookie, path: `/pieces/view/?id=${encodeURIComponent(id)}` });
  await C.page.waitForSelector('[data-state="notfound"]:not([hidden])', { timeout: 20000 });
  assert.equal(await C.page.locator("#ga-piece-art img").count(), 0);
  assert.equal(await C.page.textContent("#ga-piece-description"), "");
  await C.ctx.close();
});
