// REL-507 (#85) /support/ client (Session 05). The session, order and
// status-link reads are the REAL worker in-process. POST /v1/support/uploads
// and /v1/support/requests are a synthetic fixture of S07's #215 contract
// (docs/release/commerce-contract.md "Support intake (#85)"), strict where
// the server is: exact field set, categories, key pattern, X-Order-Ref, 8 MB,
// magic bytes, photos only with an order, contact email and Turnstile only
// without one, a replay returns the same body. It also checks what the
// server relies on from the client: each upload is a JPEG with no EXIF/APP1
// segment and a long side ≤ 2400 px.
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

const CATEGORIES = ["damaged", "wrong_item", "not_arrived", "quality", "return", "order_question", "privacy", "other"];
const FIELDS = new Set(["category", "order_ref", "description", "contact_email", "photo_ids", "idempotency_key", "turnstile_token"]);
function fixture() {
  const uploads = new Map(), requests = new Map(), seen = [], sent = [];
  let n = 0;
  return {
    uploads, requests, seen, sent,
    handle(method, path, headers, raw) {
      if (method === "POST" && path === "/v1/support/uploads") {
        const order = headers["x-order-ref"] ?? null;
        const f = jpegFacts(raw);
        seen.push({ bytes: raw.length, order, type: headers["content-type"], ...f });
        if (!order) return [404, { error: "not_found" }];
        if (!raw.length) return [400, { error: "fixture_saw_empty_body" }]; // engine did not expose the request body
        if (raw.length > 8 * 1024 * 1024) return [413, { error: "too_large" }];
        if (!["image/jpeg", "image/png"].includes(headers["content-type"]) || !f.jpeg) return [415, { error: "unsupported_type" }];
        const id = `sph_${uploads.size + 1}`;
        uploads.set(id, { order, ...f });
        return [201, { photo_id: id }];
      }
      if (method === "POST" && path === "/v1/support/requests") {
        const b = JSON.parse(raw.toString("utf8"));
        sent.push(b);
        const bad = (field) => [400, { error: "invalid_input", field }];
        for (const k of Object.keys(b)) if (!FIELDS.has(k)) return bad(k);
        if (!CATEGORIES.includes(b.category)) return bad("category");
        const d = typeof b.description === "string" ? b.description.trim() : "";
        if (d.length < 1 || d.length > 2000) return bad("description");
        if (typeof b.idempotency_key !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(b.idempotency_key)) return bad("idempotency_key");
        if (requests.has(b.idempotency_key)) return [201, requests.get(b.idempotency_key).out];
        if (b.order_ref) {
          if (b.contact_email !== undefined || b.turnstile_token !== undefined) return bad(b.contact_email !== undefined ? "contact_email" : "turnstile_token");
          const ids = b.photo_ids ?? [];
          if (!Array.isArray(ids) || ids.length > 4) return bad("photo_ids");
          if (ids.some((id) => uploads.get(id)?.order !== b.order_ref)) return [409, { error: "photo_not_yours" }];
        } else {
          if (b.photo_ids !== undefined) return bad("photo_ids");
          if (typeof b.contact_email !== "string" || !/@/.test(b.contact_email)) return bad("contact_email");
          if (b.turnstile_token !== "mock-pass") return [403, { error: "turnstile_failed" }];
        }
        n++;
        const out = {
          request_ref: `SR-${String(n).padStart(10, "0")}`, policy: "not_applicable",
          next_steps: b.order_ref ? ["we_review", "resolution_by_reprint_or_refund_if_eligible", "reply_by_email"] : ["reply_by_email"],
          reply_within_days: null,
        };
        requests.set(b.idempotency_key, { body: b, out });
        return [201, out];
      }
      return null;
    },
  };
}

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
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, x-order-ref", "access-control-allow-methods": "GET, POST, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    const u = new URL(req.url());
    const raw = req.postDataBuffer() ?? Buffer.alloc(0);
    calls.push({ method: req.method(), path: u.pathname, url: req.url(), bytes: raw.length });
    const f = fx.handle(req.method(), u.pathname, req.headers(), raw);
    if (f) return r.fulfill({ status: f[0], headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(f[1]) });
    if (!s) return r.fulfill({ status: 401, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ error: "unauthorized" }) });
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await W.default.fetch(new Request(req.url(), { method: req.method(), headers: { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}) } }), s.env, wctx);
    await wctx.flush();
    r.fulfill({ status: res.status, headers: { ...Object.fromEntries([...res.headers].filter(([k]) => k !== "set-cookie")), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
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
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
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
    const handle = fx.handle; let refuse = true;
    let refusedKey = null;
    fx.handle = (m, path, h, raw) => (refuse && path === "/v1/support/requests" ? (refuse = false, refusedKey = JSON.parse(raw.toString("utf8")).idempotency_key, [409, { error: "photo_not_yours" }]) : handle(m, path, h, raw));
    await p.click("#ga-sp-send");
    await p.waitForSelector("#ga-sp-problem:not([hidden])");
    assert.ok(fx.seen.every((u) => u.bytes > 0), `upload bodies reached the fixture: ${JSON.stringify(fx.seen.map((u) => u.bytes))}`);
    assert.match(await p.textContent("#ga-sp-problem-msg"), /photos need to be sent again/);
    assert.equal(await p.inputValue("#ga-sp-description"), "The corner is bent.");
    assert.equal(fx.uploads.size, 1);

    await p.evaluate(() => { const b = document.getElementById("ga-sp-send"); b.click(); b.click(); });
    await p.waitForSelector('[data-view="sent"]');
    assert.equal(fx.requests.size, 1, "one request for a double press");
    assert.equal(fx.uploads.size, 2, "the photo was sent again after photo_not_yours");
    for (const up of fx.seen) {
      assert.equal(up.jpeg, true); assert.equal(up.app1, false, "no EXIF/APP1 leaves the browser");
      assert.deepEqual([up.w, up.h], [2400, 1600], "long side redrawn to 2400 px");
      assert.equal(up.order, s.orderId, "X-Order-Ref names the order");
      assert.equal(up.type, "image/jpeg");
    }
    const [req] = [...fx.requests.values()];
    assert.deepEqual(Object.keys(req.body).sort(), ["category", "description", "idempotency_key", "order_ref", "photo_ids"], "exactly the #215 fields: no email or Turnstile with an order");
    assert.equal(req.body.category, "damaged");
    assert.equal(req.body.order_ref, s.orderId);
    assert.deepEqual(req.body.photo_ids, ["sph_2"]);
    assert.match(refusedKey, /^[A-Za-z0-9_-]{16,80}$/);
    assert.notEqual(refusedKey, req.body.idempotency_key, "a refused send starts a new key");
    assert.ok(!calls.some((c) => c.url.includes("corner") || c.url.includes("bent")), "no text or file name in a URL");
    assert.equal(await p.textContent("#ga-sp-sent-h"), "Report SR-0000000001 · received");
    assert.equal(await active(p), "ga-sp-sent");
    assert.match(await p.textContent("#ga-sp-sent-summary"), /ReasonIt arrived damagedPhotos1/);
    // next_steps codes in the page's words; reply_within_days is null, so no number is shown
    assert.deepEqual(await p.$$eval("#ga-sp-sent-next li", (l) => l.map((x) => x.textContent)), [
      "We read your report and look at any photos.", "If the returns policy covers it, we offer a reprint or a refund.", "We reply by email."]);
    assert.ok(!/\d+ (working )?days?/.test(await p.textContent("main")), "no reply time promised while #56 is unset");

    await p.reload();
    await p.waitForSelector('[data-view="sent"]');
    assert.equal(await p.textContent("#ga-sp-sent-h"), "Report SR-0000000001 · received", "a reload shows the same receipt, sends nothing");
    assert.equal(await p.$$eval("#ga-sp-sent-next li", (l) => l.length), 3);
    assert.equal(fx.requests.size, 1);
    await ctx.close();
  });

  test(`${name}: general question without a session: email and Turnstile; 320 px; a refused send keeps the text and says why`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const fx = fixture();
    const handle = fx.handle;
    let refuse = true;
    fx.handle = (m, path, h, raw) => (refuse && path === "/v1/support/requests" ? (refuse = false, [429, { error: "rate_limited" }]) : handle(m, path, h, raw));
    const { page: p, ctx } = await open(l.browser, null, "/support/?o=ord_" + "0".repeat(32), { viewport: { width: 320, height: 640 }, hasTouch: true, fx });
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
    const [req] = [...fx.requests.values()];
    assert.deepEqual({ ...req.body, idempotency_key: "k" }, { category: "other", description: "Do you ship to Norway?", idempotency_key: "k", contact_email: "asker@example.test", turnstile_token: "mock-pass" });
    assert.match(req.body.idempotency_key, /^[A-Za-z0-9_-]{16,80}$/);
    assert.equal(await p.textContent("#ga-sp-sent-h"), "Question SR-0000000001 · received");
    assert.equal(await p.isVisible("#ga-sp-keep"), false, "no packaging line for a question");
    assert.match(await p.textContent("#ga-sp-sent-summary"), /We reply toasker@example\.test/);
    assert.ok(await noSideScroll(p), "320 px sent");
    await ctx.close();
  });

  test(`${name}: a status-link reader can see the order but not report it: the page says to sign in and offers a question; no order fields are sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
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
    const [req] = [...fx.requests.values()];
    assert.equal(req.body.order_ref, undefined, "a link reader's question is not bound to the order");
    assert.equal(req.body.photo_ids, undefined);
    assert.equal(fx.uploads.size, 0);
    await ctx.close();
  });
}
