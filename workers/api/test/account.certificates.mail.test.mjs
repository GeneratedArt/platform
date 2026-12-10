// S06 on top of S07's #210/#215/#219 stack:
//   - REL-309 (#77): account deletion calls clearTitlesStatement (#219). The
//     member's certificate title clears, the certificate stays valid, and
//     the privacy-safe lookup still answers with the same allowed keys.
//   - REL-110 (#33): order_cancelled, the five REL-505 notices and
//     support_received are in the registry and go through the order mail
//     adapter exactly once. A bounce suppresses the address, and later
//     notices answer `suppressed`, which S07 treats as final. A failed send
//     is retried under the same key and delivered once.
// Mock supplier, fake payments, mock mail transport; synthetic accounts only.
import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import { randomBytes, createHmac } from "node:crypto";
import { captureLogs, seedMember, seedSession } from "./helpers/env.mjs";
import { loadModule } from "./helpers/app.mjs";
import { paidOrder, loadCommerceWorker, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, installAccessFetch } from "./helpers/access.mjs";

const W = await loadCommerceWorker();
const R = await loadModule("src/mail/templates/registry.ts", "mail-registry-s07");
const A = await loadModule("src/mail/orderMail.ts", "order-mail-s07");
after(installAccessFetch());
let sup;
beforeEach(() => {
  W.resetAccessKeyCache();
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
});
const MAIL = { MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", MAIL_WEBHOOK_SECRET: "w".repeat(40) };
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1", CERTIFICATES_ENABLED: "1", ACCOUNT_DELETE_ENABLED: "1", REPRINT_WINDOW_DAYS: "60", ...MAIL, ...ACCESS_ENV };
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const now = () => Math.floor(Date.now() / 1000);
const outbox = (db, template) => db.raw.prepare("SELECT * FROM mail_mock_outbox WHERE template = ?").all(template);
let ip = 0;
const lookup = (t, id) => t.call("POST", "/v1/certificates/lookup", { body: { id }, ip: `198.51.100.${++ip % 250}` });

async function shipped() {
  const t = await paidOrder({ env: ENV });
  const hold = t.db.q("SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId)[0].h;
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 1));
  const soid = t.db.q("SELECT supplier_order_id s FROM production_jobs WHERE id = ?", t.jobId)[0].s;
  sup.advance(soid, "shipped", { id: "shp_1", tracking_url: "https://track.example.test/1" });
  await quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, hold + 60));
  assert.equal(t.db.q("SELECT status FROM orders WHERE id = ?", t.orderId)[0].status, "shipped");
  return t;
}

// ------------------------------------------------------------- #77 × #219

test("account deletion clears the certificate title; the certificate stays valid and the lookup keeps its allowed keys", async () => {
  const t = await shipped();
  const id = t.db.q("SELECT id FROM certificates WHERE order_id = ?", t.orderId)[0].id;
  const set = await quiet(() => t.call("PATCH", `/v1/orders/${t.orderId}/certificate`, { cookie: t.cookie, body: { public_title: "Morning 7" } }));
  assert.equal(set.status, 200, set.text);
  assert.equal((await quiet(() => lookup(t, id))).json.title, "Morning 7");

  // A second account's certificate must not be touched.
  const other = await shipped();
  const otherId = other.db.q("SELECT id FROM certificates WHERE order_id = ?", other.orderId)[0].id;
  await quiet(() => other.call("PATCH", `/v1/orders/${other.orderId}/certificate`, { cookie: other.cookie, body: { public_title: "Kept title" } }));

  t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), t.account);
  const del = await quiet(() => t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } }));
  assert.equal(del.status, 202, del.text);
  assert.equal(t.db.q("SELECT last_error FROM deletion_requests")[0].last_error, null);

  const { result: r, lines } = await captureLogs(() => lookup(t, id));
  assert.equal(r.status, 200);
  assert.equal(r.json.status, "valid", "the certificate is still valid");
  assert.equal(r.json.title, null, "the member's title is gone");
  assert.deepEqual(Object.keys(r.json).sort(), ["certificate_id", "edition", "order_month", "product", "status", "title"]);
  const s = t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
  for (const leak of [t.email, s.piece_id, t.orderId, t.account, "Morning 7"]) assert.ok(!r.text.includes(String(leak)), `lookup leaks ${leak}`);
  assert.ok(!lines.join("\n").includes(id), "no certificate id in logs");
  assert.equal((await quiet(() => lookup(other, otherId))).json.title, "Kept title", "another account's title is untouched");

  // The daily resume replays step 2: still cleared, still valid.
  await quiet(() => W.JOBS["0 4 * * *"].consumer_retention({ ...t.env, RETENTION_ENABLED: "1" }));
  const again = await quiet(() => lookup(t, id));
  assert.deepEqual([again.json.status, again.json.title], ["valid", null]);
});

// ------------------------------------------------------------- #33 × #210/#215

const NOTICE_KINDS = ["order_in_production", "order_delivered", "order_delivery_check", "order_issue_action_needed", "order_reprint_started"];

test("registry: order_cancelled, the five notices and support_received are registered with closed, artwork-free params", () => {
  for (const name of ["order_cancelled", ...NOTICE_KINDS, "support_received"]) {
    const def = R.TEMPLATES[name];
    assert.ok(def, `${name} registered`);
    for (const k of def.paramKeys) for (const re of R.FORBIDDEN_PARAM_PATTERNS) assert.ok(!re.test(k), `${name}.${k} matches ${re}`);
  }
  assert.throws(() => R.renderTemplate("support_received", { request_ref: "SR-0123456789", reply_within_days: 2, support_url: "https://generatedart.com/support/", description: "x" }), /unknown_param/);
  const out = R.renderTemplate("support_received", { request_ref: "SR-0123456789", reply_within_days: 2, support_url: "https://generatedart.com/support/" });
  assert.match(out.rendered.text, /SR-0123456789/);
});

test("each supported notice is delivered once through the adapter: replays under the same key send nothing more", async () => {
  const t = await paidOrder({ env: ENV });
  const order = t.db.q("SELECT public_number FROM orders WHERE id = ?", t.orderId)[0].public_number;
  // Params in the shape S07's outbox builds (src/notify/templates.ts): closed, token-free.
  const p = { order_number: order, item_name: "Giclée print", size_label: "30 × 40 cm", status_url: "https://generatedart.com/orders/view/", support_url: "https://generatedart.com/support/" };
  for (const kind of NOTICE_KINDS) {
    const key = `notice:${t.orderId}:${kind}`;
    for (let i = 0; i < 3; i++) {
      const r = await quiet(() => A.orderMailAdapter({ template: kind, idempotencyKey: key, to: t.email, params: p }, t.env));
      assert.equal(r.ok, true, `${kind} attempt ${i}: ${JSON.stringify(r)}`);
    }
    assert.equal(outbox(t.db, kind).length, 1, `${kind} sent once`);
  }
  const sr = { template: "support_received", idempotencyKey: "support:SR-0123456789", to: t.email, params: { request_ref: "SR-0123456789", reply_within_days: null, support_url: "https://generatedart.com/support/" } };
  for (let i = 0; i < 2; i++) assert.equal((await quiet(() => A.orderMailAdapter(sr, t.env))).ok, true);
  assert.equal(outbox(t.db, "support_received").length, 1);
  assert.ok(!outbox(t.db, "support_received")[0].text.includes(t.orderId));
});

test("a bounce suppresses the address: later notices answer `suppressed` (final for S07) and nothing more is sent", async () => {
  const t = await paidOrder({ env: ENV });
  const sr = (n) => ({ template: "support_received", idempotencyKey: `support:SR-000000000${n}`, to: t.email, params: { request_ref: `SR-000000000${n}`, reply_within_days: 2, support_url: "https://generatedart.com/support/" } });
  assert.equal((await quiet(() => A.orderMailAdapter(sr(1), t.env))).ok, true);
  const msg = t.db.raw.prepare("SELECT provider_message_id AS id FROM mail_messages WHERE idempotency_key = ?").get("support:SR-0000000001");
  assert.ok(msg?.id, "the mock transport recorded a provider message id");
  // The transport reports a soft bounce, then a hard bounce, for that message (signed webhook, #33).
  const hook = async (events) => {
    const body = JSON.stringify({ events });
    const ts = now();
    const sig = createHmac("sha256", MAIL.MAIL_WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex");
    return quiet(() => t.call("POST", "/v1/webhooks/mail/mock", { origin: null, body, headers: { "x-ga-mail-signature": `t=${ts},v1=${sig}` } }));
  };
  assert.equal((await hook([{ id: "ev_soft_1", type: "bounced", message_id: msg.id, bounce: "soft" }])).status, 200);
  assert.equal((await quiet(() => A.orderMailAdapter(sr(3), t.env))).ok, true, "a soft bounce suppresses nothing");
  const h = await hook([{ id: "ev_hard_1", type: "bounced", message_id: msg.id, bounce: "hard" }]);
  assert.equal(h.status, 200, h.text);
  assert.equal((await hook([{ id: "ev_hard_1", type: "bounced", message_id: msg.id, bounce: "hard" }])).status, 200, "the same event again is a no-op");
  const second = await quiet(() => A.orderMailAdapter(sr(2), t.env));
  assert.deepEqual(second, { ok: false, code: "suppressed" });
  const replay = await quiet(() => A.orderMailAdapter(sr(2), t.env));
  assert.equal(replay.code, "suppressed", "a replay of a suppressed message stays suppressed");
  assert.equal(outbox(t.db, "support_received").length, 2, "nothing sent after the hard bounce");
});

test("a failed send is retried under the same key and delivered once", async () => {
  const t = await paidOrder({ env: { ...ENV, MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.com" } });
  const m = { template: "support_received", idempotencyKey: "support:SR-00000000AA", to: t.email, params: { request_ref: "SR-00000000AA", reply_within_days: 2, support_url: "https://generatedart.com/support/" } };
  const first = await quiet(() => A.orderMailAdapter(m, t.env));
  assert.equal(first.ok, false);
  assert.equal(outbox(t.db, "support_received").length, 0);
  t.env.MAIL_ALLOWED_RECIPIENT_DOMAINS = "example.test";
  assert.equal((await quiet(() => A.orderMailAdapter(m, t.env))).ok, true);
  assert.equal((await quiet(() => A.orderMailAdapter(m, t.env))).ok, true);
  assert.equal(outbox(t.db, "support_received").length, 1);
  assert.equal(t.db.raw.prepare("SELECT COUNT(*) n FROM mail_messages WHERE idempotency_key = ?").get(m.idempotencyKey).n, 1);
});
