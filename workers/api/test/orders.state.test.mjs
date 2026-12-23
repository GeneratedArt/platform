// REL-400 (#58): the transition table, the trigger that enforces it, the
// single writer `transitionStatements`, and the generated document.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { commerceDb, seedOrder, driveTo, loadCommerce, pathTo } from "./fixtures/commerce/builders.mjs";
import { seedAccount } from "./helpers/env.mjs";
import { loadState, renderDoc, DOC_PATH } from "../scripts/gen_order_state_doc.mjs";

const C = await loadCommerce();
const S = C.ORDER_STATUSES;

test("15 states; the seeded order_transitions table equals TRANSITIONS", () => {
  assert.equal(S.length, 15);
  const db = commerceDb();
  const rows = db.q("SELECT from_status || '>' || to_status k FROM order_transitions").map((r) => r.k).sort();
  assert.deepEqual(rows, C.TRANSITIONS.map((t) => `${t.from}>${t.to}`).sort());
  for (const t of C.TRANSITIONS) {
    assert.ok(S.includes(t.from) && S.includes(t.to));
    assert.ok(t.trigger.length > 5 && t.actors.length > 0 && /#\d+/.test(t.issue), `${t.from}>${t.to}`);
  }
});

test("every state is reachable from awaiting_payment", () => {
  for (const s of S) assert.ok(pathTo(C.TRANSITIONS, "awaiting_payment", s) !== null, s);
});

test("all 225 ordered pairs: UPDATE succeeds exactly for listed pairs, else illegal_transition", async () => {
  const db = commerceDb({ withProofs: false });
  const account = seedAccount(db);
  const allowed = new Set(C.TRANSITIONS.map((t) => `${t.from}>${t.to}`));
  let ok = 0, refused = 0;
  for (const from of S) {
    const { orderId } = await seedOrder(db, account);
    await driveTo(db, orderId, from);
    for (const to of S) {
      db.raw.exec("SAVEPOINT p");
      let threw = null;
      try {
        db.raw.prepare("UPDATE orders SET status = ? WHERE id = ?").run(to, orderId);
      } catch (e) {
        threw = e.message;
      }
      db.raw.exec("ROLLBACK TO p; RELEASE p");
      if (allowed.has(`${from}>${to}`)) {
        assert.equal(threw, null, `${from}>${to}`);
        ok++;
      } else {
        assert.match(threw ?? "", /illegal_transition/, `${from}>${to}`);
        refused++;
      }
    }
  }
  assert.equal(ok + refused, 225);
  assert.equal(ok, C.TRANSITIONS.length);
});

test("transitionStatements: one event per change with seq = version; stale version writes nothing", async () => {
  const db = commerceDb({ withProofs: false });
  const account = seedAccount(db);
  const { orderId } = await seedOrder(db, account);
  const now = 1_900_000_000;
  const [u, e] = await db.batch(C.transitionStatements(db, { orderId, from: "awaiting_payment", to: "paid", version: 0, actor: { kind: "payment_webhook", ref: "evt_1" }, detail: { session: "cs_1" }, now }));
  assert.equal(u.meta.changes, 1);
  assert.equal(e.meta.changes, 1);
  const o = db.q("SELECT status, version, paid_at FROM orders WHERE id = ?", orderId)[0];
  assert.deepEqual({ ...o }, { status: "paid", version: 1, paid_at: now });
  const ev = db.q("SELECT seq, from_status, to_status, actor_kind, actor_ref FROM order_events WHERE order_id = ? ORDER BY seq", orderId);
  assert.deepEqual(ev.map((r) => ({ ...r })), [
    { seq: 0, from_status: null, to_status: "awaiting_payment", actor_kind: "customer", actor_ref: null },
    { seq: 1, from_status: "awaiting_payment", to_status: "paid", actor_kind: "payment_webhook", actor_ref: "evt_1" },
  ]);
  // Stale version (0) for a different target: nothing changes, no event.
  const [u2, e2] = await db.batch(C.transitionStatements(db, { orderId, from: "paid", to: "in_hold", version: 0, actor: { kind: "workflow" }, now }));
  assert.equal(u2.meta.changes, 0);
  assert.equal(e2.meta.changes, 0);
  // A replay of the same winning transition loses on UNIQUE(order_id, seq) and rolls back.
  await assert.rejects(db.batch(C.transitionStatements(db, { orderId, from: "awaiting_payment", to: "paid", version: 0, actor: { kind: "sweeper" }, now })), /UNIQUE/);
  assert.equal(db.q("SELECT count(*) n FROM order_events WHERE order_id = ?", orderId)[0].n, 2);
  assert.equal(db.q("SELECT version FROM orders WHERE id = ?", orderId)[0].version, 1);
  // The helper itself refuses an unlisted pair before touching the database.
  assert.throws(() => C.transitionStatements(db, { orderId, from: "paid", to: "delivered", version: 1, actor: { kind: "ops" }, now }), /illegal_transition/);
});

test("disputed: needs captured money and records resume_status", async () => {
  const db = commerceDb({ withProofs: false });
  const account = seedAccount(db);
  const { orderId } = await seedOrder(db, account);
  await driveTo(db, orderId, "paid", { captured: 0 });
  await assert.rejects(db.batch(C.transitionStatements(db, { orderId, from: "paid", to: "disputed", version: 1, actor: { kind: "payment_webhook" }, now: 1 })), /dispute_without_capture/);
  db.raw.prepare("UPDATE orders SET captured_minor = 1345 WHERE id = ?").run(orderId);
  await db.batch(C.transitionStatements(db, { orderId, from: "paid", to: "disputed", version: 1, actor: { kind: "payment_webhook" }, now: 1 }));
  assert.equal(db.q("SELECT resume_status FROM orders WHERE id = ?", orderId)[0].resume_status, "paid");
});

test("orders start awaiting_payment at version 0 and cannot be deleted while live", async () => {
  const db = commerceDb({ withProofs: false });
  const account = seedAccount(db);
  const { orderId } = await seedOrder(db, account);
  assert.throws(() => db.raw.prepare("DELETE FROM orders WHERE id = ?").run(orderId), /order_not_terminal/);
  assert.throws(
    () => db.raw.prepare("INSERT INTO orders (id, public_number, account_id, quote_id, status, currency, total_minor, client_idempotency_key, created_at, updated_at) VALUES ('o2','GA-X',?, 'q', 'paid', 'EUR', 1, 'k', 0, 0)").run(account),
    /order_must_start_awaiting_payment/,
  );
});

// Written out from the issue text (#58), not imported from state.ts.
const RANK = { in_hold: 1, submitting: 2, in_production: 3, shipped: 4, delivered: 5 };

test("supplier rank gate: every status against every recorded rank, by the independent table", () => {
  for (let recorded = 0; recorded <= 5; recorded++) {
    for (const to of S) assert.equal(C.supplierStepAllowed(recorded, to), !(to in RANK) || RANK[to] >= recorded, `${to} at rank ${recorded}`);
  }
});

test("random walk of 1,000 executed legal steps: one event each with seq = version; supplier steps never lower fulfilment rank", async () => {
  const db = commerceDb({ withProofs: false });
  const account = seedAccount(db);
  let seed = 42;
  // High bits: the low bits of this generator repeat with a short period.
  const rand = (n) => Math.floor(((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000) * n);
  let orderId, recorded;
  const restart = async () => {
    ({ orderId } = await seedOrder(db, account));
    db.raw.prepare("UPDATE orders SET captured_minor = 1345 WHERE id = ?").run(orderId);
    recorded = 0;
  };
  const events = () => db.q("SELECT count(*) n FROM order_events")[0].n;
  await restart();
  let executed = 0, restarts = 0, supplierSteps = 0;
  const visited = new Set();
  while (executed < 1000) {
    const o = db.q("SELECT status, version FROM orders WHERE id = ?", orderId)[0];
    // The product's gate decides what a supplier may do; RANK judges it.
    const options = C.TRANSITIONS.filter((t) => t.from === o.status)
      .map((t) => ({ ...t, actors: t.actors.filter((a) => a !== "supplier" || C.supplierStepAllowed(recorded, t.to)) }))
      .filter((t) => t.actors.length > 0);
    // A dead end, or now and then a new order so the early states recur.
    if (options.length === 0 || o.version >= 40) {
      assert.ok(++restarts < 1000);
      await restart();
      continue;
    }
    const t = options[rand(options.length)];
    const actor = t.actors[rand(t.actors.length)];
    const before = events();
    const [u] = await db.batch(C.transitionStatements(db, { orderId, from: t.from, to: t.to, version: o.version, actor: { kind: actor }, now: executed }));
    assert.equal(u.meta.changes, 1);
    const after = db.q("SELECT status, version FROM orders WHERE id = ?", orderId)[0];
    assert.deepEqual({ ...after }, { status: t.to, version: o.version + 1 });
    assert.ok(S.includes(after.status));
    assert.equal(events(), before + 1, "exactly one event");
    const ev = db.q("SELECT seq, kind, from_status, to_status, actor_kind FROM order_events WHERE order_id = ? ORDER BY id DESC LIMIT 1", orderId)[0];
    assert.deepEqual({ ...ev }, { seq: after.version, kind: "status_changed", from_status: t.from, to_status: t.to, actor_kind: actor });
    if (actor === "supplier") {
      supplierSteps++;
      if (t.to in RANK) assert.ok(RANK[t.to] >= recorded, `supplier ${t.from}>${t.to} below rank ${recorded}`);
    }
    recorded = Math.max(recorded, RANK[t.to] ?? 0);
    visited.add(t.to);
    executed++;
  }
  assert.equal(executed, 1000);
  assert.ok(supplierSteps >= 20, `supplier steps: ${supplierSteps}`);
  assert.equal(visited.size, S.length - 1, "every state but the first is entered");
});

test("docs/release/order-state-machine.md equals the generator output and names a trigger for every transition", async () => {
  const st = await loadState();
  const doc = readFileSync(DOC_PATH, "utf8");
  assert.equal(doc, renderDoc(st), "run: node workers/api/scripts/gen_order_state_doc.mjs");
  for (const s of S) assert.ok(doc.includes(`\`${s}\``), s);
  for (const t of C.TRANSITIONS) assert.ok(doc.includes(`| \`${t.from}\` | \`${t.to}\` |`), `${t.from}>${t.to}`);
});
