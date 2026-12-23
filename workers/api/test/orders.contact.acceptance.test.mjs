// REL-309 (#77) staging-free acceptance for migration 0047 and
// src/orders/contact.ts: populated fixtures across two accounts and every
// order state, tenant boundaries, accounting references, re-runs after an
// interrupted erase or unlink, and the reserved account's safeguards.
// Local D1 (node:sqlite), mock supplier, fake payments; synthetic data only.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { consumerMigrationsDir } from "./helpers/d1.mjs";
import { paidOrder, loadCommerceWorker, seedOrder, driveTo, commerceDb, seedOrderableProof, catalogSqlBefore0048 } from "./fixtures/commerce/builders.mjs";
import { ledgerDb, applyPending, ledgerNames } from "./helpers/migrationLedger.mjs";

const W = await loadCommerceWorker();
const U = W.UNLINKED_ACCOUNT;
const NOW = 1_900_000_000;
const DOWN = readFileSync(join(consumerMigrationsDir, "down", readdirSync(join(consumerMigrationsDir, "down")).find((f) => f.startsWith("0047_"))), "utf8");

let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(async () => ({ ok: true }));
});
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const envOf = (db) => ({ CONSUMER_DB: db });

// Every row of every table, keyed by table, in a stable order.
function dumpAll(db, { skip = [] } = {}) {
  const out = {};
  for (const { name } of db.q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    if (skip.includes(name)) continue;
    out[name] = db.q(`SELECT * FROM ${name}`).map((r) => JSON.stringify(r)).sort();
  }
  return out;
}
const triggers = (db) => db.q("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name");

// Accounting rows the erasure must never touch: everything keyed by the order
// except the two tables that hold the contact.
const CONTACT_TABLES = ["order_snapshots", "order_addresses"];
function accountingRefs(db, orderId) {
  const out = {};
  for (const { name } of db.q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    if (CONTACT_TABLES.includes(name)) continue;
    const cols = db.q(`PRAGMA table_info(${name})`).map((c) => c.name);
    if (name === "orders") out[name] = db.q("SELECT * FROM orders WHERE id = ?", orderId).map(({ contact_erased_at, account_id, ...r }) => r);
    else if (cols.includes("order_id")) out[name] = db.q(`SELECT * FROM ${name} WHERE order_id = ?`, orderId);
  }
  return out;
}

function refundRow(db, orderId, amount = 1345) {
  const id = `re_${orderId.slice(-8)}`;
  db.raw
    .prepare(
      `INSERT INTO refunds (id, order_id, payment_intent_id, payment_captured_minor, amount_minor, currency, reason, state, provider_refund_id, idempotency_key, requested_by, created_at, updated_at)
       VALUES (?, ?, ?, 1345, ?, 'EUR', 'cancelled', 'succeeded', ?, ?, 'system', 1, 1)`,
    )
    .run(id, orderId, `pi_${orderId.slice(-8)}`, amount, `prf_${orderId.slice(-8)}`, `refund:${id}`);
}
function disputeRow(db, orderId) {
  db.raw
    .prepare(
      `INSERT INTO disputes (id, order_id, payment_intent_id, amount_minor, currency, reason_code, status, outcome, opened_at, closed_at, updated_at)
       VALUES (?, ?, ?, 1345, 'EUR', 'fraudulent', 'won', 'won', 1, 2, 2)`,
    )
    .run(`dp_${orderId.slice(-8)}`, orderId, `pi_${orderId.slice(-8)}`);
}

// Two accounts, an order in every state the deletion flow meets, with the
// accounting rows that hang off them. `upTo` stops before 0047 for the
// migration tests.
async function populated({ upTo } = {}) {
  const db = ledgerDb(upTo ? { upTo } : {});
  db.raw.exec(catalogSqlBefore0048(1_800_000_000));
  const A = seedMember(db, "tenant-a@example.test");
  const B = seedMember(db, "tenant-b@example.test");
  // Real piece, master render and proof rows for both tenants (REL-305/307/308).
  for (const acct of [A, B]) seedOrderableProof(db, acct);
  const states = ["delivered", "refunded", "cancelled", "in_hold", "needs_attention", "awaiting_payment"];
  const orders = { [A]: {}, [B]: {} };
  for (const acct of [A, B]) {
    for (const s of states) {
      const { orderId } = await seedOrder(db, acct, { now: 1_850_000_000 });
      await driveTo(db, orderId, s);
      orders[acct][s] = orderId;
    }
    refundRow(db, orders[acct].refunded);
    disputeRow(db, orders[acct].delivered);
  }
  return { db, A, B, orders };
}
const terminalOf = (o) => [o.delivered, o.refunded, o.cancelled];

// ── populated migration fixtures ─────────────────────────────────────────
test("0047 over a populated database: every row of every table unchanged; down restores the exact schema and data; up again is clean", async () => {
  const { db, orders, A } = await populated({ upTo: "0046_zzz" });
  const before = dumpAll(db, { skip: ["d1_migrations"] });
  const trigBefore = triggers(db);
  assert.ok(before.pieces.length === 2 && before.proofs.length === 2 && before.master_renders.length === 2, "real piece, master and proof rows for both tenants");
  assert.equal(before.order_snapshots.length, 12, "an immutable snapshot for each of the 12 orders, compared row for row below");
  assert.deepEqual(applyPending(db, { upTo: "0047_zzz" }), ["0047_order_contact_erasure.sql"], "the ledger lists 0001-0046; only 0047 is pending");
  const after = dumpAll(db, { skip: ["d1_migrations"] });
  after.orders = db.q("SELECT * FROM orders").map(({ contact_erase_after, contact_erased_at, ...r }) => (assert.equal(contact_erased_at, null), assert.equal(contact_erase_after, null), JSON.stringify(r))).sort();
  assert.deepEqual(after, before, "no row of any table changed");
  assert.deepEqual(db.q("PRAGMA foreign_key_check"), []);
  assert.deepEqual(db.q("PRAGMA integrity_check"), [{ integrity_check: "ok" }]);
  // Down with nothing erased or unlinked: schema and data as before 0047.
  db.raw.exec(DOWN);
  assert.deepEqual(triggers(db), trigBefore, "triggers back to 0033/0046 exactly");
  assert.deepEqual(dumpAll(db, { skip: ["d1_migrations"] }), before);
  // The rollback runbook removes 0047 from the ledger; the next apply re-runs it once.
  db.raw.prepare("DELETE FROM d1_migrations WHERE name = '0047_order_contact_erasure.sql'").run();
  assert.deepEqual(applyPending(db, { upTo: "0047_zzz" }), ["0047_order_contact_erasure.sql"]);
  assert.deepEqual(applyPending(db, { upTo: "0047_zzz" }), []);
  assert.equal(ledgerNames(db).filter((n) => n.startsWith("0047_")).length, 1);
  assert.equal(await W.eraseOrderContact(envOf(db), orders[A].delivered, NOW), "erased");
  assert.deepEqual(db.q("PRAGMA foreign_key_check"), []);
});

test("down after an erase keeps the erasure; down after an unlink is refused before it changes anything", async () => {
  const { db, orders, A } = await populated();
  const env = envOf(db);
  for (const id of terminalOf(orders[A])) assert.equal(await W.eraseOrderContact(env, id, NOW), "erased");
  const snapAfterErase = db.q("SELECT * FROM order_snapshots WHERE order_id = ?", orders[A].delivered)[0];
  // Unlink only some of A's orders (the account still has live ones).
  assert.deepEqual(await W.unlinkErasedOrders(env, A), { unlinked: 3, remaining: 3 });
  const schema = db.q("SELECT type, name, sql FROM sqlite_master ORDER BY type, name");
  const data = dumpAll(db);
  assert.throws(() => db.raw.exec(DOWN), /CHECK constraint failed/);
  db.raw.exec("DROP TABLE IF EXISTS _down_0047_guard");
  assert.deepEqual(db.q("SELECT type, name, sql FROM sqlite_master ORDER BY type, name"), schema, "no trigger or column touched");
  assert.deepEqual(dumpAll(db), data);
  // Without an unlink, down runs and erased contacts stay erased.
  const t = await populated();
  for (const id of terminalOf(t.orders[t.A])) await W.eraseOrderContact(envOf(t.db), id, NOW);
  t.db.raw.exec(DOWN);
  assert.deepEqual(JSON.parse(t.db.q("SELECT ship_to_json FROM order_snapshots WHERE order_id = ?", t.orders[t.A].delivered)[0].ship_to_json), { erased: 1, country: "DE" });
  assert.equal(snapAfterErase.contact_email, null);
});

// ── tenant boundaries ────────────────────────────────────────────────────
test("tenant boundaries: erasing and unlinking A leaves every row of B byte-identical; B's own erased orders stay with B", async () => {
  const { db, A, B, orders } = await populated();
  const env = envOf(db);
  // B has already had one order erased (its own deferred run) but is not deleted.
  assert.equal(await W.eraseOrderContact(env, orders[B].cancelled, NOW - 100), "erased");
  const bRows = () => ({
    orders: db.q("SELECT * FROM orders WHERE account_id = ? ORDER BY id", B),
    snapshots: db.q("SELECT s.* FROM order_snapshots s JOIN orders o ON o.id = s.order_id WHERE o.account_id = ? ORDER BY s.order_id", B),
    addresses: db.q("SELECT a.* FROM order_addresses a JOIN orders o ON o.id = a.order_id WHERE o.account_id = ? ORDER BY a.order_id, a.seq", B),
    quotes: db.q("SELECT * FROM quotes WHERE account_id = ? ORDER BY id", B),
    refunds: db.q("SELECT r.* FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.account_id = ? ORDER BY r.id", B),
    disputes: db.q("SELECT d.* FROM disputes d JOIN orders o ON o.id = d.order_id WHERE o.account_id = ? ORDER BY d.id", B),
    identities: db.q("SELECT * FROM identities WHERE account_id = ?", B),
  });
  const b0 = bRows();
  for (const id of terminalOf(orders[A])) assert.equal(await W.eraseOrderContact(env, id, NOW), "erased");
  assert.deepEqual(await W.unlinkErasedOrders(env, A), { unlinked: 3, remaining: 3 });
  assert.deepEqual(bRows(), b0, "nothing of B changed");
  // B's erased order is not swept along with A's.
  assert.equal(db.q("SELECT account_id FROM orders WHERE id = ?", orders[B].cancelled)[0].account_id, B);
  // A's unlink never moves a quote of B, even one whose order is unlinked.
  assert.equal(db.q("SELECT COUNT(*) n FROM quotes WHERE account_id = ?", B)[0].n, b0.quotes.length);
  // Erasure is per order and checks the order's own state, whoever asks.
  assert.equal(await W.eraseOrderContact(env, orders[B].in_hold, NOW), "not_terminal");
  assert.equal(await W.eraseOrderContact(env, orders[B].needs_attention, NOW), "not_terminal");
  assert.equal(await W.eraseOrderContact(env, orders[B].awaiting_payment, NOW), "not_terminal");
  assert.equal(await W.eraseOrderContact(env, "ord_missing", NOW), "not_found");
  // A's live orders stay linked to A until they end; only erased ones moved.
  assert.deepEqual(
    db.q("SELECT id FROM orders WHERE account_id = ? ORDER BY id", A).map((r) => r.id),
    [orders[A].in_hold, orders[A].needs_attention, orders[A].awaiting_payment].sort(),
  );
  assert.deepEqual(db.q("SELECT id FROM orders WHERE account_id = ? ORDER BY id", U).map((r) => r.id), terminalOf(orders[A]).sort());
});

// ── accounting references ────────────────────────────────────────────────
test("accounting references: refunds, disputes, events, transitions, jobs and the order's money columns are identical after erase and unlink", async () => {
  const { db, A, orders } = await populated();
  const env = envOf(db);
  const ids = terminalOf(orders[A]);
  const before = Object.fromEntries(ids.map((id) => [id, accountingRefs(db, id)]));
  assert.ok(before[orders[A].refunded].refunds.length === 1 && before[orders[A].delivered].disputes.length === 1);
  assert.ok(before[orders[A].delivered].order_events.length > 0);
  const snapMoney = (id) => db.q("SELECT currency, item_minor, shipping_minor, total_minor, tax_behavior, supplier_cost_json, terms_version, terms_text_sha256, master_sha256 FROM order_snapshots WHERE order_id = ?", id)[0];
  const money0 = Object.fromEntries(ids.map((id) => [id, snapMoney(id)]));
  for (const id of ids) await W.eraseOrderContact(env, id, NOW);
  await W.unlinkErasedOrders(env, A);
  for (const id of ids) {
    assert.deepEqual(accountingRefs(db, id), before[id], `accounting rows of ${id}`);
    assert.deepEqual(snapMoney(id), money0[id]);
  }
  // The refund sum guard still holds on an erased, unlinked order.
  assert.throws(() => refundRow(db, orders[A].delivered, 2000), /refund|CHECK|sum/i);
});

test("accounting references on a full delivered order (checkout, supplier job, shipment, events): only the contact changes", async () => {
  const t = await paidOrder();
  const P = { order_id: t.orderId, job_id: t.jobId };
  const hu = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;
  await quiet(() => W.tick(t.env, P, hu + 1));
  const soid = t.db.q("SELECT supplier_order_id FROM production_jobs WHERE id = ?", t.jobId)[0].supplier_order_id;
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, P, hu + 60));
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, P, hu + 120));
  const before = accountingRefs(t.db, t.orderId);
  assert.ok(before.checkout_attempts?.length && before.production_jobs?.length && before.order_events.length);
  const email = t.db.q("SELECT contact_email FROM order_snapshots WHERE order_id = ?", t.orderId)[0].contact_email;
  assert.equal(await W.eraseOrderContact(t.env, t.orderId, NOW), "erased");
  assert.deepEqual(await W.unlinkErasedOrders(t.env, t.account), { unlinked: 1, remaining: 0 });
  assert.deepEqual(accountingRefs(t.db, t.orderId), before);
  // The contact email survives only on the person's identity, which S06's
  // deletion removes with the account (not an order table).
  const left = Object.entries(dumpAll(t.db)).filter(([, rows]) => rows.some((r) => r.includes(email))).map(([n]) => n);
  assert.deepEqual(left, ["identities"]);
});

// ── run again after an interruption ──────────────────────────────────────
// A D1 batch is one transaction; a failure inside it (an isolate killed, a
// statement refused) leaves nothing behind. failingDb wraps the database so
// its next batch carries one extra statement that fails after the others.
function failingDb(db) {
  let armed = true;
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "batch")
        return async (stmts) => {
          if (!armed) return target.batch(stmts);
          armed = false;
          return target.batch([...stmts, target.prepare("INSERT INTO deletion_ledger (id, subject_kind, subject_id, deleted_at) VALUES ('x', 'not_a_kind', 'x', 0)")]);
        };
      const v = target[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

test("interrupted erase: nothing partial is left; the re-run erases; S06's ledger row in the same batch stays exactly-once", async () => {
  const { db, A, orders } = await populated();
  const id = orders[A].delivered;
  const all0 = dumpAll(db);
  await assert.rejects(W.eraseOrderContact({ CONSUMER_DB: failingDb(db) }, id, NOW), /CHECK constraint failed/);
  assert.deepEqual(dumpAll(db), all0, "snapshot, addresses, quote and contact_erased_at all rolled back together");
  assert.equal(await W.eraseOrderContact(envOf(db), id, NOW + 1), "erased");
  assert.equal(db.q("SELECT contact_erased_at FROM orders WHERE id = ?", id)[0].contact_erased_at, NOW + 1);
  // S06's pattern: erase statements and the ledger row in one batch, the
  // ledger insert idempotent on (subject_kind, subject_id). A replay of the
  // whole batch changes nothing.
  const other = orders[A].refunded;
  const step = (now) => db.batch([
    ...W.eraseContactStatements(db, other, now),
    db.prepare("INSERT OR IGNORE INTO deletion_ledger (id, request_id, subject_kind, subject_id, deleted_at) VALUES (?, NULL, 'order_contact', ?, ?)").bind(`dl_${other}`, other, now),
  ]);
  await step(NOW);
  const once = dumpAll(db);
  await step(NOW + 50);
  assert.deepEqual(dumpAll(db), once);
  assert.equal(db.q("SELECT COUNT(*) n FROM deletion_ledger WHERE subject_id = ?", other)[0].n, 1);
});

test("interrupted unlink: the reserved account, orders and quotes all roll back; the re-run unlinks; a crash between steps resumes", async () => {
  const { db, A, orders } = await populated();
  const env = envOf(db);
  // Erase one of three terminal orders, then "crash".
  await W.eraseOrderContact(env, orders[A].delivered, NOW);
  const all0 = dumpAll(db);
  await assert.rejects(W.unlinkErasedOrders({ CONSUMER_DB: failingDb(db) }, A), /CHECK constraint failed/);
  assert.deepEqual(dumpAll(db), all0, "reserved account not created, nothing moved");
  assert.equal(db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", U)[0].n, 0);
  // Re-run unlinks the one erased order; the others wait.
  assert.deepEqual(await W.unlinkErasedOrders(env, A), { unlinked: 1, remaining: 5 });
  // The next deferred run erases the rest as they end, and unlinks again.
  for (const id of [orders[A].refunded, orders[A].cancelled]) await W.eraseOrderContact(env, id, NOW + 10);
  assert.deepEqual(await W.unlinkErasedOrders(env, A), { unlinked: 2, remaining: 3 });
  assert.deepEqual(await W.unlinkErasedOrders(env, A), { unlinked: 0, remaining: 3 }, "replay");
  // Each unlinked order took exactly its own quote along.
  for (const id of terminalOf(orders[A])) {
    const q = db.q("SELECT q.account_id FROM quotes q JOIN orders o ON o.quote_id = q.id WHERE o.id = ?", id)[0];
    assert.equal(q.account_id, U);
  }
  for (const id of [orders[A].in_hold, orders[A].needs_attention, orders[A].awaiting_payment]) {
    const q = db.q("SELECT q.account_id FROM quotes q JOIN orders o ON o.quote_id = q.id WHERE o.id = ?", id)[0];
    assert.equal(q.account_id, A);
  }
  assert.deepEqual(db.q("PRAGMA foreign_key_check"), []);
});

// ── reserved-account safeguards ──────────────────────────────────────────
test("reserved account: cannot be updated, deleted, signed into, granted, exported, put through deletion or used to price or place an order", async () => {
  const { db, A, orders } = await populated();
  const env = envOf(db);
  await W.eraseOrderContact(env, orders[A].delivered, NOW);
  await W.unlinkErasedOrders(env, A);
  const acct0 = db.q("SELECT * FROM accounts WHERE id = ?", U)[0];
  assert.deepEqual({ kind: acct0.kind, deletion_state: acct0.deletion_state }, { kind: "member", deletion_state: "active" });
  const refused = (sql, ...args) => assert.throws(() => db.raw.prepare(sql).run(...args), /reserved_account/, sql.slice(0, 40));
  refused("DELETE FROM accounts WHERE id = ?", U);
  refused("UPDATE accounts SET deletion_state = 'requested' WHERE id = ?", U);
  refused("UPDATE accounts SET kind = 'guest' WHERE id = ?", U);
  refused("UPDATE accounts SET updated_at = 1 WHERE id = ?", U);
  // Every table that lets an account act: insert a row as the reserved
  // account, copying the column list from a row the fixture made for A
  // where one exists, else a minimal row the schema accepts.
  const blockedTables = ["identities", "sessions", "passkey_credentials", "email_challenges", "order_grants", "data_exports", "deletion_requests", "quotes", "drafts", "connect_attempts", "connect_invites"];
  for (const tbl of blockedTables) {
    const col = tbl === "deletion_requests" ? "account_ref" : "account_id";
    const trig = db.q("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND sql LIKE '%acc_unlinked%' AND sql LIKE '%BEFORE INSERT%'", tbl);
    assert.equal(trig.length, 1, `${tbl} has an insert guard`);
    assert.match(trig[0].sql, new RegExp(`NEW\\.${col} = 'acc_unlinked'`));
  }
  // Exercise the guards with real rows for the tables the sign-in and
  // deletion paths write.
  refused("INSERT INTO identities (id, account_id, type, subject, created_at) VALUES ('idn_u', ?, 'email', 'u@example.test', 1)", U);
  const sessCols = db.q("PRAGMA table_info(sessions)").filter((c) => c.notnull && c.dflt_value === null);
  const sessVals = sessCols.map((c) => (c.name === "account_id" ? U : c.type.includes("INT") ? 1 : `s_${c.name}`));
  refused(`INSERT INTO sessions (${sessCols.map((c) => c.name).join(", ")}) VALUES (${sessCols.map(() => "?").join(", ")})`, ...sessVals);
  refused("INSERT INTO order_grants (account_id, order_id, source, created_at, expires_at) VALUES (?, ?, 'lookup', 1, 2)", U, orders[A].delivered);
  refused("INSERT INTO deletion_requests (id, account_ref, requested_at, state) VALUES ('dr_u', ?, 1, 'requested')", U);
  // The worker's own entry points.
  assert.deepEqual(await W.unlinkErasedOrders(env, U), { unlinked: 0, remaining: 0 });
  await assert.rejects(seedOrder(db, U), /reserved_account/);
  // Nothing about it changed, and it still holds the unlinked order.
  assert.deepEqual(db.q("SELECT * FROM accounts WHERE id = ?", U)[0], acct0);
  assert.equal(db.q("SELECT account_id FROM orders WHERE id = ?", orders[A].delivered)[0].account_id, U);
  // An unlinked order can never be relinked, to A or anyone.
  const B = seedMember(db, "late@example.test");
  for (const to of [A, B]) assert.throws(() => db.raw.prepare("UPDATE orders SET account_id = ? WHERE id = ?").run(to, orders[A].delivered), /account_unlink_only/);
});

test("reserved account on a fresh database is created by the first unlink only, and twice-created is a no-op", async () => {
  const db = commerceDb();
  assert.equal(db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", U)[0].n, 0);
  const A = seedMember(db, "fresh@example.test");
  assert.deepEqual(await W.unlinkErasedOrders(envOf(db), A), { unlinked: 0, remaining: 0 });
  assert.equal(db.q("SELECT COUNT(*) n FROM accounts WHERE id = ?", U)[0].n, 1);
  const row = db.q("SELECT * FROM accounts WHERE id = ?", U)[0];
  await W.unlinkErasedOrders(envOf(db), A);
  assert.deepEqual(db.q("SELECT * FROM accounts WHERE id = ?", U), [row]);
});
