// One synthetic buyer journey across the S07 stack as it lands on main
// (#257): checkout → paid → hold → the supplier refuses the address at
// submit → an operator corrects it with ONE audited "resubmit" action, and
// a retry of that action (same idempotency key) changes nothing → shipped
// and delivered → the certificate is issued and read through the status-link
// grant (this order only) → a damage report with a photo through support
// intake. Mock supplier, fake payments, test Access signer, mock mail
// transport through the real adapter; synthetic data only.

import assert from "node:assert/strict";
import { test, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { paidOrder, loadCommerceWorker, seedOrder } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";
import { loadModule } from "./helpers/app.mjs";

const W = await loadCommerceWorker();
const A = await loadModule("src/mail/orderMail.ts", "order-mail");
after(installAccessFetch());
after(() => W.registerOrderMailer(null));

const SKU = "SYN-GICLEE-30X40-EU";
const ENV = {
  ...ACCESS_ENV,
  ALERT_MOCK: "1",
  ANALYTICS_MOCK: "1",
  CERTIFICATES_ENABLED: "1",
  SUPPORT_INTAKE_ENABLED: "1",
  TURNSTILE_MOCK: "1",
  MAIL_TRANSPORT: "mock",
  MAIL_HMAC_KEY: "j".repeat(40),
  MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test",
};
const FIX = { name: "Journey Empfänger ZZ9", line1: "Korrekturweg 9 ZZ9", line2: "", city: "Berlin", region: "", postal_code: "10117", country: "DE" };
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const tokenOf = (url) => /#t=([A-Za-z0-9_-]{43})$/.exec(url)[1];

function jpeg() {
  const seg = (m, p) => Buffer.concat([Buffer.from([0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff]), Buffer.from(p)]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, "JFIF\0\x01\x01\0\0\x01\0\x01\0\0"),
    seg(0xe1, "Exif\0\0GPS lat 52.52 lon 13.40 ZZ9-GPS"),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]),
    Buffer.from([0x12, 0x34, 0x56]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

test("journey: checkout → hold → address refused → one audited resubmit (retry replays) → delivered → certificate via status link only for this order → support intake", async () => {
  const sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
  W.resetAccessKeyCache();
  W.registerOrderMailer(A.orderMailAdapter);

  // 1. Checkout through the real routes and the fake payment webhook.
  const t = await paidOrder({ env: ENV });
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "paid");
  const outbox = () => Object.fromEntries(t.db.q("SELECT template, COUNT(*) n FROM mail_mock_outbox GROUP BY template").map((r) => [r.template, r.n]));
  assert.deepEqual(outbox(), { order_receipt: 1 });
  const P = { order_id: t.orderId, job_id: t.jobId };
  const orig0 = JSON.parse(t.db.q("SELECT ship_to_json FROM order_snapshots WHERE order_id = ?", t.orderId)[0].ship_to_json);
  const hold = t.db.q("SELECT hold_until FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].hold_until;

  // 2. Hold ends; the supplier cannot ship this SKU to DE: held for the address.
  sup.skus[SKU].countries = ["FR"];
  assert.deepEqual(await quiet(() => W.tick(t.env, P, hold + 1)), { ended: "job_on_hold" });
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "needs_attention");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM production_jobs WHERE order_id = ? AND supplier_order_id IS NOT NULL", t.orderId)[0].n, 0, "nothing submitted");
  sup.skus[SKU].countries = ["DE", "FR"];

  // 3. One audited action by an admin with the corrected address; a support
  //    operator may not; the retry with the same key replays the outcome.
  for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "journey operator (synthetic)" }));
  }
  const act = (email, body) => quiet(() => t.call("POST", `/v1/admin/orders/${t.orderId}/actions`, { headers: asOperator(email), body }));
  const body = { action: "resubmit", reason: "Customer confirmed the corrected street (synthetic)", idempotency_key: "journey-resubmit-0123456789", params: { address: FIX } };
  assert.equal((await act("support@example.test", body)).status, 403);
  const first = await act("admin@example.test", body);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.result, "resubmitted");
  const retry = await act("admin@example.test", body);
  assert.equal(retry.status, 200, retry.text);
  assert.deepEqual(retry.json, first.json, "the retry replays the same outcome");
  const revs = t.db.q("SELECT seq, reason FROM order_addresses WHERE order_id = ? ORDER BY seq", t.orderId);
  assert.deepEqual(revs.map((r) => r.reason).slice(1), ["address_fix"], "one new address revision");
  const audit = t.db.q("SELECT * FROM audit_log WHERE target_kind = 'order' AND action = 'resubmit'");
  // The support operator's refused attempt is audited as denied; the admin's
  // one action is one requested and one applied row, however often retried.
  assert.deepEqual(audit.map((r) => `${r.actor_role}:${r.outcome}`).sort(), ["admin:applied", "admin:requested", "support:denied"]);
  for (const row of audit) for (const v of [FIX.name, FIX.line1, "ZZ9", "10117"]) assert.ok(!JSON.stringify(row).includes(v), "no address in the audit log");

  // 4. Submitted once, shipped, delivered.
  const jobs = () => t.db.q("SELECT id, seq, state, supplier_order_id FROM production_jobs WHERE order_id = ? ORDER BY seq", t.orderId);
  const job = jobs().at(-1);
  const J = { order_id: t.orderId, job_id: job.id };
  const at = hold + 3600;
  await quiet(() => W.tick(t.env, J, at));
  const soid = jobs().at(-1).supplier_order_id;
  assert.ok(soid, "submitted after the fix");
  assert.equal(jobs().filter((j) => j.supplier_order_id).length, 1, "one supplier order");
  // The supplier saw two creates for this job: the original address, which it
  // refused (no supplier order), then exactly the corrected address under the
  // same job reference, which it accepted.
  const creates = sup.calls.filter((c) => c.op === "createOrder").map((c) => c.input.payload);
  assert.equal(creates.length, 2);
  assert.equal(creates[0].recipient.line1, orig0.line1, "the refused create carried the original address");
  assert.deepEqual(creates[1].recipient, { name: FIX.name, line1: FIX.line1, line2: "", city: FIX.city, region: "", postal_code: FIX.postal_code, country: FIX.country });
  assert.deepEqual(creates.map((p) => p.reference), [job.id, job.id], "one job reference across the retry");
  sup.advance(soid, "shipped", { id: "shp_j1", tracking_url: "https://track.example.test/j1" });
  await quiet(() => W.tick(t.env, J, at + 60));
  sup.advance(soid, "delivered");
  await quiet(() => W.tick(t.env, J, at + 120));
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "delivered");
  assert.equal(outbox().order_shipped, 1);

  // 4b. The operator order timeline, redacted by role. Every event of the
  //     journey is listed with kinds, statuses and actors only. Support sees
  //     the contact masked (no email, street or full name of either address
  //     revision); admin sees the corrected address inside `contact` only.
  //     A refused correction names fields and codes, never the values sent.
  const view = (email) => quiet(() => t.call("GET", `/v1/admin/orders/${t.orderId}`, { headers: asOperator(email), origin: null }));
  const orig = JSON.parse(t.db.q("SELECT ship_to_json FROM order_snapshots WHERE order_id = ?", t.orderId)[0].ship_to_json);
  const personal = [t.email, FIX.name, FIX.line1, orig.name, orig.line1].filter(Boolean);
  const sv = await view("support@example.test");
  assert.equal(sv.status, 200, sv.text);
  assert.deepEqual(sv.json.events.map((e) => e.to_status).filter(Boolean).slice(-2), ["shipped", "delivered"]);
  for (const e of sv.json.events) assert.deepEqual(Object.keys(e).sort(), ["actor_kind", "created_at", "from_status", "kind", "seq", "to_status"]);
  assert.equal(sv.json.contact.email, null);
  assert.equal(sv.json.contact.line1, undefined);
  for (const v of personal) assert.ok(!sv.text.includes(v), `support view leaks ${v.slice(0, 8)}…`);
  assert.ok(!sv.json.allowed_actions.includes("resubmit"), "support cannot correct an address");
  const av = await view("admin@example.test");
  assert.equal(av.status, 200, av.text);
  assert.equal(av.json.contact.line1, FIX.line1, "admin sees the corrected (latest) address");
  const outside = JSON.stringify({ ...av.json, contact: null });
  for (const v of personal) assert.ok(!outside.includes(v), `admin view leaks ${v.slice(0, 8)}… outside contact`);
  const BAD = { ...FIX, postal_code: "ZZ9-BAD-POSTCODE-#", line1: "" };
  const refused = await act("admin@example.test", { ...body, idempotency_key: "journey-badfix-0123456789", params: { address: BAD } });
  assert.equal(refused.status, 422, refused.text);
  assert.ok(refused.json.fields.some((f) => f.field === "line1" || f.field === "postal_code"), "the refused field is named");
  for (const v of ["ZZ9-BAD-POSTCODE-#", FIX.name, FIX.city]) assert.ok(!refused.text.includes(v), "a refused correction does not echo values");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_addresses WHERE order_id = ?", t.orderId)[0].n, revs.length, "nothing written");

  // 5. Certificate: issued once; read through the status-link grant for this
  //    order only; another order of the same owner is the same 404; the
  //    public lookup validates the id's check character.
  const certs = t.db.q("SELECT id, status FROM certificates WHERE order_id = ?", t.orderId);
  assert.equal(certs.length, 1);
  assert.ok(W.validCertificateId(certs[0].id));
  const ex = await t.call("POST", "/v1/orders/link/exchange", { body: { token: tokenOf(await W.mintStatusLink(t.env, t.orderId)) }, ip: "203.0.113.77" });
  assert.equal(ex.status, 200, ex.text);
  const link = `__Host-ga_o=${ex.setCookies.map((c) => /^__Host-ga_o=([^;]*)/.exec(c)).find(Boolean)[1]}`;
  const mine = await t.call("GET", `/v1/orders/${t.orderId}/certificate`, { cookie: link, origin: null });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.json.certificate_id, certs[0].id);
  const { orderId: other } = await seedOrder(t.db, t.account);
  const theirs = await t.call("GET", `/v1/orders/${other}/certificate`, { cookie: link, origin: null });
  const unknown = await t.call("GET", `/v1/orders/ord_${"0".repeat(32)}/certificate`, { cookie: link, origin: null });
  assert.equal(theirs.status, 404);
  assert.deepEqual({ ...theirs.json, request_id: null }, { ...unknown.json, request_id: null }, "another order looks like no order");
  const patch = await t.call("PATCH", `/v1/orders/${t.orderId}/certificate`, { cookie: link, body: { public_title: "Link holder title" } });
  assert.notEqual(patch.status, 200, "a status link never writes");
  const found = await t.call("POST", "/v1/certificates/lookup", { body: { id: certs[0].id }, ip: "198.51.100.77" });
  assert.equal(found.status, 200, found.text);
  const swapped = certs[0].id.slice(0, 10) + certs[0].id[11] + certs[0].id[10] + certs[0].id.slice(12);
  if (swapped !== certs[0].id) {
    const bad = await t.call("POST", "/v1/certificates/lookup", { body: { id: swapped }, ip: "198.51.100.78" });
    assert.equal(bad.status, 404, "a swapped pair is not a certificate");
  }

  // 6. Support intake: a damage report with one photo, metadata stripped,
  //    one request row, one support_received mail; replay is one row.
  const headers = new Headers({ Origin: "https://generatedart.com", "Content-Type": "image/jpeg", "X-Order-Ref": t.orderId, Cookie: t.cookie });
  const up = await W.default.fetch(new Request("https://api.generatedart.com/v1/support/uploads", { method: "POST", headers, body: jpeg(), duplex: "half" }), t.env, t.call.ctx);
  await t.call.ctx.flush();
  const upJson = JSON.parse(await up.text());
  assert.equal(up.status, 201, JSON.stringify(upJson));
  const photo = t.db.q("SELECT * FROM support_photos WHERE id = ?", upJson.photo_id)[0];
  assert.match(photo.r2_key, /^support\/sph_[0-9a-f]{32}\.jpg$/);
  assert.ok(!Buffer.from(t.bucket.objects.get(photo.r2_key).bytes).includes("ZZ9-GPS"), "EXIF removed before storage");
  const req = { category: "damaged", order_ref: t.orderId, description: "Corner bent on arrival (synthetic)", photo_ids: [upJson.photo_id], idempotency_key: "journey-support-0123456789" };
  const s1 = await quiet(() => t.call("POST", "/v1/support/requests", { cookie: t.cookie, body: req }));
  assert.equal(s1.status, 201, s1.text);
  const s2 = await quiet(() => t.call("POST", "/v1/support/requests", { cookie: t.cookie, body: req }));
  assert.equal(s2.json.request_ref, s1.json.request_ref, "replay gives the same request");
  assert.equal(outbox().support_received, 1, "one support_received mail through the adapter");

  // Every mail once; the only alerts are the two the journey should raise
  // (the address hold and the damage report), each once, with ids only.
  assert.deepEqual(outbox(), { order_receipt: 1, order_shipped: 1, support_received: 1, ...(outbox().order_delivered ? { order_delivered: outbox().order_delivered } : {}) });
  const checks = W.mockAlerts.filter((a) => !/^alert_workflow/.test(a.key ?? "")).map((a) => a.fields?.check).sort();
  assert.deepEqual(checks, ["address", "damage"]);
  for (const v of [FIX.line1, "ZZ9", "Corner bent", t.email]) assert.ok(!JSON.stringify(W.mockAlerts).includes(v), "no address, description or email in alerts");
});
