// REL-309 (#77): what a deletion reaches beyond the account's own rows, and
// what stops one failure from holding back the others. Support requests and
// photos (REL-507 #85), open checkouts of a single piece, the withdrawal of
// keep_recipe, print files after the reprint window, a sign-in while the
// deletion is half done. Real worker, fake payments, mock supplier, mock mail,
// in-memory D1 and R2; synthetic people and addresses only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { caller, loadModule } from "./helpers/app.mjs";
import { captureLogs, makeEnv, seedAccount, seedMember, seedSession } from "./helpers/env.mjs";
import { R2Shim, sha256hex } from "./fixtures/commerce/r2.mjs";
import { ADDRESSES, MASTER_BYTES, TOKEN_KEY, WEBHOOK_SECRET, commerceDb, driveTo, loadCommerceWorker, paidOrder, seedOrder, seedOrderableProof, seedProof, signWebhook } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const { replayDeletionLedger } = await loadModule("src/account/replay.ts", "deletion-replay-scope");
const D = await loadModule("src/account/deletion.ts", "deletion-scope");
const E = await loadModule("src/account/export.ts", "export-scope");
const O = await loadModule("src/account/orderParticipant.ts", "order-participant-scope");
let pay;
beforeEach(() => {
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
  W.registerOrderMailer(async () => ({ ok: true }));
});

const DAY = 86400;
const ENV = {
  ACCOUNT_DELETE_ENABLED: "1", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60", SUPPORT_INTAKE_ENABLED: "1", TURNSTILE_MOCK: "1",
  MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", EMAIL_CODE_KEY: "e".repeat(48),
  PIECE_KEY_V1: randomBytes(32).toString("base64"), ALERT_MOCK: "1", ANALYTICS_MOCK: "1",
};
const now = () => Math.floor(Date.now() / 1000);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const one = (t, sql, ...b) => t.db.raw.prepare(sql).get(...b);
const n = (t, sql, ...b) => one(t, sql, ...b).n;
const key = () => "k" + randomBytes(10).toString("hex");
const del = (t, cookie = t.cookie, account = t.account) => {
  t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), account);
  return quiet(() => t.call("DELETE", "/v1/account", { cookie, body: { confirm: "DELETE", idempotency_key: key() } }));
};
const retention = (t, at = now()) => W.JOBS["0 4 * * *"].consumer_retention(t.env, at);
const TEXT = "SENTINEL-TEXT the corner is bent";
const report = (t, body, cookie = t.cookie) => quiet(() => t.call("POST", "/v1/support/requests", { cookie, body: { description: TEXT, idempotency_key: key(), turnstile_token: "mock-pass", ...body } }));

function photo(t, { orderId, requestId = null, id = `sph_${randomBytes(16).toString("hex")}` }) {
  t.bucket.put(`support/${id}.jpg`, new Uint8Array([1, 2, 3]));
  t.db.raw
    .prepare("INSERT INTO support_photos (id, request_id, seq, order_id, uploader_session_hash, r2_key, content_type, bytes, sha256, created_at) VALUES (?, ?, ?, ?, 'h', ?, 'image/jpeg', 3, 's', ?)")
    .run(id, requestId, requestId ? 1 : null, orderId, `support/${id}.jpg`, now());
  return id;
}

const lastCode = (t) => /\b\d{6}\b/.exec(one(t, "SELECT text x FROM mail_mock_outbox WHERE template = 'sign_in_code' ORDER BY rowid DESC LIMIT 1").x)[0];

/** A real order whose checkout is still open. */
async function openCheckout() {
  const db = commerceDb();
  const bucket = new R2Shim();
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1", TERMS_VERSION: "0.1.0-draft",
    SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SUPPLIER_TOKEN_KEY: TOKEN_KEY, PUBLIC_API_BASE: "https://api.example.test", ...ENV,
  });
  const account = seedMember(db, "buyer@example.test");
  const { cookie } = seedSession(db, account);
  const call = caller(W.default, env);
  const proof = seedOrderableProof(db, account, { masterSha: sha256hex(MASTER_BYTES) });
  await bucket.put(one({ db }, "SELECT master_key k FROM proofs WHERE id = ?", proof.proofId).k, MASTER_BYTES);
  const q = await call("POST", "/v1/quotes", { cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  const o = await call("POST", "/v1/orders", { cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": key() } });
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  return { db, bucket, env, call, account, cookie, proof, orderId, sid: one({ db }, "SELECT session_id s FROM checkout_attempts WHERE order_id = ?", orderId).s };
}

// ------------------------------------------------------------ support

test("support: a question without an order goes with the account, also one that only gave its email; other people's stay", async () => {
  const t = await paidOrder({ env: ENV });
  const email = one(t, "SELECT subject s FROM identities WHERE account_id = ? AND type = 'email'", t.account).s;
  for (const [contact, cookie] of [["elsewhere@example.test", t.cookie], [email, null], ["other@example.test", null]]) {
    const r = await report(t, { category: "other", contact_email: contact }, cookie);
    assert.equal(r.status, 201, r.text);
  }
  assert.equal((await del(t)).status, 202);
  assert.deepEqual(t.db.raw.prepare("SELECT contact_email e FROM support_requests").all().map((r) => r.e), ["other@example.test"]);
});

test("support: a report on an order keeps its text while the order can need it, loses the account at once, and is erased with the contact", async () => {
  const t = await paidOrder({ env: ENV });
  const other = seedMember(t.db, "other@example.test");
  const theirs = await seedOrder(t.db, other);
  await driveTo(t.db, theirs.orderId, "delivered");
  const r = await report(t, { category: "damaged", order_ref: t.orderId });
  assert.equal(r.status, 201, r.text);
  const reqId = one(t, "SELECT id FROM support_requests").id;
  t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES ('iss_x', ?, 'customer', 'damage', ?, 'open', 'x', 1)").run(t.orderId, TEXT);
  t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES ('iss_y', ?, 'customer', 'damage', 'theirs', 'open', 'y', 1)").run(theirs.orderId);
  const mine = photo(t, { orderId: t.orderId, requestId: reqId });
  const kept = photo(t, { orderId: theirs.orderId });

  assert.equal((await del(t)).status, 202);
  assert.deepEqual({ ...one(t, "SELECT account_id a, session_hash s, description d FROM support_requests") }, { a: null, s: null, d: TEXT });
  assert.ok(await t.bucket.head(`support/${mine}.jpg`), "ops can still see the damage while the order is open to a reprint");

  t.db.raw.prepare("UPDATE refunds SET state = 'succeeded' WHERE order_id = ?").run(t.orderId);
  const v = one(t, "SELECT status, version FROM orders WHERE id = ?", t.orderId);
  if (v.status !== "refunded") {
    t.db.raw.prepare("UPDATE orders SET status = 'refunded', version = version + 1, refunded_minor = captured_minor, updated_at = ? WHERE id = ?").run(now(), t.orderId);
  }
  const at = now() + 61 * DAY;
  const remove = t.bucket.delete.bind(t.bucket);
  let refusals = 2; // the print file and the photo
  t.bucket.delete = async (k) => { if (refusals-- > 0) throw new Error("injected"); return remove(k); };
  await quiet(() => retention(t, at));
  assert.ok(await t.bucket.head(`support/${mine}.jpg`), "precondition: the first run could not delete the photo");
  const { lines } = await captureLogs(() => retention(t, at + DAY));
  assert.deepEqual({ ...one(t, "SELECT description d, category c, ref IS NOT NULL r FROM support_requests") }, { d: "[erased]", c: "damaged", r: 1 });
  assert.equal(one(t, "SELECT description d FROM order_issues WHERE id = 'iss_x'").d, "[erased]");
  assert.equal(await t.bucket.head(`support/${mine}.jpg`), null);
  assert.notEqual(one(t, "SELECT deleted_at d FROM support_photos WHERE id = ?", mine).d, null);
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger WHERE subject_kind = 'support_photo' AND subject_id = ?", mine), 1);
  // Nobody else's.
  assert.equal(one(t, "SELECT description d FROM order_issues WHERE id = 'iss_y'").d, "theirs");
  assert.ok(await t.bucket.head(`support/${kept}.jpg`));
  assert.ok(!lines.join("\n").includes("SENTINEL-TEXT"));
  assert.ok(![...t.bucket.objects.keys()].filter((k) => k.startsWith("ops/")).some((k) => new TextDecoder().decode(t.bucket.objects.get(k).bytes).includes("SENTINEL-TEXT")));
  const before = JSON.stringify(t.db.raw.prepare("SELECT * FROM support_requests").all());
  await quiet(() => retention(t, at + 2 * DAY));
  assert.equal(JSON.stringify(t.db.raw.prepare("SELECT * FROM support_requests").all()), before, "a replay changes nothing");
});

test("support: a guest's question follows the guest into the member account it signs in to", async () => {
  const t = await paidOrder({ env: ENV });
  const guest = seedAccount(t.db, "guest");
  const g = seedSession(t.db, guest);
  assert.equal((await report(t, { category: "other", contact_email: "typed@example.test" }, g.cookie)).status, 201);
  const email = one(t, "SELECT subject s FROM identities WHERE account_id = ?", t.account).s;
  const s = await quiet(() => t.call("POST", "/v1/auth/email/start", { cookie: g.cookie, body: { email } }));
  assert.equal(s.status, 202, s.text);
  const code = lastCode(t);
  const v = await quiet(() => t.call("POST", "/v1/auth/email/verify", { cookie: g.cookie, body: { challenge_id: s.json.challenge_id, code } }));
  assert.equal(v.json.merged, true, v.text);
  assert.equal(one(t, "SELECT account_id a FROM support_requests").a, t.account);
});

test("support after a restore: a deleted photo and a deleted question that come back are removed again", async () => {
  const t = await paidOrder({ env: ENV });
  const T0 = now();
  const gone = photo(t, { orderId: t.orderId });
  await D.recordLedger(t.env, null, [{ kind: "support_photo", id: gone }, { kind: "account", id: t.account }, { kind: "r2_object", id: `masters/ordered/${t.orderId}/` }], T0);
  await report(t, { category: "other", contact_email: "x@example.test" });
  t.db.raw.exec("DELETE FROM deletion_ledger"); // the restore rewound it
  const r = await quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true }));
  assert.deepEqual(r.remaining, []);
  assert.equal(r.found.support_photo, 1);
  assert.notEqual(one(t, "SELECT deleted_at d FROM support_photos WHERE id = ?", gone).d, null);
  assert.equal(n(t, "SELECT COUNT(*) n FROM support_requests WHERE order_id IS NULL"), 0);
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger WHERE subject_id LIKE 'masters/ordered/%'"), 1, "the entry is back, so the daily job does not repeat it");
});

// ------------------------------------------------------ one piece, its orders

test("piece with an open checkout: the session is expired before the row goes; a payment that still arrives is refunded once and prints nothing", async () => {
  const t = await openCheckout();
  pay.calls.length = 0;
  let rowAtExpire;
  const expire = pay.expireSession.bind(pay);
  pay.expireSession = async (id) => {
    rowAtExpire = one(t, "SELECT status s FROM pieces WHERE id = ?", t.proof.pieceId)?.s;
    return expire(id);
  };
  const r = await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }));
  assert.equal(r.status, 204, r.text);
  assert.equal(rowAtExpire, "kept", "expired first");
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", t.proof.pieceId), 0);
  assert.equal(one(t, "SELECT status s FROM orders WHERE id = ?", t.orderId).s, "cancelled");
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ? AND deletion_state = 'active'", t.account), 1);

  // The provider reports a payment for the expired session after all.
  pay.complete(t.sid);
  const evt = JSON.stringify({ id: "evt_late", type: "checkout.session.completed", livemode: false, data: { object: { id: t.sid } } });
  const h = await quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  assert.equal(h.status, 200, h.text);
  assert.ok(["paid_unfulfillable", "refund_pending", "refunded"].includes(one(t, "SELECT status s FROM orders WHERE id = ?", t.orderId).s));
  assert.equal(n(t, "SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId), 1);
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(n(t, "SELECT COUNT(*) n FROM production_jobs WHERE order_id = ?", t.orderId), 0);
});

test("piece whose checkout was just paid: 409 payment_in_progress, claimed, nothing deleted; the next try deletes it and the print file is safe", async () => {
  const t = await openCheckout();
  pay.complete(t.sid);
  const r = await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }));
  assert.deepEqual([r.status, r.json.error], [409, "payment_in_progress"]);
  assert.equal(one(t, "SELECT status s FROM pieces WHERE id = ?", t.proof.pieceId).s, "kept");
  assert.equal(one(t, "SELECT status s FROM orders WHERE id = ?", t.orderId).s, "paid");
  const again = await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }));
  assert.equal(again.status, 200, again.text);
  assert.ok(await t.bucket.head(one(t, "SELECT ordered_master_key k FROM order_snapshots WHERE order_id = ?", t.orderId).k));
});

test("piece with an open checkout while the provider is down: 503, nothing deleted or cancelled", async () => {
  const t = await openCheckout();
  pay.expireSession = async () => { throw new W.PaymentError("unavailable", "down"); };
  const r = await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }));
  assert.deepEqual([r.status, r.json.error], [503, "payment_unavailable"]);
  assert.equal(one(t, "SELECT status s FROM pieces WHERE id = ?", t.proof.pieceId).s, "kept");
  assert.equal(one(t, "SELECT status s FROM orders WHERE id = ?", t.orderId).s, "awaiting_payment");
});

test("withdrawing keep_recipe with a paid order in the hold: the print file is copied before the piece goes; one that cannot be copied stays and the daily job finishes it", async () => {
  for (const masterInBucket of [true, false]) {
    const t = await paidOrder({ env: ENV, masterAt: "draft", masterInBucket });
    const principal = one(t, "SELECT id FROM consent_principals WHERE account_id = ?", t.account)?.id;
    assert.ok(principal, "the builder gives consents");
    const texts = (await t.call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
    const text = texts.texts.find((x) => x.purpose === "keep_recipe");
    const given = await t.call("POST", "/v1/consents", { cookie: t.cookie, body: { purpose: "keep_recipe", policy_version: texts.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.ok(given.status < 300, given.text);
    const id = given.json.consent?.id ?? given.json.id;
    const w = await quiet(() => t.call("POST", `/v1/consents/${id}/withdraw`, { cookie: t.cookie }));
    assert.equal(w.status, 200, w.text);
    const left = () => n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", t.proof.pieceId);
    if (masterInBucket) {
      assert.equal(left(), 0);
      assert.ok(await t.bucket.head(t.snap.ordered_master_key), "the paid order can still be printed");
      continue;
    }
    assert.ok(w.json.effects.includes("pieces_deferred:1"), w.text);
    assert.equal(left(), 1);
    await t.bucket.put(t.snap.master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
    await quiet(() => retention(t));
    assert.equal(left(), 0);
    assert.ok(await t.bucket.head(t.snap.ordered_master_key));
  }
});

test("keep_recipe withdrawn as a guest, then given again as the member it merged into: the daily job deletes nothing", async () => {
  const t = await paidOrder({ env: ENV });
  const { proofId } = seedProof(t.db, t.account, { approved: false });
  const pieceId = one(t, "SELECT piece_id p FROM proofs WHERE id = ?", proofId).p;
  const event = (principal, type, at) => {
    t.db.raw.prepare("INSERT OR IGNORE INTO consent_principals (id, account_id, created_at) VALUES (?, ?, ?)").run(principal, t.account, at);
    t.db.raw
      .prepare("INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at) VALUES (?, ?, 'keep_recipe', ?, 'v', 'h', 'en', 1, '[]', '{}', ?)")
      .run(randomBytes(8).toString("hex"), principal, type, at);
  };
  event("pr_guest", "withdrawn", now() + 10);
  event("pr_member", "given", now() + 20);
  await quiet(() => retention(t, now() + 60));
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", pieceId), 1);
  event("pr_member", "withdrawn", now() + 30);
  await quiet(() => retention(t, now() + 60));
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", pieceId), 0);
});

// ------------------------------------------------ print files, after the window

test("print file: a live member who deleted the piece keeps the order and address; the file goes after the window, not before, and not while a reprint is running", async () => {
  const t = await paidOrder({ env: ENV });
  const stays = await seedOrder(t.db, t.account, { quote: { piece_id: seedProof(t.db, t.account).pieceId } });
  await driveTo(t.db, stays.orderId, "delivered");
  assert.equal((await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }))).status, 200);
  const file = t.snap.ordered_master_key;
  const staysFile = `masters/ordered/${stays.orderId}/x.png`;
  await t.bucket.put(staysFile, "x");
  t.db.raw.prepare("UPDATE production_jobs SET state = 'delivered' WHERE id = ?").run(t.jobId);
  for (const s of ["in_hold", "submitting", "in_production", "shipped", "delivered"]) {
    if (one(t, "SELECT status s FROM orders WHERE id = ?", t.orderId).s === s) continue;
    t.db.raw.prepare(`UPDATE orders SET status = ?, version = version + 1, delivered_at = CASE WHEN ? = 'delivered' THEN ? END WHERE id = ?`).run(s, s, now(), t.orderId);
  }
  await quiet(() => retention(t, now() + 59 * DAY));
  assert.ok(await t.bucket.head(file), "inside the window");
  t.db.raw.prepare("INSERT INTO production_jobs (id, order_id, seq, kind, state, supplier, created_by, created_at, updated_at) VALUES ('job_re', ?, 2, 'reprint', 'queued', 'mock', 'ops', 1, 1)").run(t.orderId);
  await quiet(() => retention(t, now() + 61 * DAY));
  assert.ok(await t.bucket.head(file), "a reprint is running");
  t.db.raw.prepare("UPDATE production_jobs SET state = 'delivered' WHERE id = 'job_re'").run();
  await quiet(() => retention(t, now() + 61 * DAY));
  assert.equal(await t.bucket.head(file), null);
  assert.ok(await t.bucket.head(staysFile), "an order whose piece still exists keeps its file");
  assert.equal(one(t, "SELECT contact_erased_at c FROM orders WHERE id = ?", t.orderId).c, null, "the member is still a customer");
  assert.equal(one(t, "SELECT master_sha256 m FROM order_snapshots WHERE order_id = ?", t.orderId).m, t.snap.master_sha256);
});

test("one order that cannot be erased does not hold back the next; it is reported by id and done the next day", async () => {
  const t = await paidOrder({ env: ENV });
  const [a, b] = [await seedOrder(t.db, t.account), await seedOrder(t.db, t.account)];
  for (const o of [a, b]) await driveTo(t.db, o.orderId, "delivered");
  await del(t);
  t.db.raw.exec(`CREATE TRIGGER stuck BEFORE UPDATE OF contact_erased_at ON orders WHEN OLD.id = '${a.orderId}' BEGIN SELECT RAISE(ABORT, 'stuck'); END`);
  const at = now() + 61 * DAY;
  const { lines } = await captureLogs(() => retention(t, at));
  const erased = (o) => one(t, "SELECT contact_erased_at c FROM orders WHERE id = ?", o.orderId).c !== null;
  assert.deepEqual([erased(a), erased(b)], [false, true]);
  assert.ok(lines.some((l) => l.includes("deletion_deferred_failed") && l.includes(a.orderId)));
  t.db.raw.exec("DROP TRIGGER stuck");
  await quiet(() => retention(t, at + DAY));
  assert.ok(erased(a));
});

// ------------------------------------------------------ pending deletions

test("daily job: a deletion that keeps failing does not stop the ones after it; a piece left half deleted is finished", async () => {
  const t = await paidOrder({ env: ENV });
  const people = [0, 1, 2].map((i) => seedMember(t.db, `leaver${i}@example.test`));
  for (const p of people) await D.openRequest(t.env, p, null);
  const { proofId } = seedProof(t.db, t.account, { approved: false });
  const half = one(t, "SELECT piece_id p FROM proofs WHERE id = ?", proofId).p;
  t.db.raw.prepare("UPDATE pieces SET status = 'deleting', updated_at = ? WHERE id = ?").run(now() - 7200, half);
  t.db.raw.exec(`CREATE TRIGGER stuck BEFORE DELETE ON accounts WHEN OLD.id = '${people[0]}' BEGIN SELECT RAISE(ABORT, 'stuck'); END`);
  const r = await quiet(() => retention(t));
  assert.equal(r.errors, 1, "the failure is still reported");
  assert.deepEqual(people.map((p) => n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", p)), [1, 0, 0]);
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", half), 0);
  t.db.raw.exec("DROP TRIGGER stuck");
  assert.equal((await quiet(() => retention(t))).errors, 0);
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", people[0]), 0);
});

test("sign-in while a deletion is half done: refused after the right code, no session, a guest keeps its account; the address is free once it is finished", async () => {
  const t = await paidOrder({ env: ENV });
  const leaver = seedMember(t.db, "leaver@example.test");
  t.db.raw.prepare("UPDATE accounts SET deletion_state = 'requested' WHERE id = ?").run(leaver);
  const stale = seedSession(t.db, leaver); // made in the moment the sessions were revoked
  assert.equal((await t.call("GET", "/v1/session", { cookie: stale.cookie, origin: null })).status, 401);
  const guest = seedAccount(t.db, "guest");
  const g = seedSession(t.db, guest);
  const signIn = async () => {
    const s = await quiet(() => t.call("POST", "/v1/auth/email/start", { cookie: g.cookie, body: { email: "leaver@example.test" } }));
    assert.equal(s.status, 202, s.text);
    const code = lastCode(t);
    return quiet(() => t.call("POST", "/v1/auth/email/verify", { cookie: g.cookie, body: { challenge_id: s.json.challenge_id, code } }));
  };
  const v = await signIn();
  assert.deepEqual([v.status, v.json.error], [409, "deletion_in_progress"]);
  assert.equal(v.headers.get("set-cookie"), null);
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ? AND kind = 'guest'", guest), 1);
  await D.openRequest(t.env, leaver, null);
  await quiet(() => retention(t));
  assert.equal(n(t, "SELECT COUNT(*) n FROM identities WHERE subject = 'leaver@example.test'"), 0);
});

test("idempotency key: two accounts using the same one each get their own deletion", async () => {
  const t = await paidOrder({ env: ENV });
  const [a, b] = ["a1@example.test", "b1@example.test"].map((e) => seedMember(t.db, e));
  const same = "same-key-0123456789";
  const ra = await D.openRequest(t.env, a, same);
  const rb = await D.openRequest(t.env, b, same);
  assert.deepEqual([ra.created, rb.created], [true, true]);
  assert.equal(rb.row.account_ref, b);
  assert.notEqual(ra.row.id, rb.row.id);
  assert.equal((await D.openRequest(t.env, a, same)).row.id, ra.row.id, "the same account gets the same request");
});

test("export being built while the account is deleted: no file is left behind", async () => {
  const t = await paidOrder({ env: ENV });
  const p = seedMember(t.db, "exporter@example.test");
  t.db.raw.prepare("INSERT INTO data_exports (id, account_id, status, requested_at) VALUES ('exp_race', ?, 'queued', ?)").run(p, now());
  const put = t.bucket.put.bind(t.bucket);
  t.bucket.put = async (k, ...rest) => {
    if (k.startsWith("exports/")) await E.purgeAccountExports(t.env, p); // the deletion runs its step 4 here
    return put(k, ...rest);
  };
  assert.equal(await quiet(() => E.buildExport(t.env, "exp_race")), null);
  assert.deepEqual([...t.bucket.objects.keys()].filter((k) => k.startsWith("exports/")), []);
});
