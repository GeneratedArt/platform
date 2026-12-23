// #79, #80: the consumer database goes back to an earlier minute while the
// payment provider, the supplier, the Workflow instances and KV keep what
// happened since. After the sweeper no buyer may be charged, refunded,
// printed for or mailed twice. Fakes for every provider, synthetic data.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, MASTER_BYTES } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
const dir = mkdtempSync(join(tmpdir(), "restore-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let sup, pay;
beforeEach(() => {
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.resetFakePayments((pay = new W.FakePayments()));
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
});
const quiet = async (f) => (await captureLogs(f)).result;

let files = 0;
const bookmark = (t) => {
  const f = join(dir, `${++files}.db`);
  t.db.raw.exec(`VACUUM INTO '${f}'`);
  return f;
};
const restore = (t, f) => {
  t.db.raw = new DatabaseSync(f);
  t.db.raw.exec("PRAGMA foreign_keys = ON");
};
// The Workflows binding, which a restore does not touch.
function engine() {
  const ran = new Map();
  return {
    ran,
    async create({ id }) {
      if (ran.has(id)) throw new Error("instance already exists");
      ran.set(id, "running");
    },
    async get(id) {
      return { status: async () => ({ status: ran.get(id) }), restart: async () => {}, sendEvent: async () => {} };
    },
  };
}
const ENV = { ALERT_MOCK: "1", LEDGER_MATCH_ENABLED: "1" };
async function unpaid() {
  const t = await paidOrder({ deliver: false, env: { ...ENV, ORDER_WORKFLOW: engine() } });
  const s = t.db.q("SELECT ordered_master_key k FROM order_snapshots")[0];
  await t.bucket.put(s.k, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  t.db.raw.exec("UPDATE checkout_attempts SET created_at = created_at - 600");
  return t;
}
const job = (t) => t.db.q("SELECT j.id, j.state, j.supplier_order_id, f.hold_until FROM production_jobs j LEFT JOIN job_fulfilment f ON f.job_id = j.id ORDER BY j.seq DESC LIMIT 1")[0];
const order = (t) => t.db.q("SELECT * FROM orders")[0];
// Runs the steps as the instance would, up to the supplier, then ends it.
async function print(t) {
  const j = job(t);
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: j.id }, j.hold_until + 1));
  for (const k of t.env.ORDER_WORKFLOW.ran.keys()) t.env.ORDER_WORKFLOW.ran.set(k, "complete");
}
const sweep = (t, at) => quiet(() => W.runSweeper(t.env, at ? { now: at } : {}));
const cancel = (t, key) => quiet(() => W.requestCancel(t.env, t.orderId, "customer", key));
const live = () => [...sup.orders.values()].filter((o) => !o.cancelled).length;
const paidBack = () => [...pay.refunds.values()].filter((r) => r.status !== "failed").reduce((n, r) => n + r.amountMinor, 0);

test("back to before the payment, after the print was ordered: claimed again, the same supplier order, no second one", async () => {
  const t = await unpaid();
  const mark = bookmark(t);
  await quiet(() => t.deliverWebhook());
  await print(t);
  const before = job(t);
  assert.equal(before.state, "submitted");
  restore(t, mark);
  await sweep(t);
  assert.equal(job(t).id, before.id, "the job has the same id again");
  // Its instance has finished, so the sweeper gives the job a new one.
  await sweep(t, job(t).hold_until + 7200);
  assert.deepEqual([...t.env.ORDER_WORKFLOW.ran.keys()].length, 2);
  await print(t);
  assert.equal(sup.count("createOrder"), 1);
  assert.deepEqual([job(t).state, job(t).supplier_order_id], ["submitted", before.supplier_order_id]);
  assert.equal(order(t).status, "in_production");
});

test("back to before the payment, after it was cancelled and refunded: not printed, not refunded again", async () => {
  const t = await unpaid();
  const mark = bookmark(t);
  await quiet(() => t.deliverWebhook());
  assert.equal((await cancel(t, "first-0123456789")).outcome, "cancelled");
  const cap = order(t).captured_minor;
  restore(t, mark);
  await sweep(t);
  await print(t);
  assert.equal(sup.count("createOrder"), 0);
  assert.equal(paidBack(), cap);
  assert.deepEqual([order(t).status, job(t).state], ["refund_pending", "cancelled"]);
});

test("back to the hold, after the print was ordered: a buyer's cancel asks the supplier, and never refunds a live print", async () => {
  const t = await unpaid();
  await quiet(() => t.deliverWebhook());
  const mark = bookmark(t);
  await print(t);
  restore(t, mark);
  t.db.raw.exec("UPDATE job_fulfilment SET hold_until = hold_until - 90000");
  sup.script.cancelOrder = () => ({ accepted: false, reason: "in_production" });
  assert.deepEqual(await cancel(t, "refused-0123456789"), { outcome: "refused", reason: "in_production" });
  assert.deepEqual([paidBack(), live(), order(t).status, job(t).state], [0, 1, "in_production", "submitted"]);
  // And when the supplier does cancel, there is one refund.
  delete sup.script.cancelOrder;
  restore(t, mark);
  t.db.raw.exec("UPDATE job_fulfilment SET hold_until = hold_until - 90000");
  assert.equal((await cancel(t, "accepted-0123456789")).outcome, "cancelled");
  assert.deepEqual([paidBack(), live()], [order(t).captured_minor, 0]);
});

test("back to the hold, supplier not answering: the cancel waits instead of refunding on a guess", async () => {
  const t = await unpaid();
  await quiet(() => t.deliverWebhook());
  const mark = bookmark(t);
  await print(t);
  restore(t, mark);
  t.db.raw.exec("UPDATE job_fulfilment SET hold_until = hold_until - 90000");
  sup.script.findOrdersByReference = () => { throw new W.SupplierError("unavailable"); };
  assert.equal((await cancel(t, "waiting-0123456789")).outcome, "cancel_pending");
  assert.equal(paidBack(), 0);
});

test("a cancel during the hold asks the supplier nothing", async () => {
  const t = await unpaid();
  await quiet(() => t.deliverWebhook());
  assert.equal((await cancel(t, "normal-0123456789")).outcome, "cancelled");
  assert.equal(sup.count("findOrdersByReference"), 0);
});

test("a lost reprint made again is the same job, so the same supplier order", async () => {
  const t = await unpaid();
  await quiet(() => t.deliverWebhook());
  await print(t);
  sup.advance(job(t).supplier_order_id, "delivered");
  await quiet(() => W.refreshJob(t.env, job(t).id, "poll"));
  await quiet(() => W.advanceOrderStatus(t.env, t.orderId, "shipped", { kind: "supplier" }));
  await quiet(() => W.advanceOrderStatus(t.env, t.orderId, "delivered", { kind: "supplier" }));
  const mark = bookmark(t);
  const reprint = () => quiet(() => W.createReprintJob(t.env, t.orderId, "ops-reprint-1"));
  const first = await reprint();
  await print(t);
  restore(t, mark);
  assert.equal((await reprint()).id, first.id);
  await print(t);
  assert.equal(sup.count("createOrder"), 2, "the original and one reprint");
  assert.equal(job(t).state, "submitted");
});

test("an instance that is alive is left alone and noted as started", async () => {
  const t = await unpaid();
  await quiet(() => t.deliverWebhook());
  t.db.raw.exec("UPDATE job_fulfilment SET workflow_started_at = NULL");
  await sweep(t, job(t).hold_until + 7200);
  assert.equal(t.env.ORDER_WORKFLOW.ran.size, 1);
  assert.ok(t.db.q("SELECT workflow_started_at w FROM job_fulfilment")[0].w);
});

test("receipt mail: sent once, though the database forgot it", async () => {
  const t = await unpaid();
  Object.assign(t.env, { MAIL_TRANSPORT: "mock", MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", MAIL_HMAC_KEY: "restore-test-mail-key-0123456789abcdef", MAIL_FROM: "GeneratedArt <no-reply@example.test>" });
  const sent = [];
  const transports = { mock: { name: "mock", send: async (_e, m) => { sent.push(m.idempotencyKey); return { providerMessageId: `m${sent.length}` }; } } };
  W.registerOrderMailer(async (m) => ({ ok: ["sent", "replayed"].includes((await W.sendMail(t.env, m, { transports })).status) }));
  const mark = bookmark(t);
  await quiet(() => t.deliverWebhook());
  assert.deepEqual(sent, [`receipt:${t.orderId}`]);
  restore(t, mark);
  await sweep(t);
  assert.equal(sent.length, 1);
  assert.equal(t.db.q("SELECT state FROM order_mail")[0].state, "sent");
});
