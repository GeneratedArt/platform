// REL-105 (#78) order lookup without an account. Real router, mock mail,
// mock Turnstile, fixture order seams. Synthetic orders and addresses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, captureLogs, seedMember, seedSession } from "./helpers/env.mjs";

const mod = await loadModule("test/helpers/orders-worker.ts", "orders-worker");
const worker = mod.default;
const { fixtures } = mod;
const { maskDestination, maskEmail, normaliseOrderNumber } = await loadModule("src/orders/mask.ts", "mask");

fixtures.orders.set("GA7K2QX9", { orderId: "ord_synthetic_1", emailNorm: "buyer@example.com" });

const envFor = (o = {}) =>
  makeEnv({ ORDER_LOOKUP_ENABLED: "1", TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48), ...o });
let ipN = 0;
const freshIp = () => `192.0.${(ipN = (ipN + 1) % 250)}.${10 + (ipN % 200)}`;
const start = (call, order_number, email, opts = {}) =>
  call("POST", "/v1/orders/lookup", { body: { order_number, email, turnstile_token: opts.token ?? "mock-pass" }, ip: opts.ip ?? freshIp(), cookie: opts.cookie });
const verify = (call, lookup_id, code, cookie) => call("POST", "/v1/orders/lookup/verify", { body: { lookup_id, code }, cookie });
async function mailedCode(call, lookupId) {
  const r = await call("GET", `/v1/internal/mail-mock?idempotency_key=order_lookup:${lookupId}`);
  if (!r.json?.messages?.length) return null;
  return /\b(\d{6})\b/.exec(r.json.messages[0].text)[1];
}

test("flag off → 404 on both routes; seams or key missing → 503", async () => {
  const off = caller(worker, envFor({ ORDER_LOOKUP_ENABLED: undefined }));
  assert.equal((await start(off, "GA7K2QX9", "buyer@example.com")).status, 404);
  assert.equal((await verify(off, "x".repeat(22), "123456")).status, 404);
  const nokey = caller(worker, envFor({ EMAIL_CODE_KEY: undefined }));
  const r = await start(nokey, "GA7K2QX9", "buyer@example.com");
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "order_lookup_unavailable");
});

test("match and non-match: same status, keys, headers and timing; one mail per match, none otherwise", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const shapes = new Set();
  const t = { match: [], miss: [] };
  for (let i = 0; i < 40; i++) {
    // Fresh env every 3 starts keeps the per-order and per-address caps out of the way.
    const e = i % 3 === 0 ? envFor() : env;
    const c = e === env ? call : caller(worker, e);
    for (const [kind, num, addr] of [["match", "GA7K2QX9", "buyer@example.com"], ["miss", "ZZ99ZZ99", `nobody${i}@example.com`]]) {
      const t0 = performance.now();
      const r = await start(c, num, addr);
      t[kind].push(performance.now() - t0);
      shapes.add(JSON.stringify({ s: r.status, k: Object.keys(r.json).sort(), st: r.json.status, h: [...r.headers.keys()].filter((h) => h !== "x-request-id").sort() }));
      assert.match(r.json.lookup_id, /^[A-Za-z0-9_-]{16,64}$/);
    }
  }
  assert.equal(shapes.size, 1, [...shapes].join("\n"));
  const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  const p95 = (a) => a.sort((x, y) => x - y)[Math.floor(a.length * 0.95)];
  assert.ok(Math.abs(med(t.match) - med(t.miss)) < 15, `median ${med(t.match)} vs ${med(t.miss)}`);
  assert.ok(Math.abs(p95(t.match) - p95(t.miss)) < 30, `p95 ${p95(t.match)} vs ${p95(t.miss)}`);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE to_address LIKE 'nobody%'")[0].n, 0);
  assert.ok(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE template = 'order_lookup_code'")[0].n >= 1);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM order_lookups WHERE order_id IS NULL")[0].n > 0, true, "a row is written for non-matches too");
});

test("right number, wrong address → no mail (pair must match); normalised number and address match", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const wrong = await start(call, "GA7K2QX9", "someone-else@example.com");
  assert.equal(wrong.status, 202);
  assert.equal(await mailedCode(call, wrong.json.lookup_id), null);
  const norm = await start(call, " ga7k-2qx9 ", " Buyer@Example.COM ");
  assert.ok(await mailedCode(call, norm.json.lookup_id), "normalised pair matches");
});

test("correct code → grant on a new guest session; mail has the code only; nothing sensitive logged", async () => {
  const env = envFor();
  const call = caller(worker, env);
  fixtures.grants.length = 0;
  const { result: s, lines } = await captureLogs(() => start(call, "GA7K2QX9", "buyer@example.com"));
  const code = await mailedCode(call, s.json.lookup_id);
  const mail = env.CONSUMER_DB.q("SELECT subject, text, html FROM mail_mock_outbox WHERE template = 'order_lookup_code'")[0];
  assert.doesNotMatch(mail.subject + mail.text + mail.html, /GA7K2QX9|ord_synthetic|http/i, "no order number, id or link in the mail");
  const { result: v, lines: vlines } = await captureLogs(() => verify(call, s.json.lookup_id, code.slice(0, 3) + "-" + code.slice(3)));
  assert.equal(v.status, 200);
  assert.deepEqual(v.json, { ok: true, order: { id: "ord_synthetic_1" } });
  const tok = consumerCookieFrom(v.setCookies);
  assert.ok(tok, "guest session issued");
  assert.equal(fixtures.grants.length, 1);
  assert.equal(fixtures.grants[0].orderId, "ord_synthetic_1");
  assert.equal(fixtures.grants[0].source, "lookup");
  assert.equal(env.CONSUMER_DB.q("SELECT kind FROM accounts WHERE id = ?", fixtures.grants[0].accountId)[0].kind, "guest");
  const all = [...lines, ...vlines].join("\n");
  for (const secret of ["ord_synthetic_1", "buyer@example.com", "GA7K2QX9", code, s.json.lookup_id, "192.0."]) {
    if (secret === "192.0.") assert.doesNotMatch(all, /"ip":"192\.0\.\d+\.\d+"/, "only the IP prefix is logged");
    else assert.equal(all.includes(secret), false, `log leaks ${secret}`);
  }
  assert.equal(env.CONSUMER_DB.raw.prepare("SELECT * FROM order_lookups").all().some((r) => JSON.stringify(r).includes(s.json.lookup_id)), false, "lookup_id not stored");
  // Single use.
  assert.equal((await verify(call, s.json.lookup_id, code)).status, 400);
});

test("signed-in member keeps their account; the grant goes to it and no cookie is reissued", async () => {
  const env = envFor();
  const call = caller(worker, env);
  fixtures.grants.length = 0;
  const memberId = seedMember(env.CONSUMER_DB, "member@example.com");
  const m = { accountId: memberId, cookie: `__Host-ga_c=${seedSession(env.CONSUMER_DB, memberId).token}` };
  const s = await start(call, "GA7K2QX9", "buyer@example.com", { cookie: m.cookie });
  const code = await mailedCode(call, s.json.lookup_id);
  const v = await verify(call, s.json.lookup_id, code, m.cookie);
  assert.equal(v.status, 200);
  assert.equal(consumerCookieFrom(v.setCookies), null);
  assert.equal(fixtures.grants[0].accountId, m.accountId);
});

test("five wrong codes lock: 400 ×4 then 429; the right code afterwards is refused; expired and unknown share one body", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const s = await start(call, "GA7K2QX9", "buyer@example.com");
  const code = await mailedCode(call, s.json.lookup_id);
  const wrong = String((Number(code) + 1) % 1e6).padStart(6, "0");
  const st = [];
  for (let i = 0; i < 5; i++) st.push((await verify(call, s.json.lookup_id, wrong)).status);
  assert.deepEqual(st, [400, 400, 400, 400, 429]);
  assert.equal((await verify(call, s.json.lookup_id, code)).status, 429);

  const s2 = await start(call, "GA7K2QX9", "buyer@example.com");
  const c2 = await mailedCode(call, s2.json.lookup_id);
  env.CONSUMER_DB.raw.prepare("UPDATE order_lookups SET expires_at = 1").run();
  const expired = await verify(call, s2.json.lookup_id, c2);
  const unknown = await verify(call, "A".repeat(22), "123456");
  const miss = await start(call, "ZZ99ZZ99", "x@example.com");
  const nomatch = await verify(call, miss.json.lookup_id, "123456");
  // request_id differs per response; everything else is one body.
  const shape = (r) => [r.status, Object.keys(r.json).sort().join(","), r.json.error];
  for (const r of [expired, unknown, nomatch]) assert.deepEqual(shape(r), [400, "error,request_id", "invalid_or_expired"]);
});

test("ten parallel verifies with the right code: exactly one grant", async () => {
  const env = envFor();
  const call = caller(worker, env);
  fixtures.grants.length = 0;
  const s = await start(call, "GA7K2QX9", "buyer@example.com");
  const code = await mailedCode(call, s.json.lookup_id);
  const rs = await Promise.all(Array.from({ length: 10 }, () => verify(call, s.json.lookup_id, code)));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(fixtures.grants.length, 1);
});

test("limits: per IP 5 / 10 min → 429; per address and per order 3 / h → still 202 but no 4th mail", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const st = [];
  for (let i = 0; i < 6; i++) st.push((await start(call, "ZZ99ZZ99", `ip${i}@example.com`, { ip: "203.0.113.50" })).status);
  assert.deepEqual(st, [202, 202, 202, 202, 202, 429]);
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const r = await start(call, "GA7K2QX9", "buyer@example.com");
    assert.equal(r.status, 202);
    ids.push(r.json.lookup_id);
  }
  const codes = await Promise.all(ids.map((id) => mailedCode(call, id)));
  assert.deepEqual(codes.map((c) => c !== null), [true, true, true, false]);
});

test("input: bad format 400 invalid_input (same for any value); unknown field 400; Turnstile 403; Origin 403", async () => {
  const call = caller(worker, envFor());
  for (const [n, e] of [["ab", "buyer@example.com"], ["GA7K2QX9", "not-an-email"], [123, "buyer@example.com"]]) {
    const r = await start(call, n, e);
    assert.deepEqual([r.status, r.json.error], [400, "invalid_input"]);
  }
  const extra = await call("POST", "/v1/orders/lookup", { body: { order_number: "GA7K2QX9", email: "buyer@example.com", turnstile_token: "mock-pass", x: 1 }, ip: freshIp() });
  assert.equal(extra.status, 400);
  assert.equal((await start(call, "GA7K2QX9", "buyer@example.com", { token: "nope" })).status, 403);
  const foreign = await call("POST", "/v1/orders/lookup", { body: { order_number: "GA7K2QX9", email: "buyer@example.com", turnstile_token: "mock-pass" }, origin: "https://evil.example" });
  assert.equal(foreign.status, 403);
});

test("mask helpers: destination keeps initials, city, country; email keeps first letters and TLD", () => {
  const d = maskDestination({ name: "Jane Q Example-Doe", line1: "7 Sentinel Street", postcode: "8000", city: "Example City", country: "fr", phone: "+33 1 23 45 67 89" });
  assert.deepEqual(d, { initials: "J. Q. E.", city: "Example City", country: "FR" });
  assert.doesNotMatch(JSON.stringify(d), /Sentinel|8000|\+33/);
  assert.equal(maskEmail("buyer@example.com"), "b•••@e•••.com");
  assert.equal(normaliseOrderNumber(" ga7k-2qx9 "), "GA7K2QX9");
  assert.equal(normaliseOrderNumber("GA7K"), null);
});
