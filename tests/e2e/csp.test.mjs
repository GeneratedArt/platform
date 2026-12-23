// REL-607a (#39): consumer pages are served with an enforced CSP and
// no-referrer, load no wallet code and no inline script, and no error report
// carries a query string or fragment. The site is served from _site with its
// rendered _headers (scripts/render-headers.mjs), all network mocked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, openPage, serveSite, settle, PROD_HOST, SITE_DIR } from "./lib/harness.mjs";
import { importOwn } from "./lib/make-flow.mjs";

const API = "https://api.generatedart.com";

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;

async function headersOf(path) {
  const r = await fetch(`http://127.0.0.1:${site.port}${path}`);
  return { csp: r.headers.get("content-security-policy"), ref: r.headers.get("referrer-policy"), nosniff: r.headers.get("x-content-type-options") };
}

test("/make/ and /orders/ carry an enforced CSP with script-src 'self' and no-referrer; /explore/ gets the site policy instead", async () => {
  for (const p of ["/make/", "/make/how/", "/orders/", "/orders/view/", "/pieces/", "/pieces/view/", "/pieces/proof/", "/cart/", "/checkout/", "/checkout/return/"]) {
    const h = await headersOf(p);
    assert.ok(h.csp, `${p} has a CSP`);
    assert.match(h.csp, /(^|; )script-src 'self'(;|$)/, p);
    assert.match(h.csp, /frame-ancestors 'none'/);
    assert.ok(h.csp.split(/;\s*/).includes(`connect-src 'self' ${API}`), `${p} connect-src is 'self' plus the API only`);
    assert.equal(h.ref, "no-referrer", p);
    assert.equal(h.nosniff, "nosniff", p);
  }
  const e = await headersOf("/explore/");
  assert.ok(!(e.csp || "").includes("default-src 'none'"), "/explore/ does not get the consumer policy");
  assert.equal(e.ref, "strict-origin-when-cross-origin");
});

test("built consumer pages contain no inline <script> and no on* attribute", () => {
  for (const f of ["make/index.html", "make/how/index.html", "orders/index.html", "orders/view/index.html", "pieces/index.html", "pieces/view/index.html", "pieces/proof/index.html", "cart/index.html", "checkout/index.html", "checkout/return/index.html"]) {
    const html = readFileSync(join(SITE_DIR, f), "utf8");
    const inline = [...html.matchAll(/<script\b([^>]*)>/gi)].filter((m) => !/\bsrc=/.test(m[1]));
    assert.deepEqual(inline.map((m) => m[0]), [], `${f} inline scripts`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${f} has an on* attribute`);
    assert.doesNotMatch(html, /<style\b/i, `${f} has a <style> block`);
  }
});

test("with the policy enforced: import, render and capture on /make/ raise no violation and reach no other host", { timeout: 60_000 }, async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: origin(), reducedMotion: "reduce" });
  await page.addInitScript(() => { window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI)); });
  await page.goto(origin() + "/make/");
  await settle(page);
  const csv = ["time,value", ...Array.from({ length: 300 }, (_, i) => `${new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()},${(50 + 10 * Math.sin(i / 20)).toFixed(2)}`)].join("\n");
  await importOwn(page, { name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.click('[data-next="3"]');
  await page.locator("[data-scrub]").fill("6");
  await page.click("[data-capture]");
  await page.waitForSelector(".gk-cap img");
  await settle(page, 200);
  assert.deepEqual(await page.evaluate(() => window.__csp), []);
  const hosts = [...new Set(log.map((r) => r.origin))].filter((o) => o !== API);
  assert.deepEqual(hosts, []);
  await context.close();
});

for (const path of ["/make/", "/orders/", "/orders/view/", "/pieces/", "/pieces/view/", "/pieces/proof/", "/cart/", "/checkout/", "/checkout/return/"]) {
  test(`${path} loads no wallet or notification bundle, and no loaded script mentions eth_requestAccounts`, async () => {
    const { context, page, log, siteLog } = await openPage(browser, { siteOrigin: origin() });
    await page.goto(origin() + path);
    await settle(page, 500);
    const scripts = siteLog.filter((r) => r.type === "script").map((r) => r.path);
    assert.ok(scripts.includes("/assets/js/ga-consumer-chrome.js"), scripts.join(","));
    assert.deepEqual(scripts.filter((s) => /ga-(auth|feed|chrome)\.js$/.test(s)), []);
    for (const s of scripts) {
      const text = await (await fetch(`http://127.0.0.1:${site.port}${s}`)).text();
      assert.doesNotMatch(text, /eth_requestAccounts/, s);
    }
    assert.deepEqual(log.filter((r) => /\/v1\/(me|notifications)/.test(r.path)).map((r) => r.path), []);
    assert.equal(await page.evaluate(() => typeof window.GAAuth), "undefined");
    await context.close();
  });
}

test("an injected inline script is blocked and fires a violation", async () => {
  const { context, page } = await openPage(browser, { siteOrigin: origin() });
  await page.goto(origin() + "/make/");
  const r = await page.evaluate(() => new Promise((resolve) => {
    document.addEventListener("securitypolicyviolation", (e) => resolve({ dir: e.violatedDirective, ran: !!window.__ran }), { once: true });
    const s = document.createElement("script"); s.textContent = "window.__ran = true"; document.body.appendChild(s);
    setTimeout(() => resolve({ dir: null, ran: !!window.__ran }), 1500);
  }));
  assert.equal(r.ran, false);
  assert.match(r.dir || "", /^script-src/);
  await context.close();
});

test("an error on /make/?x=SENTINELQ reaches client-error with neither sentinel", async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: origin() });
  await page.goto(origin() + "/make/?x=SENTINELQ");
  await settle(page, 300);
  await page.evaluate(() => setTimeout(() => { throw new Error("fail https://generatedart.com/orders/view/?o=SENTINELTOKEN#frag"); }, 0));
  await page.waitForTimeout(500);
  const reports = log.filter((r) => r.path === "/v1/internal/client-error");
  assert.equal(reports.length, 1, "one report sent");
  assert.equal(reports[0].origin, API);
  assert.doesNotMatch(reports[0].body, /SENTINEL|#frag/);
  // A consumer page sends no error text at all: name, frames, page id (#40).
  const sent = JSON.parse(reports[0].body);
  assert.deepEqual(Object.keys(sent).sort(), ["frames", "name", "page"]);
  assert.equal(sent.name, "Error");
  assert.equal(sent.page, "make");
  assert.ok(Array.isArray(sent.frames));
  await context.close();
});

test("leaving /orders/?o=SENTINEL sends no Referer; a POST from /make/ to the API still carries Origin", async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: origin() });
  await page.goto(origin() + "/orders/?o=SENTINEL");
  await page.evaluate(() => { const a = document.createElement("a"); a.href = "https://elsewhere.test/landing"; a.id = "out"; a.textContent = "out"; document.querySelector("main").appendChild(a); });
  await Promise.all([page.waitForRequest("https://elsewhere.test/landing"), page.click("#out")]);
  const out = log.find((r) => new URL(r.url).hostname === "elsewhere.test");
  assert.equal(out.headers.referer, undefined, JSON.stringify(out.headers));
  await page.goto(origin() + "/make/");
  await page.evaluate((api) => fetch(api + "/v1/session", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null), API);
  await page.waitForTimeout(300);
  const post = log.find((r) => r.path === "/v1/session" && r.method === "POST");
  assert.equal(post.headers.origin, origin());
  assert.equal(post.headers.referer, undefined);
  await context.close();
});
