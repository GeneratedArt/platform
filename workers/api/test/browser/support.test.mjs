// REL-507 (#85) /support/ client (Session 05) against S07's REAL #215
// routes: the session, order, status-link and support reads and writes all go
// to the worker in-process (fake payments, mock supplier, in-memory D1/R2,
// TURNSTILE_MOCK). The proxy records the exact upload bytes the browser sent
// (so "no EXIF, ≤ 2400 px" is checked on the client's output, not on the
// server's own clean-up) and can put one service error in front of the real
// server: 503, offline, 429, photo_not_yours.
// Run with `npm run test:browser:purchase` (ENGINE_BROWSERS=chromium,webkit).
import assert from "node:assert/strict";
import { test, after, beforeEach } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { makeCtx, ORIGIN } from "../helpers/app.mjs";
import { loadCommerceWorker, paidOrder } from "../fixtures/commerce/builders.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const pw = await loadPlaywright();
const W = await loadCommerceWorker();
const bundle = (await build({ entryPoints: [join(api, "client", "support.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-ui.css", "assets/css/ga-checkout.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const body = readFileSync(join(site, "support/index.html"), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/, "");
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Support</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page" data-ga-turnstile-mock="1"><div id="ga-status" role="status" aria-live="polite"></div><div id="ga-alert" role="alert"></div>${body}<script>${bundle}</script></body></html>`;
const AXE = (() => { try { return readFileSync(process.env.AXE_CORE || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; } })();

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
beforeEach(() => { W.resetFakePayments(new W.FakePayments()); W.resetMockSupplier(new W.MockSupplier()); });

/** JPEG facts the fixture checks: SOI, no APP1 (EXIF/XMP), SOF dimensions. */
function jpegFacts(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return { jpeg: false };
  let i = 2, app1 = false, w = 0, h = 0;
  while (i < buf.length - 4) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xd9 || m === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    if (m === 0xe1) app1 = true;
    if (m >= 0xc0 && m <= 0xc3) { h = buf.readUInt16BE(i + 5); w = buf.readUInt16BE(i + 7); }
    i += 2 + len;
  }
  return { jpeg: true, app1, w, h };
}

/** What the browser sent, plus one-shot faults placed in front of the real server. */
function fixture() {
  const seen = [], sent = [], faults = [];
  return {
    seen, sent, faults,
    /** fail the next call to `path` with [status, body], or "offline" to drop it */
    once(path, out) { faults.push({ path, out }); },
    before(method, path, headers, raw) {
      if (method === "POST" && path === "/v1/support/uploads") seen.push({ bytes: raw.length, order: headers["x-order-ref"] ?? null, type: headers["content-type"], ...jpegFacts(raw) });
      if (method === "POST" && path === "/v1/support/requests") sent.push(JSON.parse(raw.toString("utf8")));
      const i = faults.findIndex((f) => f.path === path);
      return i < 0 ? null : faults.splice(i, 1)[0].out;
    },
  };
}
const requests = (s) => s.db.raw.prepare("SELECT * FROM support_requests ORDER BY created_at").all();
const photos = (s) => s.db.raw.prepare("SELECT * FROM support_photos ORDER BY created_at").all();
const SUPPORT_ENV = { SITE_ORIGIN: ORIGIN, SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1" };

async function open(browser, s, path, { owner = true, cookie: given = null, viewport = { width: 1280, height: 900 }, hasTouch = false, fx = fixture() } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch });
  const c0 = given ?? (owner && s ? s.cookie : null);
  const jar = new Map(c0 ? [[c0.split("=")[0], c0.split("=").slice(1).join("=")]] : []);
  const wctx = makeCtx();
  const calls = [];
  await ctx.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => {
      for (const id of ["ga-status", "ga-alert"]) { const t = document.getElementById(id)?.textContent; if (t && window.__said.at(-1) !== t) window.__said.push(t); }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await ctx.route(ORIGIN + "/**", (r) => r.fulfill({ contentType: "text/html", body: new URL(r.request().url()).pathname === "/support/" ? PAGE : "<!doctype html><title>x</title><h1>Other</h1>" }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request();
    if (req.method() === "OPTIONS") { // the worker's own preflight answer decides what the page may send
      const pre = await W.default.fetch(new Request(req.url(), { method: "OPTIONS", headers: req.headers() }), s.env, wctx);
      return r.fulfill({ status: pre.status, headers: Object.fromEntries(pre.headers) });
    }
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }; // made-up faults only
    const u = new URL(req.url());
    const raw = req.postDataBuffer() ?? Buffer.alloc(0);
    calls.push({ method: req.method(), path: u.pathname, url: req.url(), bytes: raw.length });
    const f = fx.before(req.method(), u.pathname, req.headers(), raw);
    if (f === "offline") return r.abort("internetdisconnected");
    if (f) return r.fulfill({ status: f[0], headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(f[1]) });
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const h = req.headers();
    const fwd = { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}) };
    for (const k of ["content-type", "x-order-ref"]) if (h[k]) fwd[k] = h[k];
    const res = await W.default.fetch(new Request(req.url(), { method: req.method(), headers: fwd, body: ["GET", "HEAD"].includes(req.method()) ? undefined : raw }), s.env, wctx);
    await wctx.flush();
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries([...res.headers].filter(([k]) => k !== "set-cookie")) }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const p = await ctx.newPage();
  await p.goto(ORIGIN + path);
  return { page: p, ctx, calls, fx };
}
const active = (p) => p.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const axe = async (p) => { await p.addScriptTag({ content: AXE }); return p.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }).then((r) => r.violations.flatMap((v) => v.nodes.map((x) => `${v.id}: ${x.target.join(" ")}`)))); };

/** A real JPEG from the browser's own encoder, with a planted EXIF APP1 (GPS tag text) after SOI. */
async function photoBytes(page, w, h, type = "image/jpeg") {
  const b64 = await page.evaluate(async ({ w, h, type }) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d"); g.fillStyle = "#c33"; g.fillRect(0, 0, w, h); g.fillStyle = "#33c"; g.fillRect(0, 0, w / 2, h / 2);
    const blob = await new Promise((r) => c.toBlob(r, type, 0.9));
    const a = new Uint8Array(await blob.arrayBuffer());
    let s = ""; for (const x of a) s += String.fromCharCode(x); return btoa(s);
  }, { w, h, type });
  let buf = Buffer.from(b64, "base64");
  if (type === "image/jpeg") {
    const payload = Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from("GPSLatitude 52.5200 N; GPSLongitude 13.4050 E; Make SynthCam")]);
    const seg = Buffer.alloc(4); seg[0] = 0xff; seg[1] = 0xe1; seg.writeUInt16BE(payload.length + 2, 2);
    buf = Buffer.concat([buf.subarray(0, 2), seg, payload, buf.subarray(2)]);
  }
  return buf;
}

for (const name of BROWSERS) {
  test(`${name}: order report by keyboard: errors summarised; photos redrawn (≤2400 px, JPEG, no EXIF); one request for a double press; sent survives reload`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: SUPPORT_ENV });
    const { page: p, ctx, calls, fx } = await open(l.browser, s, `/support/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="form"]');
    assert.equal(await active(p), "ga-sp-h");
    const number = s.db.raw.prepare("SELECT public_number FROM orders WHERE id = ?").get(s.orderId).public_number;
    assert.match(await p.textContent("#ga-sp-order-text"), new RegExp(`^Order ${number} · `));
    assert.match(await p.textContent("#ga-sp-reply"), /@example\.test \(your account email\)/);
    assert.equal(await p.isVisible("#ga-sp-email"), false);
    assert.equal(await p.$$eval("#ga-sp-next li", (li) => li.length), 3);

    // empty send: the summary takes focus and lists reason then description; a link moves focus to the field
    await p.focus("#ga-sp-send"); await p.keyboard.press("Enter");
    await p.waitForSelector("#ga-sp-summary:not([hidden])");
    assert.equal(await active(p), "ga-sp-summary");
    assert.deepEqual(await p.$$eval("#ga-sp-summary-list a", (a) => a.map((x) => x.textContent)), ["Choose what went wrong.", "Describe what happened in a sentence or two."]);
    await p.keyboard.press("Tab"); await p.keyboard.press("Enter");
    assert.equal(await active(p), "ga-sp-reason-damage");
    await p.keyboard.press("Space");
    assert.equal(await p.isChecked("#ga-sp-reason-damage"), true);
    await p.focus("#ga-sp-description"); await p.keyboard.type("The corner is bent.");
    assert.equal(await p.textContent("#ga-sp-count"), "19 of 2000 characters");

    // photos: a 3000×2000 JPEG with EXIF, a PNG, an unreadable HEIC, an 11 MB file, then too many
    const big = await photoBytes(p, 3000, 2000);
    assert.equal(jpegFacts(big).app1, true, "the input carries EXIF");
    await p.setInputFiles("#ga-sp-photos", [
      { name: "corner.jpg", mimeType: "image/jpeg", buffer: big },
      { name: "box.png", mimeType: "image/png", buffer: await photoBytes(p, 640, 480, "image/png") },
      { name: "phone.heic", mimeType: "image/heic", buffer: Buffer.from("not really heic") },
      { name: "huge.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 1) },
    ]);
    await p.waitForFunction(() => document.querySelectorAll("#ga-sp-photo-list li").length === 2);
    const err = await p.textContent("#ga-sp-photos-error");
    assert.match(err, /huge\.jpg is larger than 10 MB\./);
    if (name === "chromium") assert.match(err, /phone\.heic could not be read in this browser\. Save it as a JPEG/);
    assert.equal(await p.textContent("#ga-sp-photos-status"), `${await p.$$eval("#ga-sp-photo-list li", (l) => l.length)} of 4 photos added.`);
    assert.equal(await p.$$eval("#ga-sp-reasons input", (i) => i.map((x) => x.value).join()), "damage,fault,wrong_item,not_received,return,refund_missing,other");
    // remove the PNG by keyboard: focus moves to the next remove button or the file field, never lost
    await p.focus("#ga-sp-rm-1"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.querySelectorAll("#ga-sp-photo-list li").length === 1);
    assert.ok(["ga-sp-rm-0", "ga-sp-photos"].includes(await active(p)));
    await p.waitForFunction(() => window.__said.includes("Photo removed. 1 of 4."));
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the form with errors and a photo");

    // #215 409 photo_not_yours (e.g. the photo was uploaded from another session): the page says so, keeps the text and re-uploads on the next press
    fx.once("/v1/support/requests", [409, { error: "photo_not_yours" }]);
    await p.click("#ga-sp-send");
    await p.waitForSelector("#ga-sp-problem:not([hidden])");
    const refusedKey = fx.sent[0].idempotency_key;
    assert.ok(fx.seen.every((u) => u.bytes > 0), `upload bodies reached the server: ${JSON.stringify(fx.seen.map((u) => u.bytes))}`);
    assert.match(await p.textContent("#ga-sp-problem-msg"), /photos need to be sent again/);
    assert.equal(await p.inputValue("#ga-sp-description"), "The corner is bent.");
    assert.equal(photos(s).length, 1, "the first upload reached the real server");

    await p.evaluate(() => { const b = document.getElementById("ga-sp-send"); b.click(); b.click(); });
    await p.waitForSelector('[data-view="sent"]');
    assert.equal(requests(s).length, 1, "one support request row for a double press");
    assert.equal(fx.seen.length, 2, "the photo was sent again after photo_not_yours");
    for (const up of fx.seen) {
      assert.equal(up.jpeg, true); assert.equal(up.app1, false, "no EXIF/APP1 leaves the browser");
      assert.deepEqual([up.w, up.h], [2400, 1600], "long side redrawn to 2400 px");
      assert.equal(up.order, s.orderId, "X-Order-Ref names the order");
      assert.equal(up.type, "image/jpeg");
    }
    const body = fx.sent.at(-1);
    assert.deepEqual(Object.keys(body).sort(), ["category", "description", "idempotency_key", "order_ref", "photo_ids"], "exactly the #215 fields: no email or Turnstile with an order");
    const [row] = requests(s);
    assert.equal(row.category, "damaged"); assert.equal(row.order_id, s.orderId); assert.equal(row.description, "The corner is bent.");
    assert.equal(row.contact_email, null);
    const linked = photos(s).filter((x) => x.request_id === row.id);
    assert.equal(linked.length, 1, "the re-uploaded photo is attached to the request");
    assert.deepEqual(body.photo_ids, [linked[0].id]);
    assert.equal(linked[0].content_type, "image/jpeg");
    assert.match(refusedKey, /^[A-Za-z0-9_-]{16,80}$/);
    assert.notEqual(refusedKey, body.idempotency_key, "a refused send starts a new key");
    assert.ok(!calls.some((c) => c.url.includes("corner") || c.url.includes("bent")), "no text or file name in a URL");
    assert.equal(await p.textContent("#ga-sp-sent-h"), `Report ${row.ref} · received`);
    assert.match(row.ref, /^SR-[0-9A-Z]{10}$/);
    assert.equal(await active(p), "ga-sp-sent-h", "focus is on the confirmation heading");
    await p.waitForFunction((ref) => window.__said.includes(`Report ${ref} received.`), row.ref);
    assert.match(await p.textContent("#ga-sp-sent-summary"), /ReasonIt arrived damagedPhotos1/);
    // the real server's next_steps codes in the page's words; reply_within_days is null (#56 unset), so no number
    const shown = await p.$$eval("#ga-sp-sent-next li", (l) => l.map((x) => x.textContent));
    assert.ok(shown.length >= 1 && shown.includes("We read your report and look at any photos."), JSON.stringify(shown));
    assert.ok(!/\d+ (working )?days?/.test(await p.textContent("main")), "no reply time promised while #56 is unset");

    await p.reload();
    await p.waitForSelector('[data-view="sent"]');
    assert.equal(await p.textContent("#ga-sp-sent-h"), `Report ${row.ref} · received`, "a reload shows the same receipt, sends nothing");
    assert.equal(await p.$$eval("#ga-sp-sent-next li", (l) => l.length), shown.length);
    assert.equal(requests(s).length, 1);
    await ctx.close();
  });

  test(`${name}: general question without a session: email and Turnstile; 320 px; a refused send keeps the text and says why`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: SUPPORT_ENV });
    const fx = fixture();
    fx.once("/v1/support/requests", [429, { error: "rate_limited" }]);
    const { page: p, ctx } = await open(l.browser, s, "/support/?o=ord_" + "0".repeat(32), { owner: false, viewport: { width: 320, height: 640 }, hasTouch: true, fx });
    await p.waitForSelector('[data-view="form"]');
    assert.equal(await p.textContent("#ga-sp-h"), "Ask us a question");
    assert.match(await p.textContent("#ga-sp-noorder"), /could not open that order here/);
    assert.equal(await p.isVisible("#ga-sp-reason"), false);
    assert.equal(await p.isVisible("#ga-sp-photos"), false, "no photos without an order");
    assert.equal(await p.isVisible("#ga-sp-email"), true);
    assert.ok(await noSideScroll(p), "320 px");
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the question form");
    await p.fill("#ga-sp-description", "Do you ship to Norway?");
    await p.fill("#ga-sp-email", "nope");
    await p.click("#ga-sp-send");
    await p.waitForSelector("#ga-sp-summary:not([hidden])");
    assert.deepEqual(await p.$$eval("#ga-sp-summary-list a", (a) => a.map((x) => x.textContent)), ["Enter an email address like name@example.com."]);
    await p.fill("#ga-sp-email", "asker@example.test");
    await p.click("#ga-sp-send");
    await p.waitForSelector("#ga-sp-problem:not([hidden])");
    assert.match(await p.textContent("#ga-sp-problem-msg"), /several reports today/);
    assert.equal(await p.inputValue("#ga-sp-description"), "Do you ship to Norway?", "nothing typed is lost");
    await p.click("#ga-sp-send");
    await p.waitForSelector('[data-view="sent"]');
    const body = fx.sent.at(-1);
    assert.deepEqual({ ...body, idempotency_key: "k" }, { category: "other", description: "Do you ship to Norway?", idempotency_key: "k", contact_email: "asker@example.test", turnstile_token: "mock-pass" });
    assert.match(body.idempotency_key, /^[A-Za-z0-9_-]{16,80}$/);
    const [row] = requests(s);
    assert.deepEqual([row.category, row.order_id, row.contact_email], ["other", null, "asker@example.test"], "the real server accepted the mock Turnstile token");
    assert.equal(await p.textContent("#ga-sp-sent-h"), `Question ${row.ref} · received`);
    assert.equal(await p.isVisible("#ga-sp-keep"), false, "no packaging line for a question");
    assert.match(await p.textContent("#ga-sp-sent-summary"), /We reply toasker@example\.test/);
    assert.ok(await noSideScroll(p), "320 px sent");
    await ctx.close();
  });

  test(`${name}: a status-link reader can see the order but not report it: the page says to sign in and offers a question; no order fields are sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: SUPPORT_ENV });
    const link = await W.mintStatusLink(s.env, s.orderId);
    const ex = await W.default.fetch(new Request(`${API}/v1/orders/link/exchange`, { method: "POST", headers: { Origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ token: new URL(link).hash.slice(3) }) }), s.env, makeCtx());
    assert.equal(ex.status, 200);
    const linkCookie = ex.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.includes("="));
    const { page: p, ctx, fx } = await open(l.browser, s, `/support/?o=${s.orderId}`, { owner: false, cookie: linkCookie, viewport: { width: 390, height: 844 }, hasTouch: true });
    await p.waitForSelector('[data-view="form"]');
    assert.equal(await p.textContent("#ga-sp-h"), "Ask us a question");
    const number = s.db.raw.prepare("SELECT public_number FROM orders WHERE id = ?").get(s.orderId).public_number;
    assert.match(await p.textContent("#ga-sp-noorder"), new RegExp(`To report a problem with order ${number}, sign in with the email you ordered with`));
    assert.equal(await p.isVisible("#ga-sp-photos"), false);
    assert.equal(await p.isVisible("#ga-sp-email"), true);
    assert.ok(await noSideScroll(p), "390 px");
    await p.fill("#ga-sp-description", "Where is my parcel?");
    await p.fill("#ga-sp-email", "reader@example.test");
    await p.focus("#ga-sp-send"); await p.keyboard.press("Enter");
    await p.waitForSelector('[data-view="sent"]');
    const [row] = requests(s);
    assert.equal(row.order_id, null, "a link reader's question is not bound to the order");
    assert.equal(fx.sent.at(-1).photo_ids, undefined);
    assert.equal(fx.seen.length, 0);
    await ctx.close();
  });
  test(`${name}: service errors at 390 px: a 503 on upload and a dropped request keep everything and say so in the alert region; the next press sends once; intake off reads as closed, not as a missing order`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: SUPPORT_ENV });
    const fx = fixture();
    const { page: p, ctx } = await open(l.browser, s, `/support/?o=${s.orderId}`, { viewport: { width: 390, height: 844 }, hasTouch: true, fx });
    await p.waitForSelector('[data-view="form"]');
    await p.check("#ga-sp-reason-not_received");
    await p.fill("#ga-sp-description", "Nothing has come yet.");
    await p.setInputFiles("#ga-sp-photos", [{ name: "door.jpg", mimeType: "image/jpeg", buffer: await photoBytes(p, 1200, 900) }]);
    await p.waitForFunction(() => document.querySelectorAll("#ga-sp-photo-list li").length === 1);

    fx.once("/v1/support/uploads", [503, { error: "unavailable" }]);
    await p.click("#ga-sp-send");
    await p.waitForSelector("#ga-sp-problem:not([hidden])");
    assert.equal(await p.getAttribute("#ga-sp-problem", "role"), "alert", "the refusal is in an alert region");
    assert.match(await p.textContent("#ga-sp-problem-msg"), /Nothing was lost; try again/);
    assert.equal(await active(p), "ga-sp-send", "focus returns to the send button");
    assert.equal(await p.isDisabled("#ga-sp-send"), false);
    assert.equal(requests(s).length, 0);

    fx.once("/v1/support/requests", "offline");
    await p.click("#ga-sp-send");
    for (let i = 0; i < 100 && fx.sent.length === 0; i++) await p.waitForTimeout(50);
    assert.equal(fx.sent.length, 1, "the request was attempted");
    await p.waitForSelector("#ga-sp-problem:not([hidden])");
    await p.waitForFunction(() => document.activeElement?.id === "ga-sp-send");
    assert.match(await p.textContent("#ga-sp-problem-msg"), /offline|Nothing was (sent|lost)/i);
    assert.equal(photos(s).length, 1, "the photo reached the server once");
    assert.equal(requests(s).length, 0);
    assert.equal(await p.inputValue("#ga-sp-description"), "Nothing has come yet.");
    const droppedKey = fx.sent.at(-1).idempotency_key;

    await p.click("#ga-sp-send");
    await p.waitForSelector('[data-view="sent"]');
    assert.equal(requests(s).length, 1);
    assert.equal(photos(s).length, 1, "a dropped request does not upload the photo again");
    assert.equal(fx.sent.at(-1).idempotency_key, droppedKey, "a dropped request replays the same key");
    assert.equal(requests(s)[0].category, "not_arrived");
    await p.waitForFunction(() => window.__said.some((x) => /^Report SR-[0-9A-Z]{10} received\.$/.test(x)), null, { timeout: 5000 });
    assert.ok(await noSideScroll(p), "390 px");
    await ctx.close();

    // intake switched off (SUPPORT_INTAKE_ENABLED unset): every route is 404; a question says the form is closed
    const off = await paidOrder({ env: { SITE_ORIGIN: ORIGIN, TURNSTILE_MOCK: "1" } });
    const o = await open(l.browser, off, "/support/", { owner: false, viewport: { width: 390, height: 844 } });
    await o.page.waitForSelector('[data-view="form"]');
    await o.page.fill("#ga-sp-description", "Hello?");
    await o.page.fill("#ga-sp-email", "a@example.test");
    await o.page.click("#ga-sp-send");
    await o.page.waitForSelector("#ga-sp-problem:not([hidden])");
    assert.match(await o.page.textContent("#ga-sp-problem-msg"), /cannot be sent from this page right now\. Nothing was sent/);
    assert.ok(!/order/i.test(await o.page.textContent("#ga-sp-problem-msg")));
    await o.ctx.close();
  });

  test(`${name}: #85 delivered order, keyboard only at 1440, 390 and 320: Report a problem, Arrived damaged, two JPEGs; progress and result said; focus on the confirmation heading`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    for (const width of [1440, 390, 320]) {
      const s = await paidOrder({ env: { ...SUPPORT_ENV, SUPPORT_CLAIM_WINDOW_DAYS: "14" } });
      const now = Math.floor(Date.now() / 1000), late = width === 320;
      const sup = W.mockSupplier(), tick = (at) => W.tick(s.env, { order_id: s.orderId, job_id: s.jobId }, at);
      await tick(now + 7200);
      const soid = s.db.raw.prepare("SELECT supplier_order_id x FROM production_jobs WHERE id = ?").get(s.jobId).x;
      sup.advance(soid, "shipped", { id: `shp_${width}` }); await tick(now + 7300);
      sup.advance(soid, "delivered"); await tick(now + 7400);
      s.db.raw.prepare("UPDATE job_fulfilment SET delivered_at = ?, delivered_basis = 'supplier' WHERE job_id = ?").run(now - (late ? 40 : 2) * 86400, s.jobId);
      assert.equal(s.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(s.orderId).status, "delivered");
      const { page: p, ctx, fx, calls } = await open(l.browser, s, `/support/?o=${s.orderId}`, { viewport: { width, height: 800 }, hasTouch: width < 1000 });
      await p.waitForSelector('[data-view="form"]');
      await p.evaluate(() => {
        window.__progress = [];
        const el = document.getElementById("ga-sp-progress");
        new MutationObserver(() => { if (el.textContent) window.__progress.push(el.textContent); }).observe(el, { childList: true, characterData: true, subtree: true });
      });
      assert.equal(await p.getAttribute("#ga-sp-progress", "role"), "status");
      const press = async (id) => {
        for (let i = 0; i < 60; i++) { if ((await active(p)) === id) return; await p.keyboard.press("Tab"); }
        assert.fail(`${id} was not reached with Tab at ${width}`);
      };
      await press("ga-sp-reason-damage"); await p.keyboard.press("Space");
      await press("ga-sp-description"); await p.keyboard.type("The corner is bent.");
      await press("ga-sp-photos");
      const files = [1, 2].map(async (k) => ({ name: `p${k}.jpg`, mimeType: "image/jpeg", buffer: await photoBytes(p, 600 * k, 400) }));
      // The field has the keyboard focus; the system file dialog itself cannot be driven headless.
      await p.setInputFiles("#ga-sp-photos", await Promise.all(files));
      await p.waitForFunction(() => document.querySelectorAll("#ga-sp-photo-list li").length === 2);
      assert.ok(await noSideScroll(p), `${width} px form`);
      await press("ga-sp-send"); await p.keyboard.press("Enter");
      await p.waitForSelector('[data-view="sent"]');
      await p.waitForFunction(() => document.activeElement?.id === "ga-sp-sent-h");
      assert.equal(await p.$eval("#ga-sp-sent-h", (x) => x.tagName), "H2");
      assert.match(await p.textContent("#ga-sp-sent-h"), /^Report SR-[0-9A-Z]{10} · received$/);
      assert.deepEqual(await p.evaluate(() => window.__progress), ["Sending photo 1 of 2…", "Sending photo 2 of 2…", "Sending the report…"]);
      await p.waitForFunction(() => window.__said.some((x) => /^Report SR-.* received\.$/.test(x)));
      assert.ok(calls.some((c) => c.path === "/v1/support/uploads") && fx.seen.every((u) => u.order === s.orderId), "uploads pass the worker's own preflight");
      assert.equal(photos(s).length, 2);
      const steps = await p.$$eval("#ga-sp-sent-next li", (x) => x.map((e) => e.textContent).join(" "));
      if (late) {
        assert.equal(requests(s)[0].policy_flag, "outside_window");
        assert.match(steps, /window|period|time/i, `the page says what applies: ${steps}`);
        assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM refunds").get().n, 0);
        assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM production_jobs").get().n, 1);
      }
      assert.ok(await noSideScroll(p), `${width} px sent`);
      await ctx.close();
    }
  });
}
