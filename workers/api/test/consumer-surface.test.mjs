// REL-607a (#39), Worker side: the client-error and CSP-report sinks never
// log a query string or fragment; consumer API prefixes get no-referrer,
// nosniff and (with the consumer cookie) no-store; maker routes get none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { insideWindow } from "./helpers/clock.mjs";

const entry = `
  import { Hono } from "hono";
  import { clientErrorHandler, cspReportHandler } from "./src/internal/stats";
  import { consumerHeaders, CONSUMER_API_PREFIXES } from "./src/lib/surface";
  export function makeApp() {
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("requestId", "req-test"); await next(); });
    app.use("*", consumerHeaders);
    app.post("/v1/internal/client-error", clientErrorHandler);
    app.post("/v1/internal/csp-report", cspReportHandler);
    for (const p of CONSUMER_API_PREFIXES) {
      app.get(p + "/probe", (c) => c.json({ ok: true }));
      app.get(p + "/probe-cached", (c) => { c.header("Cache-Control", "public, max-age=60"); return c.json({ ok: true }); });
      app.get(p + "/probe-own", (c) => { c.header("Cache-Control", "no-store, max-age=0"); return c.json({ ok: true }); });
    }
    app.get("/v1/projects/mine", (c) => c.json({ ok: true }));
    return app;
  }
  export { CONSUMER_API_PREFIXES };
`;
const { outputFiles } = await build({
  stdin: { contents: entry, resolveDir: new URL("..", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", write: false, platform: "neutral", mainFields: ["module", "main"],
  conditions: ["worker", "import"], external: [],
});
const mod = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

function kv() { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; }
const env = () => ({ RATE_LIMIT: kv(), SESSIONS: kv(), JWT_SECRET: "x".repeat(32) });

async function captureLogs(fn) {
  const lines = []; const orig = { error: console.error, warn: console.warn, log: console.log };
  console.error = console.warn = console.log = (...a) => lines.push(a.join(" "));
  try { await fn(); } finally { Object.assign(console, orig); }
  return lines.join("\n");
}
const ctx = { waitUntil() {}, passThroughOnException() {} };

test("client-error: sentinels in message, stack and page never reach the log", async () => {
  const app = mod.makeApp(), e = env();
  let res;
  const logs = await captureLogs(async () => {
    res = await app.request("/v1/internal/client-error", {
      method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify({
        message: "fail https://generatedart.com/orders/view/?o=SENTINELTOKEN#frag",
        stack: "at https://generatedart.com/make/?x=SENTINELQ:1:2",
        page: "/orders/view/?o=SENTINELTOKEN", url: "https://generatedart.com/make/", ts: 1,
      }),
    }, e, ctx);
  });
  assert.equal(res.status, 200);
  assert.match(logs, /client_error/);
  assert.doesNotMatch(logs, /SENTINEL|frag/);
});

// REL-510a (#40): reports from consumer pages keep name, frames and page id.
async function report(body, e = env(), headers = {}) {
  const app = mod.makeApp();
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push(String(init?.body ?? "")); return new Response("{}"); };
  let res;
  const logs = await captureLogs(async () => {
    res = await app.request("/v1/internal/client-error", {
      method: "POST", headers: { "content-type": "application/json", "user-agent": "SentinelPhone 9", "cf-connecting-ip": "203.0.113.9", ...headers }, body: JSON.stringify(body),
    }, e, ctx);
    await new Promise((r) => setTimeout(r, 0));
  }).finally(() => { globalThis.fetch = realFetch; });
  assert.equal(res.status, 200);
  return { line: JSON.parse(logs.split("\n").find((l) => l.includes('"client_error"'))), sent };
}
const keys = (o) => Object.keys(o).sort();
const DSN = { SENTRY_DSN_PUBLIC: "https://key@sentry.example.test/1" };

test("client-error, consumer page: message, stack text, user agent and user id are not logged or forwarded", async () => {
  const old = await report({
    message: "render failed at 987.654321 on ZZ-SENTINEL-WATCH-7Q",
    stack: "Error: window 1234567890\n    at draw (https://generatedart.com/assets/js/ga-make.js:1:2345)",
    page: "/make/?t=1234567890",
  }, { ...env(), ...DSN });
  assert.deepEqual(keys(old.line), ["frames", "level", "msg", "name", "page", "request_id", "ts"]);
  assert.deepEqual([old.line.name, old.line.frames, old.line.page, old.line.level], ["Error", ["ga-make.js:1:2345"], "make", "error"]);
  assert.equal(old.sent.length, 1, "forwarded to the tracker once");
  for (const s of ["987.654321", "ZZ-SENTINEL", "1234567890", "SentinelPhone"]) assert.ok(!(JSON.stringify(old.line) + old.sent[0]).includes(s), s);
  assert.match(old.sent[0], /"filename":"ga-make\.js","lineno":1,"colno":2345/);

  const now = await report({ name: "TypeError", frames: ["ga-make.js:1:2345", ":12:3"], page: "make" });
  assert.deepEqual([now.line.name, now.line.frames, now.line.page], ["TypeError", ["ga-make.js:1:2345", ":12:3"], "make"]);
});

test("client-error, consumer page: name, frames and page that are not what they claim are replaced or dropped", async () => {
  const { line } = await report({ name: "ZZ-SENTINEL-WATCH-7Q", frames: ["ZZ-SENTINEL-WATCH-7Q:1:1", "ga-make.js:1234567890:1", 7, "ga-make.js:1:2"], page: "ZZ-SENTINEL-WATCH-7Q" });
  assert.deepEqual([line.name, line.frames, line.page], ["Error", ["ga-make.js:1:2"], "other"]);
  const none = await report({ message: "987.654321" });
  assert.deepEqual([none.line.name, none.line.frames, none.line.page], ["Error", [], "other"], "no page counts as a consumer page");
});

test("client-error, maker page: scrubbed message and stack are kept", async () => {
  const { line } = await report({ message: "boom at https://generatedart.com/p/?id=9", stack: "at x (https://generatedart.com/a.js:1:2)", page: "studio" });
  assert.equal(line.message, "boom at https://generatedart.com/p/");
  assert.match(line.stack, /a\.js:1:2/);
  assert.equal(line.ua, "SentinelPhone 9");
});

test("csp-report: logs directive, blocked origin and document path only; both report formats", async () => {
  const app = mod.makeApp(), e = env();
  const logs = await captureLogs(async () => {
    const legacy = await app.request("/v1/internal/csp-report", {
      method: "POST", headers: { "content-type": "application/csp-report", "cf-connecting-ip": "203.0.113.10" },
      body: JSON.stringify({ "csp-report": { "document-uri": "https://generatedart.com/orders/view/?o=SENTINEL#f", "violated-directive": "script-src-elem", "blocked-uri": "https://evil.example/x.js?k=SENTINEL2" } }),
    }, e, ctx);
    assert.equal(legacy.status, 204);
    const modern = await app.request("/v1/internal/csp-report", {
      method: "POST", headers: { "content-type": "application/reports+json", "cf-connecting-ip": "203.0.113.10" },
      body: JSON.stringify([{ type: "csp-violation", body: { documentURL: "https://generatedart.com/make/?x=SENTINEL3", effectiveDirective: "connect-src", blockedURL: "inline" } }]),
    }, e, ctx);
    assert.equal(modern.status, 204);
  });
  assert.doesNotMatch(logs, /SENTINEL|#f/);
  assert.match(logs, /"document_path":"\/orders\/view\/"/);
  assert.match(logs, /"blocked_origin":"https:\/\/evil\.example"/);
  assert.match(logs, /"blocked_origin":"inline"/);
  assert.match(logs, /"violated_directive":"connect-src"/);
});

test("csp-report: the 31st report in a minute from one address is 429; oversize is 413", () => insideWindow(async () => {
  const app = mod.makeApp(), e = env();
  const send = (body = "{}") => app.request("/v1/internal/csp-report", { method: "POST", headers: { "content-type": "application/csp-report", "cf-connecting-ip": "198.51.100.1" }, body }, e, ctx);
  await captureLogs(async () => {
    for (let i = 0; i < 30; i++) assert.equal((await send()).status, 204);
    assert.equal((await send()).status, 429);
  });
  const e2 = env();
  const big = await app.request("/v1/internal/csp-report", { method: "POST", headers: { "content-type": "application/csp-report", "cf-connecting-ip": "198.51.100.2" }, body: "x".repeat(5000) }, e2, ctx);
  assert.equal(big.status, 413);
}));

test("consumer prefixes get no-referrer and nosniff, and no-store with the consumer cookie (a handler's own no-store kept); maker routes get none", async () => {
  const app = mod.makeApp(), e = env();
  for (const p of mod.CONSUMER_API_PREFIXES) {
    const r = await app.request(p + "/probe", {}, e, ctx);
    assert.equal(r.headers.get("referrer-policy"), "no-referrer", p);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff", p);
    assert.equal(r.headers.get("cache-control"), null, p);
    const rc = await app.request(p + "/probe", { headers: { cookie: "a=1; __Host-ga_c=abc" } }, e, ctx);
    assert.equal(rc.headers.get("cache-control"), "private, no-store", p);
    // A weaker handler policy is replaced; a handler's own no-store stands.
    const weak = await app.request(p + "/probe-cached", { headers: { cookie: "__Host-ga_c=abc" } }, e, ctx);
    assert.equal(weak.headers.get("cache-control"), "private, no-store", p);
    const own = await app.request(p + "/probe-own", { headers: { cookie: "__Host-ga_c=abc" } }, e, ctx);
    assert.equal(own.headers.get("cache-control"), "no-store, max-age=0", p);
  }
  const m = await app.request("/v1/projects/mine", { headers: { cookie: "__Host-ga_c=abc" } }, e, ctx);
  assert.equal(m.headers.get("referrer-policy"), null);
  assert.equal(m.headers.get("cache-control"), null);
});
