// Product event registry, emit() and POST /v1/events (REL-604a #41).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule, loadWorker, caller } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { scan } from "./leak/scan.mjs";
import { DEVICE_LABEL, WINDOW_START } from "./leak/sentinels.mjs";

const ev = await loadModule("src/analytics/events.ts", "events");
const em = await loadModule("src/analytics/emit.ts", "emit");
const ip = await loadModule("src/lib/ip.ts", "ip");

const PLAN = [
  "entry_path_chosen", "provider_auth_result", "window_selected", "render_completed", "piece_kept",
  "account_upgraded", "proof_approved", "checkout_started", "payment_result", "order_shipped",
  "order_delivered", "order_issue", "connection_revoked", "piece_deleted",
];

test("the registry is exactly the plan's 14 events; browser events are the three named", () => {
  assert.deepEqual(Object.keys(ev.EVENTS).sort(), [...PLAN].sort());
  assert.deepEqual(Object.entries(ev.EVENTS).filter(([, s]) => s.browser).map(([n]) => n).sort(), ["entry_path_chosen", "render_completed", "window_selected"]);
});

test("every property is a non-empty closed list of short identifier strings", () => {
  for (const [name, spec] of Object.entries(ev.EVENTS)) {
    for (const [prop, values] of Object.entries(spec.props)) {
      assert.ok(Array.isArray(values) && values.length > 0, `${name}.${prop} must be a closed list`);
      for (const v of values) assert.match(v, /^[A-Za-z0-9_]{1,24}$/, `${name}.${prop}: ${v}`);
      assert.ok(!/(^|_)(id|ip|ua|time|ts|name|device|provider|email|value)$/.test(prop), `${name}.${prop} looks personal`);
    }
  }
});

function recorder() {
  const dps = [];
  return { dps, write: (dp) => dps.push(dp) };
}

test("strict mode: an extra property or an unknown event throws and writes nothing", () => {
  const sink = recorder();
  const env = { LOG_STRICT: "1" };
  assert.throws(() => em.emit(env, "piece_kept", { piece_id: "p_1" }, sink), /invalid_props/);
  assert.throws(() => em.emit(env, "made_up", {}, sink), /unknown_event/);
  assert.equal(sink.dps.length, 0);
});

test("non-strict: rejected input is dropped, counted, and logged by reason only", async () => {
  const sink = recorder();
  const before = em.rejectedEventCount();
  const { result, lines } = await captureLogs(() => em.emit({}, "entry_path_chosen", { path: DEVICE_LABEL }, sink));
  assert.equal(result, "invalid_props");
  assert.equal(em.rejectedEventCount(), before + 1);
  assert.equal(sink.dps.length, 0);
  assert.deepEqual(scan([{ name: "rejection log", kind: "log", content: lines.join("\n") }]), []);
});

test("a valid event writes indexes [event], blobs [event, values in registry order], doubles [1]", () => {
  const sink = recorder();
  assert.equal(em.emit({}, "window_selected", { coverage_band: "most", source_class: "import" }, sink), "written");
  assert.deepEqual(sink.dps, [{ indexes: ["window_selected"], blobs: ["window_selected", "import", "most"], doubles: [1] }]);
  assert.equal(em.emit({}, "piece_kept", {}, sink), "written");
  assert.deepEqual(sink.dps[1].blobs, ["piece_kept"]);
});

test("missing, numeric or non-listed values are invalid", () => {
  assert.equal(ev.validate("window_selected", { source_class: "import" }).reason, "invalid_props");
  assert.equal(ev.validate("render_completed", { style: 1 }).reason, "invalid_props");
  assert.equal(ev.validate("checkout_started", { sku: "GA_PRINT_GICLEE_30X40", currency: "XYZ" }).reason, "invalid_props");
  assert.equal(ev.validate("toString", {}).reason, "unknown_event");
});

test("truncateIp: IPv4 to /24, IPv6 to /48", () => {
  assert.equal(ip.truncateIp("203.0.113.77"), "203.0.113.0");
  assert.equal(ip.truncateIp("2001:db8:1234:5678::1"), "2001:db8:1234::");
  assert.equal(ip.truncateIp("2001:0db8:0001:0002:0003:0004:0005:0006"), "2001:db8:1::");
  assert.equal(ip.truncateIp("not an ip"), null);
  assert.equal(ip.truncateIp(null), null);
});

// ---- POST /v1/events through the real Worker ------------------------------

const worker = await loadWorker();

function analyticsLines(lines) {
  return lines.filter((l) => l.includes('"msg":"analytics_event"')).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
}

test("POST /v1/events records one datapoint; a cookie changes nothing and none is set", async () => {
  const env = makeEnv({ ANALYTICS_MOCK: "1" });
  const call = caller(worker, env);
  const a = await captureLogs(() => call("POST", "/v1/events", { body: { event: "entry_path_chosen", props: { path: "import" } }, ip: "203.0.113.77" }));
  const b = await captureLogs(() => call("POST", "/v1/events", { body: { event: "entry_path_chosen", props: { path: "import" } }, cookie: "__Host-ga_c=abc; ga_session=xyz", ip: "203.0.113.78" }));
  for (const r of [a.result, b.result]) {
    assert.equal(r.status, 204);
    assert.equal(r.text, "");
    assert.deepEqual(r.setCookies, []);
  }
  assert.deepEqual(analyticsLines(a.lines).map((l) => [l.event, l.props]), [["entry_path_chosen", ["import"]]]);
  assert.deepEqual(analyticsLines(b.lines).map((l) => [l.event, l.props]), analyticsLines(a.lines).map((l) => [l.event, l.props]));
  // The access line's ip is middleware policy (consumer truncation: #112);
  // nothing the events path itself writes carries the address.
  assert.ok(!a.lines.filter((l) => !l.includes('"msg":"access"')).join("\n").includes("203.0.113"), "the events path logs no address");
});

test("POST /v1/events rejects sentinels, extra fields, server-only events, bad origin, media type and size", async () => {
  const env = makeEnv({ ANALYTICS_MOCK: "1" });
  const call = caller(worker, env);
  const cases = [
    [{ body: { event: "entry_path_chosen", props: { path: "import", t: WINDOW_START } } }, 400, "invalid_props"],
    [{ body: { event: "entry_path_chosen", props: { path: DEVICE_LABEL } } }, 400, "invalid_props"],
    [{ body: { event: "entry_path_chosen", props: { path: "import" }, extra: 1 } }, 400, "invalid_props"],
    [{ body: { event: "payment_result", props: { result: "paid" } } }, 400, "unknown_event"],
    [{ body: { event: "made_up" } }, 400, "unknown_event"],
    [{ body: { event: "entry_path_chosen", props: { path: "import" } }, origin: "https://evil.example" }, 403, "origin_forbidden"],
    [{ body: "event=entry_path_chosen", headers: { "Content-Type": "text/plain" } }, 415, "unsupported_media_type"],
    [{ body: { event: "entry_path_chosen", props: { path: "import", pad: "x".repeat(600) } } }, 413, "payload_too_large"],
  ];
  const { lines } = await captureLogs(async () => {
    for (const [opts, status, error] of cases) {
      const r = await call("POST", "/v1/events", { ip: "198.51.100.9", ...opts });
      assert.equal(r.status, status, JSON.stringify(opts).slice(0, 80));
      assert.equal(r.json?.error, error);
    }
  });
  assert.equal(analyticsLines(lines).length, 0, "nothing reached the sink");
  assert.deepEqual(scan([{ name: "events logs", kind: "log", content: lines.join("\n") }]), []);
});

test("POST /v1/events: the 61st request in a minute from one /24 gets 429", async () => {
  const env = makeEnv({ ANALYTICS_MOCK: "1" });
  const call = caller(worker, env);
  const statuses = [];
  const now = Date.now;
  Date.now = () => 1_700_000_000_000;
  try {
    await captureLogs(async () => {
      for (let i = 0; i < 61; i++) statuses.push((await call("POST", "/v1/events", { body: { event: "render_completed", props: { style: "flow" } }, ip: `192.0.2.${i}` })).status);
    });
  } finally {
    Date.now = now;
  }
  assert.deepEqual([statuses.slice(0, 60).every((s) => s === 204), statuses[60]], [true, 429]);
});
