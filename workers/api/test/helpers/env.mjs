// Shared Env + seeding helpers for consumer tests.
import { createHash, randomBytes } from "node:crypto";
import { freshConsumerDb, KVShim } from "./d1.mjs";
import { freshMakerDb } from "./maker.mjs";
import { ORIGIN } from "./app.mjs";

export const JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";

export function makeEnv(overrides = {}) {
  return {
    DB: freshMakerDb(),
    CONSUMER_DB: freshConsumerDb(),
    SESSIONS: new KVShim(),
    RATE_LIMIT: new KVShim(),
    JWT_SECRET,
    COOKIE_DOMAIN: "localhost",
    ALLOWED_ORIGINS: `${ORIGIN},https://www.generatedart.com`,
    ...overrides,
  };
}

export const now = () => Math.floor(Date.now() / 1000);

export function token() {
  return randomBytes(32).toString("base64url");
}

export function sha256hex(s) {
  return createHash("sha256").update(s).digest("hex");
}

let n = 0;
export function seedAccount(db, kind = "guest", { at = now() } = {}) {
  const id = `acct_${kind}_${++n}_${randomBytes(4).toString("hex")}`;
  db.raw.prepare("INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, kind, at, at);
  return id;
}

export function seedSession(db, accountId, { expiresIn = 3600, revoked = false, lastSeenAgo = 0 } = {}) {
  const t = token();
  const h = sha256hex(t);
  const at = now();
  db.raw
    .prepare("INSERT INTO sessions (id_hash, account_id, created_at, last_seen_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(h, accountId, at - lastSeenAgo, at - lastSeenAgo, at + expiresIn, revoked ? at : null);
  return { token: t, hash: h, cookie: `__Host-ga_c=${t}` };
}

export function seedMember(db, email) {
  const id = seedAccount(db, "member");
  db.raw
    .prepare("INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (?, ?, 'email', ?, ?, ?)")
    .run(`idn_${randomBytes(6).toString("hex")}`, id, email, now(), now());
  return id;
}

// Capture console output while `fn` runs, so tests can assert that no
// secret (cookie value, hash, email, code) reaches a log line.
export async function captureLogs(fn) {
  const lines = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(String).join(" "));
  try {
    const result = await fn();
    return { result, lines };
  } finally {
    Object.assign(console, orig);
  }
}
