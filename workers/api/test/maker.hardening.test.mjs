// REL-606 (#97) part 1: maker Origin check, body limit, logout-all, JWT
// rotation, safe import-urls and per-route rate limits. Synthetic data
// only; outbound fetches are stubbed (no network).
import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { loadWorker, loadModule, caller, ORIGIN } from "./helpers/app.mjs";
import { makeEnv as baseEnv, JWT_SECRET } from "./helpers/env.mjs";

const makeEnv = (o = {}) => baseEnv({ GITHUB_MOCK: "1", ...o });

const worker = await loadWorker();
const jwt = await loadModule("src/auth/jwt.ts", "jwt");
const sf = await loadModule("src/lib/safeFetch.ts", "safeFetch");

async function maker(env, secret = JWT_SECRET, { iat } = {}) {
  const user = env.DB.q("SELECT id, address FROM users LIMIT 1")[0];
  let token;
  if (iat === undefined) ({ token } = await jwt.issueSession(secret, user.id, user.address));
  else {
    const realNow = Date.now;
    Date.now = () => iat * 1000;
    try {
      ({ token } = await jwt.issueSession(secret, user.id, user.address));
    } finally {
      Date.now = realNow;
    }
  }
  return { user, cookie: `ga_session=${token}` };
}

const newProject = { title: "Hardening probe", engine: "p5" };

// ---------------------------------------------------------------- origin

test("origin: maker POST with an unknown or missing Origin gets 403 bad_origin; allowed origin succeeds", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const evil = await call("POST", "/v1/projects", { cookie, origin: "https://evil.example", body: newProject });
  assert.equal(evil.status, 403);
  assert.equal(evil.json.error, "bad_origin");
  const none = await call("POST", "/v1/projects", { cookie, origin: null, body: newProject });
  assert.equal(none.status, 403);
  assert.equal(none.json.error, "bad_origin");
  const ok = await call("POST", "/v1/projects", { cookie, body: newProject });
  assert.equal(ok.status, 201, ok.text);
});

test("origin: PATCH and DELETE are checked too; GET is not", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const p = await call("PATCH", "/v1/me", { cookie, origin: "https://evil.example", body: { bio: "x" } });
  assert.equal(p.json.error, "bad_origin");
  const d = await call("DELETE", "/v1/users/nobody/follow", { cookie, origin: "https://evil.example" });
  assert.equal(d.json.error, "bad_origin");
  const g = await call("GET", "/v1/me", { cookie, origin: "https://evil.example" });
  assert.equal(g.status, 200);
});

test("origin: a non-JSON body from an allowed origin gets 415", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const r = await call("POST", "/v1/projects", { cookie, body: "title=x", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.equal(r.status, 415);
  assert.equal(r.json.error, "unsupported_media_type");
});

test("origin: SIWE and logout are checked without a cookie; client-error beacon is exempt", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  for (const p of ["/v1/auth/siwe/nonce", "/v1/auth/logout"]) {
    const r = await call("POST", p, { origin: "https://evil.example" });
    assert.equal(r.status, 403, p);
    assert.equal(r.json.error, "bad_origin");
  }
  const { cookie } = await maker(env);
  const beacon = await call("POST", "/v1/internal/client-error", { cookie, origin: null, body: { message: "synthetic" } });
  assert.notEqual(beacon.json?.error, "bad_origin");
});

test("origin: consumer routes keep their own check (origin_forbidden), even with a maker cookie absent", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const r = await call("DELETE", "/v1/session", { origin: "https://evil.example" });
  assert.equal(r.json.error, "origin_forbidden");
});

test("origin: MAKER_ORIGIN_CHECK=report lets the request through", async () => {
  const env = makeEnv({ MAKER_ORIGIN_CHECK: "report" });
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const realLog = console.log;
  const realWarn = console.warn;
  const lines = [];
  console.log = (...a) => lines.push(a.join(" "));
  console.warn = (...a) => lines.push(a.join(" ")); // logEvent writes warn-level lines here
  let r;
  try {
    r = await call("POST", "/v1/projects", { cookie, origin: "https://evil.example", body: newProject });
  } finally {
    console.log = realLog;
    console.warn = realWarn;
  }
  assert.equal(r.status, 201);
  assert.ok(lines.some((l) => l.includes("maker_origin_check_report")));
  assert.ok(!lines.some((l) => l.includes(cookie.split("=")[1])), "the JWT is never logged");
  assert.ok(lines.some((l) => l.includes('"msg":"maker_origin_check_report"') && l.includes('"error_code":"bad_origin"')));
});

// ---------------------------------------------------------------- body limit

test("body limit: a 2 MB JSON body returns 413 before the handler runs", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const before = env.DB.q("SELECT COUNT(*) AS n FROM projects")[0].n;
  const big = JSON.stringify({ ...newProject, description: "x".repeat(2 * 1024 * 1024) });
  const r = await call("POST", "/v1/projects", { cookie, body: big });
  assert.equal(r.status, 413);
  assert.equal(r.json.error, "payload_too_large");
  assert.equal(env.DB.q("SELECT COUNT(*) AS n FROM projects")[0].n, before);
  // Also without a cookie (public POST).
  const r2 = await call("POST", "/v1/projects/1/mint/prepare", { body: big });
  assert.equal(r2.status, 413);
});

test("body limit: upload routes keep their larger cap (a 2 MB capture body is not 413)", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const r = await call("POST", "/v1/projects/999/captures", { cookie, body: { png: "A".repeat(2 * 1024 * 1024) } });
  assert.notEqual(r.status, 413);
});

// ---------------------------------------------------------------- sessions

test("logout-all: 204, clears the cookie, and a second unexpired token for the same user gets 401", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const now = Math.floor(Date.now() / 1000);
  const a = await maker(env, JWT_SECRET, { iat: now - 120 });
  const b = await maker(env, JWT_SECRET, { iat: now - 60 });
  assert.equal((await call("GET", "/v1/me", { cookie: b.cookie })).status, 200);
  const out = await call("POST", "/v1/auth/logout-all", { cookie: a.cookie });
  assert.equal(out.status, 204);
  assert.ok(out.setCookies.some((s) => /^ga_session=;/.test(s) || /ga_session=.*Max-Age=0/i.test(s)), out.setCookies.join("|"));
  const after = await call("GET", "/v1/me", { cookie: b.cookie });
  assert.equal(after.status, 401);
  assert.equal(after.json.error, "session_revoked");
  // KV marker carries the 7-day TTL.
  const ttl = env.SESSIONS.ttlOf?.(`revoked-before:${a.user.id}`);
  if (ttl !== undefined) assert.equal(ttl, 60 * 60 * 24 * 7);
  // A session issued after the cutoff works (clock moved on 5 s).
  const realNow = Date.now;
  Date.now = () => realNow() + 5000;
  try {
    const c2 = await maker(env);
    assert.equal((await call("GET", "/v1/me", { cookie: c2.cookie })).status, 200);
  } finally {
    Date.now = realNow;
  }
});

test("logout-all: needs a maker session", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const r = await call("POST", "/v1/auth/logout-all");
  assert.equal(r.status, 401);
});

test("rotation: a token signed with JWT_SECRET_PREVIOUS verifies; an unknown key does not", async () => {
  const previous = "previous-secret-abcdefabcdefabcdefabcdefabcdef";
  const env = makeEnv({ JWT_SECRET_PREVIOUS: previous });
  const call = caller(worker, env);
  const old = await maker(env, previous);
  assert.equal((await call("GET", "/v1/me", { cookie: old.cookie })).status, 200);
  const rogue = await maker(env, "unknown-secret-0000000000000000000000000000");
  const r = await call("GET", "/v1/me", { cookie: rogue.cookie });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, "invalid_session");
  // Without the var the old token is rejected.
  const env2 = makeEnv();
  const r2 = await caller(worker, env2)("GET", "/v1/me", { cookie: old.cookie });
  assert.equal(r2.status, 401);
});

test("rotation: logout of a token signed with the previous key revokes it", async () => {
  const previous = "previous-secret-abcdefabcdefabcdefabcdefabcdef";
  const env = makeEnv({ JWT_SECRET_PREVIOUS: previous });
  const call = caller(worker, env);
  const old = await maker(env, previous);
  assert.equal((await call("POST", "/v1/auth/logout", { cookie: old.cookie })).status, 200);
  assert.equal((await call("GET", "/v1/me", { cookie: old.cookie })).status, 401);
});

// ---------------------------------------------------------------- safe fetch

function stubFetch(routes) {
  const real = globalThis.fetch;
  const log = { calls: [], bytesSent: 0 };
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    log.calls.push({ url, redirect: init?.redirect });
    const h = routes[url];
    if (!h) throw new Error("unexpected host " + url);
    return h(log, init);
  };
  return { log, restore: () => (globalThis.fetch = real) };
}

function streamed(total, { chunk = 64 * 1024, type = "image/png", declare = false } = {}) {
  return (log, init) => {
    let sent = 0;
    const body = new ReadableStream({
      pull(ctrl) {
        if (sent >= total) return ctrl.close();
        const n = Math.min(chunk, total - sent);
        sent += n;
        log.bytesSent += n;
        ctrl.enqueue(new Uint8Array(n));
      },
    }, { highWaterMark: 0 });
    const headers = { "content-type": type };
    if (declare) headers["content-length"] = String(total);
    return new Response(body, { status: 200, headers });
  };
}

const redirect = (to) => () => new Response(null, { status: 302, headers: { location: to } });
const CAPS = { "image/png": 10 * 1024 * 1024, "video/mp4": 50 * 1024 * 1024 };

test("safe fetch: refuses http, IP literals, own and private hosts before any request", async () => {
  const { log, restore } = stubFetch({});
  try {
    const cases = {
      "http://media.example.org/a.png": "invalid_url",
      "https://user:pw@media.example.org/a.png": "invalid_url",
      "https://127.0.0.1/a.png": "blocked_host",
      "https://[::1]/a.png": "blocked_host",
      "https://0x7f000001/a.png": "blocked_host",
      "https://2130706433/a.png": "blocked_host",
      "https://localhost/a.png": "blocked_host",
      "https://printer.local/a.png": "blocked_host",
      "https://metadata.internal/a.png": "blocked_host",
      "https://generatedart.com/a.png": "blocked_host",
      "https://api.generatedart.com/v1/me": "blocked_host",
      "https://media.example.org:8443/a.png": "blocked_host",
      "not a url": "invalid_url",
    };
    for (const [u, want] of Object.entries(cases)) {
      const r = await sf.safeFetchMedia(u, { caps: CAPS });
      assert.equal(r.status, want, u);
    }
    assert.equal(log.calls.length, 0);
  } finally {
    restore();
  }
});

test("safe fetch: follows up to 3 checked hops; a 4th hop is too_many_redirects; a hop to a blocked host stops", async () => {
  const base = "https://media.example.org";
  const { log, restore } = stubFetch({
    [`${base}/r1`]: redirect(`${base}/r2`),
    [`${base}/r2`]: redirect(`${base}/r3`),
    [`${base}/r3`]: redirect(`${base}/r4`),
    [`${base}/r4`]: redirect(`${base}/ok.png`),
    [`${base}/ok.png`]: streamed(1000),
    [`${base}/three`]: redirect(`${base}/r3`),
    [`${base}/inside`]: redirect("https://169.254.169.254/latest/meta-data"),
  });
  try {
    const four = await sf.safeFetchMedia(`${base}/r1`, { caps: CAPS });
    assert.equal(four.status, "too_many_redirects");
    assert.ok(!log.calls.some((c) => c.url.endsWith("/ok.png")));
    assert.ok(log.calls.every((c) => c.redirect === "manual"));
    const three = await sf.safeFetchMedia(`${base}/three`, { caps: CAPS });
    assert.equal(three.ok, true);
    assert.equal(three.bytes.byteLength, 1000);
    const inside = await sf.safeFetchMedia(`${base}/inside`, { caps: CAPS });
    assert.equal(inside.status, "blocked_host");
  } finally {
    restore();
  }
});

test("safe fetch: unsupported type and declared size are refused before the body is read", async () => {
  const base = "https://media.example.org";
  const { log, restore } = stubFetch({
    [`${base}/page`]: streamed(5000, { type: "text/html" }),
    [`${base}/huge.mp4`]: streamed(60 * 1024 * 1024, { type: "video/mp4", declare: true }),
  });
  try {
    assert.equal((await sf.safeFetchMedia(`${base}/page`, { caps: CAPS })).status, "unsupported_type");
    assert.equal((await sf.safeFetchMedia(`${base}/huge.mp4`, { caps: CAPS })).status, "too_large");
    assert.ok(log.bytesSent <= 2 * 64 * 1024, `read ${log.bytesSent} bytes`);
  } finally {
    restore();
  }
});

test("safe fetch: a 50 MB undeclared image body stops at the cap; the worker never pulls far past it", async () => {
  const base = "https://media.example.org";
  const chunk = 64 * 1024;
  const { log, restore } = stubFetch({ [`${base}/big.png`]: streamed(50 * 1024 * 1024, { chunk }) });
  try {
    const r = await sf.safeFetchMedia(`${base}/big.png`, { caps: CAPS });
    assert.equal(r.status, "too_large");
    const cap = CAPS["image/png"];
    assert.ok(log.bytesSent <= cap + 2 * chunk, `pulled ${log.bytesSent} bytes for a ${cap} cap`);
  } finally {
    restore();
  }
});

test("safe fetch: timeout aborts a stalled response", async () => {
  const base = "https://media.example.org";
  const { restore } = stubFetch({
    [`${base}/slow.png`]: (_log, init) =>
      new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
  });
  try {
    const r = await sf.safeFetchMedia(`${base}/slow.png`, { caps: CAPS, timeoutMs: 30 });
    assert.equal(r.status, "timeout");
  } finally {
    restore();
  }
});

test("import-urls: per-URL statuses come from the safe fetcher", async () => {
  const env = makeEnv({ CAPTURES: { put: async () => undefined } });
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const ds = await call("POST", "/v1/datasets", { cookie, body: { title: "Synthetic set", rights_declaration: "own" } });
  assert.equal(ds.status, 201, ds.text);
  const slug = ds.json.dataset.slug;
  const base = "https://media.example.org";
  const { restore } = stubFetch({
    [`${base}/ok.png`]: streamed(2048),
    [`${base}/page`]: streamed(10, { type: "text/html" }),
  });
  try {
    const r = await call("POST", `/v1/datasets/${slug}/items/import-urls`, {
      cookie,
      body: { urls: [`${base}/ok.png`, "http://media.example.org/a.png", "https://10.0.0.1/a.png", `${base}/page`] },
    });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual(
      r.json.results.map((x) => x.status),
      ["ok", "invalid_url", "blocked_host", "unsupported_type"],
    );
    assert.ok(r.json.results[0].item_id, JSON.stringify(r.json.results[0]));
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------- rate limits

// The limiter keys a fixed window on floor(now / window) (rateLimit.ts). A
// burst that crosses a window boundary is split over two buckets, so these
// tests pin Date.now (#245): every burst starts at :30.5 past a minute and
// half an hour into the hour, mid-window for the 60 s and 3600 s limits, and
// each call advances 1 ms. The limiter itself is unchanged.
const MIN = 60_000;
const HOUR = 3_600_000;
function pinClock(startMs) {
  let t = startMs;
  mock.method(Date, "now", () => t++);
  return { at: (ms) => (t = ms) };
}
const midWindow = () => (Math.floor(Date.now() / HOUR) + 1) * HOUR + 30 * MIN + 30_500;

test("rate limit: 101 rapid searches from one address end in 429", async () => {
  pinClock(midWindow());
  try {
    const env = makeEnv();
    const call = caller(worker, env);
    let last;
    for (let i = 0; i < 101; i++) last = await call("GET", "/v1/search?q=probe", { ip: "198.51.100.7" });
    assert.equal(last.status, 429);
    assert.equal(last.json.error, "rate_limited");
    assert.ok(last.headers.get("retry-after"));
    // Another address is unaffected.
    const other = await call("GET", "/v1/search?q=probe", { ip: "198.51.100.8" });
    assert.notEqual(other.status, 429);
  } finally {
    mock.restoreAll();
  }
});

test("rate limit: explore, OG, capture GET, mint prepare and freeze are throttled", async () => {
  pinClock(midWindow());
  try {
  const env = makeEnv();
  const call = caller(worker, env);
  const { cookie } = await maker(env);
  const probes = [
    ["GET", "/v1/explore", 120, {}],
    ["GET", "/v1/og/projects/1", 120, {}],
    ["GET", "/v1/captures/none/x.png", 300, {}],
    ["POST", "/v1/projects/1/mint/prepare", 30, { body: { phase: "mint" } }],
    ["POST", "/v1/projects/1/freeze", 10, { cookie, body: {} }],
    ["GET", "/v1/feed", 60, { cookie }],
  ];
  for (const [m, p, limit, opts] of probes) {
    let r;
    for (let i = 0; i <= limit; i++) r = await call(m, p, { ip: "203.0.113.9", ...opts });
    assert.equal(r.status, 429, `${m} ${p} after ${limit + 1}`);
  }
  } finally {
    mock.restoreAll();
  }
});

test("rate limit at a window boundary (#245): a feed burst that crosses the minute splits over two buckets, and the next window limits again", async () => {
  const clock = pinClock((Math.floor(Date.now() / HOUR) + 1) * HOUR + 30 * MIN - 30);
  try {
    const env = makeEnv();
    const call = caller(worker, env);
    const { cookie } = await maker(env);
    const statuses = [];
    for (let i = 0; i <= 60; i++) statuses.push((await call("GET", "/v1/feed", { ip: "203.0.113.9", cookie })).status);
    // The fixed window as implemented: the 61 calls straddle the boundary, so
    // none is refused (this is the CI flake #245 reports, made deterministic).
    assert.deepEqual(statuses.filter((x) => x === 429), []);
    // Each request reads the clock at least once and the clock starts 30 ms
    // before the boundary, so the crossing falls inside the first 30 calls:
    // neither bucket reaches 60.
    // A fresh minute (mid-window) limits exactly as specified: 60 pass, the 61st is 429.
    clock.at((Math.floor(Date.now() / MIN) + 1) * MIN + 30_000);
    const fresh = [];
    for (let i = 0; i <= 60; i++) fresh.push((await call("GET", "/v1/feed", { ip: "203.0.113.9", cookie })).status);
    assert.deepEqual(fresh.slice(0, 60).filter((x) => x !== 200), [], "60 pass in a fresh window");
    assert.equal(fresh[60], 429, "the 61st in one window is refused");
  } finally {
    mock.restoreAll();
  }
});
