// REL-306 (#52) joined Keep scenario on the integrated tree: the REAL built
// pages (Jekyll `_site`: /make/ from S03's shell with the Keep step mounted,
// /pieces/view/, /pieces/proof/) against the REAL worker in-process (D1 and R2
// shims, mock master renderer). Only S07's GET /v1/catalog is a fixture.
// Covers, in Chromium and WebKit, at 1440 and at 320 with touch:
//   - import a synthetic CSV → render → capture → Keep prompt → Keep → piece
//     page → Make a print → proof ready → approve;
//   - the answer to POST /v1/pieces is lost after the server kept the piece,
//     then the page is reloaded: the recaptured piece replays the same key and
//     nothing is kept twice;
//   - a draft restored with a signal kind outside the closed list: Keep is not
//     offered, the reason says to choose the window again, nothing is sent;
//   - offline at Keep: the offline notice, nothing sent; back online, Retry;
//   - consent withdrawn after the page loaded: the server refuses, the Keep
//     prompt reappears and focus lands on its first box.
//   - two browsers: signed in by emailed code and kept in one, opened in the
//     other with empty storage; the #40 sentinels appear on no page and in no URL.
// Needs `bundle exec jekyll build` first (CI builds it). Synthetic data only.
import assert from "node:assert/strict";
import { test, after, before } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { loadPlaywright, launch, BROWSERS, THRESHOLDS } from "./harness.mjs";
import { loadWorker, makeCtx, caller, ORIGIN } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { R2Shim } from "../helpers/r2.mjs";
import { DEVICE_LABEL, SAMPLE_VALUE, WINDOW_START, sentinelCsv } from "../leak/sentinels.mjs";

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
const SIZES = { desktop: { viewport: { width: 1440, height: 1000 } }, laptop: { viewport: { width: 1440, height: 700 } }, 320: { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true }, phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } };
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
async function open(browser, s, size, path = "/make/") {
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
    // `jar`: a visitor who signs in, on a build whose bot check works (the mock stands in for a solved challenge).
    const page = (b) => (s.jar && f.endsWith(".html") ? b.toString("utf8").replace("<body ", '<body data-ga-turnstile-mock="1" ') : b);
    try { r.fulfill({ contentType: TYPES[f.split(".").pop()] || "application/octet-stream", body: page(readFileSync(f)) }); } catch { r.fulfill({ status: 404, contentType: "text/html", body: "<h1>Not found</h1>" }); }
  });
  await ctx.route(API + "/**", async (r) => {
    const req = r.request(), u = new URL(req.url());
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key", "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    const key = req.headers()["idempotency-key"] ?? null;
    sent.push({ method: req.method(), path: u.pathname, key, url: req.url(), raw: req.postData(), body: req.method() === "POST" && u.pathname === "/v1/pieces" ? req.postDataJSON() : undefined });
    if (u.pathname === "/v1/catalog") return r.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(CATALOG) });
    const fk = `${req.method()} ${u.pathname}`;
    const fault = faults.get(fk);
    if (fault) faults.delete(fk);
    if (fault === "offline") return r.abort("internetdisconnected");
    if (Array.isArray(fault)) return r.fulfill({ status: fault[0], headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(fault[1]) });
    const headers = { Origin: ORIGIN, "cf-connecting-ip": "198.51.100.7", Cookie: s.cookie, "content-type": req.headers()["content-type"] || "application/json", ...(key ? { "Idempotency-Key": key } : {}) };
    const payload = req.postDataBuffer() ?? undefined;
    const res = await quietly(() => worker.fetch(new Request(req.url(), { method: req.method(), headers, body: payload }), s.env, wctx));
    if (s.jar) for (const c of res.headers.getSetCookie()) if (/^__Host-ga_c=[^;]/.test(c)) s.cookie = c.split(";")[0];
    await wctx.flush();
    if (fault === "lose") return r.abort("connectionreset");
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
async function toKeep(page, file = CSV()) {
  if ((await page.getAttribute('button[data-path="import"]', "aria-pressed")) !== "true") await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", file);
  const go = page.locator("[data-picker-host] button", { hasText: "Make the artwork" });
  await go.waitFor({ timeout: 20000 });
  const radios = page.locator('[data-picker-host] input[type="radio"]:not([disabled])');
  if (!(await radios.first().isChecked())) await radios.first().check();
  await go.click();
  await page.waitForSelector('[data-step="2"]:not([hidden])', { timeout: 20000 });
  await page.locator('[data-next="3"]:visible').click();
  await page.locator("[data-capture]:not([disabled])").waitFor({ timeout: 20000 });
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap img"); // the panel is there before the first capture is
  await page.waitForSelector("[data-keep-own-host]:not([hidden]) [data-keep-own]");
}
/** Tick every box in the Keep consent prompt (the two purposes and the age box). */
async function tickPrompt(page) {
  for (const cb of await page.$$("[data-keep-consent-purpose], [data-keep-consent-age]")) await cb.check();
}
/** The email code sign-in on /account/, with the code from the mock mailbox. */
async function signInByCode(page, env, email) {
  await page.fill("#ga-signin-email", email);
  const [answer] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/v1/auth/email/start") && r.request().method() === "POST"), page.click('button:has-text("Send the code")')]);
  const { challenge_id } = await answer.json();
  await enterCode(page, env, challenge_id);
}
async function enterCode(page, env, challenge_id) {
  await page.waitForSelector("#ga-signin-code");
  const box = await caller(worker, env)("GET", `/v1/internal/mail-mock?idempotency_key=code:${challenge_id}`);
  await page.fill("#ga-signin-code", /\b(\d{6})\b/.exec(box.json.messages[0].text)[1]);
  await page.click('button:has-text("Verify")');
  await page.waitForFunction(() => !document.querySelector("#ga-signin-code"), null, { timeout: 20000 });
}
const keptUrl = (page) => page.waitForURL(/\/pieces\/view\/\?id=/, { timeout: 20000 });

for (const name of BROWSERS) {
  for (const size of ["desktop", "320"]) {
    test(`${name} ${size}: import → capture → Keep prompt → Keep → piece page → proof ready → approve`, async (t) => {
      if (!built) return t.skip("no _site: run bundle exec jekyll build");
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = await member();
      const { page, ctx, sent } = await open(l.browser, s, size);
      await page.waitForLoadState("networkidle");
      // #201 @ 2fcd2ea: the header and getSession share one read on a fresh /make/ load (the
      // header-split double read seen on #201 + #243).
      assert.equal(sent.filter((r) => r.method === "GET" && r.path === "/v1/session").length, 1, "one GET /v1/session per page load");
      await toKeep(page);
      assert.ok(await noSideScroll(page), "no sideways scroll at the Keep step");
      // the server's own texts, unticked; Keep waits for both boxes and the age box
      assert.equal(await page.$$eval("[data-keep-consent-purpose]", (e) => e.map((x) => x.checked).join()), "false,false");
      assert.equal(await page.isDisabled("[data-keep-own]"), true);
      await tickPrompt(page);
      assert.equal(await page.isDisabled("[data-keep-own]"), false);
      await press(page, "[data-keep-own]");
      await keptUrl(page);
      // progress was said, in order, before the page moved on
      const pieces = s.pieces();
      assert.equal(pieces.length, 1, "exactly one piece");
      assert.deepEqual((await s.consents()).filter((c) => c.state === "given").map((c) => c.purpose), ["keep_recipe", "make_artwork"]);
      assert.equal(pieces[0].style_id, "flow");
      assert.equal(pieces[0].engine_version, "1.0.0");
      assert.equal(sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").length, 1);

      // the piece page shows the piece; Make a print opens its proof
      await page.waitForSelector('#ga-piece-view[data-view="piece"], #ga-piece-view:not([data-view="loading"])', { timeout: 20000 });
      assert.match(await page.textContent("#ga-piece-heading"), /\S/);
      assert.equal(await page.isVisible("#ga-piece-kept"), true, "the piece page says Kept once after Keep");
      await page.waitForFunction(() => window.__said.includes("Kept. Your piece is saved."), null, { timeout: 20000 });
      assert.ok(await noSideScroll(page), "no sideways scroll on the piece page");
      await press(page, "#ga-piece-print");
      await page.waitForURL(/\/pieces\/proof\/\?id=/);
      await page.waitForSelector('[data-screen="option"]:not([hidden])', { timeout: 20000 });
      await press(page, "#ga-option-next");
      await page.waitForSelector('[data-screen="place"]:not([hidden]), #ga-place-next', { timeout: 20000 });
      await press(page, "#ga-place-next");
      await page.waitForSelector('[data-proof-view~="ready"]:not([hidden]) #ga-proof-art img', { timeout: 20000 });
      assert.ok(await noSideScroll(page), "no sideways scroll on the proof");
      await page.check("#ga-proof-ack");
      await press(page, "#ga-proof-approve");
      await page.waitForFunction(() => window.__said.includes("Proof 1 approved."), null, { timeout: 20000 });
      const proofs = s.proofs();
      assert.equal(proofs.length, 1);
      assert.equal(proofs[0].piece_id, pieces[0].id);
      assert.ok(proofs[0].approved_at, "the proof of the kept piece is approved");
      await ctx.close();
    });
  }

  test(`${name} 320: the answer is lost after the piece was kept; Retry replays the same key: one piece, the piece page`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent, fault } = await open(l.browser, s, "320");
    await toKeep(page);
    fault("POST /v1/pieces", "lose");
    await press(page, "[data-keep-own]");
    await page.waitForSelector('[data-keep="failed"]', { timeout: 20000 });
    assert.match(await page.textContent("#ga-keep-status"), /nothing was lost/);
    assert.equal(await active(page), "ga-keep-retry", "focus on Retry");
    assert.equal(s.pieces().length, 1, "the server kept it before the answer was lost");
    await press(page, "#ga-keep-retry");
    await keptUrl(page);
    const posts = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces");
    assert.equal(posts.length, 2);
    assert.equal(posts[0].key, posts[1].key, "Retry replays the same Idempotency-Key");
    assert.equal(s.pieces().length, 1, "nothing kept twice");
    assert.match(page.url(), new RegExp(`id=${s.pieces()[0].id}`));
    await ctx.close();
  });

  // #243 §2: the key is named by the capture's capture_id, and LocalDraft v2 carries that id so
  // S03's restore() (#201 @ 18f0741) brings back the capture in use after a reload, redrawn by
  // engine v1. A recapture is a new capture by contract, so it is not a stand-in here.
  test(`${name} 320: the answer is lost, then a reload: the draft restores the capture; Keep replays the same key, one piece`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent, fault } = await open(l.browser, s, "320");
    try {
      await toKeep(page);
      fault("POST /v1/pieces", "lose");
      await press(page, "[data-keep-own]");
      await page.waitForSelector('[data-keep="failed"]', { timeout: 20000 });
      assert.equal(s.pieces().length, 1, "the server kept it before the answer was lost");
      await page.reload();
      const ready = await page.waitForFunction(() => { const b = document.querySelector("[data-keep-own-host]:not([hidden]) [data-keep-own]"); return !!b && !b.disabled && b.getAttribute("aria-disabled") !== "true"; }, null, { timeout: 20000 }).then(() => true, () => false);
      assert.ok(ready, "after the reload the capture in use is back and Keep is ready, without a recapture");
      await press(page, "[data-keep-own]");
      await keptUrl(page);
      const posts = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces");
      assert.equal(posts.length, 2, "one send before the reload, exactly one replay after it");
      assert.equal(posts[0].key, posts[1].key, "the reload replays the same Idempotency-Key");
      // The real capture comes back, not a recapture: same moment, style, engine, recipe and bands.
      const same = (b) => ({ engine_version: b.engine_version, style_id: b.style_id, capture_t_ms: b.capture_t_ms, recipe: b.recipe, provenance: b.provenance });
      assert.deepEqual(same(posts[1].body), same(posts[0].body), "the replay sends the restored capture itself");
      assert.equal(s.pieces().length, 1, "nothing kept twice");
      await page.waitForTimeout(500);
      assert.equal(sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").length, 2, "no further send after the piece page opened");
    } finally { await ctx.close(); }
  });

  // #243 §2 closed list: a stored draft whose kind is outside it (an older build, or edited by hand)
  // is never sent with a guess. After the reload Keep is refused with a reason and nothing reaches
  // POST /v1/pieces; the server would refuse the same body as well (keep.test contract case).
  test(`${name} 320: a draft restored with an unknown signal kind: Keep is refused with a reason, nothing is sent`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s, "320");
    try {
      await toKeep(page);
      // The capture's own save is still in flight on a fast engine. Wait until the stored
      // record stops changing, then rewrite the kind and reload before another save lands.
      await page.waitForFunction(() => new Promise((done) => {
        const read = () => new Promise((res) => {
          const req = indexedDB.open("ga-make");
          req.onerror = () => res("");
          req.onsuccess = () => {
            const db = req.result;
            const g = db.transaction("draft").objectStore("draft").getAll();
            g.onsuccess = () => {
              const d = g.result.find((r) => r.capture_id && r.provenance && r.provenance.signal_kind);
              db.close();
              res(d ? `${d.draft_id}|${d.updated_at}|${d.provenance.signal_kind}` : "");
            };
          };
        });
        read().then((a) => setTimeout(() => read().then((b) => done(!!a && a === b && !a.endsWith("|unknown"))), 400));
      }), null, { timeout: 20000 });
      const changed = new URL(page.url()).searchParams.get("d");
      assert.ok(changed, "the page URL names the draft");
      const before = sent.length;
      const wrote = await page.evaluate(() => new Promise((resolve, reject) => {
        const req = indexedDB.open("ga-make");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("draft", "readwrite");
          const st = tx.objectStore("draft");
          const all = st.getAll();
          all.onsuccess = () => {
            const d = all.result.find((r) => r.capture_id && r.provenance);
            if (!d) return reject(new Error("no draft"));
            d.provenance.signal_kind = "unknown";
            st.put(d);
          };
          tx.oncomplete = () => { db.close(); resolve(true); };
          tx.onerror = () => reject(tx.error);
        };
      }));
      assert.equal(wrote, true, "a saved draft with the capture in use");
      await page.reload();
      await page.waitForSelector("[data-ga-make]");
      await page.waitForSelector("[data-keep-own-host]:not([hidden]) [data-keep-own]", { timeout: 20000 });
      const why = await page.waitForFunction(() => {
        const b = document.querySelector("[data-keep-own-host]:not([hidden]) [data-keep-own]");
        const text = b?.closest("[data-keep-step]")?.textContent || "";
        return b?.disabled && /choose your window again/i.test(text);
      }, null, { timeout: 20000 }).then(() => true, () => false);
      assert.ok(why, "Keep is not offered and says to choose the window again (a new capture would carry the same kind)");
      await page.locator("[data-keep-own]").click({ force: true, timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(800);
      const posts = sent.slice(before).filter((r) => r.method === "POST" && r.path === "/v1/pieces");
      assert.deepEqual(posts.map((p) => p.body?.provenance?.signal_kind), [], "no Keep body is sent with an unknown kind");
      assert.equal(s.pieces().length, 0, "nothing kept");
      assert.match(page.url(), /\/make\//, "the visitor stays on /make/");
    } finally { await ctx.close(); }
  });

  test(`${name} 320: a second capture kept later is a new piece with its own key; the first is not replayed`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s, "320");
    await toKeep(page);
    await press(page, "[data-keep-own]");
    await keptUrl(page);
    await page.goto(ORIGIN + "/make/");
    await page.waitForSelector("[data-ga-make]");
    await toKeep(page);
    await press(page, "[data-keep-own]");
    await keptUrl(page);
    const keys = sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").map((r) => r.key);
    assert.equal(keys.length, 2);
    assert.notEqual(keys[0], keys[1], "a new capture, a new key (#243 §2)");
    assert.equal(s.pieces().length, 2);
    assert.match(page.url(), new RegExp(`id=${s.pieces()[1].id}`));
    await ctx.close();
  });

  test(`${name} 320: the session ended before Keep: Sign in again carries the draft; its return path reopens /make/ at step 3 with the draft`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, fault } = await open(l.browser, s, "320");
    await toKeep(page);
    const d = new URL(page.url()).searchParams.get("d");
    assert.ok(d, "the draft is in the address");
    fault("POST /v1/pieces", [401, { error: "unauthorized" }]);
    await press(page, "[data-keep-own]");
    await page.waitForSelector('[data-keep="failed"]', { timeout: 20000 });
    assert.equal(await active(page), "ga-keep-signin", "focus on Sign in again");
    const href = await page.getAttribute("#ga-keep-signin", "href");
    const u = new URL(href, ORIGIN);
    assert.equal(u.pathname, "/account/");
    const back = u.searchParams.get("return_to");
    assert.equal(back, `/make/?d=${d}#step-3`, "return_to carries the draft and the step");
    assert.equal(s.pieces().length, 0);
    // what /account/ sends the visitor back to after signing in: the same draft, at step 3
    await page.goto("about:blank"); // a real load, not a same-document hash change
    await page.goto(ORIGIN + back);
    await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored", null, { timeout: 20000 });
    assert.equal(new URL(page.url()).searchParams.get("d"), d);
    assert.equal(await page.isVisible('[data-step="3"]'), true, "step 3 is shown");
    await ctx.close();
  });

  test(`${name} 320: own piece on someone else's ?d= link, no session: Keep asks for an address, and the code keeps the piece right there`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const foreign = "00000000-0000-4000-8000-000000000000";
    const m = await member();
    Object.assign(m.env, { TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) });
    const { page, ctx, sent } = await open(l.browser, { env: m.env, cookie: "", jar: true }, "320", `/make/?d=${foreign}#step-3`);
    await page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "other_device");
    // A screen of its own: one h1, no way in beside it, and no scrolling to find it.
    assert.deepEqual(await page.$$eval("h1", (e) => e.filter((x) => x.checkVisibility()).map((x) => x.textContent)), ["Return to your original tab"]);
    assert.equal(await page.isVisible('button[data-path="import"]'), false);
    assert.equal(await page.evaluate(() => scrollY), 0);
    await page.click('[data-go="1"]');
    assert.equal(await page.isVisible("[data-draft-notice]"), false);
    await toKeep(page);
    const d = new URL(page.url()).searchParams.get("d");
    assert.notEqual(d, foreign);
    await tickPrompt(page);
    await page.fill("[data-keep-email]", `kj${randomBytes(4).toString("hex")}@example.com`);
    const [answer] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/v1/auth/email/start")), press(page, "[data-keep-own]")]);
    await enterCode(page, m.env, (await answer.json()).challenge_id);
    await keptUrl(page);
    assert.equal(m.pieces().length, 1);
    assert.ok(!sent.some((r) => r.method !== "GET" && (r.raw ?? "").includes(foreign)), "the id in the link was never sent");
    await ctx.close();
  });

  // Keep pressed with everything ticked, the session ended, "Sign in" to /account/ and back.
  const mailEnv = { TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48) };
  async function toAccount(l, change = async () => {}, size = "320", consent = true) {
    const m = await member({ consent });
    Object.assign(m.env, mailEnv);
    const email = `kj${randomBytes(4).toString("hex")}@example.com`; // the mock mailer sends to test domains only
    m.env.CONSUMER_DB.raw.prepare("UPDATE identities SET subject = ? WHERE type = 'email'").run(email);
    const s = { env: m.env, cookie: m.cookie, jar: true };
    const o = await open(l.browser, s, size);
    await toKeep(o.page);
    if (!consent) await tickPrompt(o.page);
    o.fault(`POST /v1/${consent ? "pieces" : "consents"}`, [401, { error: "unauthorized" }]);
    await press(o.page, "[data-keep-own]");
    await o.page.waitForSelector("#ga-keep-signin:not([hidden])", { timeout: 20000 });
    s.cookie = ""; // the session has ended
    await change(o.page);
    await press(o.page, "#ga-keep-signin");
    await o.page.waitForURL(/\/account\//);
    return { ...o, m, s, email };
  }
  const home = (page) => page.waitForFunction(() => document.querySelector("[data-ga-make]")?.dataset.draftState === "restored", null, { timeout: 20000 });
  const keeps = (sent) => sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces");

  test(`${name} 320: the same member signs in on /account/: the piece is kept without a second press, once; Back does not keep it again`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { page, ctx, sent, m, email } = await toAccount(l);
    await signInByCode(page, m.env, email);
    await keptUrl(page);
    assert.equal(m.pieces().length, 1);
    assert.equal(keeps(sent).length, 2, "the refused one and the kept one");
    await page.goBack();
    await page.waitForTimeout(1500);
    assert.equal(m.pieces().length, 1);
    assert.equal(keeps(sent).length, 2);
    await ctx.close();
  });

  test(`${name} 320: the session ended before the agreement was recorded: what was ticked then is recorded on return, and the piece is kept`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { page, ctx, sent, m, email } = await toAccount(l, undefined, "320", false);
    await signInByCode(page, m.env, email);
    await keptUrl(page);
    assert.deepEqual([m.pieces().length, keeps(sent).length], [1, 1]);
    assert.deepEqual(m.consentEvents().map((e) => [e.purpose, e.n]), [["keep_recipe", 1], ["make_artwork", 1]]);
    await ctx.close();
  });

  for (const [what, who, size = "320"] of [["another account signs in", "other"], ["Back without signing in", "back"], ["the consent wording changed", "wording"], ["the agreement is withdrawn", "withdrawn"], ["another account signs in", "other", "desktop"]]) {
    test(`${name} ${size}: ${what} after Keep: nothing is kept, and the form says that it is not kept yet`, async (t) => {
      if (!built) return t.skip("no _site: run bundle exec jekyll build");
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const { page, ctx, sent, m, email } = await toAccount(l, undefined, size);
      const before = keeps(sent).length;
      if (who === "back") await page.goBack();
      else {
        if (who === "wording") await page.evaluate(() => { const k = "ga.keep-signin", i = JSON.parse(sessionStorage.getItem(k)); sessionStorage.setItem(k, JSON.stringify({ ...i, policy_version: "an older one" })); });
        if (who === "withdrawn") for (const c of (await m.call("GET", "/v1/consents", { cookie: m.cookie })).json.consents) assert.ok((await quietly(() => m.call("POST", `/v1/consents/${c.id}/withdraw`, { cookie: m.cookie, body: {} }))).status < 300);
        await signInByCode(page, m.env, who === "other" ? `kj${randomBytes(4).toString("hex")}@example.com` : email);
      }
      await home(page);
      await page.waitForFunction(() => /not kept yet/.test(document.querySelector("[data-keep-note]:not([hidden])")?.textContent ?? ""), null, { timeout: 20000 });
      await page.waitForTimeout(500);
      assert.deepEqual(await page.$eval("[data-keep-note]", (e) => { const b = e.getBoundingClientRect(); return [b.bottom <= innerHeight && e.contains(document.elementFromPoint(b.left + 8, b.top + 4)), document.activeElement === e]; }), [true, true], "the visitor is taken to the sentence");
      assert.equal(await page.$$eval("[data-keep-consent] input", (e) => e.some((x) => x.checked)), false, "nothing is ticked for the visitor");
      if (who === "withdrawn") assert.deepEqual((await m.consents()).filter((c) => c.state === "given"), [], "and nothing is given again");
      await page.reload();
      await home(page);
      await page.waitForTimeout(1000);
      assert.equal(keeps(sent).length, before, "nothing was sent, nor after a reload");
      assert.equal(m.pieces().length, 0);
      await ctx.close();
    });
  }

  test(`${name} 320: Clear this device on /make/: it asks first; then the piece, its draft and its address are gone`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, sent } = await open(l.browser, s, "320");
    await toKeep(page);
    await page.waitForFunction(() => new URL(location.href).searchParams.has("d"));
    const drafts = () => page.evaluate(() => new Promise((res) => { const r = indexedDB.open("ga-make"); r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").count(); g.onsuccess = () => { r.result.close(); res(g.result); }; }; }));
    assert.match(await page.textContent(".gk-keep-draft"), /30 days after your last change/);
    await press(page, "[data-clear-device]");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Clear the draft?");
    assert.equal(await drafts(), 1);
    assert.ok(await noSideScroll(page));
    await page.click('button:has-text("Clear the draft")');
    await page.waitForSelector("[data-cleared]");
    assert.equal(await drafts(), 0);
    assert.equal(new URL(page.url()).searchParams.has("d"), false);
    assert.equal(sent.filter((r) => r.method === "DELETE" && r.path === "/v1/drafts/current").length, 1);
    assert.equal(await page.isVisible('[data-step="1"]'), true);
    assert.equal(await page.isDisabled('[data-next="2"]'), true, "nothing is chosen");
    await toKeep(page); // a new piece starts as usual
    assert.equal(await page.locator(".gk-cap").count(), 1);
    await ctx.close();
  });

  test(`${name} 320: Clear this device after a Keep that got no answer: "Keep it again" goes with it; a step pressed meanwhile saves nothing`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent, fault } = await open(l.browser, s, "320");
    await toKeep(page);
    assert.match(await page.innerText(".gk-keep-draft"), /Nothing derived from it has been sent/);
    fault("POST /v1/pieces", "offline");
    await press(page, "[data-keep-own]");
    await page.waitForSelector('[data-keep="failed"]', { timeout: 20000 });
    assert.equal(await page.textContent("#ga-keep-h"), "We do not know yet whether the piece was kept.");
    assert.deepEqual(await page.$$eval(".ga-keep-state", (e) => e.map((x) => x.textContent)), ["done", "not known", "not known", "not known"]);
    assert.doesNotMatch(await page.innerText("[data-keep-step]"), /Nothing derived from it has been sent|Until now your data has stayed/);
    let go; const held = new Promise((f) => { go = f; });
    await ctx.route(API + "/v1/drafts/current", async (r) => { if (r.request().method() === "DELETE") await held; await r.fallback(); });
    await press(page, "[data-clear-device]");
    await page.click('button:has-text("Clear the draft")');
    await page.waitForTimeout(300);
    assert.equal(await page.isDisabled("[data-keep-own]"), true, "a piece that is being cleared cannot be kept");
    await page.click("#ga-keep-retry");
    await page.locator('[data-next="4"]:visible').click();
    await page.waitForTimeout(300);
    go();
    await page.waitForSelector("[data-cleared]");
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => new Promise((res) => { const r = indexedDB.open("ga-make"); r.onsuccess = () => { const g = r.result.transaction("draft").objectStore("draft").count(); g.onsuccess = () => { r.result.close(); res(g.result); }; }; })), 0);
    await toKeep(page);
    assert.equal(await page.locator("#ga-keep-retry").count(), 0);
    assert.match(await page.innerText(".gk-keep-draft"), /Nothing derived from it has been sent/, "true of the new piece");
    assert.equal(keeps(sent).length, 1, "the cleared piece is never sent again");
    assert.equal(s.pieces().length, 0);
    await ctx.close();
  });

  test(`${name} phone: Clear this device fails: said beside the control, with the focus; the draft and its address stay`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const { page, ctx } = await open(l.browser, await member(), "phone");
    await toKeep(page);
    await page.waitForFunction(() => new URL(location.href).searchParams.has("d"));
    const url = page.url();
    await page.evaluate(() => { IDBObjectStore.prototype.clear = () => { throw new Error("blocked"); }; });
    await press(page, "[data-clear-device]");
    await page.click('button:has-text("Clear the draft")');
    await page.waitForSelector("[data-clear-failed]:not([hidden])");
    assert.match(await page.textContent("[data-clear-failed]"), /could not be cleared/);
    assert.deepEqual(await page.$eval("[data-clear-failed]", (e) => { const b = e.getBoundingClientRect(); return [document.activeElement === e, b.top >= 0 && b.bottom <= innerHeight, !!e.closest(".gk-keep-draft")]; }), [true, true, true]);
    assert.equal(page.url(), url);
    await press(page, "[data-clear-device]");
    assert.equal(await page.isVisible("[data-clear-failed]"), false);
    await ctx.close();
  });

  test(`${name} desktop: kept, but the answer was lost; then offline: the page still says that it does not know, and back online Retry finds the piece`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, fault } = await open(l.browser, s, "desktop");
    await toKeep(page);
    fault("POST /v1/pieces", "lose");
    await press(page, "[data-keep-own]");
    await page.waitForSelector('[data-keep="failed"]', { timeout: 20000 });
    await ctx.setOffline(true);
    for (const again of ["#ga-keep-retry", "[data-keep-own]"]) {
      await press(page, again);
      await page.waitForSelector('[data-keep="offline"]');
      assert.equal(await page.textContent("#ga-keep-h"), "We do not know yet whether the piece was kept.");
      assert.doesNotMatch(await page.innerText("[data-keep]"), /not kept yet|not done/);
    }
    await ctx.setOffline(false);
    await page.waitForFunction(() => /You are back online/.test(document.getElementById("ga-keep-status").textContent));
    assert.equal(await page.textContent("#ga-keep-h"), "We do not know yet whether the piece was kept.");
    await press(page, "#ga-keep-retry");
    await keptUrl(page);
    assert.equal(s.pieces().length, 1);
    await ctx.close();
  });

  for (const size of ["phone", "laptop"]) test(`${name} ${size}: the library is full: the heading and the reason are on screen together, in a red notice`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member();
    const { page, ctx, fault } = await open(l.browser, s, size);
    await toKeep(page);
    await tickPrompt(page);
    fault("POST /v1/pieces", [409, { error: "piece_limit" }]);
    await press(page, "[data-keep-own]");
    await page.waitForSelector('[data-keep="failed"]', { timeout: 20000 });
    await page.waitForTimeout(200);
    assert.equal(await page.textContent("#ga-keep-h"), "The piece was not kept.");
    assert.match(await page.textContent("#ga-keep-status"), /Your library is full/);
    assert.match(await page.getAttribute("#ga-keep-status", "class"), /ga-notice--err/);
    const seen = await page.evaluate(() => ["ga-keep-h", "ga-keep-status"].map((id) => { const e = document.getElementById(id), b = e.getBoundingClientRect(); return b.bottom <= innerHeight && e.contains(document.elementFromPoint(b.left + 8, b.top + 4)) ; }));
    assert.deepEqual(seen, [true, true], "neither is below the screen or behind the bars");
    await ctx.close();
  });

  test(`${name} desktop: make_artwork already given (as #249's gate records it): Keep asks only for keep_recipe and writes one consent, not two`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true, purposes: ["make_artwork"] });
    const before = s.consentEvents();
    const { page, ctx } = await open(l.browser, s, "desktop");
    await toKeep(page);
    await page.waitForSelector("[data-keep-consent-purpose]", { timeout: 20000 });
    assert.deepEqual(await page.$$eval("[data-keep-consent-purpose]", (e) => e.map((x) => x.getAttribute("data-keep-consent-purpose"))), ["keep_recipe"], "only the missing purpose is asked");
    await tickPrompt(page);
    await press(page, "[data-keep-own]");
    await keptUrl(page);
    const after = Object.fromEntries(s.consentEvents().map((r) => [r.purpose, r.n]));
    assert.equal(after.make_artwork, Object.fromEntries(before.map((r) => [r.purpose, r.n])).make_artwork, "make_artwork not written again");
    assert.equal(after.keep_recipe, 1);
    assert.equal(s.pieces().length, 1);
    await ctx.close();
  });

  test(`${name} desktop: offline at Keep: the offline notice, nothing kept; back online, Retry keeps it once`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await member({ consent: true });
    const { page, ctx, sent } = await open(l.browser, s, "desktop");
    await toKeep(page);
    await ctx.setOffline(true);
    await press(page, "[data-keep-own]");
    await page.waitForSelector('[data-keep="failed"], [data-keep="offline"]', { timeout: 20000 });
    assert.equal(await page.getAttribute("#ga-keep-status", "role"), "status");
    assert.match(await page.textContent("#ga-keep-status"), /offline[\s\S]*nothing was lost/);
    assert.equal(s.pieces().length, 0);
    await ctx.setOffline(false);
    await page.waitForFunction(() => /You are back online/.test(document.getElementById("ga-keep-status")?.textContent || ""), null, { timeout: 20000 });
    assert.equal(await page.textContent("#ga-keep-h"), "The piece is not kept yet.");
    await press(page, "#ga-keep-retry");
    await keptUrl(page);
    assert.equal(s.pieces().length, 1);
    const keys = new Set(sent.filter((r) => r.method === "POST" && r.path === "/v1/pieces").map((r) => r.key));
    assert.equal(keys.size, 1, "one key for the whole attempt");
    await ctx.close();
  });

  test(`${name} 320 + desktop: consent withdrawn after the page loaded: refused, the prompt returns, focus on its first box`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    for (const size of ["320", "desktop"]) {
      const s = await member({ consent: true });
      const { page, ctx } = await open(l.browser, s, size);
      await toKeep(page);
      assert.equal(await page.isHidden("[data-keep-consent]"), true, "consent given: no prompt");
      // withdrawn elsewhere (another tab, the account page) after this page loaded
      const list = (await s.call("GET", "/v1/consents", { cookie: s.cookie })).json.consents;
      const kr = list.find((c) => c.purpose === "keep_recipe" && c.state === "given");
      const w = await quietly(() => s.call("POST", `/v1/consents/${kr.id}/withdraw`, { cookie: s.cookie, body: {} }));
      assert.ok(w.status < 300, `withdraw ${w.status}`);
      await press(page, "[data-keep-own]");
      await page.waitForSelector('[data-keep="failed"]', { timeout: 20000 });
      assert.match(await page.textContent("#ga-keep-status"), /agreement to keep its recipe/);
      await page.waitForSelector("[data-keep-consent]:not([hidden]) [data-keep-consent-purpose]");
      await page.waitForFunction(() => document.activeElement?.matches?.("[data-keep-consent-purpose]"), null, { timeout: 5000 });
      assert.equal(await active(page), "keep_recipe", "focus on the keep_recipe box, not lost to the page");
      assert.equal(s.pieces().length, 0);
      await tickPrompt(page);
      await press(page, "[data-keep-own]");
      await keptUrl(page);
      assert.equal(s.pieces().length, 1);
      await ctx.close();
    }
  });
}

// #52's plan acceptance: the piece kept in one browser is the same picture in another, for the same
// person and nothing else. Run with ENGINE_BROWSERS=chromium,webkit for the two real engines (CI);
// with one engine it is two separate contexts of it.
{
  const [first, second] = [BROWSERS[0], BROWSERS.find((b) => b !== BROWSERS[0]) ?? BROWSERS[0]];
  test(`${first} → ${second}: signed in by emailed code and kept at 1440, opened at 390 @3x with empty storage: the same picture, no draft; no sentinel on a page or in a URL`, async (t) => {
    if (!built) return t.skip("no _site: run bundle exec jekyll build");
    const env = makeEnv({
      CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1", SITE_ORIGIN: ORIGIN,
      TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    });
    const email = `kj${randomBytes(4).toString("hex")}@example.com`; // the mock mailer sends to test domains only
    const signIn = (page) => signInByCode(page, env, email);
    // What a leak would look like: the window's start (epoch or date), the device, a raw reading.
    const SENTINELS = [String(WINDOW_START), new Date(WINDOW_START * 1000).toISOString().slice(0, 10), DEVICE_LABEL, String(SAMPLE_VALUE), SAMPLE_VALUE.toFixed(2)];
    const leaks = async (page, sent) => {
      const seen = await page.evaluate(() => [location.href, document.title, document.documentElement.outerHTML, document.body.innerText]);
      return SENTINELS.filter((v) => [...seen, ...sent.flatMap((r) => [r.url, r.raw ?? ""])].some((x) => x.includes(v)));
    };

    const a = await launch(pw, first); if (a.skip) return t.skip(a.skip); browsers.push(a.browser);
    const b = await launch(pw, second); if (b.skip) return t.skip(b.skip); browsers.push(b.browser);
    const A = { env, cookie: "", jar: true }, B = { env, cookie: "", jar: true };
    const one = await open(a.browser, A, "desktop", "/account/");
    await signIn(one.page);
    await one.page.goto(ORIGIN + "/make/");
    await toKeep(one.page, { name: `${DEVICE_LABEL}.csv`, mimeType: "text/csv", buffer: Buffer.from(sentinelCsv()) });
    await tickPrompt(one.page);
    await press(one.page, "[data-keep-own]");
    await keptUrl(one.page);
    await one.page.waitForSelector('#ga-piece-art[data-preview-match="ok"]', { timeout: 20000 });
    assert.deepEqual(await leaks(one.page, one.sent), [], "nothing about the window leaves the first browser");
    const kept = env.CONSUMER_DB.raw.prepare("SELECT * FROM pieces").all();
    assert.equal(kept.length, 1);

    const two = await open(b.browser, B, "phone", "/account/");
    await signIn(two.page);
    assert.notEqual(B.cookie, A.cookie, "a session of its own");
    await two.page.goto(`${ORIGIN}/pieces/view/?id=${kept[0].id}`);
    await two.page.waitForSelector('#ga-piece-art[data-preview-match]:not([data-preview-match="pending"])', { timeout: 20000 });
    const ratio = Number(await two.page.getAttribute("#ga-piece-art", "data-diff-ratio"));
    t.diagnostic(`${first} preview against ${second} render: diff_ratio ${ratio}`);
    assert.equal(await two.page.getAttribute("#ga-piece-art", "data-preview-match"), "ok");
    assert.ok(ratio <= THRESHOLDS.same_max, `diff ${ratio}`);
    assert.deepEqual(await two.page.$$eval("#ga-piece-provenance dt", (d) => d.map((x) => x.textContent)), ["Source", "Signal", "Length", "Coverage", "Style", "Engine", "Capture time"]);
    assert.equal(await two.page.textContent("#ga-piece-nodates"), "No dates or measured values are stored.");
    assert.deepEqual(await leaks(two.page, two.sent), [], "nor reaches the second");
    const number = (await two.page.textContent("#ga-piece-number")).trim();
    assert.match(number, /\S/);
    const named = await two.page.evaluate((n) => [location.href, document.title, ...[...document.querySelectorAll("[href],[download]")].flatMap((e) => [e.getAttribute("href") ?? "", e.getAttribute("download") ?? ""])].filter((x) => x.includes(n)), number);
    assert.deepEqual(named, [], "the kept number is in no address, link or file name");
    const drafts = await two.page.evaluate(() => new Promise((res, rej) => {
      const r = indexedDB.open("ga-make");
      r.onerror = () => rej(r.error);
      r.onsuccess = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains("draft")) { db.close(); return res(0); }
        const g = db.transaction("draft").objectStore("draft").count();
        g.onsuccess = () => { db.close(); res(g.result); };
        g.onerror = () => rej(g.error);
      };
    }));
    assert.equal(drafts, 0, "no draft in the second browser");
    // The library shows the small copy (#96), made from the kept picture.
    await two.page.goto(`${ORIGIN}/pieces/`);
    const cell = two.page.locator("#ga-pieces-grid li img");
    await cell.waitFor({ timeout: 20000 });
    assert.equal(await cell.evaluate((i) => i.naturalWidth), 400);
    const [full, small] = ["png", "small.jpg"].map((x) => env.CONSUMER_BUCKET.objects.get(`previews/${kept[0].id}.${x}`).bytes.length);
    assert.ok(small < full / 3, `${small} of ${full} bytes`);
    assert.deepEqual(await leaks(two.page, two.sent), [], "nor through the library");
    // The account home shows the newest piece with that picture, and how many there are.
    await two.page.goto(`${ORIGIN}/account/`);
    const newest = two.page.locator(".ga-acct-newest img");
    await newest.waitFor({ timeout: 20000 });
    await two.page.waitForFunction(() => document.querySelector(".ga-acct-newest img").naturalWidth === 400);
    assert.match(await two.page.innerText(".ga-acct-cells"), /1 piece\b/);
    assert.deepEqual(await leaks(two.page, two.sent), [], "nor through the account home");
    // Control: the same scan does find a sentinel once one is on the page.
    await two.page.evaluate((v) => { document.title = v; }, DEVICE_LABEL);
    assert.deepEqual(await leaks(two.page, two.sent), [DEVICE_LABEL]);
    await one.ctx.close(); await two.ctx.close();
  });
}
