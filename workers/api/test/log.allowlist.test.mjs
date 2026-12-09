// Log field allow-list (REL-510 #40 part 2). Bundles src/lib/log.ts and the
// real access middleware with esbuild (as units.test.mjs does) and captures
// what reaches console.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { scan } from "./leak/scan.mjs";
import { DEVICE_LABEL, WINDOW_START, SAMPLE_VALUE } from "./leak/sentinels.mjs";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(pkgDir, "src");
const cache = join(pkgDir, "node_modules", ".cache");
mkdirSync(cache, { recursive: true });
const tmp = mkdtempSync(join(cache, "ga-log-"));
writeFileSync(
  join(tmp, "entry.ts"),
  `export * from ${JSON.stringify(join(src, "lib", "log"))};
export { accessMiddleware } from ${JSON.stringify(join(src, "middleware", "access"))};
export { Hono } from "hono";
`,
);
await build({ entryPoints: [join(tmp, "entry.ts")], bundle: true, format: "esm", platform: "neutral", target: "es2022", outfile: join(tmp, "log.mjs"), external: ["siwe", "viem"], logLevel: "error", mainFields: ["module", "main"] });
const L = await import(pathToFileURL(join(tmp, "log.mjs")).href);

function capture(fn) {
  const lines = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (s) => lines.push(String(s));
  try {
    const r = fn();
    if (r && typeof r.then === "function") return r.then(() => lines).finally(() => Object.assign(console, orig));
  } catch (e) {
    Object.assign(console, orig);
    throw e;
  }
  Object.assign(console, orig);
  return lines;
}
const parse = (lines) => lines.map((l) => JSON.parse(l));

test("logAccess drops an unlisted field and counts it", () => {
  L.setLogStrict(false);
  L.resetDroppedFieldCount();
  const [line] = parse(capture(() => L.logAccess({ request_id: "r1", route: "/health", method: "GET", status: 200, latency_ms: 1, window_start: WINDOW_START })));
  assert.equal(line.window_start, undefined);
  assert.equal(line.dropped_fields, 1);
  assert.equal(L.droppedFieldCount(), 1);
  assert.equal(line.msg, "access");
});

test("logEvent drops unlisted fields; strict mode throws on fields and on unlisted message types", () => {
  L.setLogStrict(false);
  L.resetDroppedFieldCount();
  const [line] = parse(capture(() => L.logEvent("uptime_skip", { reason: "no_base", window_start: WINDOW_START })));
  assert.deepEqual([line.reason, line.window_start, line.dropped_fields], ["no_base", undefined, 1]);
  L.setLogStrict(true);
  assert.throws(() => capture(() => L.logEvent("uptime_skip", { window_start: WINDOW_START })), /not allowed/);
  assert.throws(() => capture(() => L.logAccess({ request_id: "r", route: "/", method: "GET", status: 200, latency_ms: 0, meta: {} })), /"meta" is not allowed/);
  assert.throws(() => capture(() => L.logEvent("brand_new_message", {})), /no LOG_FIELDS entry/);
  L.setLogStrict(false);
  const [unlisted] = parse(capture(() => L.logEvent("brand_new_message", { device: DEVICE_LABEL })));
  assert.equal(unlisted.device, undefined);
});

test("every LOG_FIELDS list carries the base fields and no free-form bag", () => {
  for (const [type, list] of Object.entries(L.LOG_FIELDS)) {
    for (const f of ["ts", "level", "msg", "request_id"]) assert.ok(list.includes(f), `${type}: ${f}`);
    assert.ok(!list.includes("meta") && !list.includes("extra"), type);
  }
  assert.ok(!L.LOG_FIELDS.access.includes("error"), "access lines carry error_code and error_frames, not the message");
});

test("logError keeps code and frames; message text loses quoted values and digit runs", () => {
  L.setLogStrict(true);
  const err = new Error(`D1_ERROR: UNIQUE constraint failed: value '${DEVICE_LABEL}' at ${SAMPLE_VALUE} ${WINDOW_START}`);
  const [line] = parse(capture(() => L.logError("r2", "unhandled_exception", err, { route: "/v1/x/:id" })));
  L.setLogStrict(false);
  assert.equal(line.error_code, "Error");
  assert.ok(Array.isArray(line.error_frames) && line.error_frames.every((f) => /^[^/\s]+:\d+:\d+$/.test(f)), JSON.stringify(line.error_frames));
  assert.deepEqual(scan([{ name: "logError", kind: "log", content: JSON.stringify(line) }]), []);
});

test("errorFrames keeps file:line:column only, for V8 and Firefox/Safari stacks", () => {
  const v8 = `Error: secret ${DEVICE_LABEL}\n    at handler (file:///app/src/x.ts:10:5)\n    at https://site.example/assets/js/ga-make.js?v=1:2:300`;
  assert.deepEqual(L.errorFrames(v8), ["x.ts:10:5", "ga-make.js:2:300"]);
  assert.deepEqual(L.errorFrames(`render@https://s.example/a/b.js?x=${DEVICE_LABEL}:3:4`), ["b.js:3:4"]);
  assert.deepEqual(L.errorFrames(null), []);
});

async function request(path, { throwIn = false } = {}) {
  const app = new L.Hono();
  app.use("*", L.accessMiddleware);
  app.get("/v1/projects/:id", (c) => {
    if (throwIn) throw new Error(`boom ${DEVICE_LABEL}`);
    return c.json({ ok: true });
  });
  app.onError((_e, c) => c.json({ error: "internal" }, 500));
  const env = { LOG_STRICT: "1" };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  let res;
  const lines = await capture(async () => {
    res = await app.fetch(new Request(`http://x${path}`), env, ctx);
  });
  L.setLogStrict(false);
  return { res, lines: lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).filter((l) => l.msg === "access") };
}

test("an unmatched path logs route (unmatched), never the raw path", async () => {
  const { res, lines } = await request(`/v1/nope/${DEVICE_LABEL}`);
  assert.equal(res.status, 404);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].route, "(unmatched)");
  assert.deepEqual(scan([{ name: "access", kind: "log", content: JSON.stringify(lines) }]), []);
});

test("a matched path logs its template", async () => {
  const { lines } = await request("/v1/projects/42");
  assert.equal(lines[0].route, "/v1/projects/:id");
});

test("a thrown error logs code and frames on the access line, not its message", async () => {
  const { lines } = await request("/v1/projects/42", { throwIn: true });
  assert.equal(lines[0].status, 500);
  assert.equal(lines[0].error_code, "Error");
  assert.ok(!JSON.stringify(lines[0]).includes(DEVICE_LABEL));
});
