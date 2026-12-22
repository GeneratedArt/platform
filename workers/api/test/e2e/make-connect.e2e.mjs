// REL-205 (#72) / REL-608b (#74) on the real /make/ shell (S03, REL-106 #48): the connect panel
// mounted at #gk-panel-wear exactly as docs/contracts/connect-make.md says, served from the Jekyll
// build (`bundle exec jekyll build` after `npm run build:make`). Real Chromium; the real Worker in
// process; Google's authorise page, token endpoint and health.googleapis.com are synthetic stand-ins
// fed from test/fixtures/google-health (REL-204 #71). Leak checks use the REL-510a scanner (S02).
// Synthetic data only.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { connectHarness, siteReady, API, KEY } from "../helpers/connect-browser.mjs";
import { loadModule, caller, ORIGIN } from "../helpers/app.mjs";
import { apiDir } from "../helpers/d1.mjs";
import { scan } from "../leak/scan.mjs";

let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch { /* skipped below */ }

const FX = join(apiDir, "test/fixtures/google-health");
const fx = (f) => readFileSync(join(FX, f), "utf8");
const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
];
// The fixtures describe late March 2027; the page clock is pinned there so nothing reads as stale.
const FIXTURE_NOW = new Date("2027-03-28T12:00:00Z"); // newest fixture point: 2027-03-28T05:30Z

if (!playwright) {
  test("make-connect e2e", { skip: "playwright not installed" }, () => {});
} else if (!siteReady()) {
  test("make-connect e2e", { skip: "_site/make/ without the connect mount: run `npm run build:make` then `bundle exec jekyll build`" }, () => {});
} else {
  let chromium;
  before(async () => { chromium = await playwright[process.env.GA_BROWSER || "chromium"].launch(); }); // GA_BROWSER=webkit in connect.yml's WebKit job
  after(async () => { await chromium?.close(); });
  const google = { GOOGLE_HEALTH_CLIENT_ID: "synthetic-client.apps.example", GOOGLE_HEALTH_CLIENT_SECRET: "synthetic-secret" };
  const h = await connectHarness(() => chromium, {}, { site: true });
  const { connectApp, mockProvider, inviteCodeHash, envFor, visitor, open, waitState, rows, goViaProvider, enterConnect } = h;
  const { googleHealth } = await loadModule("src/connect/providers/googleHealth.ts", "make-connect-google");

  /** Google stand-ins: token and revoke for the Worker, the authorise page and the v4 API for the browser. */
  function googleStandIns({ grantedScopes = GOOGLE_SCOPES } = {}) {
    const calls = { token: [], revoke: [], api: [], authorize: [] };
    const TOKEN = "ya29.synthetic-" + randomBytes(6).toString("hex");
    const serverFetch = async (url, init = {}) => {
      const u = String(url);
      if (u === "https://oauth2.googleapis.com/token") {
        calls.token.push(String(init.body));
        return Response.json({ access_token: TOKEN, expires_in: 3599, token_type: "Bearer", scope: grantedScopes.join(" ") });
      }
      if (u === "https://oauth2.googleapis.com/revoke") { calls.revoke.push(String(init.body)); return new Response(null, { status: 200 }); }
      return new Response("unexpected", { status: 599 });
    };
    const app = connectApp({ providers: () => [googleHealth], fetch: serverFetch });
    const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS", vary: "origin" };
    const extra = async (route, url, req) => {
      if (url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth") {
        calls.authorize.push(url.search);
        const back = new URL(url.searchParams.get("redirect_uri"));
        back.searchParams.set("code", "synthetic-code-" + randomBytes(4).toString("hex"));
        back.searchParams.set("state", url.searchParams.get("state"));
        await route.fulfill({ status: 200, headers: { "content-type": "text/html" }, body: `<!doctype html><title>Synthetic Google consent</title><a id="allow" href="${back.href.replace(/&/g, "&amp;")}">Allow</a>` });
        return true;
      }
      if (url.origin === "https://health.googleapis.com") {
        if (req.method() === "OPTIONS") { await route.fulfill({ status: 204, headers: cors }); return true; }
        calls.api.push({ m: req.method(), p: url.pathname, auth: req.headers().authorization ?? null });
        const body = req.postData() ? JSON.parse(req.postData()) : null;
        let f = null;
        if (url.pathname.endsWith("/sleep/dataPoints")) f = "sleep-list.json";
        else if (url.pathname.endsWith("/exercise/dataPoints")) f = "exercise-list.json";
        else if (url.pathname.endsWith("/heart-rate/dataPoints:rollUp")) f = body?.pageToken ? "hr-rollup-night1-page2.json" : "hr-rollup-night1-page1.json";
        await route.fulfill(f ? { status: 200, headers: { ...cors, "content-type": "application/json" }, body: fx(f) } : { status: 404, headers: cors, body: "{}" });
        return true;
      }
      return false;
    };
    return { calls, TOKEN, handler: { fetch: (r, e, c) => app.fetch(r, e, c) }, extra };
  }

  const redeemInvite = async (env, page, provider) => {
    const code = "INVITE-" + randomBytes(4).toString("hex");
    env.CONSUMER_DB.raw.prepare("INSERT INTO connect_invites (id, provider, code_hash, created_at) VALUES (?, ?, ?, ?)").run(randomBytes(8).toString("hex"), provider, await inviteCodeHash(KEY, code), 1);
    await page.locator("[data-invite-code]").fill(code);
    await page.locator("[data-invite-submit]").click();
  };
  const dump = (env) => JSON.stringify(Object.fromEntries(
    env.CONSUMER_DB.raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all()
      .map(({ name }) => [name, env.CONSUMER_DB.raw.prepare(`SELECT * FROM "${name}"`).all()]),
  ));

  test("Google adapter, synthetic: invite → leaving → consent page → /make/ → account windows → shell picker → step 2; grant ended; no token or reading leaves the browser", async () => {
    const env = envFor(google);
    const v = await visitor(env, { consent: true });
    const g = googleStandIns();
    const { ctx, page, seen, redirects } = await open(env, v, { provider: "google_health", connectHandler: g.handler, extra: g.extra });
    await ctx.clock.setFixedTime(FIXTURE_NOW);
    const apiBodies = [];
    page.on("request", (r) => { if (r.url().startsWith(API) && r.postData()) apiBodies.push(r.postData()); });

    await page.goto("/make/");
    await enterConnect(page);
    await waitState(page, "invite");
    assert.equal(seen.some((x) => x.includes("/start")), false, "no /start before an invite is redeemed");
    await redeemInvite(env, page, "google_health");
    await waitState(page, "leaving");
    assert.match(await page.locator("#gk-panel-wear").textContent(), /We ask for read access to one window\. Your browser reads it directly; we do not store a token or the data\./, "statement from _data/ga_copy.yml via data-copy-connect");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.hostname === "accounts.google.com");
    const auth = new URLSearchParams(g.calls.authorize[0]);
    assert.deepEqual(auth.get("scope").split(" ").sort(), [...GOOGLE_SCOPES].sort(), "exactly the three D1 scopes");
    assert.equal(auth.get("access_type"), "online");
    assert.equal(auth.get("code_challenge_method"), "S256");
    await page.locator("#allow").click();
    await page.waitForURL(`${ORIGIN}/make/`);
    await waitState(page, "windows");
    assert.equal(new URL(page.url()).search, "", "the connect parameter is removed");
    assert.equal(await page.locator('button[data-path="connect"]').getAttribute("aria-pressed"), "true", "the shell reopened the Connect path");
    assert.equal(g.calls.token.length, 1, "one code exchange");
    assert.ok(g.calls.api.length >= 2 && g.calls.api.every((c) => c.auth === `Bearer ${g.TOKEN}`), "the browser reads Google directly with the one-shot token");

    await page.locator("[data-path-panel=connect] input[type=radio]").first().check();
    await page.locator("[data-path-panel=connect]").getByRole("button", { name: "Make the artwork" }).click();
    await waitState(page, "done");
    // The shell's own picker (REL-206) receives the series, as it does for an import.
    const shellPicker = page.locator("[data-connect-picker-host]");
    await shellPicker.locator("[data-picker-heading]").waitFor();
    await shellPicker.locator("input[type=radio]").first().check();
    await shellPicker.getByRole("button", { name: "Make the artwork" }).click();
    await page.locator('[data-step="2"]').waitFor({ state: "visible" });

    for (let i = 0; i < 40 && rows(env)[0]?.status !== "revoked"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([rows(env)[0].status, rows(env)[0].revoke_reason], ["revoked", "after_import"]);
    assert.equal(g.calls.revoke.length, 1, "the grant is revoked at Google once");
    assert.ok(redirects.some(([s, loc]) => s === 302 && loc.startsWith("https://accounts.google.com/")));

    // Nothing the provider returned, and not the token, reaches our API, D1 or storage.
    const hr = JSON.parse(fx("hr-rollup-night1-page1.json"));
    const firstBpm = JSON.stringify(hr).match(/"(?:beatsPerMinute|bpm|value)[^"]*":\s*([0-9.]+)/)?.[1];
    const sentToUs = apiBodies.join("\n");
    assert.ok(!sentToUs.includes(g.TOKEN.slice(6)) || /after_import/.test(sentToUs), "the token goes back only in the after_import revoke body");
    assert.ok(!dump(env).includes(g.TOKEN), "no table holds the token");
    if (firstBpm) assert.ok(!sentToUs.includes(`"${firstBpm}"`), "no reading is sent to our API");
    const stored = await page.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie }));
    assert.ok(!stored.includes(g.TOKEN), "no token in storage");
    assert.deepEqual(scan([{ name: "api request bodies", kind: "http_out", content: sentToUs }, { name: "consumer d1", kind: "d1_dump", content: dump(env) }]), []);
    await ctx.close();
  });

  test("mock: Disconnect from the window list on /make/, then reconnect, read and continue", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const app = connectApp({ providers: () => [mockProvider] });
    const { ctx, page } = await open(env, v, { connectHandler: { fetch: (r, e, c) => app.fetch(r, e, c) } });
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    await page.locator("[data-connect-disconnect]").click();
    await waitState(page, "disconnected");
    await page.waitForFunction(() => document.activeElement?.matches('button[data-path="connect"]'));
    assert.deepEqual([rows(env)[0].status, rows(env)[0].revoke_reason, rows(env)[0].pieces_choice], ["revoked", "user_disconnect", "keep"]);
    // Reconnect: Connect card again (the panel stays mounted), through the provider, and on.
    await page.reload();
    await goViaProvider(page, "granted");
    await waitState(page, "windows");
    await page.locator("[data-path-panel=connect] input[type=radio]").first().check();
    await page.locator("[data-path-panel=connect]").getByRole("button", { name: "Make the artwork" }).click();
    await waitState(page, "done");
    // S03 #201 (afb8389): a read with one readable window is the choice, so the shell goes on to step 2
    // without a second picker and step 1 shows the window as the visitor's own ([data-own-chosen]).
    await page.locator('[data-step="2"]').waitFor({ state: "visible" });
    assert.match(await page.locator("[data-own-chosen]").textContent(), /from your account, read in this browser/);
    assert.equal(rows(env).length, 2, "a new attempt for the reconnect");
    await ctx.close();
  });

  test("mock: a 429 while listing → Try again relists with the same one-shot token → the windows; no new grant or token exchange", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const app = connectApp({ providers: () => [mockProvider] });
    let lists = 0;
    const handler = {
      fetch: async (r, e, c) => {
        if (/\/provider\/windows\/?$/.test(new URL(r.url).pathname) && r.method === "GET" && lists++ === 0) {
          return Response.json({ error: "rate_limited" }, { status: 429, headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" } });
        }
        return app.fetch(r, e, c);
      },
    };
    const { ctx, page, seen } = await open(env, v, { connectHandler: handler });
    await goViaProvider(page, "granted");
    await waitState(page, "error");
    assert.equal(await page.locator("[data-connect-heading]").textContent(), "The windows could not be read.");
    const starts = seen.filter((x) => x.includes("/start")).length;
    const tokens = seen.filter((x) => /\/token$/.test(x)).length;
    await page.locator("[data-try-again]").click();
    await waitState(page, "windows");
    assert.equal(lists, 2, "one retry of the list");
    assert.equal(seen.filter((x) => x.includes("/start")).length, starts, "no new grant");
    assert.equal(seen.filter((x) => /\/token$/.test(x)).length, tokens, "no new token exchange");
    assert.equal(rows(env)[0].status, "granted");
    await ctx.close();
  });

  /** Withdraws the visitor's make_artwork consent through the Worker, as /account/ does in another tab. */
  async function withdrawConsent(env, v) {
    const call = caller(h.worker, env);
    const cookie = `__Host-ga_c=${v.token}`;
    const list = (await call("GET", "/v1/consents", { cookie, origin: null })).json;
    const given = list.consents.find((c) => c.purpose === "make_artwork" && c.state === "given");
    assert.ok(given, "precondition: a given make_artwork consent");
    const r = await call("POST", `/v1/consents/${given.id}/withdraw`, { cookie, body: {} });
    assert.ok(r.status === 200 || r.status === 201, `withdraw: ${r.status} ${r.text}`);
  }

  test("consent withdrawn while at the provider: no token is exchanged and nothing is read; the panel asks again, and agreeing again connects", async () => {
    const env = envFor();
    const v = await visitor(env, { consent: true });
    const app = connectApp({ providers: () => [mockProvider] });
    const { ctx, page, seen } = await open(env, v, { connectHandler: { fetch: (r, e, c) => app.fetch(r, e, c) } });
    await page.goto("/make/");
    await enterConnect(page);
    await waitState(page, "leaving");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await withdrawConsent(env, v);
    await page.getByRole("link", { name: "granted", exact: true }).click();
    await waitState(page, "consent");
    assert.match(await page.locator("[data-path-panel=connect]").textContent(), /Your consent was withdrawn, so nothing was read\./);
    assert.equal(rows(env).length, 1);
    assert.notEqual(rows(env)[0].status, "granted", "the code was never exchanged");
    assert.equal(rows(env)[0].granted_at, null);
    assert.deepEqual(seen.filter((x) => /\/provider\/windows/.test(x)), [], "nothing was read");
    assert.equal(await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage })).then((x) => /mt\./.test(x)), false, "no token in storage");
    // Agree again → leaving → provider → windows, with a new attempt.
    await page.locator("[data-path-panel=connect] input[type=checkbox]").check();
    await page.locator("[data-consent-agree]").click();
    await waitState(page, "leaving");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "granted", exact: true }).click();
    await waitState(page, "windows");
    assert.equal(rows(env).length, 2, "a fresh attempt after the new consent");
    assert.equal(rows(env)[1].status, "granted");
    assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM consent_events WHERE event_type = 'withdrawn'").get().n, 1);
    await ctx.close();
  });

  for (const fault of ["provider error", "token request lost"]) {
    test(`retry after the return (${fault}): Try again starts one fresh attempt from the consent already given and reaches the windows`, async () => {
      const env = envFor();
      const v = await visitor(env, { consent: true });
      const app = connectApp({ providers: () => [mockProvider] });
      const { ctx, page, seen } = await open(env, v, { connectHandler: { fetch: (r, e, c) => app.fetch(r, e, c) } });
      let dropped = 0;
      // The first token request never reaches the Worker (the connection resets on the way).
      if (fault === "token request lost") await page.route("**/v1/connect/mock/token", (route) => (dropped++ === 0 ? route.abort("connectionreset") : route.fallback()));
      await goViaProvider(page, fault === "provider error" ? "error" : "granted");
      await waitState(page, "error");
      assert.equal(await page.locator("[data-connect-heading]").textContent(), "The connection did not work.");
      assert.deepEqual(seen.filter((x) => /\/provider\/windows/.test(x)), [], "nothing was read");
      assert.notEqual(rows(env)[0].status, "granted");
      await page.locator("[data-path-panel=connect]").getByRole("button", { name: "Try again" }).click();
      // Consent is still given, so Try again goes straight to the leaving screen.
      await enterConnect(page);
      await waitState(page, "leaving");
      await page.locator("[data-leaving-continue]").click();
      await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
      await page.getByRole("link", { name: "granted", exact: true }).click();
      await waitState(page, "windows");
      assert.equal(rows(env).length, 2, "exactly one new attempt");
      assert.equal(rows(env).filter((r) => r.status === "granted").length, 1);
      await ctx.close();
    });
  }

  test("320 px: the mounted panel and the shell fit without horizontal scroll at every step of the mock journey", async () => {
    const env = envFor();
    const v = await visitor(env);
    const { ctx, page } = await open(env, v, { width: 320, touch: true });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.goto("/make/");
    await enterConnect(page);
    await waitState(page, "consent");
    assert.equal(await overflow(), 0, "consent");
    await page.locator("[data-path-panel=connect] input[type=checkbox]").check();
    await page.locator("[data-path-panel=connect]").getByRole("button", { name: "Agree and continue" }).click();
    await waitState(page, "leaving");
    assert.equal(await overflow(), 0, "leaving");
    await page.locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.pathname.endsWith("/mock/provider/authorize"));
    await page.getByRole("link", { name: "granted", exact: true }).click();
    await page.waitForURL(`${ORIGIN}/make/`);
    await waitState(page, "windows");
    assert.equal(await overflow(), 0, "windows");
    for (const b of await page.locator("[data-path-panel=connect] button, [data-path-panel=connect] a.ga-btn").all()) {
      if (!(await b.isVisible())) continue;
      const box = await b.boundingBox();
      assert.ok(box.height >= 44, `control at least 44 px high: ${await b.textContent()} (${box.height})`);
    }
    await ctx.close();
  });
}
