// REL-309 (#77) account deletion and retention, consumer side. Real
// router; fixture participants for pieces and orders; in-memory R2 for
// the ledger copy; mock mail. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, seedMember, captureLogs, now } from "./helpers/env.mjs";

const mod = await loadModule("test/helpers/deletion-worker.ts", "deletion-worker");
const worker = mod.default;
const { fx, runRetention } = mod;

class R2Shim {
  constructor() {
    this.objects = new Map();
  }
  async put(k, v) {
    this.objects.set(k, String(v));
  }
}
const envFor = (o = {}) =>
  makeEnv({ ACCOUNT_DELETE_ENABLED: "1", TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48), CONSUMER_BUCKET: new R2Shim(), ...o });
const key = () => "k" + Math.random().toString(36).slice(2).padEnd(20, "x");
const del = (call, cookie, body = { confirm: "DELETE", idempotency_key: key() }) => call("DELETE", "/v1/account", { cookie, body });

// A member who has just verified a code: the real email flow.
async function freshMember(call, env, email) {
  const s = await call("POST", "/v1/auth/email/start", { body: { email, turnstile_token: "mock-pass" }, ip: `10.9.${Math.floor(Math.random() * 250)}.1` });
  const m = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
  const code = /\b(\d{6})\b/.exec(m.json.messages[0].text)[1];
  const v = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code } });
  assert.equal(v.status, 200);
  return { accountId: v.json.account.id, cookie: `__Host-ga_c=${consumerCookieFrom(v.setCookies)}` };
}
function seedConsent(db, accountId) {
  const pid = "prn_" + Math.random().toString(36).slice(2);
  db.raw.prepare("INSERT INTO consent_principals (id, account_id, created_at) VALUES (?, ?, ?)").run(pid, accountId, now());
  db.raw
    .prepare("INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at) VALUES (?, ?, 'make_artwork', 'given', 'p', 'h', 'en', 1, '[]', '{}', ?)")
    .run("cev_" + pid, pid, now());
  return pid;
}
const rows = (db, table, where = "1=1", ...b) => db.q(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`, ...b)[0].n;

test("preview: any consumer, no-store, lists what goes, what stays and the tails; 401 without a session", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const g = seedAccount(env.CONSUMER_DB);
  fx.orders.push({ ref: "ORD-PREV", accountId: g, stage: "in_production", contact: "c" });
  const r = await call("GET", "/v1/account/deletion-preview", { cookie: seedSession(env.CONSUMER_DB, g).cookie });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(r.json.deleted_now, ["recipes", "previews", "draft_masters", "drafts", "support_questions", "sign_in_identities", "sessions"]);
  assert.deepEqual(r.json.tails, { backups_days: 30, logs_days: 7 });
  assert.equal(r.json.orders[0].effect, "finish_then_delete");
  assert.equal((await call("GET", "/v1/account/deletion-preview")).status, 401);
});

test("flag off → 404; bad confirm 400; foreign Origin 403; member without a fresh code 403 reauth_required", async () => {
  const off = envFor({ ACCOUNT_DELETE_ENABLED: undefined });
  const g = seedAccount(off.CONSUMER_DB);
  assert.equal((await del(caller(worker, off), seedSession(off.CONSUMER_DB, g).cookie)).status, 404);
  const env = envFor();
  const call = caller(worker, env);
  const m = seedMember(env.CONSUMER_DB, "old@example.com");
  const cookie = seedSession(env.CONSUMER_DB, m).cookie;
  assert.equal((await del(call, cookie, { confirm: "yes", idempotency_key: key() })).status, 400);
  assert.equal((await call("DELETE", "/v1/account", { cookie, body: { confirm: "DELETE", idempotency_key: key() }, origin: "https://evil.example" })).status, 403);
  const r = await del(call, cookie);
  assert.deepEqual([r.status, r.json.error], [403, "reauth_required"]);
  assert.equal(rows(env.CONSUMER_DB, "accounts", "id = ?", m), 1, "nothing deleted");
});

test("member, no order: everything goes at once, consents stay unlinked, ledger in D1 and R2, one mail, cookie cleared", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await freshMember(call, env, "leaver@example.com");
  fx.pieces.set(m.accountId, ["pc_1", "pc_2"]);
  env.CONSUMER_DB.raw.prepare("INSERT INTO drafts VALUES (?, '3b241101-e2bb-4255-8caf-4136c566a962', 'import', 'flow', 2, 1, 1, ?)").run(m.accountId, now() + 999);
  const pid = seedConsent(env.CONSUMER_DB, m.accountId);

  const { result: r, lines } = await captureLogs(() => del(call, m.cookie));
  assert.equal(r.status, 202, JSON.stringify(r.json));
  assert.equal(r.json.state, "completed");
  assert.ok(r.setCookies.some((c) => /^__Host-ga_c=;/.test(c) || /Max-Age=0/.test(c)), "cookie cleared");
  const db = env.CONSUMER_DB;
  for (const t of ["accounts", "identities", "sessions", "drafts"]) assert.equal(rows(db, t, t === "accounts" ? "id = ?" : "account_id = ?", m.accountId), 0, t);
  assert.equal(rows(db, "email_challenges", "email_norm = 'leaver@example.com'"), 0);
  assert.equal(fx.pieces.has(m.accountId), false);
  assert.equal(rows(db, "consent_events", "principal_id = ?", pid), 1, "consent events stay");
  assert.equal(db.q("SELECT account_id FROM consent_principals WHERE id = ?", pid)[0].account_id, null, "principal unlinked");
  const ledger = db.q("SELECT subject_kind k, subject_id id FROM deletion_ledger ORDER BY k, id").map((x) => `${x.k}:${x.id}`);
  for (const want of [`account:${m.accountId}`, "draft:3b241101-e2bb-4255-8caf-4136c566a962", "piece:pc_1", "piece:pc_2", "r2_object:recipes/pc_1"]) assert.ok(ledger.includes(want), want);
  assert.ok(ledger.some((l) => l.startsWith("identity:")));
  assert.equal(env.CONSUMER_BUCKET.objects.size, ledger.length, "one R2 ledger object per subject");
  assert.ok([...env.CONSUMER_BUCKET.objects.keys()].every((k) => /^ops\/deletion-ledger\/\d{4}\/\d{2}\/\d{2}\//.test(k)));
  assert.ok([...env.CONSUMER_BUCKET.objects.values()].every((v) => !v.includes("@")), "no address in the ledger");
  const mails = db.q("SELECT template, text FROM mail_mock_outbox WHERE to_address = 'leaver@example.com' AND template = 'account_deleted'");
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /30 days/);
  assert.equal(lines.join("\n").includes("leaver@example.com"), false);
  // Old cookie is dead; the address now behaves like any unknown one.
  assert.equal((await call("GET", "/v1/session", { cookie: m.cookie })).status, 401);
  const again = await call("POST", "/v1/auth/email/start", { body: { email: "leaver@example.com", turnstile_token: "mock-pass" }, ip: "10.77.1.1" });
  assert.equal(again.status, 202);
});

test("guest: no code needed; second request after completion is refused by the dead session", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const g = seedAccount(env.CONSUMER_DB);
  const { cookie } = seedSession(env.CONSUMER_DB, g);
  const r = await del(call, cookie);
  assert.deepEqual([r.status, r.json.state], [202, "completed"]);
  assert.equal((await del(call, cookie)).status, 401);
});

test("order in production: account kept as pending_orders, identity gone; deferred phase needs REPRINT_WINDOW_DAYS, then completes", async () => {
  const env = envFor({ RETENTION_ENABLED: "1" });
  const call = caller(worker, env);
  const m = await freshMember(call, env, "maker-wait@example.com");
  fx.orders.push({ ref: "ORD-LIVE", accountId: m.accountId, stage: "in_production", contact: "J. D." });
  fx.orders.push({ ref: "ORD-Q", accountId: m.accountId, stage: "queued", contact: "J. D." });
  fx.refunds.length = 0;
  const r = await del(call, m.cookie);
  assert.equal(r.json.state, "deferred");
  assert.deepEqual(r.json.orders.map((o) => [o.order_ref, o.effect]).sort(), [["ORD-LIVE", "finish_then_delete"], ["ORD-Q", "cancel_and_refund"]]);
  assert.deepEqual(fx.refunds, ["ORD-Q"], "queued order cancelled with exactly one refund");
  const db = env.CONSUMER_DB;
  assert.equal(db.q("SELECT deletion_state s FROM accounts WHERE id = ?", m.accountId)[0].s, "pending_orders");
  assert.equal(rows(db, "identities", "account_id = ?", m.accountId), 0);
  assert.match(db.q("SELECT text FROM mail_mock_outbox WHERE template = 'account_deleted'")[0].text, /One order is already being made/);

  // Order finishes; window unset → alert, nothing deleted.
  const live = fx.orders.find((o) => o.ref === "ORD-LIVE");
  live.stage = "terminal";
  live.terminalAt = now() - 100 * 86400;
  const { lines } = await captureLogs(() => runRetention(env));
  assert.ok(lines.some((l) => l.includes("reprint_window_unset")));
  assert.equal(rows(db, "accounts", "id = ?", m.accountId), 1);

  env.REPRINT_WINDOW_DAYS = "60";
  const res = await runRetention(env);
  assert.ok(res.counts.deferred_orders >= 1);
  assert.equal(live.contact, null, "contact erased after the window");
  assert.equal(rows(db, "accounts", "id = ?", m.accountId), 0);
  assert.equal(db.q("SELECT state FROM deletion_requests WHERE account_ref = ?", m.accountId)[0].state, "completed");
  assert.equal(rows(db, "deletion_ledger", "subject_kind = 'order_contact' AND subject_id = 'ORD-LIVE'"), 1);
});

test("fault after step 3: request left failed; the daily run completes it; a second run changes nothing; no duplicate ledger rows", async () => {
  const env = envFor({ RETENTION_ENABLED: "1" });
  const call = caller(worker, env);
  const g = seedAccount(env.CONSUMER_DB);
  fx.pieces.set(g, ["pc_f"]);
  globalThis.__gaDeletionStopAfter = 3;
  let r;
  try {
    r = await del(call, seedSession(env.CONSUMER_DB, g).cookie);
  } finally {
    delete globalThis.__gaDeletionStopAfter;
  }
  assert.equal(r.status, 202);
  const db = env.CONSUMER_DB;
  assert.deepEqual({ ...db.q("SELECT state, step FROM deletion_requests")[0] }, { state: "failed", step: 3 });
  assert.equal(rows(db, "sessions", "account_id = ? AND revoked_at IS NULL", g), 0, "sessions already revoked");
  const before = rows(db, "deletion_ledger");
  await runRetention(env);
  assert.equal(db.q("SELECT state FROM deletion_requests")[0].state, "completed");
  assert.equal(rows(db, "accounts", "id = ?", g), 0);
  const after1 = rows(db, "deletion_ledger");
  assert.ok(after1 > before);
  await runRetention(env);
  assert.equal(rows(db, "deletion_ledger"), after1, "second run changes nothing");
  assert.equal(db.q("SELECT COUNT(*) n FROM (SELECT subject_kind, subject_id FROM deletion_ledger GROUP BY 1,2 HAVING COUNT(*) > 1)")[0].n, 0);
});

test("stale guests: only the one with no order and no open checkout is purged; fresh guests and members stay", async () => {
  const env = envFor({ RETENTION_ENABLED: "1" });
  const db = env.CONSUMER_DB;
  const old = now() - 40 * 86400;
  const [plain, checkout, paid] = [0, 1, 2].map(() => seedAccount(db, "guest", { at: old }));
  fx.openCheckout.add(checkout);
  fx.orders.push({ ref: "ORD-G", accountId: paid, stage: "terminal", contact: null, terminalAt: old });
  const fresh = seedAccount(db, "guest");
  const member = seedAccount(db, "member", { at: old });
  const res = await runRetention(env);
  assert.equal(res.counts.stale_guests, 1);
  assert.equal(rows(db, "accounts", "id = ?", plain), 0);
  for (const id of [checkout, paid, fresh, member]) assert.equal(rows(db, "accounts", "id = ?", id), 1);
});

test("purges, dry run and the gate: expired sessions, codes, lookups > 24 h, drafts; dry run counts only; unset flag does nothing", async () => {
  const env = envFor({ RETENTION_ENABLED: "1", RETENTION_DRY_RUN: "1" });
  const db = env.CONSUMER_DB;
  const a = seedAccount(db, "member");
  seedSession(db, a, { expiresIn: -3 * 86400 });
  db.raw.prepare("INSERT INTO email_challenges (id_hash, account_id, purpose, email_norm, code_hmac, created_at, expires_at) VALUES ('h', NULL, 'sign_in', 'x@example.com', 'c', 1, 2)").run();
  db.raw.prepare("INSERT INTO order_lookups (id_hash, email_hmac, created_at, expires_at) VALUES ('l', 'e', ?, ?)").run(now() - 2 * 86400, now() - 2 * 86400 + 600);
  db.raw.prepare("INSERT INTO drafts VALUES (?, '3b241101-e2bb-4255-8caf-4136c566a962', 'import', 'flow', 2, 1, 1, 5)").run(a);
  assert.equal(await runRetention(envFor()), null, "RETENTION_ENABLED unset → nothing runs");
  const dry = await runRetention(env);
  assert.deepEqual([dry.counts.expired_sessions, dry.counts.email_codes, dry.counts.order_lookups, dry.counts.drafts], [1, 1, 1, 1]);
  assert.equal(rows(db, "sessions") + rows(db, "email_challenges") + rows(db, "order_lookups") + rows(db, "drafts"), 4, "dry run deletes nothing");
  assert.equal(db.q("SELECT dry_run FROM retention_runs")[0].dry_run, 1);
  env.RETENTION_DRY_RUN = undefined;
  await runRetention(env);
  assert.equal(rows(db, "sessions") + rows(db, "email_challenges") + rows(db, "order_lookups") + rows(db, "drafts"), 0);
  const last = db.q("SELECT detail_json FROM retention_runs ORDER BY started_at DESC, rowid DESC LIMIT 1")[0].detail_json;
  assert.doesNotMatch(last, /@/);
});
