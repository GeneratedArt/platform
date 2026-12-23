// REL-309 (#77) on S05's piece delete: DELETE /v1/pieces/:id secures a paid
// order's print master before the piece goes (S06's secureOrderedMasters,
// #183/#218, which runs S07's own hash-checked stepMasterCopy). Real worker,
// fake payments, mock supplier, in-memory D1 and R2; synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { createHash } from "node:crypto";
import { captureLogs } from "./helpers/env.mjs";
import { loadCommerceWorker, paidOrder, MASTER_BYTES } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
});

const sha = (b) => createHash("sha256").update(b).digest("hex");
const del = (t) => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie });
const piece = (t) => t.db.raw.prepare("SELECT status FROM pieces WHERE id = ?").get(t.proof.pieceId) ?? null;
const fulfil = (t) => t.db.raw.prepare("SELECT master_copied_at FROM job_fulfilment WHERE job_id = ?").get(t.jobId)?.master_copied_at ?? null;
const order = (t) => t.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(t.orderId).status;

test("paid, in the hold: delete copies the master to masters/ordered/ first, then the piece goes; a retry changes nothing; production runs from the copy", async () => {
  const t = await paidOrder({ masterAt: "draft" });
  assert.equal(fulfil(t), null, "precondition: the hold has not copied the master yet");
  const status0 = order(t);
  assert.ok(["paid", "in_hold"].includes(status0), status0);

  const r = await del(t);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { deleted: true, kept: ["snapshot", "ordered_master"], kept_until: null }, "the answer says what the order keeps");
  const copy = await t.bucket.get(t.snap.ordered_master_key);
  assert.ok(copy, "the ordered copy exists");
  assert.equal(sha(new Uint8Array(await copy.arrayBuffer())), sha(MASTER_BYTES), "the copy is the paid master, byte for byte");
  assert.equal(sha(MASTER_BYTES), t.snap.master_sha256, "and matches the hash the order was paid against");
  assert.ok(fulfil(t), "S07's step recorded the copy");
  assert.equal(await t.bucket.head(t.snap.master_key), null, "the draft master went with the piece");
  assert.equal(piece(t), null, "the piece row is gone");
  assert.equal(order(t), status0, "the order is untouched");

  // Retry (a double press, a replayed request): nothing left to delete, nothing changes.
  const objects = [...t.bucket.objects.keys()].sort();
  const copiedAt = fulfil(t);
  const again = await del(t);
  assert.equal(again.status, 404);
  assert.deepEqual([...t.bucket.objects.keys()].sort(), objects);
  assert.equal(fulfil(t), copiedAt);

  // The hold ends and the workflow submits from the ordered copy.
  let polls = 0;
  const step = {
    async do(_n, a, b) { return JSON.parse(JSON.stringify((await (typeof a === "function" ? a : b)()) ?? null)); },
    async sleep(name) { if (name.startsWith("poll-") && ++polls === 1) sup.advance(t.db.raw.prepare("SELECT supplier_order_id s FROM production_jobs WHERE id = ?").get(t.jobId).s, "delivered"); },
    async sleepUntil() {},
  };
  assert.equal(await W.runOrderWorkflow(t.env, { order_id: t.orderId, job_id: t.jobId }, step), "delivered");
});

test("paid, in the hold, draft master already missing: the piece is kept (409 deferred_live_order), the job is held and alerted; retries stay deferred until the copy exists", async () => {
  const t = await paidOrder({ masterAt: "draft", masterInBucket: false });
  const { result: r, lines } = await captureLogs(() => del(t));
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, "deferred_live_order");
  assert.equal(piece(t)?.status, "kept", "the piece and its rows stay");
  assert.equal(t.db.raw.prepare("SELECT state FROM production_jobs WHERE id = ?").get(t.jobId).state, "held");
  assert.ok(lines.some((l) => l.includes("master_unavailable")), "an operator is alerted");

  const again = await del(t);
  assert.equal(again.status, 409, "a retry while the master is missing stays deferred");
  assert.equal(piece(t)?.status, "kept");

  // Once the draft is back (an operator restores it), a retry secures the copy and deletes.
  await t.bucket.put(t.snap.master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  const done = await del(t);
  assert.equal(done.status, 200, done.text);
  assert.ok(await t.bucket.head(t.snap.ordered_master_key));
  assert.equal(piece(t), null);
});

test("no live order, or the master already copied: delete goes straight through", async () => {
  const t = await paidOrder({ masterAt: "ordered" });
  t.db.raw.prepare("UPDATE job_fulfilment SET master_copied_at = ? WHERE job_id = ?").run(Math.floor(Date.now() / 1000), t.jobId);
  const r = await del(t);
  assert.equal(r.status, 200, r.text);
  assert.ok(await t.bucket.head(t.snap.ordered_master_key), "the ordered copy stays");
});
