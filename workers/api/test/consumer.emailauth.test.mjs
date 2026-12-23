// REL-103 (#43) email code sign-in and guest upgrade, with the REL-110
// mock transport. Synthetic addresses only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, seedMember, captureLogs, now } from "./helpers/env.mjs";
import { insideWindow } from "./helpers/clock.mjs";

const worker = await loadWorker();
const { generateCode } = await loadModule("src/consumer/emailAuth.ts", "emailauth");

const authEnv = (o = {}) =>
  makeEnv({
    TURNSTILE_MOCK: "1",
    MAIL_TRANSPORT: "mock",
    MAIL_HMAC_KEY: "m".repeat(40),
    EMAIL_CODE_KEY: "e".repeat(48),
    ...o,
  });

async function start(call, email, { cookie, ip = "203.0.113.5", token = "mock-pass" } = {}) {
  const body = cookie ? { email } : { email, turnstile_token: token };
  return call("POST", "/v1/auth/email/start", { body, cookie, ip });
}
async function codeFor(call, challengeId) {
  const r = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${challengeId}`);
  assert.equal(r.status, 200);
  if (r.json.messages.length === 0) return null;
  return /\b(\d{6})\b/.exec(r.json.messages[0].text)[1];
}
const verify = (call, challenge_id, code, cookie) => call("POST", "/v1/auth/email/verify", { body: { challenge_id, code }, cookie });
const wrongCode = (c) => String((Number(c) + 1) % 1_000_000).padStart(6, "0");

test("generateCode: 6 digits, varied", () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const c = generateCode();
    assert.match(c, /^\d{6}$/);
    seen.add(c);
  }
  assert.ok(seen.size > 490);
});

test("start: known and unknown addresses are indistinguishable (status, keys, headers, mail, timing)", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  seedMember(env.CONSUMER_DB, "member@example.com");
  const shape = (r) => ({
    status: r.status,
    keys: Object.keys(r.json).sort().join(","),
    headers: [...r.headers.keys()].filter((h) => h !== "x-request-id").sort().join(","),
    expires_in: r.json.expires_in,
  });
  const times = { known: [], unknown: [] };
  const shapes = new Set();
  for (let i = 0; i < 25; i++) {
    for (const [kind, addr] of [["known", "member@example.com"], ["unknown", `new${i}@example.com`]]) {
      const t0 = performance.now();
      const r = await start(call, addr, { ip: `10.${i}.${kind.length}.1` });
      times[kind].push(performance.now() - t0);
      shapes.add(JSON.stringify(shape(r)));
    }
  }
  assert.equal(shapes.size, 1, [...shapes].join("\n"));
  const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  assert.ok(Math.abs(median(times.known) - median(times.unknown)) < 20, "median timing differs by < 20 ms");
  // Per-address cap is 5/h: 5 mails for the known address, 25 for 25 unknown.
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE to_address = 'member@example.com'")[0].n, 5);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE to_address LIKE 'new%'")[0].n, 25);
  assert.equal(env.CONSUMER_DB.count("email_challenges"), 50, "same database work on every path");
});

test("start: the code is never stored; code_hmac is 64 hex; logs hold neither address nor code", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const { result: r, lines } = await captureLogs(() => start(call, "Visitor@Example.com"));
  assert.equal(r.status, 202);
  assert.deepEqual(r.json.expires_in, 600);
  assert.equal(r.json.resend_after, 60);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const code = await codeFor(call, r.json.challenge_id);
  const rows = env.CONSUMER_DB.q("SELECT * FROM email_challenges");
  assert.match(rows[0].code_hmac, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(rows).includes(code));
  assert.ok(!JSON.stringify(rows).includes(r.json.challenge_id), "challenge id only as a hash");
  for (const l of lines) {
    for (const s of ["visitor@example.com", "Visitor@Example.com", code, r.json.challenge_id]) assert.ok(!l.includes(s), `leak ${s}`);
  }
});

test("guest upgrade: same account becomes member, draft kept, cookie rotated, old cookie 401", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const g = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } });
  const guestTok = consumerCookieFrom(g.setCookies);
  const cookie = `__Host-ga_c=${guestTok}`;
  await call("PUT", "/v1/drafts/current", { cookie, body: { draft_id: "3b241101-e2bb-4255-8caf-4136c566a962", entry_path: "import", style_id: "flow", step: 4 } });
  const s = await start(call, "visitor@example.com", { cookie });
  assert.equal(s.status, 202);
  const code = await codeFor(call, s.json.challenge_id);
  const v = await verify(call, s.json.challenge_id, code.slice(0, 3) + " " + code.slice(3), cookie);
  assert.equal(v.status, 200, JSON.stringify(v.json));
  assert.deepEqual(v.json, { account: { id: g.json.account.id, kind: "member" }, upgraded: true, merged: false });
  const newTok = consumerCookieFrom(v.setCookies);
  assert.ok(newTok && newTok !== guestTok);
  assert.equal((await call("GET", "/v1/session", { cookie })).status, 401);
  const me = await call("GET", "/v1/session", { cookie: `__Host-ga_c=${newTok}` });
  assert.equal(me.json.account.kind, "member");
  assert.equal(me.json.has_email, true);
  assert.equal(me.json.email, "visitor@example.com", "members see their normalised address (S03 header contract)");
  assert.equal(env.CONSUMER_DB.q("SELECT step FROM drafts WHERE account_id = ?", g.json.account.id)[0].step, 4);
  assert.equal(env.CONSUMER_DB.count("email_challenges"), 0, "deleted on success");
});

test("wrong ×5 → 400 ×4 then 429; the right code afterwards still fails", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const s = await start(call, "w@example.com");
  const code = await codeFor(call, s.json.challenge_id);
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await verify(call, s.json.challenge_id, wrongCode(code))).status);
  assert.deepEqual(statuses, [400, 400, 400, 400, 429]);
  const after = await verify(call, s.json.challenge_id, code);
  assert.notEqual(after.status, 200);
  assert.equal(env.CONSUMER_DB.count("sessions"), 0);
});

test("expired code → 410 code_expired; reused code → 400", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const s = await start(call, "x@example.com");
  const code = await codeFor(call, s.json.challenge_id);
  env.CONSUMER_DB.raw.prepare("UPDATE email_challenges SET expires_at = ?").run(now() - 1);
  const ex = await verify(call, s.json.challenge_id, code);
  assert.equal(ex.status, 410);
  assert.equal(ex.json.error, "code_expired");

  const s2 = await start(call, "y@example.com", { ip: "203.0.113.9" });
  const code2 = await codeFor(call, s2.json.challenge_id);
  assert.equal((await verify(call, s2.json.challenge_id, code2)).status, 200);
  const reuse = await verify(call, s2.json.challenge_id, code2);
  assert.equal(reuse.status, 400);
  assert.equal(reuse.json.error, "invalid_code");
});

test("ten parallel wrong verifies: attempts ≤ 5 and at most five comparisons", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const s = await start(call, "p@example.com");
  const code = await codeFor(call, s.json.challenge_id);
  globalThis.__gaTestCounters = { hmacCompare: 0 };
  try {
    const rs = await Promise.all(Array.from({ length: 10 }, () => verify(call, s.json.challenge_id, wrongCode(code))));
    assert.ok(globalThis.__gaTestCounters.hmacCompare <= 5, `comparisons ${globalThis.__gaTestCounters.hmacCompare}`);
    assert.ok(rs.every((r) => r.status === 400 || r.status === 429));
    const row = env.CONSUMER_DB.q("SELECT attempts FROM email_challenges")[0];
    assert.ok(!row || row.attempts <= 5);
  } finally {
    delete globalThis.__gaTestCounters;
  }
});

test("merge: guest with a draft verifies a member's address → session belongs to M, draft moves, G gone", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const m = seedMember(env.CONSUMER_DB, "owner@example.com");
  env.CONSUMER_DB.raw.prepare("INSERT INTO drafts VALUES (?, '11111111-1111-4111-8111-111111111111', 'import', 'geo', 1, 1, 1, ?)").run(m, now() + 1000);
  const g = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } });
  const cookie = `__Host-ga_c=${consumerCookieFrom(g.setCookies)}`;
  await call("PUT", "/v1/drafts/current", { cookie, body: { draft_id: "3b241101-e2bb-4255-8caf-4136c566a962", entry_path: "import", style_id: "flow", step: 5 } });
  const s = await start(call, "OWNER@example.com", { cookie });
  const v = await verify(call, s.json.challenge_id, await codeFor(call, s.json.challenge_id), cookie);
  assert.equal(v.status, 200);
  assert.deepEqual(v.json, { account: { id: m, kind: "member" }, upgraded: false, merged: true });
  const drafts = env.CONSUMER_DB.q("SELECT account_id, draft_id, step FROM drafts");
  assert.deepEqual(drafts.map((d) => ({ ...d })), [{ account_id: m, draft_id: "3b241101-e2bb-4255-8caf-4136c566a962", step: 5 }]);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", g.json.account.id)[0].n, 0);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM identities WHERE subject = 'owner@example.com'")[0].n, 1);
  const me = await call("GET", "/v1/session", { cookie: `__Host-ga_c=${consumerCookieFrom(v.setCookies)}` });
  assert.equal(me.json.account.id, m);
});

test("no session: sign-in creates a member, or signs in to the existing one", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const s1 = await start(call, "fresh@example.com");
  const v1 = await verify(call, s1.json.challenge_id, await codeFor(call, s1.json.challenge_id));
  assert.equal(v1.status, 200);
  assert.equal(v1.json.upgraded, false);
  const s2 = await start(call, "fresh@example.com", { ip: "203.0.113.77" });
  const v2 = await verify(call, s2.json.challenge_id, await codeFor(call, s2.json.challenge_id));
  assert.equal(v2.json.account.id, v1.json.account.id);
  assert.equal(env.CONSUMER_DB.count("accounts"), 1);
  assert.equal(env.DB.count("token_accounts"), 0, "no maker token grant");
});

test("a challenge started by one guest cannot be finished by another session", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const a = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  const b = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  const s = await start(call, "bound@example.com", { cookie: a.cookie });
  const code = await codeFor(call, s.json.challenge_id);
  assert.equal((await verify(call, s.json.challenge_id, code, b.cookie)).status, 400);
  assert.equal((await verify(call, s.json.challenge_id, code)).status, 400);
  assert.equal((await verify(call, s.json.challenge_id, code, a.cookie)).status, 200);
});

test("throttles: 6th start for one address is 202 with no 6th mail; 21st from one /24 is 429", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  for (let i = 0; i < 6; i++) assert.equal((await start(call, "cap@example.com", { ip: `198.51.${i}.1` })).status, 202);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE to_address = 'cap@example.com'")[0].n, 5);
  for (let i = 0; i < 20; i++) assert.equal((await start(call, `ip${i}@example.com`, { ip: "192.0.2.10" })).status, 202, `call ${i + 1}`);
  const over = await start(call, "ip21@example.com", { ip: "192.0.2.11" });
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get("retry-after")) > 0);
});

test("guest session throttle: second start within 60 s → 429", () => insideWindow(async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const a = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  assert.equal((await start(call, "g1@example.com", { cookie: a.cookie })).status, 202);
  assert.equal((await start(call, "g2@example.com", { cookie: a.cookie })).status, 429);
}));

test("errors: missing key 503 auth_unconfigured (nothing written or sent); flag off 503; member 409; bad input 400; Turnstile 403", async () => {
  const noKey = authEnv({ EMAIL_CODE_KEY: "" });
  const r = await start(caller(worker, noKey), "a@example.com");
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "auth_unconfigured");
  assert.equal(noKey.CONSUMER_DB.count("email_challenges"), 0);
  assert.equal(noKey.CONSUMER_DB.count("mail_mock_outbox"), 0);
  assert.equal((await start(caller(worker, authEnv({ EMAIL_CODE_KEY: "short" })), "a@example.com")).status, 503);
  const off = await start(caller(worker, authEnv({ CONSUMER_EMAIL_SIGNIN: "0" })), "a@example.com");
  assert.equal(off.json.error, "signin_unavailable");

  const env = authEnv();
  const call = caller(worker, env);
  const mem = seedSession(env.CONSUMER_DB, seedMember(env.CONSUMER_DB, "m@example.com"));
  assert.equal((await start(call, "other@example.com", { cookie: mem.cookie })).status, 409, "a member cannot start for another address");
  assert.equal((await start(call, "m@example.com", { cookie: mem.cookie })).status, 202, "re-verification of the member's own address (REL-309)");
  assert.equal((await start(call, "not-an-email")).json.error, "invalid_email");
  assert.equal((await call("POST", "/v1/auth/email/start", { body: { email: "a@example.com", turnstile_token: "mock-pass", name: "x" } })).json.error, "unknown_field");
  assert.equal((await start(call, "a@example.com", { token: "bad" })).status, 403);
  assert.equal((await call("POST", "/v1/auth/email/start", { body: { email: "a@example.com" }, origin: "https://evil.example" })).status, 403);
  assert.equal((await verify(call, "x".repeat(22), "12345")).json.error, "invalid_code");
});

test("logout: revokes and clears; works without a session; Origin required", async () => {
  const env = authEnv();
  const call = caller(worker, env);
  const s = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB, "member"));
  assert.equal((await call("POST", "/v1/session/logout", { cookie: s.cookie, origin: "https://evil.example" })).status, 403);
  const r = await call("POST", "/v1/session/logout", { cookie: s.cookie });
  assert.equal(r.status, 204);
  assert.ok(r.setCookies.some((c) => /^__Host-ga_c=;/.test(c)));
  assert.equal((await call("GET", "/v1/session", { cookie: s.cookie })).status, 401);
  assert.equal((await call("POST", "/v1/session/logout")).status, 204);
});
