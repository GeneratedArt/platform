// REL-403 (#59) /checkout/return/, REL-405 (#65) receipt and status link,
// REL-504 (#68) / REL-410 (#61) order page: against the REAL worker
// in-process on the assembled tree (orders, payments fake, links, receipt,
// refunds). A small cookie jar stands in for the browser's cookies towards
// the API, so the one-order cookie from the link exchange is real.
// Run with `npm run test:browser` (ENGINE_BROWSERS=chromium,webkit).
import assert from "node:assert/strict";
import { test, after, beforeEach } from "node:test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { loadPlaywright, launch, BROWSERS } from "./harness.mjs";
import { makeCtx, ORIGIN, caller } from "../helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "../helpers/env.mjs";
import { commerceDb, seedOrderableProof, loadCommerceWorker, paidOrder, ADDRESSES } from "../fixtures/commerce/builders.mjs";

const api = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const site = resolve(api, "..", "..");
const API = "https://api.generatedart.com";
const PAY = "https://pay.example.test";
const pw = await loadPlaywright();
const W = await loadCommerceWorker();
const bundle = (await build({ entryPoints: [join(api, "client", "order-status.ts")], bundle: true, format: "iife", target: "es2020", write: false, logLevel: "silent" })).outputFiles[0].text;
const css = ["assets/css/ga-ui.css", "assets/css/ga-checkout.css"].map((p) => readFileSync(join(site, p), "utf8")).join("\n");
const strip = (p) => readFileSync(join(site, p), "utf8").replace(/^---[\s\S]*?---\n/, "").replace(/\{%-? comment -?%\}[\s\S]*?\{%-? endcomment -?%\}/, "");
const page = (b) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Order</title><style>${css}</style>
<script>window.GA_API_BASE=${JSON.stringify(API)};</script></head><body class="ga-page"><div id="ga-status" role="status" aria-live="polite"></div><div id="ga-alert" role="alert"></div>${b}<script>${bundle}</script></body></html>`;
const PAGES = { "/checkout/return/": page(strip("checkout/return/index.html")), "/orders/view/": page(strip("orders/view/index.html")) };
const AXE = (() => { try { return readFileSync(process.env.AXE_CORE || createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { return null; } })();

const browsers = [];
after(async () => { for (const b of browsers) await b.close(); });
let pay;
beforeEach(() => { pay = new W.FakePayments(); W.resetFakePayments(pay); });

let n = 0;
/** An order awaiting payment, made through the real quote and order routes. */
async function unpaidOrder() {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: ORIGIN });
  const account = seedMember(db, `r${++n}@example.test`);
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const proof = seedOrderableProof(db, account);
  const q = await call("POST", "/v1/quotes", { cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  const o = await call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `rt-${n}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const sid = () => db.raw.prepare("SELECT session_id FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no DESC").get(orderId).session_id;
  return { db, env, cookie, orderId, sid, url: o.json.checkout.url };
}

async function open(browser, s, path, { owner = true, viewport = { width: 1440, height: 1000 }, hasTouch = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch });
  const jar = new Map(owner ? [[s.cookie.split("=")[0], s.cookie.split("=").slice(1).join("=")]] : []);
  const requests = [];
  const wctx = makeCtx();
  await ctx.addInitScript(() => {
    window.__said = [];
    new MutationObserver(() => {
      for (const id of ["ga-status", "ga-alert"]) { const t = document.getElementById(id)?.textContent; if (t && window.__said.at(-1) !== t) window.__said.push(t); }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await ctx.route(ORIGIN + "/**", (r) => {
    const u = new URL(r.request().url());
    requests.push({ kind: "page", url: r.request().url(), referer: r.request().headers().referer ?? null });
    r.fulfill({ contentType: "text/html", body: PAGES[u.pathname] ?? "<!doctype html><title>x</title><h1>Other page</h1>" });
  });
  await ctx.route(PAY + "/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Pay</title><h1>Payment page (stub)</h1>" }));
  await ctx.route(API + "/**", async (r) => {
    const req = r.request();
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, DELETE" };
    if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    requests.push({ kind: "api", method: req.method(), url: req.url(), body: req.postData() ?? null, referer: req.headers().referer ?? null });
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await W.default.fetch(new Request(req.url(), { method: req.method(), headers: { Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}), "content-type": "application/json" }, body: req.postData() ?? undefined }), s.env, wctx);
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
  return { page: p, ctx, requests, jar };
}
const active = (p) => p.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim());
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const axe = async (p) => { await p.addScriptTag({ content: AXE }); return p.evaluate(() => window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }).then((r) => r.violations.flatMap((v) => v.nodes.map((x) => `${v.id}: ${x.target.join(" ")}`)))); };

for (const name of BROWSERS) {
  test(`${name}: return page: abandoned → Resume opens the same payment page; ?o= leaves the address bar; reload re-enters from this tab`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await unpaidOrder();
    const { page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await active(p), "ga-ret-notice", "focus lands on the result notice");
    assert.equal(await p.textContent("#ga-ret-heading"), "Your order is saved. It is not paid yet.");
    assert.equal(new URL(p.url()).search, "", "the order id is not left in the address bar");
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the return page");
    await p.reload();
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "Your order is saved. It is not paid yet.");
    const before = pay.sessions.size;
    await Promise.all([p.waitForURL(PAY + "/**"), p.click("text=Resume payment")]);
    assert.equal(p.url(), s.url, "the open attempt's own page");
    assert.equal(pay.sessions.size, before, "no new session while the attempt is open");
    await ctx.close();
  });

  test(`${name}: return page: declined → Try again reopens the open page; expired → a new page; pending polls with no pay button; paid links the receipt`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    // one order per outcome: the server reads the provider at most once per 5 s per order
    let s = await unpaidOrder();
    pay.decline(s.sid());
    let { page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`);
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "The payment did not go through.");
    assert.match(await p.textContent("#ga-ret-body"), /only ever one open payment page/);
    let mark = pay.sessions.size;
    await Promise.all([p.waitForURL(PAY + "/**"), p.click("#ga-ret-actions >> text=Try again")]);
    assert.equal(p.url(), s.url, "the still-open page takes another card; no second page");
    assert.equal(pay.sessions.size, mark);
    await ctx.close();

    s = await unpaidOrder();
    pay.lapse(s.sid());
    ({ page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`));
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "The payment page timed out.");
    mark = pay.sessions.size;
    await Promise.all([p.waitForURL(PAY + "/**"), p.click("text=Open a new payment page")]);
    assert.equal(pay.sessions.size, mark + 1, "a new page");
    assert.notEqual(p.url(), s.url);
    await ctx.close();

    s = await unpaidOrder();
    // completed at the provider but not paid yet: pending, no pay button, polls
    pay.complete(s.sid(), { paymentStatus: "unpaid" });
    ({ page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=${s.orderId}`));
    await p.waitForSelector('[data-view="result"]');
    assert.equal(await p.textContent("#ga-ret-heading"), "We are confirming with the bank. You do not need to pay again.");
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (els) => els.map((e) => e.textContent)), ["Check now"]);
    assert.match(await p.textContent("#ga-ret-poll"), /Checking again/);
    // the bank confirms: the next poll shows paid and announces it
    pay.complete(s.sid(), { paymentStatus: "paid" });
    await p.waitForFunction(() => document.getElementById("ga-ret-heading").textContent.startsWith("Payment received"), null, { timeout: 15000 });
    assert.deepEqual(await p.$$eval("#ga-ret-actions > *", (els) => els.map((e) => e.textContent)), ["View the receipt", "Track this order"]);
    assert.ok((await p.evaluate(() => window.__said)).includes("Payment received. Your print is ordered."));
    await ctx.close();
  });

  test(`${name}: a forged or unknown order id shows nothing of any order`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await unpaidOrder();
    const { page: p, ctx } = await open(l.browser, s, `/checkout/return/?o=ord_${"0".repeat(32)}`);
    await p.waitForSelector('[data-view="notfound"]');
    assert.equal(await p.textContent("#ga-ret-h"), "We could not find this order.");
    assert.equal(await p.isHidden("#ga-ret-number"), true);
    await ctx.close();
  });

  test(`${name}: status link: the token leaves the address bar before any request, goes only in one POST body, history unchanged; reload keeps the order; receipt from the record`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const link = await W.mintStatusLink(s.env, s.orderId);
    const token = new URL(link).hash.slice(3);
    const { page: p, ctx, requests, jar } = await open(l.browser, s, new URL(link).pathname + new URL(link).hash, { owner: false });
    const h0 = await p.evaluate(() => history.length);
    await p.waitForSelector('[data-view="order"]');
    assert.equal(new URL(p.url()).hash, "", "no fragment left");
    assert.equal(new URL(p.url()).searchParams.get("o"), s.orderId);
    assert.equal(await p.evaluate(() => history.length), h0, "history length unchanged");
    const withToken = requests.filter((r) => JSON.stringify(r).includes(token));
    assert.equal(withToken.length, 1, JSON.stringify(withToken.map((r) => r.url)));
    assert.equal(withToken[0].method, "POST");
    assert.ok(withToken[0].url.endsWith("/v1/orders/link/exchange") && !withToken[0].url.includes(token));
    assert.ok(jar.has("__Host-ga_o"), "a one-order cookie, not the owner's session");
    assert.equal(await p.isVisible("#ga-ord-band"), true);

    // receipt amounts are the order record's
    await p.waitForSelector("#ga-ord-receipt:not([hidden])");
    const money = (m) => new Intl.NumberFormat("en", { style: "currency", currency: s.snap.currency }).format(m / 100);
    assert.equal(await p.textContent("#ga-ord-rc-total"), money(s.snap.amount_paid_minor ?? s.snap.total_minor));
    assert.equal(await p.getAttribute("#ga-ord-timeline li[aria-current=step]", "aria-current"), "step");
    assert.equal(await p.$$eval("#ga-ord-timeline > li", (li) => li.length), 5);
    assert.match(await p.textContent("#ga-ord-timeline li[aria-current=step]"), /Paid · Now|In production · Now/);

    const number = s.db.raw.prepare("SELECT public_number FROM orders WHERE id = ?").get(s.orderId).public_number;
    assert.match(await p.textContent("#ga-ord-number"), new RegExp(number));
    await p.reload();
    await p.waitForSelector('[data-view="order"]');
    assert.match(await p.textContent("#ga-ord-number"), new RegExp(number));
    assert.equal(requests.filter((r) => JSON.stringify(r).includes(token)).length, 1, "reload never resends the token");

    // Refresh status announces; End this session revokes and clears the cookie
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => /No change|Status updated/.test(document.getElementById("ga-ord-live").textContent));
    await p.click("#ga-ord-end");
    await p.waitForSelector('[data-view="ended"]');
    assert.equal(jar.has("__Host-ga_o"), false);
    await ctx.close();
  });

  test(`${name}: order page: refund pending, refund failed and under review each read in words; 320 px no sideways scroll; axe`, async (t) => {
    const l = await launch(pw, name); if (l.skip) return t.skip(l.skip); browsers.push(l.browser);
    const s = await paidOrder({ env: { SITE_ORIGIN: ORIGIN } });
    const now = Math.floor(Date.now() / 1000);
    const refund = (state, id) => s.db.raw.prepare(`INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, idempotency_key, requested_by, created_at, updated_at)
      VALUES (?, ?, 'pi_x', ?, ?, ?, 'ops', ?, ?, 'ops:test', ?, ?)`).run(id, s.orderId, s.snap.total_minor, s.snap.total_minor, s.snap.currency, state, `refund:${id}`, now, now);
    refund("pending", "rf_1");
    let { page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`, { viewport: { width: 320, height: 640 }, hasTouch: true });
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await active(p), "ga-ord-h");
    assert.equal(await p.textContent("#ga-ord-notice-h"), "Your refund is on its way.");
    assert.ok(await noSideScroll(p), "320 px");
    if (AXE) assert.deepEqual(await axe(p), [], "axe on the order page");
    s.db.raw.prepare("UPDATE refunds SET state = 'failed', failure_code = 'expired_card' WHERE id = 'rf_1'").run();
    await p.click("#ga-ord-refresh");
    await p.waitForFunction(() => document.getElementById("ga-ord-notice-h").textContent === "The refund did not go through.");
    assert.match(await p.textContent("#ga-ord-notice-b"), /You do not need to pay again or order again/);
    assert.match(await p.textContent("#ga-ord-live"), /Status updated: The refund did not go through\./);
    assert.ok(!(await p.textContent("main")).includes("expired_card"), "no provider reason code on the page");
    await ctx.close();

    s.db.raw.prepare("DELETE FROM refunds").run();
    s.db.raw.prepare("INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, opened_at, updated_at) VALUES ('dp_1', ?, 'pi_x', ?, ?, 'fraudulent', 'needs_response', ?, ?)").run(s.orderId, s.snap.total_minor, s.snap.currency, now, now);
    ({ page: p, ctx } = await open(l.browser, s, `/orders/view/?o=${s.orderId}`));
    await p.waitForSelector('[data-view="order"]');
    assert.equal(await p.textContent("#ga-ord-notice-h"), "This order is under review.");
    assert.ok(!(await p.textContent("main")).includes("fraudulent"));
    await ctx.close();
  });
}
