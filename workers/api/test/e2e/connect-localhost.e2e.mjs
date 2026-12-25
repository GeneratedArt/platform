// REL-207 (#73) × REL-608b (#74): the connections page against a Worker served over HTTPS on
// loopback, with NO request interception. The browser keeps and sends its own session cookie.
//
// The other connect specs (connections, connect-make, slice-b, make-connect) route every
// request inside the browser. In WebKit, Playwright hands those routed requests over without
// the Cookie header, so the harness attaches ctx.cookies() itself (GA_BROWSER=webkit only).
// That coverage is labelled "routed, cookie attached by the harness" in connect.yml. This
// file is the counterpart where the cookie path is the browser's own.
//
// Topology, as in production: the site and the API are two origins of one site.
//   site  https://127.0.0.2:<a>  the Jekyll build (_site), ga-api-base meta set to the API
//   api   https://127.0.0.2:<b>  the Worker bundle in-process (makeEnv: SQLite D1, KV shims)
// ga-boot.js ignores the meta only on "localhost" and "127.0.0.1", so 127.0.0.2 uses the
// meta, which is what a build with another `api_base` would print. The certificate is
// self-signed for IP 127.0.0.2, made per run with openssl, and the context sets
// ignoreHTTPSErrors. __Host-ga_c needs Secure, hence HTTPS.
//
// Synthetic only: each context gets its own guest session from POST /v1/session/guest
// (TURNSTILE_MOCK), the make_artwork consent through the real endpoint, and the built-in
// mock provider (CONNECT_MOCK=1). Nothing is seeded into the cookie jar.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { existsSync, readFileSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { join, extname } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { loadWorker, makeCtx } from "../helpers/app.mjs";
import { makeEnv } from "../helpers/env.mjs";
import { apiDir } from "../helpers/d1.mjs";

const SITE = join(apiDir, "..", "..", "_site");
const HOST = "127.0.0.2";
const COOKIE = "__Host-ga_c";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".map": "application/json", ".json": "application/json", ".woff2": "font/woff2" };
const BROWSER = process.env.GA_BROWSER || "chromium";

let pw = null;
try { pw = createRequire(import.meta.url)("playwright"); } catch {}
let tls = null;
const certDir = mkdtempSync(join(tmpdir(), "ga-loopback-"));
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${HOST}`,
    "-addext", `subjectAltName=IP:${HOST}`, "-keyout", join(certDir, "k.pem"), "-out", join(certDir, "c.pem")], { stdio: "ignore" });
  tls = { key: readFileSync(join(certDir, "k.pem")), cert: readFileSync(join(certDir, "c.pem")) };
} catch {}

const skip = !pw ? "playwright not installed"
  : !tls ? "openssl not available for the loopback certificate"
  : !existsSync(join(SITE, "account", "connections", "index.html")) ? "_site/account/connections missing: run `bundle exec jekyll build`"
  : null;

if (skip) {
  test("connect on loopback HTTPS", { skip }, () => {});
  rmSync(certDir, { recursive: true, force: true });
} else {
  const worker = await loadWorker();
  let browser, siteSrv, apiSrv, SITE_ORIGIN, API_ORIGIN, env;
  /** Every request the API server received: path, and whether it carried the session cookie. */
  let apiLog = [];

  const listen = (srv) => new Promise((r) => srv.listen(0, HOST, () => r(`https://${HOST}:${srv.address().port}`)));
  const readBody = (req) => new Promise((r) => { const b = []; req.on("data", (c) => b.push(c)); req.on("end", () => r(Buffer.concat(b))); });

  before(async () => {
    browser = await pw[BROWSER].launch();
    siteSrv = createServer(tls, (req, res) => {
      const url = new URL(req.url, SITE_ORIGIN);
      let p = join(SITE, decodeURIComponent(url.pathname));
      if (existsSync(p) && statSync(p).isDirectory()) p = join(p, "index.html");
      if (!p.startsWith(SITE) || !existsSync(p)) { res.writeHead(404).end("not found"); return; }
      let body = readFileSync(p);
      // The build-time API base (site.api_base) for this run: what a build with another api_base prints.
      if (p.endsWith(".html")) body = Buffer.from(body.toString("utf8").replace(/(<meta name="ga-api-base" content=")[^"]*(")/, `$1${API_ORIGIN}$2`));
      res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" }).end(body);
    });
    apiSrv = createServer(tls, async (req, res) => {
      const url = new URL(req.url, API_ORIGIN);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      headers.set("cf-connecting-ip", "203.0.113.9");
      const cookie = headers.get("cookie") ?? "";
      apiLog.push({ m: req.method, p: url.pathname, session: new RegExp(`(^|; )${COOKIE}=`).test(cookie) });
      const body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);
      const wctx = makeCtx();
      const r = await worker.fetch(new Request(url, { method: req.method, headers, body, redirect: "manual" }), env, wctx);
      await wctx.flush();
      const out = {};
      r.headers.forEach((v, k) => { if (k !== "set-cookie") out[k] = v; });
      const sc = r.headers.getSetCookie();
      if (sc.length) out["set-cookie"] = sc;
      res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
    });
    SITE_ORIGIN = await listen(siteSrv);
    API_ORIGIN = await listen(apiSrv);
  });
  after(async () => {
    await browser?.close();
    siteSrv?.close();
    apiSrv?.close();
    rmSync(certDir, { recursive: true, force: true });
  });

  const freshEnv = () => {
    apiLog = [];
    env = makeEnv({
      ALLOWED_ORIGINS: SITE_ORIGIN, TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
      CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_RETURN_ORIGIN: SITE_ORIGIN, CONNECT_CALLBACK_BASE: API_ORIGIN, CONNECT_MOCK: "1",
    });
    return env;
  };
  const context = () => browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
  /** What the page's own fetch (credentials: include) gets from the API. */
  const pageFetch = (page, method, path, body) => page.evaluate(async ([api, method, path, body]) => {
    const r = await fetch(api + path, { method, credentials: "include", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await r.json(); } catch {}
    return { status: r.status, json };
  }, [API_ORIGIN, method, path, body ?? null]);
  /** A guest session and the make_artwork consent, both through the page, so the browser stores the cookie from Set-Cookie. */
  async function signInAsGuest(page) {
    const g = await pageFetch(page, "POST", "/v1/session/guest", { turnstile_token: "mock-pass" });
    assert.ok([200, 201].includes(g.status), `guest session ${g.status}`);
    const t = await pageFetch(page, "GET", "/v1/consents/texts?locale=en");
    const text = t.json.texts.find((x) => x.purpose === "make_artwork");
    const c = await pageFetch(page, "POST", "/v1/consents", { purpose: "make_artwork", policy_version: t.json.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" });
    assert.equal(c.status, 201);
  }
  const sessionCookie = async (ctx) => (await ctx.cookies(API_ORIGIN)).find((c) => c.name === COOKIE);
  const mockRow = (page) => page.locator('[data-provider="mock"]');
  /** Everything the site page can keep, as one string: storage, cookies it can read, IndexedDB names, caches, and the page text. */
  const kept = (page) => page.evaluate(async () => JSON.stringify({
    l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie,
    idb: indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [],
    caches: self.caches ? await caches.keys() : [],
    text: document.body.innerText,
  }));
  const holdsNone = async (page, values, where) => {
    const k = await kept(page);
    for (const v of values) assert.ok(!k.includes(v), `${where}: a grant-derived value is still in the browser`);
  };
  /** Connect / Connect again → the leaving notice → mock provider page → "granted" → back on /account/connections/?connect=returned. */
  async function connectThroughProvider(page) {
    await mockRow(page).locator("[data-reconnect]").click();
    await mockRow(page).locator("[data-leaving-continue]").click();
    await page.waitForURL((u) => u.origin === API_ORIGIN && u.pathname === "/v1/connect/mock/provider/authorize");
    await page.getByRole("link", { name: "granted", exact: true }).click();
    await page.waitForURL((u) => u.origin === SITE_ORIGIN && u.pathname === "/account/connections/" && u.searchParams.get("connect") === "returned");
    await page.locator("[data-connections-status]").filter({ hasText: "You are back from the provider" }).waitFor();
    // The one-shot token exchange that /make/ (S03's shell) makes on return, made here by the page itself
    // so this file does not load the /make/ bundle.
    const tok = await pageFetch(page, "POST", "/v1/connect/mock/token", {});
    assert.equal(tok.status, 200);
    assert.equal(typeof tok.json?.access_token, "string");
    await page.reload();
    await mockRow(page).locator("[data-disconnect]").waitFor();
    return tok.json.access_token;
  }
  const attempts = (accountId) => env.CONSUMER_DB.raw.prepare("SELECT status, revoke_reason, pieces_choice FROM connect_attempts WHERE account_id = ? ORDER BY created_at, rowid").all(accountId).map((r) => ({ ...r }));
  const accountOf = (cookieValue) => {
    // D1 keeps only SHA-256(token); find the session's account by hashing the browser's cookie value.
    const hash = require256(cookieValue);
    return env.CONSUMER_DB.raw.prepare("SELECT account_id FROM sessions WHERE id_hash = ?").get(hash)?.account_id ?? null;
  };

  test(`[${BROWSER}] signed out: no session cookie is sent, the page asks to sign in, and the API refuses (control)`, async () => {
    freshEnv();
    const ctx = await context();
    const page = await ctx.newPage();
    await page.goto(`${SITE_ORIGIN}/account/connections/`);
    await page.getByText("Sign in to see your connections.").waitFor();
    assert.equal(await sessionCookie(ctx), undefined);
    const del = await pageFetch(page, "DELETE", "/v1/connect/mock", { reason: "user_disconnect", pieces: "keep" });
    assert.equal(del.status, 401);
    const start = await page.goto(`${API_ORIGIN}/v1/connect/mock/start?return=connections`);
    assert.notEqual(start.status(), 302);
    assert.ok(!page.url().includes("/provider/authorize"), "no provider step without a session");
    assert.ok(apiLog.length >= 2 && apiLog.every((r) => !r.session), "no API request carried a session cookie");
    assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM connect_attempts").get().n, 0);
    await ctx.close();
  });

  test(`[${BROWSER}] browser-held session: connect, disconnect, repeat, connect again; a second visitor is isolated; nothing grant-derived stays in the browser; signing out ends access on the server`, async () => {
    freshEnv();
    const a = await context();
    const page = await a.newPage();
    await page.goto(`${SITE_ORIGIN}/account/connections/`);
    await page.getByText("Sign in to see your connections.").waitFor();
    await signInAsGuest(page);
    const ck = await sessionCookie(a);
    assert.ok(ck, "the browser stored the session cookie from the API's Set-Cookie");
    assert.deepEqual([ck.httpOnly, ck.secure, ck.sameSite, ck.path], [true, true, "Lax", "/"]);
    assert.equal(await page.evaluate(() => document.cookie.includes("ga_c")), false, "HttpOnly: not readable by the page");

    await page.reload();
    await mockRow(page).getByText("Not connected.").waitFor();
    apiLog = [];
    const firstToken = await connectThroughProvider(page);
    const viaBrowser = apiLog.filter((r) => r.m !== "OPTIONS" && ["/v1/connect", "/v1/connect/mock/start", "/v1/connect/mock/callback", "/v1/connect/mock/token"].includes(r.p));
    assert.ok(apiLog.some((r) => r.m === "OPTIONS"), "the token call is a real cross-origin request with a preflight");
    assert.ok(viaBrowser.length >= 4 && viaBrowser.every((r) => r.session), `the browser sent its own cookie on fetch and on navigation: ${JSON.stringify(viaBrowser)}`);

    const acct = accountOf(ck.value);
    assert.ok(acct);
    assert.deepEqual(attempts(acct).map((r) => r.status), ["granted"]);

    // Disconnect through the page (keep), then repeat it from the page: no second event.
    await mockRow(page).locator("[data-disconnect]").click();
    const dialog = page.locator('[data-disconnect-dialog="mock"]');
    assert.equal(await dialog.locator("input").count(), 0, "a guest with no piece has nothing to choose");
    await dialog.locator("[data-confirm]").click();
    await page.locator('[data-provider="mock"][data-kind="disconnected"]').waitFor();
    await holdsNone(page, [firstToken], "after disconnect");
    const oldRead = await page.evaluate(async ([api, t]) => (await fetch(api + "/v1/connect/mock/provider/windows", { headers: { authorization: `Bearer ${t}` } })).status, [API_ORIGIN, firstToken]);
    assert.equal(oldRead, 401, "the disconnected grant's token reads nothing");
    const again = await pageFetch(page, "DELETE", "/v1/connect/mock", { reason: "user_disconnect", pieces: "delete" });
    assert.equal(again.status, 200);
    assert.deepEqual([again.json.already_disconnected, again.json.choice_applied, again.json.consent_event_id], [true, "keep", null]);
    assert.equal(env.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM connection_events").get().n, 1);

    // A second visitor in its own context: its own cookie, nothing of the first visitor's.
    const b = await context();
    const pb = await b.newPage();
    await pb.goto(`${SITE_ORIGIN}/account/connections/`);
    await signInAsGuest(pb);
    const ckb = await sessionCookie(b);
    assert.ok(ckb && ckb.value !== ck.value);
    await pb.reload();
    await mockRow(pb).getByText("Not connected.").waitFor();
    const other = await pageFetch(pb, "DELETE", "/v1/connect/mock", { reason: "user_disconnect", pieces: "delete" });
    assert.deepEqual([other.status, other.json?.error], [404, "no_connection"]);
    assert.deepEqual(attempts(acct).map((r) => [r.status, r.pieces_choice]), [["revoked", "keep"]], "the first visitor's row is unchanged");
    await b.close();

    // Connect again from the disconnected row: a new attempt; the old one stays as it was.
    await page.goto(`${SITE_ORIGIN}/account/connections/`);
    const secondToken = await connectThroughProvider(page);
    assert.notEqual(secondToken, firstToken, "a new grant has a new token");
    assert.deepEqual(attempts(acct).map((r) => r.status), ["revoked", "granted"]);
    await holdsNone(page, [firstToken, secondToken], "while connected (the token is never stored)");

    // Sign out with the real route (REL-101): the server ends the session and the browser drops the cookie itself.
    const out = await pageFetch(page, "DELETE", "/v1/session");
    assert.ok([200, 204].includes(out.status), `sign out ${out.status}`);
    assert.equal(await sessionCookie(a), undefined, "the browser removed the session cookie on the API's Set-Cookie");
    await page.reload();
    await page.getByText("Sign in to see your connections.").waitFor();
    assert.equal(await page.locator("[data-disconnect], [data-reconnect]").count(), 0, "no connection row is shown signed out");
    await holdsNone(page, [firstToken, secondToken, ck.value], "after sign-out");
    const after = await pageFetch(page, "DELETE", "/v1/connect/mock", { reason: "user_disconnect", pieces: "keep" });
    assert.equal(after.status, 401);
    // The old cookie value, put back by hand, is refused: the session ended on the server, not just in the browser.
    await a.addCookies([{ ...ck }]);
    const replay = await pageFetch(page, "DELETE", "/v1/connect/mock", { reason: "user_disconnect", pieces: "keep" });
    assert.equal(replay.status, 401, "a replayed session cookie is refused");
    assert.deepEqual(attempts(acct).map((r) => r.status), ["revoked", "granted"]);
    await a.close();
  });

  test(`[${BROWSER}] Connect again on the window list: Stay here keeps the grant, Continue ends it as the page is left`, async () => {
    freshEnv();
    const ctx = await context();
    const page = await ctx.newPage();
    await page.goto(`${SITE_ORIGIN}/account/connections/`);
    await signInAsGuest(page);
    const acct = accountOf((await sessionCookie(ctx)).value);
    await page.goto(`${SITE_ORIGIN}/make/`);
    await page.click('button[data-path="connect"]');
    const atProvider = () => page.waitForURL((u) => u.origin === API_ORIGIN && u.pathname === "/v1/connect/mock/provider/authorize");
    await page.locator("[data-leaving-continue]").click();
    await atProvider();
    await page.getByRole("link", { name: "partial", exact: true }).click();
    await page.locator("[data-partial-continue]").click();
    const again = page.locator("[data-picker-action=reconnect]");
    await again.click();
    await page.locator("[data-leaving-stay]").click();
    await again.waitFor();
    assert.deepEqual(attempts(acct).map((r) => r.status), ["granted"]);
    await again.click();
    await page.locator("[data-leaving-continue]").click();
    await atProvider();
    for (let i = 0; i < 40 && attempts(acct)[0].status !== "revoked"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(attempts(acct).map((r) => [r.status, r.revoke_reason]), [["revoked", "after_import"], ["started", null]]);
    await ctx.close();
  });
}

function require256(v) {
  return createRequire(import.meta.url)("node:crypto").createHash("sha256").update(v).digest("hex");
}
