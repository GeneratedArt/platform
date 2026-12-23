// Review of main at cdfdd3a6: deletion, each case beside a control that passes. Synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { captureLogs, makeEnv, seedMember, seedSession } from "../../helpers/env.mjs";
import { caller, makeCtx, ORIGIN } from "../../helpers/app.mjs";
import { R2Shim } from "../../helpers/r2.mjs";
import { makePng } from "../../fixtures/consumer-png.mjs";
import { syntheticRecipe } from "../../fixtures/engine/synthetic.mjs";
import { loadCommerceWorker, paidOrder, seedOrder, driveTo } from "../../fixtures/commerce/builders.mjs";
import { deliver } from "../../fixtures/payments/events.mjs";

const W = await loadCommerceWorker();
let pay, sup;
beforeEach(() => {
  W.resetFakePayments((pay = new W.FakePayments()));
  W.resetMockSupplier((sup = new W.MockSupplier()));
  W.registerOrderMailer(async () => ({ ok: true }));
});
const DAY = 86400;
const ENV = {
  ACCOUNT_DELETE_ENABLED: "1", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60", TURNSTILE_MOCK: "1", REFUNDS_ENABLED: "1",
  MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", EMAIL_CODE_KEY: "e".repeat(48),
  PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1", ALERT_MOCK: "1", ANALYTICS_MOCK: "1",
};
const now = () => Math.floor(Date.now() / 1000);
const quiet = async (f) => (await captureLogs(f)).result;
const key = () => "k" + randomBytes(10).toString("hex");
const one = (t, sql, ...b) => t.db.raw.prepare(sql).get(...b);
const hold = (t) => one(t, "SELECT hold_until h FROM job_fulfilment WHERE job_id = ?", t.jobId).h;
const tick = (t, at) => quiet(() => W.tick(t.env, { order_id: t.orderId, job_id: t.jobId }, at));
const retention = (env, at) => quiet(() => W.JOBS["0 4 * * *"].consumer_retention(env, at));
const objects = (b) => [...(b.objects ?? b.store ?? b.map).keys()].filter((k) => !k.startsWith("ops/"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const delAccount = (call, cookie) => call("DELETE", "/v1/account", { cookie, body: { confirm: "DELETE", idempotency_key: key() } });

for (const outcome of ["won", "lost"])
  test(`#77: ${outcome === "won" ? "control: " : ""}delivered, then a dispute closes ${outcome}, then the account is deleted`, async () => {
    const t = await paidOrder({ env: ENV });
    await tick(t, hold(t) + 1);
    for (const s of ["in_production", "shipped", "delivered"]) await quiet(() => W.advanceOrderStatus(t.env, t.orderId, s, { kind: "supplier", ref: t.jobId }));
    t.db.raw.prepare("UPDATE production_jobs SET state = 'delivered'").run(); // so that no active job is the reason
    const d = pay.dispute(one(t, "SELECT payment_intent_id p FROM orders").p);
    await quiet(() => deliver(t, "charge.dispute.created", d.id));
    pay.setDispute(d.id, outcome);
    await quiet(() => deliver(t, "charge.dispute.closed", d.id));
    t.db.raw.prepare("UPDATE sessions SET reauth_at = ?").run(now());
    const r = await quiet(() => delAccount(t.call, t.cookie));
    for (const days of [61, 400]) await retention(t.env, now() + days * DAY);
    const s = one(t, "SELECT o.status, o.contact_erased_at IS NOT NULL erased, s.contact_email, s.ship_to_json FROM orders o JOIN order_snapshots s ON s.order_id = o.id");
    const op = await W.eraseOrderContact(t.env, t.orderId, now());
    let sql = "ok";
    try { await t.db.batch(W.eraseContactStatements(t.db, t.orderId, now())); } catch (e) { sql = e.message; }
    console.log(outcome, r.status, r.json.orders, s, objects(t.bucket), "accounts", one(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", t.account).n, "op:", op, "sql:", sql);
    assert.equal(s.erased, 1);
  });

const OTHER = { address: { line1: "Andere Strasse 9", postal_code: "10115", city: "Berlin", country: "DE" } };
for (const del of [false, true])
  test(`#77: ${del ? "" : "control: "}address asked, ${del ? "piece deleted, " : ""}buyer answers through the public route`, async () => {
    const t = await paidOrder({ env: ENV, masterAt: "draft", complete: OTHER });
    await tick(t, hold(t) + 1);
    assert.equal(one(t, "SELECT status s FROM orders").s, "needs_attention");
    if (del) {
      const d = await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }));
      console.log("DELETE", d.status, d.text);
    }
    const a = await quiet(() => t.call("POST", `/v1/orders/${t.orderId}/address`, { cookie: t.cookie, headers: { "Idempotency-Key": key() }, body: { name: "Test Käuferin", line1: "Andere Strasse 9", line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" } }));
    console.log("address", a.status, a.text);
    await tick(t, Math.max(hold(t), now()) + 1);
    const made = sup.count("createOrder");
    console.log("order", one(t, "SELECT status s FROM orders").s, "createOrder", made, objects(t.bucket));
    // what the buyer is left with
    const e = await quiet(() => W.expireAttention(t.env, now() + 30 * DAY));
    console.log("deadline", e, one(t, "SELECT status s FROM orders").s, t.db.q("SELECT reason, state, amount_minor FROM refunds"));
    assert.equal(made, 1);
  });

test("#77: control: the same delete while the order is still in its hold keeps the print", async () => {
  const t = await paidOrder({ env: ENV, masterAt: "draft" });
  const d = await quiet(() => t.call("DELETE", `/v1/pieces/${t.proof.pieceId}`, { cookie: t.cookie }));
  await tick(t, hold(t) + 1);
  console.log(d.status, sup.count("createOrder"));
  assert.equal(sup.count("createOrder"), 1);
});

async function member(over = {}) {
  const env = makeEnv({ ...ENV, CONSUMER_BUCKET: new R2Shim(), ...over }), call = caller(W.default, env), db = env.CONSUMER_DB;
  const m = seedMember(db, "leaver@example.test"), s = seedSession(db, m);
  await give(call, s.cookie);
  db.raw.prepare("UPDATE sessions SET reauth_at = ?").run(now());
  return { env, call, db, m, cookie: s.cookie };
}
async function give(call, cookie) {
  const t = (await quiet(() => call("GET", "/v1/consents/texts?locale=en", { origin: null }))).json;
  const ids = {};
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const x = t.texts.find((y) => y.purpose === purpose);
    const r = await quiet(() => call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: x.text_hash, age_18: true, locale: "en" } }));
    assert.ok(r.status < 300, r.text);
    ids[purpose] = r.json.consent?.id ?? r.json.id;
  }
  return ids;
}
const keepBody = (seed) => JSON.stringify({
  schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
  recipe: { points_q16: syntheticRecipe(seed).points.map((p) => Math.round(p * 65535)) },
  provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
  preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
});
/** A Keep whose body arrives slowly: headers now, the last chunk when `rest` resolves. No fake is changed. */
function slowKeep(env, cookie, seed, rest) {
  const bytes = new TextEncoder().encode(keepBody(seed)), half = bytes.length >> 1;
  const body = new ReadableStream({ async start(c) { c.enqueue(bytes.slice(0, half)); await rest; c.enqueue(bytes.slice(half)); c.close(); } });
  const headers = { Origin: ORIGIN, Cookie: cookie, "Content-Type": "application/json", "Content-Length": String(bytes.length), "Idempotency-Key": randomUUID() };
  return W.default.fetch(new Request("https://api.generatedart.com/v1/pieces", { method: "POST", headers, body, duplex: "half" }), env, makeCtx());
}

for (const race of [false, true])
  test(`#77: ${race ? "" : "control: "}Keep ${race ? "with a slow upload lands during" : "finished before"} the account deletion`, async () => {
    const { env, call, db, cookie } = await member();
    let release; const rest = new Promise((r) => (release = r));
    let hit = false;
    if (race) {
      // The confirmation mail (step 5) is where the deletion waits longest; the upload ends then.
      const prepare = db.prepare.bind(db);
      const batch = db.batch.bind(db);
      db.prepare = (sql) => { if (/SELECT subject FROM identities WHERE account_id = \? AND type = 'email' AND verified_at/.test(sql)) hit = true; return prepare(sql); };
      db.batch = async (s) => { if (hit && s.some((x) => /DELETE FROM identities/.test(x.sql ?? ""))) { hit = false; release(); await sleep(150); } return batch(s); };
    } else release();
    await captureLogs(async () => {
      const k = slowKeep(env, cookie, 5, rest);
      if (!race) await k; else await sleep(50);
      const d = await delAccount(call, cookie).catch((e) => ({ status: e.message }));
      const kr = await k;
      for (let i = 1; i <= 5; i++) await retention(env, now() + i * DAY);
      return { d: d.status, ds: d.json, k: kr.status };
    }).then((x) => console.log("delete", x.result.d, x.result.ds?.state, "keep", x.result.k));
    console.log(db.q("SELECT status FROM pieces"), db.q("SELECT state, step, last_error FROM deletion_requests"), db.q("SELECT deletion_state FROM accounts"), objects(env.CONSUMER_BUCKET).length, "objects");
    assert.equal(db.q("SELECT id FROM pieces").length, 0);
    assert.equal(db.q("SELECT id FROM accounts").length, 0);
  });

for (const race of [false, true])
  test(`#77: ${race ? "" : "control: "}keep_recipe withdrawn ${race ? "while" : "after"} a Keep stores its objects`, async () => {
    const { env, call, db, cookie } = await member();
    const cid = db.q("SELECT id FROM consent_events WHERE purpose = 'keep_recipe'")[0].id;
    const b = env.CONSUMER_BUCKET, put = b.put.bind(b);
    let go; const gate = new Promise((r) => (go = r)); let waiting = false;
    if (race) b.put = async (k, ...r) => { if (k.startsWith("recipes/")) { waiting = true; await gate; } return put(k, ...r); };
    const res = await quiet(async () => {
      const k = slowKeep(env, cookie, 6, null);
      if (race) while (!waiting) await sleep(5); else await k;
      const w = await call("POST", `/v1/consents/${cid}/withdraw`, { cookie });
      go();
      const kr = await k;
      for (let i = 1; i <= 3; i++) await retention(env, now() + i * DAY);
      return { withdraw: w.status, effects: w.json.effects, keep: kr.status };
    });
    console.log(JSON.stringify(res), objects(b), db.q("SELECT id FROM pieces").length, "rows");
    assert.deepEqual(objects(b), []);
  });

test("#77: an account blocked by a late Keep does not hold back another person's release", async () => {
  const { env, call, db, m, cookie } = await member();
  const other = seedMember(db, "other@example.test"), os = seedSession(db, other);
  db.raw.prepare("UPDATE sessions SET reauth_at = ?").run(now());
  for (const a of [m, other]) { const o = await seedOrder(db, a); await driveTo(db, o.orderId, "delivered"); }
  let release; const rest = new Promise((r) => (release = r));
  await quiet(async () => {
    const k = slowKeep(env, cookie, 7, rest);
    await sleep(30);
    const batch = db.batch.bind(db); let once = false;
    db.batch = async (s) => { if (!once && s.some((x) => /DELETE FROM identities/.test(x.sql ?? ""))) { once = true; release(); await sleep(150); } return batch(s); };
    await delAccount(call, cookie); await k;
    await delAccount(call, os.cookie);
    for (const d of [1, 61, 62, 63, 200]) await retention(env, now() + d * DAY);
  });
  const st = db.q("SELECT id, deletion_state FROM accounts WHERE id <> 'acc_unlinked'");
  console.log(st.map((x) => [x.id === m ? "racing" : "other", x.deletion_state]), db.q("SELECT state FROM deletion_requests"), db.q("SELECT contact_erased_at IS NOT NULL e, account_id = 'acc_unlinked' u FROM orders"));
  assert.ok(!st.some((x) => x.id === other), "the other person's account row is gone");
});
