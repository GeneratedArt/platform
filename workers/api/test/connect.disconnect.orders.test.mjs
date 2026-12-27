// REL-207 (#73) × REL-309 (#77): disconnect with "delete" while a paid order is in its hold.
//
// S06's secureOrderedMasters (#218, on main as 134cc0b) runs S07's idempotent, hash-checked
// master copy before S04's disconnect deletes a piece. These tests drive the real Worker:
// a real quote → order → fake payment → signed webhook (S07's paidOrder fixture), then
// DELETE /v1/connect/mock with pieces:"delete".
//
// What this does NOT decide: how long a paid order's piece, proof and delivery data are kept
// (D12/D13 in REL-004b #26). That retention rule is an owner decision that is still open; it
// plugs in through registerOrderHold and nothing here registers one.
//
// Synthetic only: fake payments, mock supplier, in-memory D1/R2, addresses on example.test.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { captureLogs } from "./helpers/env.mjs";
import { makeCtx } from "./helpers/app.mjs";
import { ADDRESSES, MASTER_BYTES, loadCommerceWorker, paidOrder } from "./fixtures/commerce/builders.mjs";
import { sha256hex } from "./fixtures/commerce/r2.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
});

const ENV = {
  CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_MOCK: "1",
  CONNECT_RETURN_ORIGIN: "https://generatedart.com", CONNECT_CALLBACK_BASE: "https://api.example.test",
};
const raw = (t) => t.db.raw;
const fulfil = (t) => raw(t).prepare("SELECT master_copied_at FROM job_fulfilment WHERE job_id = ?").get(t.jobId);
const pieceRow = (t, id) => raw(t).prepare("SELECT id FROM pieces WHERE id = ?").get(id);
const disconnect = (t) => t.call("DELETE", "/v1/connect/mock", { cookie: t.cookie, body: { reason: "user_disconnect", pieces: "delete" } });

/** The ordered piece becomes a connect piece made after a granted mock connection; plus one plain connect piece. */
function asConnectPieces(t) {
  const at = Math.floor(Date.now() / 1000);
  raw(t).prepare("UPDATE pieces SET created_at = ? WHERE id = ?").run(at, t.proof.pieceId);
  raw(t)
    .prepare(
      `INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, granted_at, token_expires_at)
       VALUES (?, ?, 'h', 'mock', ?, 'granted', 'connections', '[]', '[]', 'e', ?, ?, ?, ?)`,
    )
    .run(randomBytes(12).toString("base64url"), t.account, randomBytes(16).toString("hex"), at - 60, at + 540, at - 60, at + 3540);
  const input = raw(t).prepare(
    `INSERT INTO piece_inputs (piece_id, source_class, signal_kind, duration_band, coverage_band, point_count, kept_number, number_version, salt_version, recipe_key, ciphertext_sha256, key_version, created_at)
     VALUES (?, 'connect', 'heart_rate', '7–8 h', 'most', 120, 'abc123', 1, 1, ?, ?, 1, ?)`,
  );
  // The commerce fixture already gave the ordered piece an inputs row: mark it as a connect piece.
  raw(t).prepare("UPDATE piece_inputs SET source_class = 'connect', created_at = ? WHERE piece_id = ?").run(at, t.proof.pieceId);
  // A second connect piece with no order: it is simply deleted.
  const plain = "pc_plain_" + randomBytes(6).toString("hex");
  raw(t)
    .prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
              VALUES (?, ?, 'kept', 0, 'flow', '1.0.0', 1, ?, ?, ?, ?)`)
    .run(plain, t.account, "idem-" + plain, at, at, at);
  input.run(plain, `recipes/${plain}.bin`, "0".repeat(64), at);
  return plain;
}

test("paid order in its hold: Delete secures the ordered master first, removes the draft and both pieces; the order still prints from the verified copy", async () => {
  const t = await paidOrder({ env: ENV, masterAt: "draft" });
  const plain = asConnectPieces(t);
  assert.equal(raw(t).prepare("SELECT status FROM orders WHERE id = ?").get(t.orderId).status, "paid", "precondition: paid, hold not over");
  assert.ok(await t.bucket.head(t.snap.master_key), "precondition: the master is only under masters/draft/");
  assert.equal(await t.bucket.head(t.snap.ordered_master_key), null);
  assert.equal(fulfil(t)?.master_copied_at ?? null, null);

  const r = await disconnect(t);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.pieces, { deleted: 2, deferred_live_order: 0, kept: 0, failed: 0 });
  assert.equal(pieceRow(t, plain), undefined);
  assert.equal(await t.bucket.head(t.snap.master_key), null, "the draft master went with the piece");
  const copy = await t.bucket.get(t.snap.ordered_master_key);
  assert.ok(copy, "the ordered copy survives");
  assert.equal(sha256hex(new Uint8Array(await copy.arrayBuffer())), t.snap.master_sha256, "the copy matches the hash the order was paid against");
  const copiedAt = fulfil(t).master_copied_at;
  assert.ok(copiedAt, "S07's step recorded the copy");
  assert.equal(raw(t).prepare("SELECT COUNT(*) n FROM orders WHERE id = ?").get(t.orderId).n, 1, "the order record stays");

  // Retry: no second copy, no second event, nothing left to delete.
  const events = raw(t).prepare("SELECT COUNT(*) n FROM connection_events").get().n;
  const again = await disconnect(t);
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.already_disconnected, true);
  assert.deepEqual(again.json.pieces, { deleted: 0, deferred_live_order: 0, kept: 0, failed: 0 });
  assert.equal(fulfil(t).master_copied_at, copiedAt, "the copy step did not run again");
  assert.equal(raw(t).prepare("SELECT COUNT(*) n FROM connection_events").get().n, events);

  // The hold ends: S07's workflow submits from the ordered copy and the order is delivered.
  let polls = 0;
  const step = {
    async do(_n, a, b) { return JSON.parse(JSON.stringify((await (typeof a === "function" ? a : b)()) ?? null)); },
    async sleep(name) { if (name.startsWith("poll-") && ++polls === 1) sup.advance(raw(t).prepare("SELECT supplier_order_id s FROM production_jobs WHERE id = ?").get(t.jobId).s, "delivered"); },
    async sleepUntil() {},
  };
  assert.equal(await W.runOrderWorkflow(t.env, { order_id: t.orderId, job_id: t.jobId }, step), "delivered");
});

test("paid order whose draft master is missing: Delete defers that piece (deferred_live_order), S07 holds the job and alerts; retries stay deferred and change nothing", async () => {
  const t = await paidOrder({ env: ENV, masterAt: "draft", masterInBucket: false });
  const plain = asConnectPieces(t);
  const { result: r, lines } = await captureLogs(() => disconnect(t));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.pieces, { deleted: 1, deferred_live_order: 1, kept: 0, failed: 0 });
  assert.ok(pieceRow(t, t.proof.pieceId), "the ordered piece is kept");
  assert.equal(pieceRow(t, plain), undefined, "the other connect piece is deleted");
  assert.equal(raw(t).prepare("SELECT state FROM production_jobs WHERE id = ?").get(t.jobId).state, "held");
  assert.ok(lines.some((l) => l.includes("master_unavailable")), "S07 raised master_unavailable");

  for (let i = 0; i < 2; i++) {
    const again = await disconnect(t);
    assert.equal(again.status, 200, again.text);
    assert.equal(again.json.already_disconnected, true);
    assert.deepEqual(again.json.pieces, { deleted: 0, deferred_live_order: 1, kept: 0, failed: 0 });
  }
  assert.ok(pieceRow(t, t.proof.pieceId));
  assert.equal(raw(t).prepare("SELECT state FROM production_jobs WHERE id = ?").get(t.jobId).state, "held");
});

// The daily job (cron 0 4 * * *) finishes what a disconnect had to leave (rule disconnected_pieces).
async function dailyJob(t) {
  const ctx = makeCtx();
  await captureLogs(async () => { await W.default.scheduled({ cron: "0 4 * * *", scheduledTime: Date.now() }, t.env, ctx); await ctx.flush(); });
  return JSON.parse(raw(t).prepare("SELECT detail_json d FROM retention_runs ORDER BY rowid DESC").get().d).disconnected_pieces;
}
const orderStatus = (t) => raw(t).prepare("SELECT status FROM orders WHERE id = ?").get(t.orderId).status;
const tick = async (t, at) => (await captureLogs(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, at))).result;

test("a paid order that waits for its buyer to confirm the address: the daily job copies the print file before the piece goes, and the order still prints", async () => {
  // Paid on the payment page with another address, and the payment is not yet reported when the visitor disconnects.
  const t = await paidOrder({ env: { ...ENV, RETENTION_ENABLED: "1" }, masterAt: "draft", deliver: false, complete: { address: { ...ADDRESSES.DE, line1: "Andere Straße 9" } } });
  t.snap = raw(t).prepare("SELECT * FROM order_snapshots WHERE order_id = ?").get(t.orderId);
  await t.bucket.put(t.snap.master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  asConnectPieces(t);
  const { result: r } = await captureLogs(() => disconnect(t));
  assert.deepEqual(r.json.pieces, { deleted: 1, deferred_live_order: 1, kept: 0, failed: 0 });
  t.jobId = raw(t).prepare("SELECT id FROM production_jobs WHERE order_id = ?").get(t.orderId).id;
  await captureLogs(() => W.recordFulfilment(t.env, t.jobId));
  await tick(t, raw(t).prepare("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?").get(t.jobId).h + 1);
  assert.equal(orderStatus(t), "needs_attention", "precondition: the order waits for its address");
  assert.equal(fulfil(t).master_copied_at, null, "precondition: the print file is only a draft");

  assert.equal(await dailyJob(t), 1);
  assert.equal(pieceRow(t, t.proof.pieceId), undefined, "the piece the visitor asked to delete is gone");
  assert.equal(await t.bucket.head(t.snap.master_key), null);
  assert.ok(await t.bucket.head(t.snap.ordered_master_key), "and the order has its own copy of the print file");

  const fix = await captureLogs(() => t.call("POST", `/v1/orders/${t.orderId}/address`, { cookie: t.cookie, body: ADDRESSES.DE, headers: { "Idempotency-Key": "fix-0123456789abcdef01" } }));
  assert.equal(fix.result.status, 200, fix.result.text);
  await tick(t, Math.max(raw(t).prepare("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?").get(t.jobId).h, Math.floor(Date.now() / 1000)) + 5);
  assert.equal(orderStatus(t), "in_production");
  assert.equal(sup.count("createOrder"), 1);
});

test("a paid order whose print file is missing: the daily job leaves the piece while the order waits", async () => {
  const t = await paidOrder({ env: { ...ENV, RETENTION_ENABLED: "1" }, masterAt: "draft", masterInBucket: false });
  await tick(t, raw(t).prepare("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?").get(t.jobId).h - 60);
  asConnectPieces(t);
  const { result: r } = await captureLogs(() => disconnect(t));
  assert.deepEqual(r.json.pieces, { deleted: 1, deferred_live_order: 1, kept: 0, failed: 0 });
  assert.equal(orderStatus(t), "needs_attention");
  assert.equal(await dailyJob(t), 0);
  assert.ok(pieceRow(t, t.proof.pieceId));

  // The print file is there again: the order gets its copy, and only then the piece goes.
  await t.bucket.put(t.snap.master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  assert.equal(await dailyJob(t), 1);
  assert.equal(pieceRow(t, t.proof.pieceId), undefined);
  assert.ok(await t.bucket.head(t.snap.ordered_master_key));
});

test("a paid order whose master was already copied (hold over): Delete removes the piece and never touches the ordered copy", async () => {
  const t = await paidOrder({ env: ENV, masterAt: "draft" });
  asConnectPieces(t);
  const { secureOrderedMasters } = await import("./helpers/app.mjs").then((m) => m.loadModule("src/account/orderParticipant.ts", "op-disconnect-orders"));
  assert.deepEqual(await secureOrderedMasters(t.env, { pieceId: t.proof.pieceId }), { secured: [t.orderId], unsecured: [] });
  const before = fulfil(t).master_copied_at;
  const r = await disconnect(t);
  assert.deepEqual(r.json.pieces, { deleted: 2, deferred_live_order: 0, kept: 0, failed: 0 });
  assert.ok(await t.bucket.head(t.snap.ordered_master_key));
  assert.equal(fulfil(t).master_copied_at, before);
});
