// REL-001 (#21): one API-base resolver. Off localhost the API is the
// build-time `site.api_base` and `?api=` is ignored; on localhost `?api=`
// still works for development.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, openPage, serveSite, settle, mockApi, PROD_HOST, ROOT } from "./lib/harness.mjs";
import { installWallet } from "./lib/wallet-stub.mjs";

const PROD_API = "https://api.generatedart.com";
const EVIL = "https://other.example";
const EVIL_HOST = new URL(EVIL).hostname;
const isLocalDefault = (u) => { const x = new URL(u); return x.hostname === "localhost" || x.port === "8787"; };

// Every route the issue lists, plus the 404 fallback.
const ROUTES = [
  "/connect/", "/dashboard/projects/", "/studio/?project=1", "/briefs/", "/briefs/new/",
  "/briefs/show/?id=1", "/dashboard/profile/", "/datasets/", "/datasets/detail/?slug=x",
  "/explore/", "/galleries/", "/galleries/new/", "/galleries/edit/?slug=x",
  "/galleries/show/?slug=x", "/mint/?project=1", "/models/", "/models/detail/?slug=x",
  "/p/?id=1", "/search/?q=x", "/t/?project=1&token=1", "/wallet/", "/@ga-curator/",
  "/feed/", "/make/", "/no-such-page/",
];

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });

const prodOrigin = () => `http://${PROD_HOST}:${site.port}`;
const signInApi = mockApi({
  "POST /v1/auth/siwe/nonce": { json: { nonce: "n0nceForTest1234" } },
  "POST /v1/auth/siwe/verify": { json: { user: { id: 1, address: "0x0", handle: "t", bio: null, avatar_url: null } } },
});

test("production host: /connect/ sign-in posts the nonce to site.api_base, never localhost", async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: prodOrigin(), api: signInApi });
  await installWallet(page);
  await page.goto(`${prodOrigin()}/connect/`);
  await settle(page);
  await page.click("#ga-connect-btn");
  await page.waitForFunction(() => window.__walletCalls.includes("personal_sign"), null, { timeout: 5000 });
  await settle(page, 300);
  const nonce = log.find((r) => r.path === "/v1/auth/siwe/nonce");
  assert.ok(nonce, "nonce request was sent");
  assert.equal(nonce.origin, PROD_API);
  assert.ok(log.find((r) => r.path === "/v1/auth/siwe/verify" && r.origin === PROD_API), "verify sent to the API");
  assert.deepEqual(log.filter((r) => isLocalDefault(r.url)), []);
  assert.equal(await page.locator("#ga-api-base").count(), 0);
  assert.equal(await page.getByText("Override with").count(), 0);
  await context.close();
});

test("production host: /dashboard/projects/ asks /v1/me of site.api_base", async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: prodOrigin() });
  await page.goto(`${prodOrigin()}/dashboard/projects/`);
  await settle(page, 800);
  const me = log.filter((r) => r.path === "/v1/me");
  assert.ok(me.length > 0, "GET /v1/me was sent");
  assert.ok(me.every((r) => r.origin === PROD_API), JSON.stringify(me.map((r) => r.origin)));
  assert.deepEqual(log.filter((r) => isLocalDefault(r.url)), []);
  await context.close();
});

for (const route of ROUTES) {
  test(`production host: ${route} ignores ?api=`, async () => {
    const { context, page, log } = await openPage(browser, { siteOrigin: prodOrigin() });
    const sep = route.includes("?") ? "&" : "?";
    await page.goto(`${prodOrigin()}${route}${sep}api=${encodeURIComponent(EVIL)}`);
    await settle(page, 600);
    assert.deepEqual(log.filter((r) => new URL(r.url).hostname === EVIL_HOST).map((r) => r.url), []);
    assert.equal(await page.evaluate(() => window.GA_API_BASE), PROD_API);
    const apiCalls = log.filter((r) => r.path.startsWith("/v1/"));
    assert.ok(apiCalls.every((r) => r.origin === PROD_API), `API calls to: ${[...new Set(apiCalls.map((r) => r.origin))]}`);
    await context.close();
  });
}

test("GAAuth.connect refuses any base other than the resolved one before touching the wallet", async () => {
  const { context, page, log } = await openPage(browser, { siteOrigin: prodOrigin(), api: signInApi });
  await installWallet(page);
  await page.goto(`${prodOrigin()}/connect/`);
  await page.waitForFunction(() => !!window.GAAuth);
  const err = await page.evaluate((evil) => window.GAAuth.connect({ apiBase: evil }).then(() => "resolved", (e) => e.message), EVIL);
  assert.equal(err, "api_base_not_allowed");
  assert.deepEqual(await page.evaluate(() => window.__walletCalls), []);
  assert.deepEqual(log.filter((r) => r.path.startsWith("/v1/auth/")), []);
  await context.close();
});

test("localhost: ?api= is honoured, and the default is http://localhost:8787", async () => {
  const local = `http://localhost:${site.port}`;
  for (const [query, expected] of [["?api=http://127.0.0.1:8799", "http://127.0.0.1:8799"], ["", "http://localhost:8787"]]) {
    const { context, page, log } = await openPage(browser, { siteOrigin: local });
    await page.goto(`${local}/dashboard/projects/${query}`);
    await settle(page, 800);
    assert.equal(await page.evaluate(() => window.GA_API_BASE), expected);
    const me = log.filter((r) => r.path === "/v1/me");
    assert.ok(me.length > 0 && me.every((r) => r.origin === expected), JSON.stringify(me.map((r) => r.origin)));
    await context.close();
  }
});

test("one source of truth: a build with another api_base sends sign-in there", { timeout: 120_000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), "ga-site-"));
  const cfg = join(tmp, "_config.staging.yml");
  writeFileSync(cfg, 'api_base: "https://api.staging.example"\n');
  const dest = join(tmp, "site");
  execFileSync("bundle", ["exec", "jekyll", "build", "-q", "--config", `_config.yml,${cfg}`, "-d", dest], { cwd: ROOT, stdio: "inherit" });
  const staging = await serveSite(dest);
  try {
    const origin = `http://${PROD_HOST}:${staging.port}`;
    const { context, page, log } = await openPage(browser, { siteOrigin: origin, api: signInApi });
    await installWallet(page);
    await page.goto(`${origin}/connect/?api=${encodeURIComponent(EVIL)}`);
    await settle(page);
    await page.click("#ga-connect-btn");
    await page.waitForFunction(() => window.__walletCalls.includes("personal_sign"), null, { timeout: 5000 });
    const nonce = log.find((r) => r.path === "/v1/auth/siwe/nonce");
    assert.equal(nonce?.origin, "https://api.staging.example");
    await context.close();
  } finally {
    await staging.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
