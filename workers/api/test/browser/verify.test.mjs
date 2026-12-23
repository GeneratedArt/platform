// REL-508 (#86) /verify/ and the order page's certificate title, against the
// REAL worker in-process (S07's #219 registry): a synthetic order is paid,
// produced by the mock supplier and shipped, which issues its certificate.
// Keyboard only at 1440, 390 and 320; axe on each outcome; the number goes
// in a POST body only. Synthetic data, fake payments, mock supplier.
// Run with `npm run test:browser` (ENGINE_BROWSERS=chromium,webkit).
import assert from "node:assert/strict";
import { test, after, beforeEach } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { makeCtx, ORIGIN } from "../helpers/app.mjs";
import { seedMember, seedSession } from "../helpers/env.mjs";
import { loadCommerceWorker, paidOrder, ADDRESSES } from "../fixtures/commerce/builders.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const pw = await loadPlaywright();
const W = await loadCommerceWorker();
const iife = async (f) => (await build({ entryPoints: [join(api, "client", f)], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const BUNDLES = { verify: await iife("verify.ts"), order: await iife("order-status.ts"), support: await iife("support.ts") };
const css = ["assets/css/ga-ui.css", "assets/css/ga-checkout.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const strip = (p) => readFileSync(join(site, p), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/, "");
const page = (b, js) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Certificate</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" role="status" aria-live="polite" aria-atomic="true"></div><div id="ga-alert" role="alert" aria-live="assertive" aria-atomic="true"></div>${b}<script>${js}</script></body></html>`;
const PAGES = { "/verify/": page(strip("verify/index.html"), BUNDLES.verify), "/orders/view/": page(strip("orders/view/index.html"), BUNDLES.order), "/support/": page(strip("support/index.html"), BUNDLES.support).replace('<body class="ga-page">', '<body class="ga-page" data-ga-turnstile-mock="1">') };
const AXE = (() => { try { return readFileSync(process.env.AXE_CORE || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; } })();
const SIZES = { 1440: { width: 1440, height: 1000 }, 390: { width: 390, height: 844 }, 320: { width: 320, height: 640 } };
const SENT = "SENTINEL-K3";

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
let sup;
beforeEach(() => { W.resetFakePayments(new W.FakePayments()); sup = new W.MockSupplier(); W.resetMockSupplier(sup); W.registerOrderMailer(null); });
const quietly = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };

/** A paid order taken through production to its first shipment: the certificate is issued then. */
async function shipped(env = {}) {
  const s = await quietly(() => paidOrder({ env: { SITE_ORIGIN: ORIGIN, CERTIFICATES_ENABLED: "1", ...env }, ship: { ...ADDRESSES.DE, name: `Käufer ${SENT}` } }));
  const hold = s.db.raw.prepare("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?").get(s.jobId).h;
  await quietly(() => W.tick(s.env, { order_id: s.orderId, job_id: s.jobId }, hold + 1));
  const soid = s.db.raw.prepare("SELECT supplier_order_id s FROM production_jobs WHERE id = ?").get(s.jobId).s;
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quietly(() => W.tick(s.env, { order_id: s.orderId, job_id: s.jobId }, hold + 60));
  s.cert = s.db.raw.prepare("SELECT * FROM certificates WHERE order_id = ?").get(s.orderId) ?? null;
  return s;
}

/**
 * Opens `path` with the real worker behind the API origin. `once(path, reply)`
 * answers the next request to that API path with [status, body] or "offline".
 */
async function open(browser, s, path, { owner = true, viewport = SIZES[1440], ip = "198.51.100.7" } = {}) {
  const ctx = await browser.newContext({ viewport });
  const jar = new Map(owner ? [[s.cookie.split("=")[0], s.cookie.split("=").slice(1).join("=")]] : []);
  const requests = [];
  const overrides = new Map();
  const wctx = makeCtx();
  await ctx.route(ORIGIN + "/**", (r) => {
    const u = new URL(r.request().url());
    requests.push({ kind: "page", url: r.request().url() });
    r.fulfill({ contentType: "text/html", body: PAGES[u.pathname] ?? "<!doctype html><title>x</title><h1>Other page</h1>" });
  });
  await ctx.route(API + "/**", async (r) => {
    const req = r.request();
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, PATCH, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    const u = new URL(req.url());
    requests.push({ kind: "api", method: req.method(), url: req.url(), body: req.postData() ?? null });
    // a key may name the method ("PATCH /v1/…") so a poll on the same path does not take it
    const ok = overrides.has(`${req.method()} ${u.pathname}`) ? `${req.method()} ${u.pathname}` : u.pathname;
    const o = overrides.get(ok);
    if (o) {
      overrides.delete(ok);
      if (o === "offline") return r.abort("internetdisconnected");
      return r.fulfill({ status: o[0], headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(o[1]) });
    }
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await quietly(() => W.default.fetch(new Request(req.url(), { method: req.method(), headers: { Origin: ORIGIN, "cf-connecting-ip": ip, ...(cookie ? { Cookie: cookie } : {}), "content-type": "application/json" }, body: req.postData() ?? undefined }), s.env, wctx));
    await wctx.flush();
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [kv, ...attrs] = sc.split(";"); const [k, ...v] = kv.split("=");
      if (attrs.some((a) => /max-age=0/i.test(a.trim()))) jar.delete(k.trim()); else jar.set(k.trim(), v.join("="));
    }
    const headers = Object.fromEntries([...res.headers].filter(([k]) => k !== "set-cookie"));
    r.fulfill({ status: res.status, headers: { ...headers, ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  const p = await ctx.newPage();
  await p.goto(ORIGIN + path);
  return { page: p, ctx, requests, once: (k, v) => overrides.set(k, v) };
}
const active = (p) => p.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
const said = (p, re, region = "ga-status") => p.waitForFunction(([id, src]) => new RegExp(src).test(document.getElementById(id)?.textContent || ""), [region, re.source]);
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const axe = async (p) => { await p.addScriptTag({ content: AXE }); return p.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }).then((r) => r.violations.flatMap((v) => v.nodes.map((x) => `${v.id}: ${x.target.join(" ")}`)))); };
const state = (p, s) => p.waitForSelector(`#ga-verify[data-state="${s}"]`);
/** Keyboard only: Tab until the number field has focus, then type and press Enter. */
async function typeAndCheck(p, text) {
  for (let i = 0; i < 30 && (await active(p)) !== "ga-vf-id"; i++) await p.keyboard.press("Tab");
  assert.equal(await active(p), "ga-vf-id", "the field is reachable with Tab");
  await p.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
  await p.keyboard.type(text);
  await p.keyboard.press("Enter");
}

for (const name of BROWSERS) {
  // #250: the not-found link goes to the real /support/ route (#215 on the real worker), at 320 px by
  // keyboard; the first send is lost offline, the text is kept, focus returns to Send, and the retry
  // replays the same key: one question on the server, the receipt names its reference.
  test(`${name} 320: not found → Ask us a question → sent through the real support route; offline once, Retry sends it once`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await shipped({ SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1" });
    const { page: p, ctx, requests, once } = await open(l.browser, s, "/verify/", { owner: false, viewport: SIZES[320] });
    await p.waitForFunction(() => document.querySelector("#ga-vf-check") && !document.querySelector("#ga-vf-check[aria-disabled]"));
    await typeAndCheck(p, "GA-ZZZZ-ZZZZ-ZZZZ");
    await state(p, "notfound");
    for (let i = 0; i < 30 && (await active(p)) !== "Ask us a question"; i++) await p.keyboard.press("Tab");
    assert.equal(await active(p), "Ask us a question");
    await p.keyboard.press("Enter");
    await p.waitForURL((u) => u.pathname === "/support/");
    await p.waitForSelector('[data-view="form"]');
    assert.equal(await p.textContent("#ga-sp-h"), "Ask us a question");
    for (let i = 0; i < 30 && (await active(p)) !== "ga-sp-description"; i++) await p.keyboard.press("Tab");
    assert.equal(await active(p), "ga-sp-description", "the question box is reachable with Tab");
    await p.keyboard.type("Is my certificate number right?");
    for (let i = 0; i < 10 && (await active(p)) !== "ga-sp-email"; i++) await p.keyboard.press("Tab");
    assert.equal(await active(p), "ga-sp-email");
    await p.keyboard.type("asker@example.test");
    once("/v1/support/requests", "offline");
    for (let i = 0; i < 20 && (await active(p)) !== "ga-sp-send"; i++) await p.keyboard.press("Tab");
    assert.equal(await active(p), "ga-sp-send");
    await p.keyboard.press("Enter");
    await p.waitForSelector("#ga-sp-problem:not([hidden])");
    assert.equal(await p.inputValue("#ga-sp-description"), "Is my certificate number right?", "nothing typed is lost");
    assert.equal(await active(p), "ga-sp-send", "focus back on Send for the retry");
    const rows = () => s.db.raw.prepare("SELECT ref, category, order_id, contact_email FROM support_requests").all();
    assert.equal(rows().length, 0, "the lost send reached nothing");
    await p.keyboard.press("Enter");
    await p.waitForSelector('[data-view="sent"]');
    const posts = requests.filter((r) => r.kind === "api" && r.method === "POST" && new URL(r.url).pathname === "/v1/support/requests").map((r) => JSON.parse(r.body));
    assert.equal(posts.length, 2, "the lost send and the retry");
    assert.equal(posts[0].idempotency_key, posts[1].idempotency_key, "the retry replays the same key");
    const [row, ...more] = rows();
    assert.equal(more.length, 0, "one question on the server");
    assert.deepEqual([row.category, row.order_id, row.contact_email], ["other", null, "asker@example.test"]);
    assert.equal(await p.textContent("#ga-sp-sent-h"), `Question ${row.ref} · received`);
    assert.ok(!posts.some((b) => "order_id" in b), "no order is named from /verify/");
    assert.ok(await noSideScroll(p), "320 px, no sideways scroll");
    if (AXE) assert.deepEqual(await axe(p), [], "axe: sent");
    await ctx.close();
  });

  for (const [w, viewport] of Object.entries(SIZES)) {
    test(`${name} ${w}: keyboard only: found (announced, focus on the heading, only registry fields), another number, not found, empty, example`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = await shipped();
      assert.ok(s.cert, "certificate issued at the first shipment");
      const id = s.cert.id;
      const { page: p, ctx, requests } = await open(l.browser, s, "/verify/", { owner: false, viewport });
      await p.waitForFunction(() => document.querySelector("#ga-vf-check") && !document.querySelector("#ga-vf-check[aria-disabled]"));
      await p.waitForTimeout(50);
      assert.equal(await p.getAttribute("#ga-verify", "data-state"), "default");
      if (AXE) assert.deepEqual(await axe(p), [], "axe: default");

      // found: typed in lower case with spaces; sent once, uppercased, in a POST body
      await typeAndCheck(p, ` ${id.toLowerCase().replace(/-/g, " ")} `);
      await state(p, "found");
      assert.equal(await active(p), "ga-vf-h", "focus on the outcome heading");
      assert.equal(await p.textContent("#ga-vf-h"), "This certificate is valid.");
      await said(p, /This certificate is valid\. .* was issued by GeneratedArt for one print\./);
      assert.equal(await p.textContent("#ga-vf-title"), "Untitled piece");
      const dts = await p.$$eval("#ga-vf-rows dt", (e) => e.map((x) => x.textContent));
      assert.deepEqual(dts, ["certificate", "status", "edition", "print", "size", "paper", "order month", "issued by"]);
      const dds = await p.$$eval("#ga-vf-rows dd", (e) => e.map((x) => x.textContent));
      assert.equal(dds[0], id);
      assert.equal(dds[2], "1 of 1 · one print exists");
      assert.match(dds[6], /^\d{4}-\d{2}$/);
      const text = await p.evaluate(() => document.body.innerText);
      for (const leak of [SENT, s.email, s.orderId, "Berlin", "10115"]) assert.ok(!text.includes(leak), `page shows ${leak}`);
      const lookups = requests.filter((r) => r.kind === "api" && r.url.endsWith("/v1/certificates/lookup"));
      assert.equal(lookups.length, 1);
      assert.deepEqual(JSON.parse(lookups[0].body), { id });
      assert.ok(requests.every((r) => !r.url.includes(id)), "the number is in no URL");
      assert.equal(new URL(p.url()).search + new URL(p.url()).hash, "");
      assert.ok(await noSideScroll(p), "no sideways scroll");
      if (AXE) assert.deepEqual(await axe(p), [], "axe: found");

      // Check another number → the field, empty
      for (let i = 0; i < 30 && (await active(p)) !== "ga-vf-again"; i++) await p.keyboard.press("Tab");
      await p.keyboard.press("Enter");
      await state(p, "default");
      assert.equal(await active(p), "ga-vf-id");
      assert.equal(await p.inputValue("#ga-vf-id"), "");

      // empty → the field error, focus stays in the field, nothing sent
      const before = requests.length;
      await p.keyboard.press("Enter");
      assert.equal(await p.textContent("#ga-vf-id-err"), "Enter the certificate number from the card.");
      assert.equal(await p.getAttribute("#ga-vf-id", "aria-invalid"), "true");
      assert.equal(await active(p), "ga-vf-id");
      assert.equal(requests.length, before);

      // not found: the same answer as any unknown number, announced as an alert
      const unknown = "GA-C-0000000000000000Z";
      await typeAndCheck(p, unknown);
      await state(p, "notfound");
      assert.equal(await p.textContent("#ga-vf-h"), "No certificate has this number.");
      await said(p, /No certificate has this number\..*did not issue a certificate with this number/, "ga-alert");
      assert.equal(await p.getAttribute("#ga-vf-result", "role"), "alert");
      assert.equal(await p.isVisible("#ga-vf-problem"), true);
      assert.equal(await p.isVisible("#ga-vf-card"), false);
      if (AXE) assert.deepEqual(await axe(p), [], "axe: not found");

      // example: the labelled example, never a certificate
      await typeAndCheck(p, "ga-example-c-0001");
      await state(p, "example");
      assert.equal(await p.textContent("#ga-vf-h"), "This is the example number.");
      assert.equal(await p.getAttribute("#ga-vf-card", "data-label"), "Example · not a certificate");
      assert.deepEqual(await p.$$eval("#ga-vf-rows dt", (e) => e.map((x) => x.textContent)), ["edition", "print", "size", "paper", "order month"]);
      assert.doesNotMatch(await p.textContent("#ga-verify"), /This certificate is valid|was issued by GeneratedArt/);
      assert.ok(await noSideScroll(p));
      if (AXE) assert.deepEqual(await axe(p), [], "axe: example");

      // not found → support: the general question form, which needs no order or session
      for (let i = 0; i < 30 && (await active(p)) !== "ga-vf-again"; i++) await p.keyboard.press("Shift+Tab");
      await p.keyboard.press("Enter");
      await state(p, "default");
      await typeAndCheck(p, unknown);
      await state(p, "notfound");
      assert.deepEqual(await p.$$eval("#ga-vf-problem a", (e) => e.map((a) => a.getAttribute("href"))), ["/support/", "/orders/"]);
      for (let i = 0; i < 30 && (await active(p)) !== "Ask us a question"; i++) await p.keyboard.press("Tab");
      assert.equal(await active(p), "Ask us a question", "the support link is reachable with Tab");
      await p.keyboard.press("Enter");
      await p.waitForURL((u) => u.pathname === "/support/");
      await p.waitForFunction(() => document.querySelector("#ga-sp-h")?.textContent === "Ask us a question");
      assert.ok(await noSideScroll(p));
      await ctx.close();
    });
  }

  test(`${name}: revoked after a full refund or by an operator: Withdrawn, no fields; and the registry closed: Not open yet, no lookup sent`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await shipped();
    s.db.raw.prepare("UPDATE certificates SET status = 'revoked', revoked_at = 1, revoked_reason = 'operator' WHERE id = ?").run(s.cert.id);
    let { page: p, ctx, requests } = await open(l.browser, s, "/verify/", { owner: false, viewport: SIZES[390] });
    await p.waitForFunction(() => !document.querySelector("#ga-vf-check[aria-disabled]"));
    await typeAndCheck(p, s.cert.id);
    await state(p, "revoked");
    assert.equal(await p.textContent("#ga-vf-h"), "This certificate was withdrawn.");
    await said(p, /no longer valid/);
    assert.equal(await p.isVisible("#ga-vf-card"), false, "no fields for a withdrawn number");
    assert.doesNotMatch(await p.textContent("#ga-verify"), /This certificate is valid/);
    if (AXE) assert.deepEqual(await axe(p), [], "axe: revoked");
    await ctx.close();

    // registry closed: the status says so before any lookup; the control stays focusable with its reason
    const off = await shipped({ CERTIFICATES_ENABLED: "0" });
    assert.equal(off.cert, null, "no certificate while issuing is off");
    ({ page: p, ctx, requests } = await open(l.browser, off, "/verify/", { owner: false, viewport: SIZES[320] }));
    await state(p, "notissued");
    assert.equal(await p.textContent("#ga-vf-h"), "Certificates are not issued yet.");
    await said(p, /No certificate has been issued yet, so no certificate number is valid today\. A number shown to you before the registry opens did not come from us\./);
    assert.equal(await p.isDisabled("#ga-vf-id"), true);
    assert.equal(await p.getAttribute("#ga-vf-check", "aria-disabled"), "true");
    assert.equal(await p.textContent("#ga-vf-check-r"), "Not available: no certificate has been issued yet.");
    await p.focus("#ga-vf-check");
    await p.keyboard.press("Enter");
    assert.equal(requests.filter((r) => r.url?.endsWith("/v1/certificates/lookup")).length, 0, "no lookup sent");
    assert.equal(await p.getAttribute("#ga-vf-example", "data-label"), "Example · not a certificate");
    assert.doesNotMatch(await p.textContent("#ga-verify"), /This certificate is valid|was issued by GeneratedArt|\bValid\b/);
    assert.ok(await noSideScroll(p));
    if (AXE) assert.deepEqual(await axe(p), [], "axe: not issued");
    await ctx.close();
  });

  test(`${name}: #86 at 1440, 390 and 320: not issued fits and says so; the page as shown carries nothing about the buyer, the order or the piece in any state`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await shipped();
    const o = s.db.raw.prepare("SELECT o.public_number, o.piece_id, o.account_id, s.contact_email, s.master_sha256, s.ordered_master_key FROM orders o JOIN order_snapshots s ON s.order_id = o.id WHERE o.id = ?").get(s.orderId);
    const private_ = [SENT, s.orderId, s.jobId, ...Object.values(o)].filter((v) => typeof v === "string" && v.length > 5);
    assert.ok(private_.length >= 7, "the order has each of them");
    const clean = async (p, where) => {
      const shown = await p.evaluate(() => {
        const html = document.documentElement.cloneNode(true);
        for (const e of html.querySelectorAll("script")) e.remove();
        return html.outerHTML + [...document.querySelectorAll("input")].map((i) => i.value).join(" ") + location.href + document.title;
      });
      assert.deepEqual(private_.filter((v) => shown.includes(v)), [], where);
    };
    for (const [w, viewport] of Object.entries(SIZES)) {
      const { page: p, ctx } = await open(l.browser, s, "/verify/", { owner: false, viewport });
      await p.waitForFunction(() => !document.querySelector("#ga-vf-check[aria-disabled]"));
      await typeAndCheck(p, s.cert.id);
      await state(p, "found");
      await clean(p, `valid at ${w}`);
      await ctx.close();
      const off = await shipped({ CERTIFICATES_ENABLED: "0" });
      const n = await open(l.browser, off, "/verify/", { owner: false, viewport });
      await state(n.page, "notissued");
      assert.equal(await n.page.textContent("#ga-vf-h"), "Certificates are not issued yet.");
      assert.ok(await noSideScroll(n.page), `not issued at ${w}`);
      await clean(n.page, `not issued at ${w}`);
      if (AXE) assert.deepEqual(await axe(n.page), [], `axe: not issued at ${w}`);
      await n.ctx.close();
    }
    s.db.raw.prepare("UPDATE certificates SET status = 'revoked', revoked_at = 1, revoked_reason = 'full_refund' WHERE id = ?").run(s.cert.id);
    const { page: p, ctx } = await open(l.browser, s, "/verify/", { owner: false, viewport: SIZES[390] });
    await p.waitForFunction(() => !document.querySelector("#ga-vf-check[aria-disabled]"));
    await typeAndCheck(p, s.cert.id);
    await state(p, "revoked");
    await clean(p, "revoked");
    await ctx.close();
  });

  test(`${name}: too many checks: the button is held with its reason; offline and a server error say nothing about the number`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await shipped();
    const { page: p, ctx, once, requests } = await open(l.browser, s, "/verify/", { owner: false, viewport: SIZES[390] });
    await p.waitForFunction(() => !document.querySelector("#ga-vf-check[aria-disabled]"));
    once("/v1/certificates/lookup", "offline");
    await typeAndCheck(p, s.cert.id);
    await state(p, "failed");
    await said(p, /could not check the number|offline/, "ga-alert");
    assert.doesNotMatch(await p.textContent("#ga-verify"), /This certificate is valid|No certificate has this number/);
    once("/v1/certificates/lookup", [500, { error: "internal" }]);
    await typeAndCheck(p, s.cert.id);
    await said(p, /We could not check the number just now\. This says nothing about the certificate/, "ga-alert");
    once("/v1/certificates/lookup", [429, { error: "rate_limited", reset_at: Math.floor(Date.now() / 1000) + 600 }]);
    await typeAndCheck(p, s.cert.id);
    await state(p, "limited");
    assert.equal(await p.getAttribute("#ga-vf-check", "aria-disabled"), "true");
    assert.equal(await p.textContent("#ga-vf-check-r"), "Not available for 10 minutes: too many checks from this network.");
    const n = requests.length;
    await p.keyboard.press("Enter");
    await p.waitForTimeout(100);
    assert.equal(requests.length, n, "held: nothing sent");
    if (AXE) assert.deepEqual(await axe(p), [], "axe: limited");
    // the real limit: 30 per address per 10 minutes, then the same held state
    const { page: q, ctx: c2 } = await open(l.browser, s, "/verify/", { owner: false, viewport: SIZES[1440], ip: "203.0.113.9" });
    await q.waitForFunction(() => !document.querySelector("#ga-vf-check[aria-disabled]"));
    for (let i = 0; i < 30; i++) await quietly(() => W.default.fetch(new Request(API + "/v1/certificates/lookup", { method: "POST", headers: { Origin: ORIGIN, "cf-connecting-ip": "203.0.113.9", "content-type": "application/json" }, body: JSON.stringify({ id: "GA-C-0000000000000000Z" }) }), s.env, makeCtx()));
    await typeAndCheck(q, s.cert.id);
    await state(q, "limited");
    await ctx.close(); await c2.close();
  });

  // #86 owner title at 320 px, keyboard only: the save is lost offline (nothing stored, the text kept,
  // the reason said); Save again stores it once; Remove takes it back to the untitled line.
  test(`${name} 320: owner title by keyboard: offline save keeps the text and stores nothing; Save again stores it once; Remove`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await shipped();
    const { page: p, ctx, requests, once } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: SIZES[320] });
    await p.waitForSelector("#ga-ord-cert:not([hidden])");
    const stored = () => s.db.raw.prepare("SELECT public_title t FROM certificates WHERE id = ?").get(s.cert.id).t;
    const tabTo = async (id) => { for (let i = 0; i < 80 && (await active(p)) !== id; i++) await p.keyboard.press("Tab"); assert.equal(await active(p), id, `${id} is reachable with Tab`); };
    await tabTo("ga-ord-cert-input");
    await p.keyboard.type("Dusk");
    once(`PATCH /v1/orders/${s.orderId}/certificate`, "offline");
    await p.keyboard.press("Enter");
    await p.waitForSelector("#ga-ord-cert-err:not([hidden])");
    assert.equal(await p.textContent("#ga-ord-cert-msg"), "The title was not saved: you are offline. Try again when you are back online.");
    assert.equal(await active(p), "ga-ord-cert-err", "focus on the reason");
    assert.equal(await p.inputValue("#ga-ord-cert-input"), "Dusk", "the text is kept");
    assert.equal(stored(), null, "nothing stored");
    assert.equal(await p.textContent("#ga-ord-cert-title"), "None: the certificate says “Untitled piece”");
    await tabTo("ga-ord-cert-save");
    await p.keyboard.press("Enter");
    await said(p, /Title saved\. Anyone with the certificate number now sees “Dusk”\./);
    assert.equal(stored(), "Dusk");
    assert.equal(await p.isHidden("#ga-ord-cert-err"), true, "the reason clears");
    const patches = requests.filter((r) => r.method === "PATCH");
    assert.equal(patches.length, 2, "the lost save and the retry");
    assert.ok(patches.every((r) => JSON.parse(r.body).public_title === "Dusk"));
    await tabTo("ga-ord-cert-remove");
    await p.keyboard.press("Enter");
    await said(p, /Title removed\. The certificate now says “Untitled piece”\./);
    assert.equal(stored(), null);
    assert.equal(await p.textContent("#ga-ord-cert-title"), "None: the certificate says “Untitled piece”");
    assert.equal(requests.filter((r) => r.method === "PATCH").length, 3);
    assert.ok(await noSideScroll(p));
    if (AXE) assert.deepEqual(await axe(p), [], "axe: after remove");
    await ctx.close();
  });

  for (const w of ["1440", "320"]) {
    test(`${name} ${w}: order page: certificate number, the public-title warning, save, plain-text rule, remove; /verify/ shows the title`, async (t) => {
      const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
      const s = await shipped();
      const { page: p, ctx, requests } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: SIZES[w] });
      await p.waitForSelector("#ga-ord-cert:not([hidden])");
      assert.equal(await p.textContent("#ga-ord-cert-id"), s.cert.id);
      assert.equal(await p.textContent("#ga-ord-cert-status"), "Valid");
      assert.equal(await p.textContent("#ga-ord-cert-title"), "None: the certificate says “Untitled piece”");
      assert.equal(await p.textContent("#ga-ord-cert-warn-t"), "Anyone with the certificate number can read this title. Do not put dates, times or readings from your data in it.");
      assert.match(await p.getAttribute("#ga-ord-cert-input", "aria-describedby"), /ga-ord-cert-warn/);
      assert.equal(await p.isVisible("#ga-ord-cert-remove"), false);
      if (AXE) assert.deepEqual(await axe(p), [], "axe: order page with certificate");

      // markup is refused locally, with the reason, focus in the field
      await p.focus("#ga-ord-cert-input");
      await p.keyboard.type("<b>night</b>");
      await p.keyboard.press("Enter");
      assert.match(await p.textContent("#ga-ord-cert-ierr"), /plain text/);
      assert.equal(await active(p), "ga-ord-cert-input");
      assert.equal(requests.filter((r) => r.method === "PATCH").length, 0);

      await p.fill("#ga-ord-cert-input", "Morning 7");
      await p.keyboard.press("Enter");
      await said(p, /Title saved\. Anyone with the certificate number now sees “Morning 7”\./);
      assert.equal(await p.textContent("#ga-ord-cert-title"), "Morning 7");
      assert.equal(s.db.raw.prepare("SELECT public_title t FROM certificates WHERE id = ?").get(s.cert.id).t, "Morning 7");
      const patch = requests.filter((r) => r.method === "PATCH");
      assert.equal(patch.length, 1);
      assert.deepEqual(JSON.parse(patch[0].body), { public_title: "Morning 7" });
      assert.ok(requests.every((r) => !r.url.includes(s.cert.id)), "the number is in no URL");

      // /verify/ now shows the title
      const v = await open(l.browser, s, "/verify/", { owner: false, viewport: SIZES[w] });
      await v.page.waitForFunction(() => !document.querySelector("#ga-vf-check[aria-disabled]"));
      await typeAndCheck(v.page, s.cert.id);
      await state(v.page, "found");
      assert.equal(await v.page.textContent("#ga-vf-title"), "Morning 7");
      await v.ctx.close();

      // remove: back to Untitled piece
      await p.focus("#ga-ord-cert-remove");
      await p.keyboard.press("Enter");
      await said(p, /Title removed\. The certificate now says “Untitled piece”\./);
      assert.equal(s.db.raw.prepare("SELECT public_title t FROM certificates WHERE id = ?").get(s.cert.id).t, null);
      assert.equal(await p.isVisible("#ga-ord-cert-remove"), false);
      assert.ok(await noSideScroll(p));

      // withdrawn while the page is open: 409 → the reason, and the control goes
      s.db.raw.prepare("UPDATE certificates SET status = 'revoked', revoked_at = 1, revoked_reason = 'full_refund' WHERE id = ?").run(s.cert.id);
      await p.fill("#ga-ord-cert-input", "Too late");
      await p.keyboard.press("Enter");
      await p.waitForSelector("#ga-ord-cert-err:not([hidden])");
      assert.match(await p.textContent("#ga-ord-cert-msg"), /withdrawn/);
      assert.equal(await active(p), "ga-ord-cert-err");
      assert.equal(await p.isVisible("#ga-ord-cert-form"), false);
      assert.match(await p.textContent("#ga-ord-cert-ro"), /withdrawn/);
      if (AXE) assert.deepEqual(await axe(p), [], "axe: withdrawn");
      await ctx.close();
    });
  }

  test(`${name}: order page: a grant reader sees the certificate but no title control; the email link's one-order session reads exactly one certificate, read-only (#219 @ 8ce3c61); before the first shipment there is no panel`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await shipped();
    // a grant (#78 lookup) for a second member session
    const reader = seedMember(s.db, "grant-reader@example.test");
    s.db.raw.prepare("INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) VALUES (?, ?, 'lookup', ?, ?)").run(reader, s.orderId, 1, 9_999_999_999);
    const g = { ...s, cookie: seedSession(s.db, reader).cookie };
    let { page: p, ctx, requests } = await open(l.browser, g, `/orders/view/?o=${s.orderId}`, { viewport: SIZES[390] });
    await p.waitForSelector("#ga-ord-cert:not([hidden])");
    assert.equal(await p.textContent("#ga-ord-cert-id"), s.cert.id);
    assert.equal(await p.isVisible("#ga-ord-cert-form"), false);
    assert.match(await p.textContent("#ga-ord-cert-ro"), /Only the person who placed the order can set or remove the title/);
    assert.equal(requests.filter((r) => r.method === "PATCH").length, 0);
    if (AXE) assert.deepEqual(await axe(p), [], "axe: grant reader");
    await ctx.close();

    const link = await W.mintStatusLink(s.env, s.orderId);
    ({ page: p, ctx, requests } = await open(l.browser, s, new URL(link).pathname + new URL(link).hash, { owner: false, viewport: SIZES[390] }));
    await p.waitForSelector('[data-view="order"]');
    await p.waitForFunction(() => document.getElementById("ga-ord-receipt") && !document.getElementById("ga-ord-receipt").hidden);
    assert.ok(requests.some((r) => r.url?.endsWith(`/v1/orders/${s.orderId}/certificate`)), "asked");
    // #219 @ 8ce3c61: the email link is the order's grant, so it reads the certificate; title writes stay owner-only
    await p.waitForSelector("#ga-ord-cert:not([hidden])");
    assert.equal(await p.textContent("#ga-ord-cert-id"), s.cert.id);
    const certReads = requests.filter((r) => r.kind === "api" && /\/certificate$/.test(new URL(r.url).pathname));
    assert.equal(certReads.length, 1, "one certificate read");
    assert.equal(new URL(certReads[0].url).pathname, `/v1/orders/${s.orderId}/certificate`, "for this order only");
    assert.equal(await p.locator("#ga-ord-cert-id").count(), 1, "one certificate number shown");
    assert.equal(await p.isVisible("#ga-ord-cert-form"), false, "no title control for the link session");
    assert.equal(await p.locator("#ga-ord-cert input:visible, #ga-ord-cert textarea:visible, #ga-ord-cert button:visible").count(), 0, "no title input, Save or Remove");
    // the only non-GET is the link exchange that opens the one-order session; nothing touches the certificate
    assert.deepEqual(requests.filter((r) => r.kind === "api" && r.method !== "GET").map((r) => `${r.method} ${new URL(r.url).pathname}`), ["POST /v1/orders/link/exchange"], "nothing written");
    assert.match(await p.textContent("#ga-ord-cert-ro"), /Only the person who placed the order can set or remove the title/);
    assert.equal(requests.filter((r) => r.method === "PATCH").length, 0);
    if (AXE) assert.deepEqual(await axe(p), [], "axe: status link reader");
    await ctx.close();

    const pre = await quietly(() => paidOrder({ env: { SITE_ORIGIN: ORIGIN, CERTIFICATES_ENABLED: "1" } }));
    ({ page: p, ctx } = await open(l.browser, pre, `/orders/view/?o=${pre.orderId}`, { viewport: SIZES[390] }));
    await p.waitForSelector('[data-view="order"]');
    await p.waitForTimeout(100);
    assert.equal(await p.isVisible("#ga-ord-cert"), false);
    await ctx.close();
  });

}
