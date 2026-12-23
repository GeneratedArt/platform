// REL-204 (#71): /make/ reads the Google Health API straight from the browser, so its policy must
// name that host once connections open. CONNECT_GOOGLE_CSP=1 does it, for /make/ only; unset (today)
// no policy names it. The provider is a local stand-in; nothing reaches Google.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { headersFor, launch, openPage, parseHeaders, serveSite, PROD_HOST, SITE_DIR } from "./lib/harness.mjs";
import { renderHeaders } from "../../scripts/render-headers.mjs";

const GOOGLE = "https://health.googleapis.com", API = "https://api.generatedart.com";
const OTHERS = ["/account/", "/account/connections/", "/orders/", "/orders/lookup/", "/pieces/", "/checkout/", "/support/", "/admin/", "/explore/", "/mint/"];
const policy = (text, path) => { const h = headersFor(parseHeaders(text), path); return h["content-security-policy"] ?? h["content-security-policy-report-only"]; };
const off = renderHeaders({}), on = renderHeaders({ CONNECT_GOOGLE_CSP: "1" });

let browser, site;
before(async () => { site = await serveSite(SITE_DIR, { headers: on }); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

test("off by default; on, only /make/ connect-src gains the host; any other value stops the build", () => {
  assert.ok(!off.includes("googleapis.com"));
  assert.equal(renderHeaders({ CONNECT_GOOGLE_CSP: "0" }), off);
  assert.throws(() => renderHeaders({ CONNECT_GOOGLE_CSP: "true" }), /CONNECT_GOOGLE_CSP/);
  const a = policy(off, "/make/").split("; "), b = policy(on, "/make/").split("; ");
  assert.deepEqual(b.filter((d) => !a.includes(d)), [`connect-src 'self' ${API} ${GOOGLE}`]);
  assert.equal(a.length, b.length);
  for (const p of OTHERS) assert.equal(policy(on, p), policy(off, p), p);
});

test("on: a page read of the provider is allowed on /make/ and blocked on /account/", async () => {
  const origin = `http://${PROD_HOST}:${site.port}`;
  const { context, page, log } = await openPage(browser, { siteOrigin: origin });
  const read = () => page.evaluate((u) => fetch(u).then((r) => r.status, () => "blocked"), `${GOOGLE}/v4/synthetic`);
  await page.goto(`${origin}/make/`);
  assert.equal(await read(), 200);
  await page.goto(`${origin}/account/`);
  assert.equal(await read(), "blocked");
  assert.equal(log.filter((r) => r.origin === GOOGLE).length, 1);
  await context.close();
});
