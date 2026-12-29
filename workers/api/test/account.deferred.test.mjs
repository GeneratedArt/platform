// REL-309 (#77): account deletion over S07's erasable order contact (#248,
// migration 0047) and the requestCancel path (#240), on a deployed-like
// consumer database. Rows are made through the real routes and webhooks
// while the schema stops at 0046, 0047 is then applied over them, and
// deletion, the daily retention job and its deferred phase
// (src/account/orderParticipant.ts) run on top.
// Fake payments, mock supplier, mock mail; synthetic accounts and reserved
// addresses only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { consumerMigrationsDir } from "./helpers/d1.mjs";
import { caller, loadModule } from "./helpers/app.mjs";
import { captureLogs, makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { applyPending, ledgerDb, ledgerNames } from "./helpers/migrationLedger.mjs";
import { R2Shim, sha256hex } from "./fixtures/commerce/r2.mjs";
import { buildSql } from "../scripts/catalog_apply.mjs";
import {
  ADDRESSES, CATALOG, MASTER_BYTES, TOKEN_KEY, WEBHOOK_SECRET, driveTo, loadCommerceWorker, seedOrder, seedOrderableProof, signWebhook,
} from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const P = await loadModule("src/account/orderParticipant.ts", "order-participant-deferred");
const DAY = 86400;
const UNLINKED = W.UNLINKED_ACCOUNT;
const retention = (env, now) => W.JOBS["0 4 * * *"].consumer_retention(env, now);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const nowS = () => Math.floor(Date.now() / 1000);

let sup, pay;
const mailed = [];
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  mailed.length = 0;
  W.registerOrderMailer(async (m) => (mailed.push(m), { ok: true }));
});

// 0054 replaces triggers of 0047, so it can only follow it.
const ON_0047 = ["0054_deletion_faults.sql"];

// Schema as deployed before #248: migrations up to 0046.
function deployed({ upTo = "0046_zzz", ...over } = {}) {
  // Migrated as `wrangler d1 migrations apply` does, with its ledger (S07's
  // #256 helper), so a later applyPending() runs exactly what is pending.
  const db = ledgerDb({ upTo });
  // Migrations newer than 0047 are applied too (the Worker under test may need
  // their columns), so 0047 and what builds on it are pending over live rows.
  for (const f of readdirSync(consumerMigrationsDir).filter((x) => x.endsWith(".sql") && x > "0047_zzz" && !ON_0047.includes(x) && !ledgerNames(db).includes(x)).sort()) {
    db.raw.exec(readFileSync(join(consumerMigrationsDir, f), "utf8"));
    db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f);
  }
  db.raw.exec(buildSql(CATALOG, 1_800_000_000).join("\n"));
  const bucket = new R2Shim();
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1",
    TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    SUPPLIER_TOKEN_KEY: TOKEN_KEY, PUBLIC_API_BASE: "https://api.example.test",
    ACCOUNT_DELETE_ENABLED: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test",
    EMAIL_CODE_KEY: "e".repeat(48), EXPORT_ENABLED: "1", ORDER_LOOKUP_ENABLED: "1", TURNSTILE_MOCK: "1", RETENTION_ENABLED: "1",
    // REPRINT_WINDOW_DAYS is the owner's: left unset until a test sets it.
    ...over,
  });
  return { db, bucket, env, call: caller(W.default, env) };
}

function member(t, email) {
  const account = seedMember(t.db, email);
  return { account, email, cookie: seedSession(t.db, account).cookie };
}

let n = 0;
// Quote, order and (unless paid: false) a signed payment webhook, through the real routes.
async function buy(t, m, { paid = true, ship = ADDRESSES.DE } = {}) {
  const k = ++n;
  const proof = seedOrderableProof(t.db, m.account, { masterSha: sha256hex(MASTER_BYTES) });
  const q = await t.call("POST", "/v1/quotes", { cookie: m.cookie, body: { proof_id: proof.proofId, ship_to: ship } });
  assert.equal(q.status, 201, q.text);
  const o = await t.call("POST", "/v1/orders", { cookie: m.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `dd-${k}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  const orderId = o.json.order.id;
  const sid = t.db.q("SELECT session_id FROM checkout_attempts WHERE order_id = ?", orderId)[0].session_id;
  if (!paid) return { orderId, sid };
  pay.complete(sid);
  const evt = JSON.stringify({ id: `evt_dd_${k}`, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
  const w = await quiet(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  assert.equal(w.status, 200, w.text);
  const jobId = t.db.q("SELECT id FROM production_jobs WHERE order_id = ?", orderId)[0].id;
  const snap = t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", orderId)[0];
  await t.bucket.put(snap.ordered_master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  return { orderId, sid, jobId, masterKey: snap.ordered_master_key };
}

const holdUntil = (t, o) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", o.jobId)[0].hold_until;
const tick = (t, o, at) => quiet(() => W.tick(t.env, { order_id: o.orderId, job_id: o.jobId }, at));
const supplierOrder = (t, o) => t.db.q("SELECT supplier_order_id FROM production_jobs WHERE id = ?", o.jobId)[0].supplier_order_id;
const status = (t, id) => t.db.q("SELECT status FROM orders WHERE id = ?", id)[0].status;
const orderRow = (t, id) => t.db.q("SELECT * FROM orders WHERE id = ?", id)[0];
const snapRow = (t, id) => t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", id)[0];
const sansContact = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== "ship_to_json" && k !== "contact_email"));
const ledger = (t, kind) => t.db.q("SELECT subject_id FROM deletion_ledger WHERE subject_kind = ? ORDER BY subject_id", kind).map((r) => r.subject_id);
const terminalAt = (t, id) => {
  const o = orderRow(t, id);
  // The simulated clock of a delivery runs ahead; the last delivery counts.
  return Math.max(o.delivered_at ?? o.cancelled_at ?? o.updated_at, t.db.q("SELECT MAX(delivered_at) d FROM job_fulfilment WHERE order_id = ?", o.id)[0].d ?? 0);
};

async function submit(t, o) {
  await tick(t, o, holdUntil(t, o) + 1);
  assert.ok(supplierOrder(t, o), "submitted to the supplier");
}
async function deliver(t, o) {
  const soid = supplierOrder(t, o);
  sup.advance(soid, "shipped", { id: `shp_${o.orderId}`, tracking_url: "https://track.example.test/1" });
  await tick(t, o, holdUntil(t, o) + 60);
  sup.advance(soid, "delivered");
  await tick(t, o, holdUntil(t, o) + 120);
  assert.equal(status(t, o.orderId), "delivered");
}
// The supplier refuses the address at submit: needs_attention, job held, nothing submitted.
async function addressHeld(t, o) {
  const sku = Object.keys(sup.skus)[0];
  const was = sup.skus[sku].countries;
  sup.skus[sku].countries = ["FR"];
  assert.deepEqual(await tick(t, o, holdUntil(t, o) + 1), { ended: "job_on_hold" });
  sup.skus[sku].countries = was;
  assert.equal(status(t, o.orderId), "needs_attention");
  assert.equal(supplierOrder(t, o), null);
}
async function settleRefunds(t, orderId) {
  for (const { provider_refund_id: id } of t.db.q("SELECT provider_refund_id FROM refunds WHERE order_id = ?", orderId)) {
    pay.setRefund(id, "succeeded");
    await quiet(() => W.applyRefundEvent(t.env, structuredClone(pay.refunds.get(id))));
  }
  assert.equal(status(t, orderId), "refunded");
}
const deleteAccount = (t, m) => {
  t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(nowS(), m.account);
  return captureLogs(() => t.call("DELETE", "/v1/account", { cookie: m.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } }));
};

test("deployed-like DB: rows made before 0047; never-submitted orders (unpaid, held, address-held) cancel once; submitted ones follow requestCancel's rules; the deferred phase erases, unlinks and releases", async () => {
  const t = deployed();
  const A = member(t, "leaver@example.test");
  const B = member(t, "stayer@example.test");
  // Before 0047, through the code paths deployed today.
  const unpaid = await buy(t, A, { paid: false });
  const held = await buy(t, A);
  const addr = await buy(t, A);
  await addressHeld(t, addr);
  const printing = await buy(t, A);
  await submit(t, printing);
  sup.advance(supplierOrder(t, printing), "in_production");
  await tick(t, printing, holdUntil(t, printing) + 30);
  const done = await buy(t, A);
  await submit(t, done);
  await deliver(t, done);
  const other = await buy(t, B);
  await submit(t, other);
  await deliver(t, other);
  assert.deepEqual(
    [unpaid, held, addr, printing, done].map((o) => status(t, o.orderId)),
    ["awaiting_payment", "paid", "needs_attention", "in_production", "delivered"],
  );

  // Migration 0047 over the existing rows.
  const before = t.db.q("SELECT * FROM orders ORDER BY id");
  assert.deepEqual(applyPending(t.db), ["0047_order_contact_erasure.sql", ...ON_0047], "only 0047 and 0054 are pending");
  assert.deepEqual(applyPending(t.db), [], "a second apply finds nothing");
  assert.deepEqual(t.db.q("SELECT * FROM orders ORDER BY id").map(({ contact_erase_after, contact_erased_at, ...r }) => r), before);
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
  const snapsBefore = Object.fromEntries([unpaid, held, addr, printing, done, other].map((o) => [o.orderId, snapRow(t, o.orderId)]));

  // Deletion: the never-submitted orders cancel; the one at the printer finishes.
  const preview = await t.call("GET", "/v1/account/deletion-preview", { cookie: A.cookie, origin: null });
  const effects = Object.fromEntries(preview.json.orders.map((o) => [o.order_ref, o.effect]));
  const ref = (o) => orderRow(t, o.orderId).public_number;
  assert.deepEqual(
    [unpaid, held, addr, printing, done].map((o) => effects[ref(o)]),
    ["cancel_and_refund", "cancel_and_refund", "cancel_and_refund", "finish_then_delete", "already_terminal"],
  );
  const { result: r, lines } = await deleteAccount(t, A);
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.state, "deferred");
  assert.equal(status(t, unpaid.orderId), "cancelled");
  assert.equal(status(t, held.orderId), "refund_pending");
  assert.equal(status(t, addr.orderId), "refund_pending", "address-held, never submitted: cancelled through requestCancel");
  assert.equal(status(t, printing.orderId), "in_production");
  for (const o of [held, addr]) {
    const cx = t.db.q("SELECT requested_by, reason_code, state FROM order_cancellations WHERE order_id = ?", o.orderId);
    assert.deepEqual(cx.map((x) => ({ ...x })), [{ requested_by: "system", reason_code: "account_deleted", state: "confirmed" }]);
  }
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?", printing.orderId)[0].n, 0);
  assert.equal(pay.count("createRefund"), 2);
  assert.ok(!lines.some((l) => l.includes("deletion_order_cancel_pending")), lines.filter((l) => l.includes("deletion_order")).join("\n"));
  assert.equal(mailed.filter((m) => m.template === "order_cancelled").length, 2);

  // Replay of the participant (a retry after a crash): nothing new.
  await quiet(() => P.ordersDeletionParticipant.immediate(t.env, { accountId: A.account, now: nowS() }));
  await quiet(() => W.settleOpenCancellations(t.env));
  assert.equal(pay.count("createRefund"), 2);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id IN (?, ?)", held.orderId, addr.orderId)[0].n, 2);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_cancellations")[0].n, 2);
  // The cancelled hold never reaches the supplier.
  const created = sup.count("createOrder");
  await tick(t, held, holdUntil(t, held) + 1);
  assert.equal(sup.count("createOrder"), created);
  await settleRefunds(t, held.orderId);
  await settleRefunds(t, addr.orderId);

  // Policy gate: REPRINT_WINDOW_DAYS unset → alert, nothing erased.
  const T0 = Math.max(...[unpaid, held, addr, done].map((o) => terminalAt(t, o.orderId))) + 3600;
  const gate = await captureLogs(() => retention(t.env, T0));
  assert.ok(gate.lines.some((l) => l.includes("reprint_window_unset")));
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE contact_erased_at IS NOT NULL")[0].n, 0);

  // Window set (synthetic 60 days). Never paid: erased and unlinked at once; paid: not yet due.
  t.env.REPRINT_WINDOW_DAYS = "60";
  await quiet(() => retention(t.env, T0));
  assert.notEqual(orderRow(t, unpaid.orderId).contact_erased_at, null);
  assert.equal(orderRow(t, unpaid.orderId).account_id, UNLINKED);
  for (const o of [held, addr, done]) assert.equal(orderRow(t, o.orderId).contact_erased_at, null, "paid: kept for the reprint window");
  // Inside the window the print files stay for a reprint, byte for byte.
  for (const o of [printing, done]) assert.equal(sha256hex(new Uint8Array(await (await t.bucket.get(o.masterKey)).arrayBuffer())), sha256hex(MASTER_BYTES));
  assert.equal(t.db.q("SELECT deletion_state FROM accounts WHERE id = ?", A.account)[0].deletion_state, "pending_orders");
  assert.deepEqual(ledger(t, "order_contact"), [unpaid.orderId]);

  // The order at the printer finishes; once every window has passed, all go.
  await deliver(t, printing);
  const T1 = Math.max(...[held, addr, printing, done].map((o) => terminalAt(t, o.orderId))) + 60 * DAY + 1;
  const run = await captureLogs(() => retention(t.env, T1));
  const mine = [unpaid, held, addr, printing, done];
  for (const o of mine) {
    const s = snapRow(t, o.orderId);
    assert.deepEqual(JSON.parse(s.ship_to_json), { erased: 1, country: "DE" });
    assert.equal(s.contact_email, null);
    assert.deepEqual(sansContact(s), sansContact(snapsBefore[o.orderId]), "only the contact changed");
    for (const a of t.db.q("SELECT ship_to_json FROM order_addresses WHERE order_id = ?", o.orderId)) assert.deepEqual(JSON.parse(a.ship_to_json), { erased: 1, country: "DE" });
    assert.equal(t.db.q("SELECT ship_to_json FROM quotes WHERE id = ?", orderRow(t, o.orderId).quote_id)[0].ship_to_json, null);
    assert.equal(orderRow(t, o.orderId).account_id, UNLINKED);
  }
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 0, "account released and deleted");
  assert.deepEqual(t.db.q("SELECT state FROM deletion_requests WHERE account_ref = ?", A.account).map((x) => x.state), ["completed"]);
  assert.deepEqual(ledger(t, "order_contact"), mine.map((o) => o.orderId).sort());
  assert.ok(ledger(t, "account").includes(A.account));
  // The print files go with the window; the snapshot keeps their hash.
  for (const o of [held, addr, printing, done]) {
    assert.equal(await t.bucket.head(o.masterKey), null, `print file of ${o.orderId}`);
    assert.equal(snapRow(t, o.orderId).master_sha256, sha256hex(MASTER_BYTES));
  }
  assert.deepEqual(ledger(t, "r2_object").filter((x) => x.startsWith("masters/ordered/")), [held, addr, printing, done].map((o) => `masters/ordered/${o.orderId}/`).sort());
  assert.ok(await t.bucket.head(other.masterKey), "the other member's print file stays");
  // The other member is untouched.
  assert.equal(orderRow(t, other.orderId).account_id, B.account);
  assert.deepEqual(snapRow(t, other.orderId), snapsBefore[other.orderId]);
  assert.equal(t.db.q("SELECT deletion_state FROM accounts WHERE id = ?", B.account)[0].deletion_state, "active");
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
  // No contact in logs, the ledger or the requests.
  const traces = [...lines, ...gate.lines, ...run.lines, JSON.stringify(t.db.q("SELECT * FROM deletion_ledger")), JSON.stringify(t.db.q("SELECT * FROM deletion_requests"))].join("\n");
  for (const s of [A.email, ADDRESSES.DE.line1, ADDRESSES.DE.postal_code, ADDRESSES.DE.name]) assert.ok(!traces.includes(s), s);

  // Replay of the daily job: nothing changes.
  const state = () => JSON.stringify([t.db.q("SELECT * FROM orders ORDER BY id"), t.db.q("SELECT * FROM order_snapshots ORDER BY order_id"), t.db.q("SELECT subject_kind, subject_id FROM deletion_ledger ORDER BY subject_kind, subject_id")]);
  const s0 = state();
  const again = await quiet(() => retention(t.env, T1 + DAY));
  assert.equal(again.counts.deferred_orders, 0);
  assert.equal(state(), s0);

  // Order lookup by the old number and address no longer finds the order.
  const lk = await t.call("POST", "/v1/orders/lookup", { body: { order_number: ref(done), email: A.email, turnstile_token: "mock-pass" }, ip: "198.51.100.7" });
  assert.equal(lk.status, 202, lk.text);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE template = 'order_lookup_code'")[0].n, 0);
});

test("reserved account: no session resolves to it (no sign-in, buying, export or deletion), no identity or order can be attached, it is never deleted; a new account with the old address sees nothing", async () => {
  const t = deployed({ upTo: "9999" });
  const A = member(t, "gone@example.test");
  const o = await buy(t, A, { paid: false });
  await deleteAccount(t, A);
  t.env.REPRINT_WINDOW_DAYS = "60";
  await quiet(() => retention(t.env, terminalAt(t, o.orderId) + 1));
  assert.equal(orderRow(t, o.orderId).account_id, UNLINKED);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 0);

  // 0047 refuses a session for the reserved account (S07, #248 @ 5a542f1).
  assert.throws(() => seedSession(t.db, UNLINKED), /reserved_account/);
  // Defence in depth (S06's findSession): even a row that got past the
  // trigger (e.g. a restore without it) resolves to nothing.
  t.db.raw.exec("DROP TRIGGER sessions_unlinked_none");
  const { cookie } = seedSession(t.db, UNLINKED);
  for (const [m, p, body] of [
    ["GET", "/v1/me"],
    ["GET", "/v1/account/deletion-preview"],
    ["POST", "/v1/account/exports", {}],
    ["GET", "/v1/account/exports"],
    ["POST", "/v1/quotes", { proof_id: "pf_x", ship_to: ADDRESSES.DE }],
    ["DELETE", "/v1/account", { confirm: "DELETE", idempotency_key: "kreserved0123456789" }],
  ]) {
    const r = await quiet(() => t.call(m, p, { cookie, body, origin: m === "GET" ? null : undefined }));
    assert.ok([401, 403].includes(r.status), `${m} ${p} → ${r.status} ${r.text}`);
  }
  // Migration 0047's guards.
  assert.throws(() => t.db.raw.prepare("INSERT INTO identities (id, account_id, type, subject, created_at) VALUES ('idn_r', ?, 'email', 'x@example.test', 1)").run(UNLINKED), /reserved_account/);
  assert.throws(() => t.db.raw.prepare("DELETE FROM accounts WHERE id = ?").run(UNLINKED), /reserved_account/);
  await assert.rejects(() => seedOrder(t.db, UNLINKED), /reserved_account|order_must_start_awaiting_payment/);
  // The deleted account is not unlinked twice, and the reserved one is never a deletion subject.
  assert.deepEqual(await W.unlinkErasedOrders(t.env, UNLINKED), { unlinked: 0, remaining: 0 });
  await quiet(() => retention(t.env, terminalAt(t, o.orderId) + 2));
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", UNLINKED)[0].n, 1);
  // Signing up again with the same address links nothing back.
  const again = member(t, A.email);
  assert.deepEqual(await P.ordersExportSection.collect(t.env, { accountId: again.account, addFile: () => 0 }), []);
  assert.deepEqual(await P.ordersExportSection.collect(t.env, { accountId: UNLINKED, addFile: () => 0 }).then((rows) => rows.map((x) => x.address)), [{ erased: 1, country: "DE" }]);
});

// A pending account with `count` never-paid cancelled orders and its open request.
async function pendingWith(count) {
  const t = deployed({ upTo: "9999", REPRINT_WINDOW_DAYS: "60" });
  const A = member(t, "batch@example.test");
  const ids = [];
  for (let i = 0; i < count; i++) {
    const { orderId } = await seedOrder(t.db, A.account);
    await driveTo(t.db, orderId, "cancelled");
    ids.push(orderId);
  }
  t.db.raw.prepare("UPDATE accounts SET deletion_state = 'pending_orders' WHERE id = ?").run(A.account);
  t.db.raw.prepare("INSERT INTO deletion_requests (id, account_ref, requested_at, state, step) VALUES ('dr_t', ?, 1, 'deferred', 7)").run(A.account);
  return { t, A, ids, at: Math.max(...ids.map((id) => terminalAt(t, id))) + 1 };
}

test("retry-safe: a run cut short after erasing (ledger not written, account not released) or mid-way is finished by the next; a dry run changes nothing", async () => {
  const { t, A, ids, at } = await pendingWith(3);
  t.env.RETENTION_DRY_RUN = "1";
  const dry = await quiet(() => retention(t.env, at));
  assert.equal(dry.counts.deferred_orders, 3);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE contact_erased_at IS NOT NULL")[0].n, 0);
  delete t.env.RETENTION_DRY_RUN;

  // Cut short mid-way: one order erased by hand, nothing unlinked.
  await t.db.batch(W.eraseContactStatements(t.db, ids[0], at));
  // Cut short after the participant returned: erased and unlinked, but the
  // ledger and the account release (retention's part) never ran.
  const out = await P.ordersDeletionParticipant.deferred(t.env, { now: at, reprintWindowDays: 60, dryRun: false });
  assert.deepEqual(out.released, [A.account]);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE account_id = ?", A.account)[0].n, 0);
  assert.deepEqual(ledger(t, "order_contact"), []);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 1);

  await quiet(() => retention(t.env, at + 60));
  assert.deepEqual(ledger(t, "order_contact"), [...ids].sort());
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 0);
  assert.equal(t.db.q("SELECT state FROM deletion_requests WHERE id = 'dr_t'")[0].state, "completed");
  const erasedAt = ids.map((id) => orderRow(t, id).contact_erased_at);
  await quiet(() => retention(t.env, at + 120));
  assert.deepEqual(ids.map((id) => orderRow(t, id).contact_erased_at), erasedAt, "stamped once");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM deletion_ledger WHERE subject_kind = 'order_contact'")[0].n, 3);
});

test("bounded batches: one run erases at most DEFERRED_BATCH orders; the account is released once the rest are done", async () => {
  const extra = 3;
  const { t, A, at } = await pendingWith(P.DEFERRED_BATCH + extra);
  const first = await quiet(() => retention(t.env, at));
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE contact_erased_at IS NOT NULL")[0].n, P.DEFERRED_BATCH);
  assert.equal(first.counts.deferred_orders, P.DEFERRED_BATCH);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE account_id = ?", A.account)[0].n, extra, "unerased orders stay linked");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 1);
  // The rest stay eligible and are the whole of the next run's work.
  t.env.RETENTION_DRY_RUN = "1";
  assert.equal((await quiet(() => retention(t.env, at + DAY))).counts.deferred_orders, extra);
  delete t.env.RETENTION_DRY_RUN;
  const second = await quiet(() => retention(t.env, at + DAY));
  assert.equal(second.counts.deferred_orders, extra);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE contact_erased_at IS NULL")[0].n, 0);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 0);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM deletion_ledger WHERE subject_kind = 'order_contact'")[0].n, P.DEFERRED_BATCH + extra);
});

test("contact_erase_after (REL-605 lock) holds an order past the reprint window", async () => {
  const { t, A, ids, at } = await pendingWith(1);
  t.db.raw.prepare("UPDATE orders SET contact_erase_after = ? WHERE id = ?").run(at + 10 * DAY, ids[0]);
  await quiet(() => retention(t.env, at));
  assert.equal(orderRow(t, ids[0]).contact_erased_at, null);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 1);
  await quiet(() => retention(t.env, at + 10 * DAY));
  assert.notEqual(orderRow(t, ids[0]).contact_erased_at, null);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 0);
});

// #253 (auth_challenges sweep) and #248 (contact erasure, 0047) together, on
// a database migrated with its ledger through 0046 with live rows, then
// migrated by applyPending(): one scheduled retention run does both jobs and
// leaves every row that is not yet due.
test("one scheduled run over a ledger-migrated DB: expired challenges swept, pending ones kept; a due order erased and its account released; a not-yet-due one kept", async () => {
  const t = deployed({ REPRINT_WINDOW_DAYS: "60" });
  const A = member(t, "sweep-a@example.test");
  const B = member(t, "sweep-b@example.test");
  const due = await seedOrder(t.db, A.account);
  await driveTo(t.db, due.orderId, "cancelled");
  const kept = await seedOrder(t.db, B.account);
  await driveTo(t.db, kept.orderId, "cancelled");
  t.db.raw.prepare("UPDATE accounts SET deletion_state = 'pending_orders' WHERE id = ?").run(A.account);
  t.db.raw.prepare("INSERT INTO deletion_requests (id, account_ref, requested_at, state, step) VALUES ('dr_sweep', ?, 1, 'deferred', 7)").run(A.account);
  const at = terminalAt(t, due.orderId) + 1;
  const ch = t.db.raw.prepare("INSERT INTO auth_challenges (id_hash, kind, session_id_hash, user_handle, expires_at) VALUES (?, ?, NULL, NULL, ?)");
  ["passkey_register", "passkey_login", "wallet_link"].forEach((k, i) => ch.run(`expired_${i}`, k, at - 60));
  ch.run("edge", "passkey_login", at);
  ch.run("pending", "passkey_login", at + 300);
  const before = ledgerNames(t.db);
  assert.ok(before.includes("0046_certificates.sql") && !before.includes("0047_order_contact_erasure.sql"));
  const ordersBefore = t.db.q("SELECT * FROM orders ORDER BY id");

  assert.deepEqual(applyPending(t.db), ["0047_order_contact_erasure.sql", ...ON_0047]);
  assert.deepEqual(t.db.q("SELECT * FROM orders ORDER BY id").map(({ contact_erase_after, contact_erased_at, ...r }) => r), ordersBefore, "0047 keeps every order row");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM auth_challenges")[0].n, 5, "0047 leaves challenges alone");
  // B's order is not under deletion; hold it past this run with the REL-605 lock.
  t.db.raw.prepare("UPDATE orders SET contact_erase_after = ? WHERE id = ?").run(at + DAY, kept.orderId);

  const run = await quiet(() => retention(t.env, at));
  assert.equal(run.errors, 0);
  assert.equal(run.counts.auth_challenges, 4, "expired and the one expiring now");
  assert.equal(run.counts.deferred_orders, 1);
  assert.deepEqual(t.db.q("SELECT id_hash FROM auth_challenges").map((r) => r.id_hash), ["pending"]);
  assert.notEqual(orderRow(t, due.orderId).contact_erased_at, null);
  assert.equal(orderRow(t, due.orderId).account_id, UNLINKED);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", A.account)[0].n, 0, "A released");
  assert.equal(t.db.q("SELECT state FROM deletion_requests WHERE id = 'dr_sweep'")[0].state, "completed");
  assert.equal(orderRow(t, kept.orderId).contact_erased_at, null, "B's order untouched");
  assert.equal(orderRow(t, kept.orderId).account_id, B.account);
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);

  const again = await quiet(() => retention(t.env, at + 60));
  assert.equal(again.counts.auth_challenges, 0);
  assert.equal(again.counts.deferred_orders, 0);
  assert.deepEqual(t.db.q("SELECT id_hash FROM auth_challenges").map((r) => r.id_hash), ["pending"]);
  assert.deepEqual(applyPending(t.db), [], "nothing left to migrate");
});
