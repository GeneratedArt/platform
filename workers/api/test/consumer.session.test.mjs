// REL-102 (#42) guest session and server draft pointer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, sha256hex, captureLogs, now } from "./helpers/env.mjs";

const worker = await loadWorker();
const { ipPrefix } = await loadModule("src/lib/ipPrefix.ts", "ipprefix");
const prodcheck = await import("../scripts/check_prod_config.mjs");

const guestEnv = (o = {}) => makeEnv({ TURNSTILE_MOCK: "1", ...o });
const DRAFT = { draft_id: "3b241101-e2bb-4255-8caf-4136c566a962", entry_path: "import", style_id: "flow", step: 3 };

async function newGuest(call, ip = "203.0.113.7") {
  const r = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" }, ip });
  return { r, token: consumerCookieFrom(r.setCookies) };
}

test("guest: failing Turnstile → 403 turnstile_failed and no row", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const r = await call("POST", "/v1/session/guest", { body: { turnstile_token: "nope" } });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "turnstile_failed");
  assert.equal(env.CONSUMER_DB.count("accounts"), 0);
  assert.equal(env.CONSUMER_DB.count("sessions"), 0);
});

test("guest: passing Turnstile → 201, __Host-ga_c cookie, only the hash stored", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { r, token } = await newGuest(call);
  assert.equal(r.status, 201);
  assert.equal(r.json.account.kind, "guest");
  assert.equal(r.headers.get("cache-control"), "no-store");
  const sc = r.setCookies.find((c) => c.startsWith("__Host-ga_c="));
  for (const part of ["Path=/", "Secure", "HttpOnly", "SameSite=Lax", "Max-Age=2592000"]) assert.ok(sc.split("; ").includes(part), part);
  assert.doesNotMatch(sc, /Domain=/i);
  const rows = env.CONSUMER_DB.q("SELECT id_hash FROM sessions");
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].id_hash, token);
  assert.equal(rows[0].id_hash, sha256hex(token));
});

test("guest: a second call with the cookie → 200, same account, nothing created", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { r, token } = await newGuest(call);
  const r2 = await call("POST", "/v1/session/guest", { cookie: `__Host-ga_c=${token}`, body: { turnstile_token: "whatever" } });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.account.id, r.json.account.id);
  assert.equal(env.CONSUMER_DB.count("accounts"), 1);
  assert.equal(env.CONSUMER_DB.count("sessions"), 1);
});

test("guest: the 11th call in an hour from one /24 → 429 with Retry-After", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  for (let i = 0; i < 10; i++) {
    const { r } = await newGuest(call, `198.51.100.${i + 1}`);
    assert.equal(r.status, 201, `call ${i + 1}`);
  }
  const { r } = await newGuest(call, "198.51.100.200");
  assert.equal(r.status, 429);
  assert.equal(r.json.error, "rate_limited");
  assert.ok(Number(r.headers.get("retry-after")) > 0);
  assert.ok(![...env.RATE_LIMIT.map.keys()].some((k) => k.includes("198.51.100.200")), "no full IP in a key");
  const other = await newGuest(call, "192.0.2.9");
  assert.equal(other.r.status, 201, "another prefix is unaffected");
});

test("guest: Turnstile secret missing → 503 turnstile_unconfigured, nothing written", async () => {
  const env = makeEnv();
  const r = await caller(worker, env)("POST", "/v1/session/guest", { body: { turnstile_token: "x" } });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "turnstile_unconfigured");
  assert.equal(env.CONSUMER_DB.count("accounts"), 0);
});

test("guest: flag off → 503 guest_unavailable; bad Origin → 403; extra key → 400", async () => {
  const off = await caller(worker, guestEnv({ CONSUMER_GUEST_ENABLED: "0" }))("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } });
  assert.equal(off.status, 503);
  assert.equal(off.json.error, "guest_unavailable");
  const env = guestEnv();
  const call = caller(worker, env);
  const evil = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" }, origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  assert.equal(evil.json.error, "origin_forbidden");
  const extra = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass", label: "x" } });
  assert.equal(extra.status, 400);
  assert.equal(extra.json.error, "unknown_field");
  assert.equal(env.CONSUMER_DB.count("accounts"), 0);
});

test("guest: never touches maker users or token tables", async () => {
  const env = guestEnv();
  const before = [env.DB.count("users"), env.DB.count("token_accounts"), env.DB.count("token_ledger")];
  await newGuest(caller(worker, env));
  assert.deepEqual([env.DB.count("users"), env.DB.count("token_accounts"), env.DB.count("token_ledger")], before);
});

test("GET /v1/session reports has_email false for a guest", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { token } = await newGuest(call);
  const r = await call("GET", "/v1/session", { cookie: `__Host-ga_c=${token}` });
  assert.equal(r.status, 200);
  assert.equal(r.json.has_email, false);
  assert.equal("email" in r.json, false, "guests never get an email key");
});

// ---------------------------------------------------------------- drafts

test("drafts: PUT stores path, style and step; GET reads it back; DELETE is idempotent", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { token } = await newGuest(call);
  const cookie = `__Host-ga_c=${token}`;
  const put = await call("PUT", "/v1/drafts/current", { cookie, body: DRAFT });
  assert.equal(put.status, 200);
  assert.deepEqual(Object.keys(put.json.draft).sort(), ["draft_id", "entry_path", "expires_at", "step", "style_id", "updated_at"]);
  const get = await call("GET", "/v1/drafts/current", { cookie });
  assert.equal(get.status, 200);
  assert.equal(get.json.draft.step, 3);
  assert.equal(get.json.draft.style_id, "flow");
  assert.ok(get.json.draft.expires_at >= now() + 30 * 86400 - 5);
  assert.deepEqual(Object.keys(env.CONSUMER_DB.q("SELECT * FROM drafts")[0]).sort(), ["account_id", "created_at", "draft_id", "entry_path", "expires_at", "step", "style_id", "updated_at"]);
  assert.equal((await call("DELETE", "/v1/drafts/current", { cookie })).status, 204);
  assert.equal((await call("DELETE", "/v1/drafts/current", { cookie })).status, 204);
  const gone = await call("GET", "/v1/drafts/current", { cookie });
  assert.equal(gone.status, 404);
  assert.equal(gone.json.error, "no_draft");
});

test("drafts: one row per account; a new draft_id replaces the old one", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { token } = await newGuest(call);
  const cookie = `__Host-ga_c=${token}`;
  await call("PUT", "/v1/drafts/current", { cookie, body: DRAFT });
  const next = { ...DRAFT, draft_id: "9f1c2b4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f", step: 1 };
  await call("PUT", "/v1/drafts/current", { cookie, body: next });
  const rows = env.CONSUMER_DB.q("SELECT draft_id, step FROM drafts");
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ draft_id: next.draft_id, step: 1 }]);
});

test("drafts: health-shaped keys → 400 unknown_field, nothing stored; 2 KB → 413; bad values → 400", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { token } = await newGuest(call);
  const cookie = `__Host-ga_c=${token}`;
  for (const k of ["samples", "window_start", "label", "recipe", "is_sample"]) {
    const r = await call("PUT", "/v1/drafts/current", { cookie, body: { ...DRAFT, [k]: k === "samples" ? [61.8, 62.1] : "x" } });
    assert.equal(r.status, 400, k);
    assert.equal(r.json.error, "unknown_field");
    assert.ok(!r.text.includes(k), "the offending key is not echoed");
  }
  const big = await call("PUT", "/v1/drafts/current", { cookie, body: { ...DRAFT, style_id: "x".repeat(2048) } });
  assert.equal(big.status, 413);
  assert.equal(big.json.error, "body_too_large");
  for (const bad of [{ step: 6 }, { step: 0 }, { step: 2.5 }, { entry_path: "voice" }, { draft_id: "not-a-uuid" }]) {
    assert.equal((await call("PUT", "/v1/drafts/current", { cookie, body: { ...DRAFT, ...bad } })).status, 400, JSON.stringify(bad));
  }
  const style = await call("PUT", "/v1/drafts/current", { cookie, body: { ...DRAFT, style_id: "marathon" } });
  assert.equal(style.json.error, "unknown_style");
  const notJson = await call("PUT", "/v1/drafts/current", { cookie, body: "draft_id=1", headers: { "Content-Type": "text/plain" } });
  assert.equal(notJson.status, 415);
  assert.equal(env.CONSUMER_DB.count("drafts"), 0);
});

test("drafts: expired row reads as 404 no_draft (mocked clock via seeded row)", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const acct = seedAccount(env.CONSUMER_DB);
  const s = seedSession(env.CONSUMER_DB, acct);
  env.CONSUMER_DB.raw
    .prepare("INSERT INTO drafts VALUES (?, ?, 'import', 'flow', 2, 1, 1, ?)")
    .run(acct, DRAFT.draft_id, now() - 1);
  const r = await call("GET", "/v1/drafts/current", { cookie: s.cookie });
  assert.equal(r.status, 404);
  assert.equal(r.json.error, "no_draft");
});

test("drafts: no cookie → 401; foreign Origin on PUT/DELETE → 403; a draft is scoped to its account", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  assert.equal((await call("GET", "/v1/drafts/current")).status, 401);
  const a = await newGuest(call, "203.0.113.1");
  const b = await newGuest(call, "203.0.113.2");
  assert.equal((await call("PUT", "/v1/drafts/current", { cookie: `__Host-ga_c=${a.token}`, body: DRAFT, origin: "https://evil.example" })).status, 403);
  await call("PUT", "/v1/drafts/current", { cookie: `__Host-ga_c=${a.token}`, body: DRAFT });
  assert.equal((await call("DELETE", "/v1/drafts/current", { cookie: `__Host-ga_c=${a.token}`, origin: null })).status, 403);
  assert.equal((await call("GET", "/v1/drafts/current", { cookie: `__Host-ga_c=${b.token}` })).status, 404);
  assert.equal((await call("GET", "/v1/drafts/current", { cookie: `__Host-ga_c=${a.token}` })).status, 200);
});

test("CORS preflight allows PUT for an allowed origin", async () => {
  const r = await caller(worker, guestEnv())("OPTIONS", "/v1/drafts/current", { headers: { "Access-Control-Request-Method": "PUT" } });
  assert.match(r.headers.get("access-control-allow-methods") || "", /PUT/);
});

test("logs: no cookie value, hash or Turnstile token in any line", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { lines, result } = await captureLogs(async () => {
    const g = await newGuest(call);
    await call("PUT", "/v1/drafts/current", { cookie: `__Host-ga_c=${g.token}`, body: DRAFT });
    return g;
  });
  for (const secret of [result.token, sha256hex(result.token), "mock-pass", "203.0.113.7"]) {
    assert.ok(!lines.some((l) => l.includes(secret)), `leaked ${secret}`);
  }
});

test("ipPrefix: /24 for IPv4, /48 for IPv6", () => {
  assert.equal(ipPrefix("203.0.113.77"), "203.0.113.0/24");
  assert.equal(ipPrefix("2001:db8:abcd:12::1"), "2001:db8:abcd::/48");
  assert.equal(ipPrefix("2001:db8::1"), "2001:db8:0::/48");
  assert.equal(ipPrefix(null), "unknown");
});

test("check_prod_config refuses TURNSTILE_MOCK in production", () => {
  const vars = prodcheck.parseTableVars(`[env.production.vars]\nMAIL_TRANSPORT = "cloudflare"\nTURNSTILE_MOCK = "1"\n`, "env.production.vars");
  assert.ok(prodcheck.checkProductionVars(vars).some((e) => e.includes("TURNSTILE_MOCK")));
});

test("access log: consumer routes log the IP prefix, never the full address", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const { lines } = await captureLogs(() => call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" }, ip: "203.0.113.99" }));
  const access = lines.map((l) => JSON.parse(l)).find((o) => o.msg === "access");
  assert.equal(access.ip, "203.0.113.0/24");
});

test("access log (#40): every consumer prefix logs the IP prefix and no user id; a maker route keeps both", async () => {
  const env = guestEnv();
  const call = caller(worker, env);
  const line = async (path) => {
    const { lines } = await captureLogs(() => call("GET", path, { ip: "203.0.113.99" }));
    return lines.map((l) => JSON.parse(l)).find((o) => o.msg === "access");
  };
  for (const p of ["/v1/orders/ord_x", "/v1/quotes/q_x", "/v1/connect/x", "/v1/events", "/v1/pieces/x", "/v1/auth/passkeys"]) {
    const a = await line(p);
    assert.equal(a.ip, "203.0.113.0/24", p);
    assert.equal(a.user_id, null, p);
  }
  assert.equal((await line("/v1/projects/mine")).ip, "203.0.113.99", "maker routes are unchanged");
});

test("server error on a consumer route (#40): no message text in the log or the error tracker; a maker route keeps it", async () => {
  const boom = { prepare() { throw new TypeError("read ZZ-SENTINEL-WATCH-7Q at nine"); }, batch() { throw new TypeError("read ZZ-SENTINEL-WATCH-7Q at nine"); } };
  const run = async (path, over) => {
    const env = { ...guestEnv(), SENTRY_DSN: "https://key@sentry.example.test/1", ...over };
    const sent = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => { sent.push(String(init?.body ?? "")); return new Response("{}"); };
    try {
      const { lines } = await captureLogs(async () => {
        const r = await caller(worker, env)("GET", path, { cookie: "__Host-ga_c=" + "a".repeat(43) });
        assert.equal(r.status, 500, path);
        await new Promise((res) => setTimeout(res, 5));
      });
      return { all: lines.join("\n"), err: lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).find((o) => o.msg === "unhandled_exception"), sent: sent.join("\n") };
    } finally { globalThis.fetch = realFetch; }
  };
  const c = await run("/v1/pieces", { CONSUMER_DB: boom });
  assert.equal(c.err.error_code, "TypeError");
  assert.ok(c.err.error_frames.length > 0);
  assert.equal("error_message" in c.err, false);
  assert.match(c.sent, /"type":"TypeError","value":"TypeError"/);
  assert.ok(!(c.all + c.sent).includes("SENTINEL"), "no log line and no tracker event quotes the message");
  const m = await run("/v1/users/someone", { DB: boom });
  assert.match(m.err.error_message, /SENTINEL/, "maker debugging text is unchanged");
});
