// REL-309 (#77): the six faults left from the review of 23 December 2026.
// Real routes, webhooks and daily job; fake payments, mock supplier, synthetic people only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { apiDir } from "./helpers/d1.mjs";
import { captureLogs, makeEnv, seedAccount, seedMember, seedSession } from "./helpers/env.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { makePng } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";
import { commerceDb, loadCommerceWorker, paidOrder } from "./fixtures/commerce/builders.mjs";
import { deliver } from "./fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
const worker = await loadWorker();
const merge = await loadModule("src/consumer/merge.ts", "merge-faults");
const DAY = 86400;
const nowS = () => Math.floor(Date.now() / 1000);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const DELETE_ENV = { ACCOUNT_DELETE_ENABLED: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60" };

let sup, pay;
beforeEach(() => {
  sup = new W.MockSupplier(); W.resetMockSupplier(sup);
  pay = new W.FakePayments(); W.resetFakePayments(pay);
});

// ── 1. a lost dispute ──────────────────────────────────────────────────────
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const daily = (t, at) => quiet(() => W.JOBS["0 4 * * *"].consumer_retention(t.env, at));
const contact = (t) => ({ snap: t.db.q("SELECT ship_to_json s, contact_email e FROM order_snapshots")[0], addr: t.db.q("SELECT ship_to_json s FROM order_addresses")[0].s, quote: t.db.q("SELECT ship_to_json s FROM quotes")[0].s });
const files = (t) => [...t.bucket.objects.keys()].filter((k) => k.startsWith(`masters/ordered/${t.orderId}/`));
async function dispute(t, pi = order(t).payment_intent_id) {
  const d = pay.dispute(pi, { amountMinor: order(t).captured_minor });
  await quiet(() => deliver(t, "charge.dispute.created", d.id));
  return d;
}
const closeDispute = (t, d, status) => { pay.setDispute(d.id, status); return quiet(() => deliver(t, "charge.dispute.closed", d.id)); };
async function deleteAccount(t) {
  t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(nowS(), t.account);
  const r = await quiet(() => t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } }));
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.state, "deferred");
}

test("a lost dispute: name, address, email and print file go 60 days after it closed; the order record stays and the account is released", async () => {
  const t = await quiet(() => paidOrder({ env: DELETE_ENV }));
  const d = await dispute(t);
  await deleteAccount(t);
  await daily(t, nowS() + 400 * DAY);
  assert.equal(contact(t).snap.e, t.email, "an open dispute keeps everything, however long it takes");
  await closeDispute(t, d, "lost");
  assert.deepEqual([order(t).status, order(t).dispute_outcome], ["disputed", "lost"]);
  const closed = t.db.q("SELECT closed_at c FROM disputes")[0].c;

  await daily(t, closed + 60 * DAY - 1);
  assert.match(contact(t).snap.s, /Käuferin/);
  assert.equal(files(t).length, 1);

  await daily(t, closed + 60 * DAY);
  const c = contact(t);
  assert.deepEqual([c.snap.e, c.snap.s, c.addr, c.quote], [null, '{"erased":1,"country":"DE"}', '{"erased":1,"country":"DE"}', null]);
  assert.deepEqual(files(t), []);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", t.account)[0].n, 0, "nothing holds the account any more");
  assert.equal(order(t).captured_minor, 1345);
  assert.equal(t.db.q("SELECT outcome o FROM disputes")[0].o, "lost");
  assert.deepEqual(t.db.raw.prepare("PRAGMA foreign_key_check").all(), []);
});

test("a lost dispute with another one open, or with a print still on its way, erases nothing yet; the preview gives the date once it is known", async () => {
  const t = await quiet(() => paidOrder({ env: DELETE_ENV }));
  const at = t.db.q("SELECT hold_until h FROM job_fulfilment")[0].h;
  const tick = (x) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, x));
  const soid = () => t.db.q("SELECT supplier_order_id s FROM production_jobs")[0].s;
  await tick(at + 1);
  sup.advance(soid(), "shipped", { id: "shp_f" });
  await tick(at + 60);
  const first = await dispute(t), second = await dispute(t);
  await closeDispute(t, first, "lost");
  const preview = async () => (await t.call("GET", "/v1/account/deletion-preview", { cookie: t.cookie, origin: null })).json.orders[0];
  assert.deepEqual([(await preview()).effect, (await preview()).kept_until], ["finish_then_delete", null], "the second dispute is open");
  assert.equal(await W.eraseOrderContact(t.env, t.orderId, nowS()), "not_terminal");
  assert.throws(() => t.db.raw.prepare("UPDATE orders SET contact_erased_at = 5 WHERE id = ?").run(t.orderId), /contact_erasure_invalid/);

  await closeDispute(t, second, "lost");
  const until = new Date((t.db.q("SELECT MAX(closed_at) c FROM disputes")[0].c + 60 * DAY) * 1000).toISOString().slice(0, 10);
  assert.deepEqual([(await preview()).effect, (await preview()).kept_until], ["already_terminal", until]);
  await deleteAccount(t);
  await daily(t, nowS() + 100 * DAY);
  assert.equal(contact(t).snap.e, t.email, "the parcel is still on its way");
  sup.advance(soid(), "delivered");
  await tick(at + DAY);
  await daily(t, nowS() + 100 * DAY);
  assert.equal(contact(t).snap.e, null);
  assert.deepEqual(files(t), []);
});

// ── pieces ─────────────────────────────────────────────────────────────────
const pEnv = (o = {}) => makeEnv({
  TURNSTILE_MOCK: "1", EMAIL_CODE_KEY: "e".repeat(48), CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"),
  SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1", ...DELETE_ENV, ...o,
});
const raw = (env) => env.CONSUMER_DB.raw;
async function consent(call, cookie, ...purposes) {
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  const ids = [];
  for (const purpose of purposes) {
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.equal(r.status, 201, r.text);
    ids.push(r.json.consent.id);
  }
  return ids;
}
async function person(env, call) {
  const acct = seedMember(env.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const s = seedSession(env.CONSUMER_DB, acct);
  await consent(call, s.cookie, "make_artwork", "keep_recipe");
  return { acct, ...s };
}
let seed = 1;
const keep = (call, cookie, key = randomUUID()) => call("POST", "/v1/pieces", { cookie, headers: { "Idempotency-Key": key }, body: {
  schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
  recipe: { points_q16: syntheticRecipe(seed++).points.map((p) => Math.round(p * 65535)) },
  provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
  preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
} });
const n = (env, table) => raw(env).prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
const retention = async (env, at) => {
  const { runRetention } = await loadModule("test/helpers/deletion-worker.ts", "deletion-worker-faults");
  return quiet(() => runRetention(env, at));
};
/** Runs `fn` once, just before the first bucket call that matches. */
function beforeCall(env, kind, match, fn) {
  const b = env.CONSUMER_BUCKET, real = b[kind].bind(b);
  b[kind] = async (key, ...a) => { if (match.test(String(key))) { b[kind] = real; await fn(); } return real(key, ...a); };
}

test("a piece saved while the account is being deleted goes too, and the account with it; an account stuck like that is freed by the daily job", async () => {
  const env = pEnv(), call = caller(worker, env);
  const m = await person(env, call);
  await keep(call, m.cookie);
  raw(env).prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(nowS(), m.acct);
  // The mail of step 5 is where a save that began earlier lands.
  raw(env).exec(`CREATE TRIGGER late_piece AFTER UPDATE OF step ON deletion_requests WHEN NEW.step = 4 BEGIN
    INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
    VALUES ('late', NEW.account_ref, 'kept', 0, 'flow', '1.0.0', 1, 'late', 1, 1, 1); END`);
  const r = await quiet(() => call("DELETE", "/v1/account", { cookie: m.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } }));
  assert.deepEqual([r.status, r.json.state, n(env, "pieces"), n(env, "accounts")], [202, "completed", 0, 0]);
  assert.ok(raw(env).prepare("SELECT 1 x FROM deletion_ledger WHERE subject_kind = 'piece' AND subject_id = 'late'").get());

  raw(env).exec("DROP TRIGGER late_piece");
  const stuck = await person(env, call);
  await keep(call, stuck.cookie);
  raw(env).prepare("INSERT INTO deletion_requests (id, account_ref, requested_at, state, step) VALUES ('stuck', ?, 1, 'failed', 6)").run(stuck.acct);
  assert.equal((await retention(env)).counts.resume_deletions, 1);
  assert.deepEqual([n(env, "pieces"), n(env, "accounts")], [0, 0]);
});

test("a piece deleted while it is being saved leaves no file, and the save is refused; a repeated save that raced another keeps its files", async () => {
  const env = pEnv(), call = caller(worker, env);
  const m = await person(env, call);
  const [given] = raw(env).prepare("SELECT id FROM consent_events WHERE purpose = 'keep_recipe'").all().map((x) => x.id);
  beforeCall(env, "put", /^recipes\//, async () => { const r = await call("POST", `/v1/consents/${given}/withdraw`, { cookie: m.cookie, body: {} }); assert.equal(r.status, 200, r.text); });
  const r = await quiet(() => keep(call, m.cookie));
  assert.equal(r.status, 409, r.text);
  assert.equal(n(env, "pieces"), 0);
  assert.deepEqual([...env.CONSUMER_BUCKET.keys("recipes/"), ...env.CONSUMER_BUCKET.keys("previews/")], []);

  await consent(call, m.cookie, "keep_recipe");
  const key = randomUUID(), s = seed;
  let other;
  beforeCall(env, "put", /^previews\//, async () => { seed = s; other = await keep(call, m.cookie, key); });
  const first = await quiet(() => keep(call, m.cookie, key));
  assert.deepEqual([first.status, other.status, n(env, "pieces")], [201, 200, 1]);
  assert.equal(env.CONSUMER_BUCKET.keys("recipes/").length, 1);
  assert.equal(env.CONSUMER_BUCKET.keys("previews/").length, 1);
});

test("one account that cannot be released does not hold back the next; the run reports the failure", async () => {
  const env = pEnv();
  const ids = [1, 2, 3].map(() => seedAccount(env.CONSUMER_DB, "member"));
  raw(env).exec("UPDATE accounts SET deletion_state = 'pending_orders'");
  const blocked = raw(env).prepare("SELECT id FROM accounts ORDER BY rowid LIMIT 1").get().id;
  raw(env).exec(`CREATE TRIGGER stays BEFORE DELETE ON accounts WHEN OLD.id = '${blocked}' BEGIN SELECT RAISE(ABORT, 'stays'); END`);
  const t = { env }, at = nowS();
  await quiet(() => W.JOBS["0 4 * * *"].consumer_retention(t.env, at).catch(() => {}));
  assert.deepEqual(raw(env).prepare("SELECT id FROM accounts WHERE id <> 'acc_unlinked'").all().map((x) => x.id), [blocked]);
  assert.equal(ids.length, 3);
  const run = raw(env).prepare("SELECT errors, detail_json d FROM retention_runs").get();
  assert.equal(run.errors, 1);
  assert.equal(JSON.parse(run.d).deferred_orders, -1);
});

// ── 5. a guest's withdrawal ────────────────────────────────────────────────
const mergeInto = async (env, guest, member) => {
  await env.CONSUMER_DB.batch(merge.mergeGuestStatements(env.CONSUMER_DB, guest, member));
};
merge.registerMergeRule({ table: "consent_principals", column: "account_id", mode: "repoint" });
merge.registerMergeRule({ table: "pieces", column: "account_id", mode: "repoint" });
const shift = (env, by) => raw(env).prepare("UPDATE consent_principals SET merged_at = merged_at - ?").run(by);

test("a guest withdraws the consent to keep, then signs in to an account: its pieces stay, and saving asks again; a withdrawal in the account still counts", async () => {
  const env = pEnv(), call = caller(worker, env);
  const m = await person(env, call);
  assert.equal((await keep(call, m.cookie)).status, 201);
  const g = seedAccount(env.CONSUMER_DB, "guest"), gs = seedSession(env.CONSUMER_DB, g);
  const [given] = await consent(call, gs.cookie, "keep_recipe");
  assert.equal((await call("POST", `/v1/consents/${given}/withdraw`, { cookie: gs.cookie, body: {} })).status, 200);
  await mergeInto(env, g, m.acct);
  assert.equal((await retention(env)).counts.withdrawn_pieces, 0);
  assert.equal(n(env, "pieces"), 1);
  assert.equal((await keep(call, m.cookie)).status, 403, "the latest answer was no: ask again before saving");

  // In the account itself: given again, withdrawn while something held the piece.
  shift(env, 10);
  const [again] = await consent(call, m.cookie, "keep_recipe");
  env.CONSUMER_BUCKET.failNext("delete");
  await quiet(() => call("POST", `/v1/consents/${again}/withdraw`, { cookie: m.cookie, body: {} }));
  assert.equal(n(env, "pieces"), 1, "precondition: the delete failed");
  await retention(env, nowS() + 5);
  assert.equal(n(env, "pieces"), 0);
});

test("a withdrawal in the account that an order held back is finished, also after a guest with a withdrawn consent of their own signs in", async () => {
  const env = pEnv(), call = caller(worker, env);
  const m = await person(env, call);
  await keep(call, m.cookie);
  const [given] = raw(env).prepare("SELECT id FROM consent_events WHERE purpose = 'keep_recipe'").all().map((x) => x.id);
  env.CONSUMER_BUCKET.failNext("delete");
  await quiet(() => call("POST", `/v1/consents/${given}/withdraw`, { cookie: m.cookie, body: {} }));
  raw(env).exec("UPDATE pieces SET status = 'kept'"); // as after a refusal by an order
  assert.equal(n(env, "pieces"), 1);
  const g = seedAccount(env.CONSUMER_DB, "guest"), gs = seedSession(env.CONSUMER_DB, g);
  const [other] = await consent(call, gs.cookie, "keep_recipe");
  await call("POST", `/v1/consents/${other}/withdraw`, { cookie: gs.cookie, body: {} });
  await mergeInto(env, g, m.acct);
  assert.equal((await retention(env)).counts.withdrawn_pieces, 1);
  assert.equal(n(env, "pieces"), 0);
});

// ── 6. another person's problem report ─────────────────────────────────────
test("deleting an account closes only the report its own request opened, and not one that another open request joined", async () => {
  const t = await quiet(() => paidOrder({}));
  const now = nowS();
  const issue = (id, key) => t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES (?, ?, 'customer', 'damage', 'x', 'open', ?, ?)").run(id, t.orderId, key, now);
  const request = (id, account, iss) => t.db.raw.prepare("INSERT INTO support_requests (id, ref, account_id, order_id, category, description, policy_flag, state, idempotency_key, mail_state, created_at, order_issue_id) SELECT ?, ?, ?, ?, 'damaged', 'x', 'not_applicable', 'received', ?, 'pending', ?, ?").run(id, "R" + id, account, t.orderId, id, now, iss);
  const other = seedMember(t.db, "other@example.test");
  issue("owners", "order-page-key");
  issue("own", "support:sr_own");
  issue("shared", "support:sr_shared");
  request("sr_joined", other, "owners");
  request("sr_own", other, "own");
  request("sr_shared", other, "shared");
  request("sr_owner", t.account, "shared");
  await quiet(() => W.supportDeletionParticipant.immediate(t.env, { accountId: other, requestId: "dr", now }));
  const state = Object.fromEntries(t.db.q("SELECT id, state s FROM order_issues").map((x) => [x.id, x.s]));
  assert.deepEqual(state, { owners: "open", own: "closed", shared: "open" });
  assert.equal(t.db.q("SELECT COUNT(*) n FROM support_requests")[0].n, 1);
});

// ── the migration ──────────────────────────────────────────────────────────
test("0054 goes up, down and up again, and leaves rows as they are", async () => {
  const db = commerceDb();
  const up = readFileSync(join(apiDir, "migrations-consumer", "0054_deletion_faults.sql"), "utf8");
  const down = readFileSync(join(apiDir, "migrations-consumer", "down", "0054_deletion_faults.down.sql"), "utf8");
  const schema = () => db.raw.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((x) => [x.type, x.name, x.sql?.replace(/\s+/g, " ")]);
  const after = schema();
  db.raw.prepare("INSERT INTO consent_principals (id, account_id, created_at) VALUES ('p', NULL, 7)").run();
  db.raw.exec(down);
  assert.doesNotMatch(JSON.stringify(schema()), /merged_at|dispute_outcome = 'lost'/);
  db.raw.exec(up);
  assert.deepEqual(schema(), after);
  assert.deepEqual({ ...db.raw.prepare("SELECT * FROM consent_principals").get() }, { id: "p", account_id: null, created_at: 7, merged_at: null });
});
