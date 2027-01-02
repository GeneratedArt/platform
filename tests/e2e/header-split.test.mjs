// REL-107 (#49): "Sign in" opens /account/ on consumer and shared pages;
// makers keep wallet sign-in at /connect/; a consumer member sees "Your
// pieces" and "Orders". Sessions are mocked; nothing real is signed in.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launch, openPage, serveSite, mockApi, settle, PROD_HOST, SITE_DIR } from "./lib/harness.mjs";

const member = { status: 200, json: { account: { id: "acc_synthetic", kind: "member" }, session: { expires_at: "2027-01-01T00:00:00Z" }, has_email: true } };
const guest = { status: 200, json: { account: { id: "acc_guest", kind: "guest" }, session: { expires_at: "2027-01-01T00:00:00Z" }, has_email: false } };
const unauth = { status: 401, json: { error: "unauthenticated" } };
const maker = { status: 200, json: { user: { id: 7, address: "0x0", handle: "synthetic-maker", bio: null, avatar_url: null } } };

let browser, site;
before(async () => { site = await serveSite(); browser = await launch(); });
after(async () => { await browser?.close(); await site?.close(); });
const origin = () => `http://${PROD_HOST}:${site.port}`;
const built = (p) => readFileSync(join(SITE_DIR, p, "index.html"), "utf8");
const accountLink = (html) => html.match(/<a [^>]*data-ga-account[^>]*>[^<]*<\/a>/)?.[0] || "";

test("build: consumer and shared pages link Account to /account/; artists' pages link Artist sign-in to /connect/", () => {
  // The landing page has no site header; its HUD nav carries the link.
  assert.match(built(""), /<nav class="gl-chip gl-hudnav"[\s\S]*?<a href="\/account\/">Account<\/a>/);
  for (const p of ["make", "privacy", "moments", "explore", "models", "models/detail"]) {
    const a = accountLink(built(p));
    assert.match(a, /href="\/account\/"/, p);
    assert.match(a, />Account</, p);
  }
  for (const p of ["models/mine", "dashboard", "datasets", "connect"]) {
    const a = accountLink(built(p));
    assert.match(a, /href="\/connect\/"/, p);
    assert.match(a, />Artist sign-in</, p);
  }
  assert.match(built("make"), /data-ga-section="consumer"/);
  assert.match(built("models/mine"), /data-ga-section="maker"/);
  assert.match(built("privacy"), /data-ga-section="shared"/);
});

test("link crawl: consumer pages have no /connect/ link outside the footer's For artists column", () => {
  for (const p of ["", "moments", "make", "make/how", "objects", "orders", "verify", "privacy"]) {
    const html = built(p).replace(/<footer[\s\S]*<\/footer>/, "");
    assert.doesNotMatch(html, /href="\/connect\/"/, p || "/");
  }
});

for (const width of [1440, 390, 320]) {
  test(`member on /make/ at ${width}: Your pieces and Orders, reachable by keyboard; no /v1/me`, async () => {
    const { context, page, log } = await openPage(browser, { siteOrigin: origin(), viewport: { width, height: 900 }, hasTouch: width < 600, api: mockApi({ "GET /v1/session": member }) });
    await page.goto(origin() + "/make/");
    await page.waitForFunction(() => document.body.dataset.gaSignedIn === "member");
    if (width >= 600) {
      const links = page.locator("[data-ga-member] a");
      assert.deepEqual(await links.allTextContents(), ["Your pieces", "Orders"]);
      assert.deepEqual(await links.evaluateAll((as) => as.map((a) => a.getAttribute("href"))), ["/pieces/", "/orders/"]);
      assert.equal(await page.locator("[data-ga-account]").textContent(), "Account");
    } else {
      assert.equal(await page.locator("[data-ga-member]").isVisible(), false);
      await page.focus("[data-ga-menu]");
      await page.keyboard.press("Enter");
      const drawer = page.locator("[data-ga-member-drawer]");
      await assert.doesNotReject(drawer.waitFor({ state: "visible" }));
      const texts = await drawer.locator("a").allTextContents();
      assert.deepEqual(texts.slice(0, 2), ["Your pieces", "Orders"]);
      // Tab forward from the menu button reaches "Your pieces".
      let reached = false;
      for (let i = 0; i < 40 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await page.evaluate(() => document.activeElement?.textContent === "Your pieces");
      }
      assert.ok(reached, "Your pieces reachable by Tab");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "no sideways scroll");
    }
    assert.equal(log.filter((r) => r.path === "/v1/me").length, 0);
    // One read on load: the header and S06's draft (#243, Keep key binding) share it (lib/sessionRead.ts).
    assert.equal(log.filter((r) => r.path === "/v1/session").length, 1);
    await context.close();
  });
}

for (const [name, reply] of [["guest", guest], ["401", unauth]]) {
  test(`${name} on /make/: Account leads to /account/ with next, and no member links`, async () => {
    const { context, page } = await openPage(browser, { siteOrigin: origin(), api: mockApi({ "GET /v1/session": reply }) });
    await page.goto(origin() + "/make/?x=1#y");
    await settle(page);
    const a = page.locator("[data-ga-account]");
    assert.equal(await a.textContent(), "Account");
    assert.equal(await a.getAttribute("href"), "/account/?return_to=%2Fmake%2F");
    assert.equal(await page.locator("[data-ga-member] a").count(), 0);
    assert.equal(await page.locator("[data-ga-member-drawer] a").count(), 0);
    await context.close();
  });
}

test("/make/ header settles in under a second with ga-auth.js blocked, without asking for it", async () => {
  const { context, page, siteLog } = await openPage(browser, { siteOrigin: origin(), api: mockApi({ "GET /v1/session": member }) });
  await page.route("**/assets/js/ga-auth.js", (r) => r.abort());
  const t0 = Date.now();
  await page.goto(origin() + "/make/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.dataset.gaSignedIn === "member", null, { timeout: 1000 });
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(siteLog.filter((r) => r.path === "/assets/js/ga-auth.js").length, 0);
  await context.close();
});

test("maker session only: /dashboard/ shows @handle Dashboard →; /make/ shows Account", async () => {
  const api = mockApi({ "GET /v1/me": maker });
  const { context, page, log } = await openPage(browser, { siteOrigin: origin(), api });
  await page.goto(origin() + "/dashboard/");
  await page.waitForFunction(() => document.body.dataset.gaSignedIn === "maker");
  const slot = page.locator("[data-ga-account]");
  assert.equal(await slot.getAttribute("href"), "/dashboard/");
  assert.match(await slot.textContent(), /@synthetic-maker\s*Dashboard →/);
  assert.equal(log.filter((r) => r.path === "/v1/session").length, 0, "maker pages do not read the consumer session");
  await page.goto(origin() + "/make/");
  await settle(page);
  assert.equal(await page.locator("[data-ga-account]").textContent(), "Account");
  await context.close();
});

test("member signs out from the drawer: POST /v1/session/logout, signed-out header, status announced", async () => {
  let out = false;
  const api = (url, method) => {
    if (method === "POST" && url.pathname === "/v1/session/logout") { out = true; return { status: 204, json: {} }; }
    if (url.pathname === "/v1/session") return out ? unauth : member;
    return mockApi()(url, method);
  };
  const { context, page, log } = await openPage(browser, { siteOrigin: origin(), viewport: { width: 390, height: 844 }, hasTouch: true, api });
  await page.goto(origin() + "/orders/");
  await page.waitForFunction(() => document.body.dataset.gaSignedIn === "member");
  await page.click("[data-ga-menu]");
  // Under a loaded runner the drawer can still be opening: wait for the
  // button itself, then for each outcome, rather than reading at once.
  const signOut = page.locator("[data-ga-member-drawer] button");
  await signOut.waitFor({ state: "visible" });
  await signOut.click();
  await page.waitForFunction(() => !document.body.dataset.gaSignedIn);
  await page.waitForFunction(() => document.querySelector("[data-ga-account]")?.textContent === "Account");
  await page.waitForFunction(() => /Signed out/.test(document.getElementById("ga-status")?.textContent || ""));
  const post = log.find((r) => r.method === "POST" && r.path === "/v1/session/logout");
  assert.ok(post && post.headers.origin, "logout carries Origin");
  await context.close();
});

// #49: the session ending on /account/ (its own button, or the header's menu) redraws both the
// page and the header, through "ga:signed-out" (lib/accountSlot.ts signedOut()).
function accountApi(logout) {
  let out = false;
  return (url, method) => {
    if (method === "POST" && url.pathname === "/v1/session/logout") { const r = logout(); if (r.status === 204) out = true; return r; }
    if (url.pathname === "/v1/session") return out ? unauth : member;
    if (url.pathname === "/v1/pieces") return { status: 200, json: { pieces: [] } };
    if (url.pathname === "/v1/drafts/current") return { status: 404, json: { error: "not_found" } };
    if (url.pathname === "/v1/auth/passkeys") return { status: 200, json: { passkeys: [] } };
    return mockApi()(url, method);
  };
}
async function openAccount(logout, viewport = { width: 1440, height: 900 }) {
  const o = await openPage(browser, { siteOrigin: origin(), viewport, api: accountApi(logout) });
  await o.page.goto(origin() + "/account/");
  await o.page.waitForFunction(() => document.body.dataset.gaSignedIn === "member");
  await o.page.locator("[data-account-signout]").waitFor({ state: "visible" });
  return o;
}
async function assertSignedOut(page) {
  await page.waitForFunction(() => !document.body.dataset.gaSignedIn, null, { timeout: 3000 });
  assert.equal(await page.locator("[data-ga-account]").textContent(), "Account");
  assert.equal(await page.locator("[data-ga-member] a").count(), 0, "no member links left in the header");
  assert.equal(await page.locator("[data-account-signout]").count(), 0, "the account is no longer shown");
  assert.equal(await page.locator("main input[type=email]").count(), 1, "the page offers sign-in");
}

test("member signs out on /account/: the header turns to the signed-out Account as well, with no member links", async () => {
  const { context, page } = await openAccount(() => ({ status: 204, json: {} }));
  await page.locator("[data-account-signout]").click();
  await assertSignedOut(page);
  await page.waitForFunction(() => document.querySelector("[data-account-status]")?.textContent === "Signed out.", null, { timeout: 3000 });
  await context.close();
});

test("member signs out from the menu while on /account/: the page goes back to sign-in too", async () => {
  const { context, page } = await openAccount(() => ({ status: 204, json: {} }), { width: 390, height: 844 });
  await page.locator("[data-ga-menu]").click();
  await page.locator(".ga-drawer-btn", { hasText: "Sign out" }).click();
  await assertSignedOut(page);
  await context.close();
});

test("a sign-out that fails on /account/ is not reported as done: still signed in, said so, and a retry works", async () => {
  let n = 0;
  const { context, page } = await openAccount(() => (n++ ? { status: 204, json: {} } : { status: 503, json: { error: "unavailable" } }));
  await page.locator("[data-account-signout]").click();
  await page.waitForFunction(() => /still signed in/.test(document.querySelector("[data-account-status]")?.textContent || ""));
  assert.equal(await page.evaluate(() => document.body.dataset.gaSignedIn), "member");
  assert.equal(await page.locator("[data-account-signout]").count(), 1);
  await page.locator("[data-account-signout]").click();
  await assertSignedOut(page);
  await context.close();
});
