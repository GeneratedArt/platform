// REL-507 (#85) /support/ client (Session 05). The session and order reads
// are the REAL worker in-process; POST /v1/support/uploads and
// /v1/support/requests are a synthetic fixture of the contract proposed on
// #85 (S07 owns the server). The fixture checks what a server must be able
// to rely on: each upload is a JPEG with no EXIF/APP1 segment and a long
// side ≤ 2400 px; one request per Idempotency-Key.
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

function fixture() {
  const uploads = new Map(), requests = new Map(), seen = [];
  let n = 0;
  return {
    uploads, requests, seen,
    handle(method, path, headers, raw) {
      if (method === "POST" && path === "/v1/support/uploads") {
        const key = headers["idempotency-key"];
        if (!key) return [422, { error: "invalid_request" }];
        const f = jpegFacts(raw);
        seen.push({ key, bytes: raw.length, order: headers["x-order-id"] ?? null, ...f });
        if (!f.jpeg) return [415, { error: "unsupported_type" }];
        if (raw.length > 10 * 1024 * 1024) return [413, { error: "too_large" }];
        if (!uploads.has(key)) uploads.set(key, { id: `upl_${uploads.size + 1}`, ...f });
        return [201, { upload: { id: uploads.get(key).id } }];
      }
      if (method === "POST" && path === "/v1/support/requests") {
        const key = headers["idempotency-key"];
        const b = JSON.parse(raw.toString("utf8"));
        if (!key || typeof b.description !== "string") return [422, { error: "invalid_request" }];
        if (requests.has(key)) return [200, { request: requests.get(key).out }];
        const out = { id: `sup_${++n}`, reference: `GA-R-${String(n).padStart(4, "0")}`, state: "open", reason: b.reason, photos: (b.upload_ids ?? []).length, created_at: 1 };
        requests.set(key, { body: b, out });
        return [201, { request: out }];
      }
      return null;
    },
  };
}

async function open(browser, s, path, { owner = true, viewport = { width: 1280, height: 900 }, hasTouch = false, fx = fixture() } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch });
  const jar = new Map(owner && s ? [[s.cookie.split("=")[0], s.cookie.split("=").slice(1).join("=")]] : []);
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
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, idempotency-key, x-order-id", "access-control-allow-methods": "GET, POST, DELETE" };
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
    // remove the PNG by keyboard: focus moves to the next remove button or the file field, never lost
    await p.focus("#ga-sp-rm-1"); await p.keyboard.press("Enter");
    await p.waitForFunction(() => document.querySelectorAll("#ga-sp-photo-list li").length === 1);
    assert.ok(["ga-sp-rm-0", "ga-sp-photos"].includes(await active(p)));
    await p.waitForFunction(() => window.__said.includes("Photo removed. 1 of 4."));
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the form with errors and a photo");

    await p.evaluate(() => { const b = document.getElementById("ga-sp-send"); b.click(); b.click(); });
    await p.waitForSelector('[data-view="sent"]');
    assert.equal(fx.requests.size, 1, "one request for a double press");
    assert.equal(fx.uploads.size, 1);
    const up = fx.seen[0];
    assert.equal(up.jpeg, true); assert.equal(up.app1, false, "no EXIF/APP1 leaves the browser");
    assert.deepEqual([up.w, up.h], [2400, 1600], "long side redrawn to 2400 px");
    assert.equal(up.order, s.orderId);
    const [req] = [...fx.requests.values()];
    assert.deepEqual(Object.keys(req.body).sort(), ["description", "order_id", "reason", "upload_ids"]);
    assert.equal(req.body.reason, "damage");
    assert.deepEqual(req.body.upload_ids, ["upl_1"]);
    assert.ok(!calls.some((c) => c.url.includes("corner") || c.url.includes("bent")), "no text or file name in a URL");
    assert.equal(await p.textContent("#ga-sp-sent-h"), "Report GA-R-0001 · received");
    assert.equal(await active(p), "ga-sp-sent");
    assert.match(await p.textContent("#ga-sp-sent-summary"), /ReasonIt arrived damagedPhotos1/);

    await p.reload();
    await p.waitForSelector('[data-view="sent"]');
    assert.equal(await p.textContent("#ga-sp-sent-h"), "Report GA-R-0001 · received", "a reload shows the same receipt, sends nothing");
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
    assert.deepEqual(req.body, { reason: "question", description: "Do you ship to Norway?", upload_ids: [], email: "asker@example.test", turnstile_token: "mock-pass" });
    assert.match(await p.textContent("#ga-sp-sent-summary"), /We reply toasker@example\.test/);
    assert.ok(await noSideScroll(p), "320 px sent");
    await ctx.close();
  });
}
