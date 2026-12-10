// REL-309 (#77) × REL-400 (#58): what account deletion needs from the order
// tables (migration 0047, src/orders/contact.ts) and the requestCancel
// contract S06's orders participant calls. Mock supplier, fake payments,
// local D1; synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { consumerMigrationsDir } from "./helpers/d1.mjs";
import { paidOrder, loadCommerceWorker, seedOrder, driveTo, seedOrderableProof, CATALOG } from "./fixtures/commerce/builders.mjs";
import { buildSql } from "../scripts/catalog_apply.mjs";
import { ledgerDb, applyPending, ledgerNames } from "./helpers/migrationLedger.mjs";

const W = await loadCommerceWorker();
let sup, pay;
const sent = [];
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  sent.length = 0;
  W.registerOrderMailer(async (m) => (sent.push(m), { ok: true }));
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const order = (t) => t.db.q("SELECT * FROM orders WHERE id = ?", t.orderId)[0];
const snap = (t) => t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
const addrs = (t) => t.db.q("SELECT * FROM order_addresses WHERE order_id = ? ORDER BY seq", t.orderId);
const job = (t) => t.db.q("SELECT * FROM production_jobs WHERE id = ?", t.jobId)[0];
const holdUntil = (t) => t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
const P = (t) => ({ order_id: t.orderId, job_id: t.jobId });
const NOW = 1_900_000_000;

async function delivered() {
  const t = await paidOrder();
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  const soid = job(t).supplier_order_id;
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 60));
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 120));
  assert.equal(order(t).status, "delivered");
  return t;
}
const sansContact = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== "ship_to_json" && k !== "contact_email"));

// ── migration 0047 on existing rows ──────────────────────────────────────
// Migrated through 0046 with wrangler's ledger, then populated with the real
// pieces, master and proof rows (REL-305/307/308 tables) and orders.
async function preMigrated() {
  const db = ledgerDb({ upTo: "0046_zzz" });
  db.raw.exec(buildSql(CATALOG, 1_800_000_000).join("\n"));
  const acct = seedMember(db, "rebuild@example.test");
  seedOrderableProof(db, acct);
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await seedOrder(db, acct)).orderId);
  await driveTo(db, ids[1], "in_hold");
  return { db, acct, ids };
}

test("0047 on existing rows: data kept, foreign keys clean, old guards hold, the reserved account exists and is protected", async () => {
  const { db, ids } = await preMigrated();
  const before = db.q("SELECT * FROM orders ORDER BY id");
  const triggersBefore = db.q("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").map((r) => r.name);
  const piecesBefore = db.q("SELECT * FROM pieces ORDER BY id");
  assert.ok(piecesBefore.length > 0 && db.q("SELECT COUNT(*) n FROM proofs")[0].n > 0, "populated with real piece and proof rows");
  assert.deepEqual(applyPending(db), ["0047_order_contact_erasure.sql"], "only 0047 is pending");
  assert.equal(ledgerNames(db).at(-1), "0047_order_contact_erasure.sql");
  assert.deepEqual(applyPending(db), [], "a second apply finds nothing pending");
  assert.deepEqual(db.q("SELECT * FROM pieces ORDER BY id"), piecesBefore);
  const after = db.q("SELECT * FROM orders ORDER BY id").map(({ contact_erase_after, contact_erased_at, ...r }) => (assert.equal(contact_erased_at, null), assert.equal(contact_erase_after, null), r));
  assert.deepEqual(after, before);
  assert.deepEqual(db.q("PRAGMA foreign_key_check"), []);
  const triggersAfter = db.q("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").map((r) => r.name);
  for (const t of triggersBefore) assert.ok(triggersAfter.includes(t), `trigger ${t} kept`);
  assert.equal(db.q("PRAGMA table_info(orders)").find((c) => c.name === "account_id").notnull, 1, "account_id stays NOT NULL");
  assert.throws(() => db.raw.prepare("UPDATE orders SET status = 'delivered' WHERE id = ?").run(ids[0]), /illegal_transition/);
  assert.throws(() => db.raw.prepare("DELETE FROM orders WHERE id = ?").run(ids[1]), /order_not_terminal/);
  assert.throws(() => db.raw.prepare("UPDATE order_snapshots SET product_title = 'x' WHERE order_id = ?").run(ids[1]), /snapshot_immutable/);
  // The reserved account: absent until the first unlink; then undeletable, no identity, no new order.
  assert.deepEqual(db.q("SELECT id FROM accounts WHERE id = ?", W.UNLINKED_ACCOUNT), []);
  db.raw.prepare("INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (?, 'member', 0, 0)").run(W.UNLINKED_ACCOUNT);
  assert.throws(() => db.raw.prepare("DELETE FROM accounts WHERE id = ?").run(W.UNLINKED_ACCOUNT), /reserved_account/);
  assert.throws(() => db.raw.prepare("INSERT INTO identities (id, account_id, type, subject, created_at) VALUES ('idn_x', ?, 'email', 'x@example.test', 1)").run(W.UNLINKED_ACCOUNT), /reserved_account/);
  await assert.rejects(seedOrder(db, W.UNLINKED_ACCOUNT), /reserved_account/, "no quote, so no order");
  // Applying it twice is refused (one-shot, like every migration here), not silently doubled.
  assert.throws(() => db.raw.exec(readFileSync(join(consumerMigrationsDir, "0047_order_contact_erasure.sql"), "utf8")), /duplicate column|already exists/);
});

test("why account_id stays NOT NULL: rebuilding orders with child rows fails at COMMIT even with defer_foreign_keys", async () => {
  const { db } = await preMigrated();
  const cols = db.q("PRAGMA table_info(orders)").map((c) => c.name).join(", ");
  const ddl = db.q("SELECT sql FROM sqlite_master WHERE name = 'orders'")[0].sql.replace("CREATE TABLE orders", "CREATE TABLE orders_new").replace("account_id             TEXT    NOT NULL", "account_id             TEXT");
  db.raw.exec("BEGIN");
  db.raw.exec(`PRAGMA defer_foreign_keys = true; DROP TRIGGER order_snapshots_no_delete; ${ddl}; INSERT INTO orders_new (${cols}) SELECT ${cols} FROM orders; DROP TABLE orders; ALTER TABLE orders_new RENAME TO orders;`);
  assert.deepEqual(db.q("PRAGMA foreign_key_check"), [], "every reference resolves");
  assert.throws(() => db.raw.exec("COMMIT"), /FOREIGN KEY/);
  db.raw.exec("ROLLBACK");
});

// ── erasure ──────────────────────────────────────────────────────────────
test("erase on a delivered order: contact gone everywhere, country kept, every accounting column unchanged; replay is a no-op", async () => {
  const t = await delivered();
  const s0 = snap(t);
  const o0 = order(t);
  assert.ok(s0.contact_email && JSON.parse(s0.ship_to_json).line1);
  assert.equal(await W.eraseOrderContact(t.env, t.orderId, NOW), "erased");
  const s1 = snap(t);
  assert.equal(s1.contact_email, null);
  assert.deepEqual(JSON.parse(s1.ship_to_json), { erased: 1, country: JSON.parse(s0.ship_to_json).country });
  assert.deepEqual(sansContact(s1), sansContact(s0), "amounts, tax, print spec, sha256, terms, payment facts unchanged");
  for (const a of addrs(t)) assert.deepEqual(JSON.parse(a.ship_to_json), { erased: 1, country: "DE" });
  assert.equal(t.db.q("SELECT ship_to_json FROM quotes WHERE id = ?", o0.quote_id)[0].ship_to_json, null);
  const o1 = order(t);
  assert.equal(o1.contact_erased_at, NOW);
  assert.deepEqual({ ...o1, contact_erased_at: null }, { ...o0, contact_erased_at: null });
  assert.ok(W.isErasedShipTo(s1.ship_to_json));
  assert.deepEqual([...W.ERASED_RETAINS], ["country"]);
  // No contact text anywhere in the order's rows.
  const email = s0.contact_email;
  const name = JSON.parse(s0.ship_to_json).name;
  const dump = JSON.stringify([snap(t), addrs(t), order(t), t.db.q("SELECT * FROM quotes WHERE id = ?", o0.quote_id)]);
  assert.ok(!dump.includes(email) && !dump.includes(name));
  // Replay.
  assert.equal(await W.eraseOrderContact(t.env, t.orderId, NOW + 5), "already_erased");
  assert.equal(order(t).contact_erased_at, NOW);
  await t.db.batch(W.eraseContactStatements(t.db, t.orderId, NOW + 9));
  assert.deepEqual(snap(t), s1);
  assert.equal(order(t).contact_erased_at, NOW);
  // Readers after erasure: the receipt has the country and nulls.
  const rc = await W.buildReceipt(t.env, t.orderId);
  assert.deepEqual(rc.ship_to ?? rc.receipt?.ship_to, { name: null, city: null, postal_code: null, country: "DE" });
});

test("erase refuses a live order; raw SQL cannot bypass the guards", async () => {
  const t = await paidOrder(); // paid, in the hold
  const s0 = snap(t);
  assert.equal(await W.eraseOrderContact(t.env, t.orderId, NOW), "not_terminal");
  assert.deepEqual(snap(t), s0);
  const raw = (sql, ...a) => () => t.db.raw.prepare(sql).run(...a);
  const TOMB = `json_object('erased', 1, 'country', json_extract(ship_to_json, '$.country'))`;
  assert.throws(raw(`UPDATE order_snapshots SET ship_to_json = ${TOMB}, contact_email = NULL WHERE order_id = ?`, t.orderId), /snapshot_/);
  assert.throws(raw(`UPDATE order_addresses SET ship_to_json = ${TOMB} WHERE order_id = ?`, t.orderId), /append_only/);
  assert.throws(raw(`UPDATE orders SET contact_erased_at = 1 WHERE id = ?`, t.orderId), /contact_erasure_invalid/);
  assert.equal(await W.eraseOrderContact(t.env, "ord_" + "0".repeat(32), NOW), "not_found");
});

test("guards on a terminal order: only the exact tombstone passes; no other column, no other country, no undo", async () => {
  const t = await delivered();
  const raw = (sql, ...a) => () => t.db.raw.prepare(sql).run(...a);
  const TOMB = `json_object('erased', 1, 'country', json_extract(ship_to_json, '$.country'))`;
  assert.throws(raw(`UPDATE order_snapshots SET ship_to_json = ${TOMB}, contact_email = NULL, total_minor = total_minor + 1, item_minor = item_minor + 1 WHERE order_id = ?`, t.orderId), /snapshot_/);
  assert.throws(raw(`UPDATE order_snapshots SET ship_to_json = ${TOMB}, contact_email = NULL, tax_included_minor = 0 WHERE order_id = ?`, t.orderId), /snapshot_/);
  assert.throws(raw(`UPDATE order_snapshots SET ship_to_json = json_object('erased', 1, 'country', 'FR'), contact_email = NULL WHERE order_id = ?`, t.orderId), /snapshot_/);
  assert.throws(raw(`UPDATE order_snapshots SET contact_email = NULL WHERE order_id = ?`, t.orderId), /snapshot_/);
  assert.throws(raw(`UPDATE order_snapshots SET ship_to_json = json_object('erased', 1, 'country', 'DE', 'name', 'x'), contact_email = NULL WHERE order_id = ?`, t.orderId), /snapshot_/);
  assert.throws(raw(`UPDATE order_addresses SET ship_to_json = ${TOMB}, reason = 'x' WHERE order_id = ?`, t.orderId), /append_only/);
  assert.equal(await W.eraseOrderContact(t.env, t.orderId, NOW), "erased");
  // Once erased: no undo, no second tombstone, the stamp is fixed.
  assert.throws(raw(`UPDATE order_snapshots SET ship_to_json = '{"name":"back"}' WHERE order_id = ?`, t.orderId), /snapshot_/);
  assert.throws(raw(`UPDATE order_addresses SET ship_to_json = '{"name":"back"}' WHERE order_id = ?`, t.orderId), /append_only/);
  assert.throws(raw(`UPDATE orders SET contact_erased_at = NULL WHERE id = ?`, t.orderId), /contact_erasure_invalid/);
  assert.throws(raw(`UPDATE orders SET contact_erased_at = 5 WHERE id = ?`, t.orderId), /contact_erasure_invalid/);
});

// ── unlink and account row ───────────────────────────────────────────────
test("unlink: only erased orders, only to the reserved account, with their quotes; then the person's account row can go", async () => {
  const t = await delivered();
  const U = W.UNLINKED_ACCOUNT;
  const other = seedMember(t.db, "other@example.test");
  const quoteOwner = () => t.db.q("SELECT account_id FROM quotes WHERE id = ?", order(t).quote_id)[0].account_id;
  assert.deepEqual(await W.unlinkErasedOrders(t.env, t.account), { unlinked: 0, remaining: 1 });
  assert.throws(() => t.db.raw.prepare("UPDATE orders SET account_id = ? WHERE id = ?").run(U, t.orderId), /account_unlink_only/, "not before erasure");
  assert.throws(() => t.db.raw.prepare("UPDATE quotes SET account_id = ? WHERE id = ?").run(U, order(t).quote_id), /account_unlink_only/, "quote not before its order");
  assert.equal(await W.eraseOrderContact(t.env, t.orderId, NOW), "erased");
  assert.throws(() => t.db.raw.prepare("UPDATE orders SET account_id = ? WHERE id = ?").run(other, t.orderId), /account_unlink_only/, "never to another person");
  const o = order(t);
  const s = snap(t);
  assert.deepEqual(await W.unlinkErasedOrders(t.env, t.account), { unlinked: 1, remaining: 0 });
  assert.deepEqual(await W.unlinkErasedOrders(t.env, t.account), { unlinked: 0, remaining: 0 }, "replay");
  assert.equal(order(t).account_id, U);
  assert.equal(quoteOwner(), U);
  assert.deepEqual({ ...order(t), account_id: o.account_id }, o, "nothing else on the order changed");
  assert.throws(() => t.db.raw.prepare("UPDATE orders SET account_id = ? WHERE id = ?").run(t.account, t.orderId), /account_unlink_only/, "no relink");
  assert.throws(() => t.db.raw.prepare("UPDATE quotes SET account_id = ? WHERE id = ?").run(t.account, o.quote_id), /account_unlink_only/, "no quote relink");
  // With every order unlinked the person's account row can be deleted (S06
  // step 6); their other quotes cascade; the kept order is untouched.
  t.db.raw.prepare("DELETE FROM sessions WHERE account_id = ?").run(t.account);
  t.db.raw.prepare("DELETE FROM identities WHERE account_id = ?").run(t.account);
  for (const tbl of ["proofs", "master_renders", "pieces"]) {
    try { t.db.raw.prepare(`DELETE FROM ${tbl} WHERE account_id = ?`).run(t.account); } catch { /* S06's steps; cascaded or absent is fine */ }
  }
  t.db.raw.prepare("DELETE FROM accounts WHERE id = ?").run(t.account);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", t.account)[0].n, 0);
  assert.deepEqual(order(t), { ...o, account_id: U });
  assert.deepEqual(snap(t), s);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM quotes WHERE id = ?", o.quote_id)[0].n, 1, "the ordered quote stays");
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
  // Nothing on the kept rows names the person.
  assert.equal(t.db.q("SELECT COUNT(*) n FROM orders WHERE account_id = ?", t.account)[0].n, 0);
});

test("a linked order still blocks deleting the account row (no cascade into orders or their quotes)", async () => {
  const t = await delivered();
  t.db.raw.prepare("DELETE FROM sessions WHERE account_id = ?").run(t.account);
  t.db.raw.prepare("DELETE FROM identities WHERE account_id = ?").run(t.account);
  assert.throws(() => t.db.raw.prepare("DELETE FROM accounts WHERE id = ?").run(t.account), /FOREIGN KEY/);
  assert.equal(order(t).account_id, t.account);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM quotes WHERE id = ?", order(t).quote_id)[0].n, 1);
});

// ── requestCancel as S06's participant calls it ──────────────────────────
const deletionCancel = (t, now) => quiet(() => W.requestCancel(t.env, t.orderId, "system", `account_deleted:${t.orderId}`, "account_deleted", now));

test("account deletion, paid and held (job queued): cancelled, one refund, no supplier order, one mail; replay changes nothing", async () => {
  const t = await paidOrder();
  const r = await deletionCancel(t);
  assert.equal(r.outcome, "cancelled");
  assert.equal(job(t).state, "cancelled");
  const cx = t.db.q("SELECT * FROM order_cancellations WHERE order_id = ?", t.orderId);
  assert.deepEqual([cx.length, cx[0].requested_by, cx[0].reason_code, cx[0].state], [1, "system", "account_deleted", "confirmed"]);
  assert.equal(pay.count("createRefund"), 1);
  const again = await deletionCancel(t);
  assert.equal(again.outcome, "cancelled");
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId)[0].n, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?", t.orderId)[0].n, 1);
  assert.ok((await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1))).ended);
  assert.equal(sup.count("createOrder"), 0);
  assert.equal(sent.filter((m) => m.template === "order_cancelled").length, 1);
});

test("account deletion, submitted to the supplier: cancel_pending until the supplier confirms, then one refund; replay settles the same row", async () => {
  const t = await paidOrder();
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  assert.equal(job(t).state, "submitted");
  sup.script.cancelOrder = () => ({ accepted: true });
  assert.equal((await deletionCancel(t)).outcome, "cancel_pending");
  assert.equal(pay.count("createRefund"), 0);
  assert.equal((await deletionCancel(t)).outcome, "cancel_pending");
  sup.flag(job(t).supplier_order_id, { cancelled: true });
  const done = await deletionCancel(t);
  assert.equal(done.outcome, "cancelled");
  assert.equal(pay.count("createRefund"), 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?", t.orderId)[0].n, 1);
});

test("account deletion, in production: refused in_production, order kept as it is; awaiting payment is not_paid; a held-for-address order cancels", async () => {
  const t = await paidOrder();
  await quiet(() => W.tick(t.env, P(t), holdUntil(t) + 1));
  sup.advance(job(t).supplier_order_id, "in_production");
  const before = order(t);
  const r = await deletionCancel(t);
  assert.deepEqual(r, { outcome: "refused", reason: "in_production" });
  assert.equal(order(t).status, before.status);
  assert.equal(pay.count("createRefund"), 0);

  const u = await paidOrder({ deliver: false });
  assert.equal(order(u).status, "awaiting_payment");
  assert.deepEqual(await deletionCancel(u), { outcome: "not_paid" });

  // needs_attention: the supplier refused the address and nothing was submitted.
  const h = await paidOrder();
  const sku = Object.keys(sup.skus)[0];
  sup.skus[sku].countries = ["FR"];
  assert.deepEqual(await quiet(() => W.tick(h.env, P(h), holdUntil(h) + 1)), { ended: "job_on_hold" });
  assert.equal(order(h).status, "needs_attention");
  const hr = await deletionCancel(h);
  assert.equal(hr.outcome, "cancelled");
  assert.equal(pay.count("createRefund"), 1);
});
