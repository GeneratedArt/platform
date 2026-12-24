// REL-102 (#42), REL-103 (#43): the Turnstile site key is one build setting,
// `turnstile_site_key`. Unset (today), no page names a key and no policy
// allows the widget. Set, the pages with a form get both. The widget script
// is a local stand-in; nothing reaches Cloudflare.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { headersFor, launch, openPage, parseHeaders, serveSite, PROD_HOST, ROOT, SITE_DIR } from "./lib/harness.mjs";
import { renderHeaders, siteKeyOf } from "../../scripts/render-headers.mjs";

const WIDGET = "https://challenges.cloudflare.com";
const KEY = "1x00000000000000000000AA"; // Cloudflare's published "always passes" test key
const FORMS = ["/make/", "/account/", "/account/privacy/", "/orders/lookup/", "/support/"];
const OTHERS = ["/pieces/", "/pieces/view/", "/checkout/", "/checkout/return/", "/admin/", "/admin/orders/", "/admin/support/", "/explore/", "/mint/"];
const policy = (text, path) => { const h = headersFor(parseHeaders(text), path); return h["content-security-policy"] ?? h["content-security-policy-report-only"]; };
/** How often the widget host appears as a whole source in policy text. */
const widgetSources = (text) => text.split(/[\s;]+/).filter((source) => source === WIDGET).length;
const html = (dir, path) => readFileSync(join(dir, path, "index.html"), "utf8");

let dir, browser, site;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "ga-turnstile-"));
  writeFileSync(join(dir, "key.yml"), `turnstile_site_key: "${KEY}"\n`);
  execFileSync("bundle", ["exec", "jekyll", "build", "--config", `_config.yml,${join(dir, "key.yml")}`, "-d", join(dir, "site")], { cwd: ROOT, stdio: "pipe" });
  execFileSync("node", ["scripts/render-headers.mjs", join(dir, "site")], { cwd: ROOT, stdio: "pipe" });
  site = await serveSite(join(dir, "site"));
  browser = await launch();
});
after(async () => { await browser?.close(); await site?.close(); rmSync(dir, { recursive: true, force: true }); });

test("no key: no page carries one and no policy names the widget host", () => {
  assert.equal(siteKeyOf(SITE_DIR), "");
  for (const p of FORMS) assert.ok(!html(SITE_DIR, p).includes("data-ga-turnstile-sitekey"), p);
  assert.equal(widgetSources(renderHeaders({})), 0);
});

test("key set: only the pages with a form may load the widget; script and frame, nothing else", () => {
  const text = readFileSync(join(dir, "site", "_headers"), "utf8");
  for (const p of FORMS) {
    assert.ok(html(join(dir, "site"), p).includes(`data-ga-turnstile-sitekey="${KEY}"`), p);
    const d = policy(text, p).split("; ");
    assert.ok(d.includes(`script-src 'self' ${WIDGET}`), p);
    assert.ok(d.includes(`frame-src ${WIDGET}`), p);
    assert.equal(widgetSources(d.join("; ")), 2, p);
    assert.ok(d.includes("default-src 'none'") && d.includes("frame-ancestors 'none'"), p);
  }
  for (const p of OTHERS) assert.equal(widgetSources(policy(text, p)), 0, p);
  assert.ok(!html(join(dir, "site"), "/explore/").includes("data-ga-turnstile-sitekey"), "maker pages do not carry the key");
});

test("key set: the account form loads the widget under the enforced policy, only on submit, and sends its token", { timeout: 60_000 }, async () => {
  const origin = `http://${PROD_HOST}:${site.port}`;
  const starts = [];
  const { context, page, log } = await openPage(browser, { siteOrigin: origin });
  await context.unrouteAll();
  await context.route((u) => u.origin !== origin, async (route) => {
    const u = new URL(route.request().url());
    log.push({ origin: u.origin, path: u.pathname });
    const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST" };
    if (u.origin === WIDGET && u.pathname.endsWith("/api.js")) return route.fulfill({ contentType: "text/javascript", body: `window.turnstile = { remove() {}, render(el, o) {
      window.__rendered = { sitekey: o.sitekey, action: o.action };
      const f = document.createElement("iframe"); f.src = "${WIDGET}/frame"; f.onload = () => o.callback("synthetic-token"); el.append(f); return "w1"; } };` });
    if (u.origin === WIDGET) return route.fulfill({ contentType: "text/html", body: "<p>widget</p>" });
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (u.pathname === "/v1/auth/email/start") { starts.push(route.request().postDataJSON()); return route.fulfill({ status: 202, headers: cors, json: { challenge_id: "ch_synthetic", expires_in: 600 } }); }
    return route.fulfill({ status: 401, headers: cors, json: { error: "unauthenticated" } });
  });
  await page.addInitScript(() => { window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  await page.goto(`${origin}/account/`);
  await page.getByLabel("Email address").fill("visitor@example.com");
  assert.ok(!log.some((r) => r.origin === WIDGET), "nothing from the widget host before it is needed");
  await page.getByRole("button", { name: "Send the code" }).click();
  await page.getByLabel("6-digit code").waitFor();
  assert.deepEqual(await page.evaluate(() => window.__rendered), { sitekey: KEY, action: "email_start" });
  assert.equal(starts.length, 1);
  assert.equal(starts[0].turnstile_token, "synthetic-token");
  assert.deepEqual(await page.evaluate(() => window.__csp), []);
  await context.close();
});
