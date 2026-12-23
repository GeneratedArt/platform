// REL-101 (#32) consumer identity: schema, cookie, session guards,
// Origin check, and isolation from maker sessions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { D1Shim, applyMigrations, consumerMigrationsDir, migrationFiles, apiDir } from "./helpers/d1.mjs";
import { loadWorker, loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, captureLogs, JWT_SECRET, now } from "./helpers/env.mjs";

const worker = await loadWorker();
const session = await loadModule("src/consumer/session.ts", "session");
const cookies = await loadModule("src/lib/cookies.ts", "cookies");
const jwt = await loadModule("src/auth/jwt.ts", "jwt");

// ---------------------------------------------------------------- schema

test("migration: every consumer migration has a down/ twin", () => {
  for (const f of migrationFiles()) {
    const down = join(consumerMigrationsDir, "down", f.replace(/\.sql$/, ".down.sql"));
    assert.doesNotThrow(() => readFileSync(down), `missing ${down}`);
  }
});

test("migration: identities (type, subject) is unique; kind CHECK; cascade on account delete", () => {
  const env = makeEnv();
  const db = env.CONSUMER_DB;
  const a = seedAccount(db, "member");
  const ins = db.raw.prepare(
    "INSERT INTO identities (id, account_id, type, subject, created_at) VALUES (?, ?, 'email', 'visitor@example.com', 1)",
  );
  ins.run("i1", a);
  assert.throws(() => ins.run("i2", a), /UNIQUE/);
  // Same subject under another type is a different identity.
  db.raw.prepare("INSERT INTO identities (id, account_id, type, subject, created_at) VALUES ('i3', ?, 'passkey', 'visitor@example.com', 1)").run(a);
  assert.throws(
    () => db.raw.prepare("INSERT INTO accounts (id, kind, created_at, updated_at) VALUES ('x', 'admin', 1, 1)").run(),
    /CHECK/,
  );
  seedSession(db, a);
  db.raw.prepare("DELETE FROM accounts WHERE id = ?").run(a);
  assert.equal(db.count("identities"), 0);
  assert.equal(db.count("sessions"), 0);
});

test("migration: down file leaves no table; re-apply gives the same schema", () => {
  const db = applyMigrations(new D1Shim(), consumerMigrationsDir, { upTo: "0002_identity.sql" });
  const schema = () => db.q("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name");
  const before = schema();
  db.raw.exec(readFileSync(join(consumerMigrationsDir, "down", "0002_identity.down.sql"), "utf8"));
  assert.deepEqual(
    db.q("SELECT name FROM sqlite_master WHERE name IN ('accounts','identities','sessions')"),
    [],
  );
  db.raw.exec(readFileSync(join(consumerMigrationsDir, "0002_identity.sql"), "utf8"));
  assert.deepEqual(schema(), before);
});

test("migration: no maker migration on origin/main is edited or removed", (t) => {
  let out;
  try {
    execFileSync("git", ["rev-parse", "--verify", "origin/main"], { cwd: apiDir, stdio: "ignore" });
    out = execFileSync("git", ["diff", "--stat", "--diff-filter=a", "origin/main", "--", "migrations"], { cwd: apiDir }).toString();
  } catch {
    t.skip("origin/main not available in this checkout");
    return;
  }
  assert.equal(out.trim(), "");
});

// ---------------------------------------------------------------- unit

test("cookie: __Host-ga_c with Path=/, Secure, HttpOnly, SameSite=Lax and no Domain", () => {
  const h = cookies.consumerCookieHeader("tok", 2592000);
  assert.match(h, /^__Host-ga_c=tok; /);
  for (const part of ["Path=/", "Secure", "HttpOnly", "SameSite=Lax", "Max-Age=2592000"]) {
    assert.ok(h.split("; ").includes(part), `missing ${part}`);
  }
  assert.doesNotMatch(h, /domain=/i);
});

test("session token: 43-char base64url, distinct; hash is 64-char hex SHA-256", async () => {
  const a = session.newSessionToken();
  const b = session.newSessionToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  const h = await session.hashSessionToken(a);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, a);
  assert.equal(await session.hashSessionToken("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("session ttl: 30 days by default, env override, bad values ignored", () => {
  assert.equal(session.sessionTtl({}, "guest"), 30 * 86400);
  assert.equal(session.sessionTtl({ CONSUMER_SESSION_TTL_MEMBER_S: "600" }, "member"), 600);
  assert.equal(session.sessionTtl({ CONSUMER_SESSION_TTL_GUEST_S: "-5" }, "guest"), 30 * 86400);
});

// ---------------------------------------------------------------- GET /v1/session

test("GET /v1/session: seeded guest → 200 kind guest, no-store", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const acct = seedAccount(env.CONSUMER_DB, "guest");
  const s = seedSession(env.CONSUMER_DB, acct);
  const r = await call("GET", "/v1/session", { cookie: s.cookie });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.account, { id: acct, kind: "guest" });
  assert.equal(typeof r.json.session.expires_at, "number");
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("GET /v1/session: no cookie → 401 unauthenticated", async () => {
  const call = caller(worker, makeEnv());
  const r = await call("GET", "/v1/session");
  assert.equal(r.status, 401);
  assert.equal(r.json.error, "unauthenticated");
});

for (const [label, opts] of [
  ["expired", { expiresIn: -1 }],
  ["revoked", { revoked: true }],
]) {
  test(`GET /v1/session: ${label} session → 401 session_expired and cookie cleared`, async () => {
    const env = makeEnv();
    const call = caller(worker, env);
    const s = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB), opts);
    const r = await call("GET", "/v1/session", { cookie: s.cookie });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, "session_expired");
    assert.ok(r.setCookies.some((c) => /^__Host-ga_c=;/.test(c) && /Max-Age=0/.test(c)));
  });
}

test("GET /v1/session: unknown or malformed token → 401 session_expired", async () => {
  const call = caller(worker, makeEnv());
  for (const cookie of ["__Host-ga_c=" + "A".repeat(43), "__Host-ga_c=short", "__Host-ga_c=" + "x".repeat(500)]) {
    const r = await call("GET", "/v1/session", { cookie });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, "session_expired");
  }
});

test("GET /v1/session: missing CONSUMER_DB binding fails closed with 503", async () => {
  const env = makeEnv();
  delete env.CONSUMER_DB;
  const r = await caller(worker, env)("GET", "/v1/session", { cookie: "__Host-ga_c=" + "A".repeat(43) });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "consumer_unconfigured");
});

test("sliding lifetime: touched at most once per hour, cookie Max-Age refreshed", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const acct = seedAccount(env.CONSUMER_DB);
  const fresh = seedSession(env.CONSUMER_DB, acct, { expiresIn: 100 });
  const r1 = await call("GET", "/v1/session", { cookie: fresh.cookie });
  assert.equal(r1.status, 200);
  assert.equal(consumerCookieFrom(r1.setCookies), null, "recently seen: no write, no cookie");
  const before = env.CONSUMER_DB.q("SELECT expires_at FROM sessions WHERE id_hash = ?", fresh.hash)[0].expires_at;
  assert.ok(before <= now() + 100);

  const stale = seedSession(env.CONSUMER_DB, acct, { expiresIn: 100, lastSeenAgo: 3601 });
  const r2 = await call("GET", "/v1/session", { cookie: stale.cookie });
  assert.equal(r2.status, 200);
  const row = env.CONSUMER_DB.q("SELECT last_seen_at, expires_at FROM sessions WHERE id_hash = ?", stale.hash)[0];
  assert.ok(row.expires_at >= now() + 30 * 86400 - 5);
  assert.ok(row.last_seen_at >= now() - 5);
  assert.equal(consumerCookieFrom(r2.setCookies), stale.token);
  assert.equal(r2.json.session.expires_at, row.expires_at);
});

// ---------------------------------------------------------------- DELETE /v1/session + Origin

test("DELETE /v1/session: foreign or missing Origin → 403 origin_forbidden, row untouched", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const s = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  for (const origin of ["https://evil.example", null, "null", "https://generatedart.com.evil.example"]) {
    const r = await call("DELETE", "/v1/session", { cookie: s.cookie, origin });
    assert.equal(r.status, 403, `origin ${origin}`);
    assert.equal(r.json.error, "origin_forbidden");
  }
  assert.equal(env.CONSUMER_DB.q("SELECT revoked_at FROM sessions WHERE id_hash = ?", s.hash)[0].revoked_at, null);
});

test("DELETE /v1/session: non-JSON body → 415", async () => {
  const env = makeEnv();
  const s = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  const r = await caller(worker, env)("DELETE", "/v1/session", {
    cookie: s.cookie,
    body: "a=1",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  assert.equal(r.status, 415);
  assert.equal(r.json.error, "unsupported_media_type");
});

test("DELETE /v1/session: allowed Origin → 204, revoked_at set, cookie cleared, reuse → 401", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const s = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  const r = await call("DELETE", "/v1/session", { cookie: s.cookie });
  assert.equal(r.status, 204);
  assert.ok(env.CONSUMER_DB.q("SELECT revoked_at FROM sessions WHERE id_hash = ?", s.hash)[0].revoked_at > 0);
  assert.ok(r.setCookies.some((c) => /^__Host-ga_c=;/.test(c)));
  const again = await call("GET", "/v1/session", { cookie: s.cookie });
  assert.equal(again.status, 401);
  assert.equal(again.json.error, "session_expired");
});

test("CORS: preflight from an allowed origin is answered; a foreign origin gets no ACAO", async () => {
  const call = caller(worker, makeEnv());
  const ok = await call("OPTIONS", "/v1/session", {
    headers: { "Access-Control-Request-Method": "DELETE" },
  });
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://generatedart.com");
  assert.equal(ok.headers.get("access-control-allow-credentials"), "true");
  const bad = await call("OPTIONS", "/v1/session", {
    origin: "https://evil.example",
    headers: { "Access-Control-Request-Method": "DELETE" },
  });
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
});

// ---------------------------------------------------------------- isolation

test("isolation: a consumer cookie alone gets 401 on maker routes", async () => {
  const env = makeEnv({ ADMIN_USER_IDS: "1" });
  const call = caller(worker, env);
  const s = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB, "member"));
  for (const [m, p, body] of [
    ["GET", "/v1/me"],
    ["GET", "/v1/tokens/account"],
    ["POST", "/v1/projects", { title: "x" }],
    ["GET", "/v1/internal/stats"],
  ]) {
    const r = await call(m, p, { cookie: s.cookie, body });
    assert.equal(r.status, 401, `${m} ${p} → ${r.status}`);
  }
});

test("isolation: a valid maker ga_session JWT alone gets 401 on GET /v1/session", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const user = env.DB.q("SELECT id, address FROM users LIMIT 1")[0];
  const { token } = await jwt.issueSession(JWT_SECRET, user.id, user.address);
  const maker = await call("GET", "/v1/me", { cookie: `ga_session=${token}` });
  assert.equal(maker.status, 200, "the maker JWT itself is valid");
  const r = await call("GET", "/v1/session", { cookie: `ga_session=${token}` });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, "unauthenticated");
  // A JWT pasted into the consumer cookie slot is not a session either.
  const r2 = await call("GET", "/v1/session", { cookie: `__Host-ga_c=${token}` });
  assert.equal(r2.status, 401);
});

test("no token grant: consumer accounts and calls leave maker token tables unchanged", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const counts = () => [env.DB.count("token_accounts"), env.DB.count("token_ledger"), env.DB.count("users")];
  const before = counts();
  const created = await session.createAccountWithSession(env, "guest");
  const m = await session.createAccountWithSession(env, "member");
  for (const t of [created.session.token, m.session.token]) {
    assert.equal((await call("GET", "/v1/session", { cookie: `__Host-ga_c=${t}` })).status, 200);
    assert.equal((await call("DELETE", "/v1/session", { cookie: `__Host-ga_c=${t}` })).status, 204);
  }
  assert.deepEqual(counts(), before);
});

test("rotateSession revokes the old row and issues a new one in one batch", async () => {
  const env = makeEnv();
  const acct = seedAccount(env.CONSUMER_DB);
  const old = seedSession(env.CONSUMER_DB, acct);
  const fresh = await session.rotateSession(env, old.hash, acct, "member");
  const rows = env.CONSUMER_DB.q("SELECT id_hash, revoked_at FROM sessions WHERE account_id = ? ORDER BY created_at", acct);
  assert.equal(rows.length, 2);
  assert.ok(rows.find((r) => r.id_hash === old.hash).revoked_at > 0);
  assert.equal(rows.find((r) => r.id_hash === fresh.idHash).revoked_at, null);
});

// ---------------------------------------------------------------- logs

test("logs: no line contains the cookie token or its hash", async () => {
  const env = makeEnv();
  const call = caller(worker, env);
  const s = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB));
  const expired = seedSession(env.CONSUMER_DB, seedAccount(env.CONSUMER_DB), { expiresIn: -1 });
  const { lines } = await captureLogs(async () => {
    await call("GET", "/v1/session", { cookie: s.cookie });
    await call("GET", "/v1/session", { cookie: expired.cookie });
    await call("DELETE", "/v1/session", { cookie: s.cookie, origin: "https://evil.example" });
    await call("DELETE", "/v1/session", { cookie: s.cookie });
  });
  assert.ok(lines.length >= 4, "access lines were captured");
  for (const secret of [s.token, s.hash, expired.token, expired.hash]) {
    assert.ok(!lines.some((l) => l.includes(secret)), "secret leaked into a log line");
  }
});
