// REL-506 (#85), from the review of #346: the reply to the first report is lost; the buyer adds a photo and sends again (same key, same text).
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
const W = await loadCommerceWorker();
beforeEach(() => { W.resetMockSupplier(new W.MockSupplier()); W.resetFakePayments(new W.FakePayments()); W.registerOrderMailer(null); });
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const jpeg = () => { const seg = (m, b) => Buffer.concat([Buffer.from([0xff, m, (b.length + 2) >> 8, (b.length + 2) & 255]), b]); return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xdb, Buffer.alloc(65, 1)), seg(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])), seg(0xc4, Buffer.alloc(20, 3)), Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9])]); };
test("photos added before the retry are attached, or the retry is refused; never 201 with the photos dropped", async () => {
  const t = await paidOrder({ env: { SUPPORT_INTAKE_ENABLED: "1", ALERT_MOCK: "1", ANALYTICS_MOCK: "1" } });
  const body = { category: "damaged", order_ref: t.orderId, description: "Corner is bent (synthetic)", idempotency_key: "sup_0123456789abcdef" };
  const send = (b) => quiet(() => t.call("POST", "/v1/support/requests", { cookie: t.cookie, body: b }));
  assert.equal((await send(body)).status, 201); // this reply never reaches the browser: it keeps the key
  const res = await quiet(() => W.default.fetch(new Request("https://api.generatedart.com/v1/support/uploads", { method: "POST", headers: { Origin: "https://generatedart.com", "Content-Type": "image/jpeg", "X-Order-Ref": t.orderId, Cookie: t.cookie }, body: jpeg(), duplex: "half" }), t.env, t.call.ctx));
  assert.equal(res.status, 201);
  const { photo_id } = await res.json();
  const again = await send({ ...body, photo_ids: [photo_id] });
  const attached = t.db.q("SELECT request_id r FROM support_photos")[0].r;
  assert.ok(again.status === 409 || attached !== null, `status ${again.status}, photo attached to: ${attached}`);
});
