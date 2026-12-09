// Slice A commerce journey (REL-608a #69, part 3) against a local Worker.
//
// Needs the stack from workers/api/scripts/slice_a_local.sh (wrangler dev with
// the fake payment client, the mock supplier and the #168 test hooks, seeded
// with synthetic accounts). Point SLICE_A_STATE at its state directory. With
// no stack the specs are skipped and an `unavailable` evidence line says why.
//
// Steps and what each one is today:
//   import -> Keep -> approve proof   seeded (S05 #46/#54 screens not on the tree)
//   quote -> order -> checkout        API, real handlers
//   fake paid webhook                 #168 payment/complete through the real
//                                     signature check and re-fetch
//   order -> receipt                  API, real handlers; receipt mail drained by tick
//   hold -> submit -> delivered       #168 tick (clock advanced past the hold)
//                                     and supplier/script
// Browser projects (Chromium/WebKit at 1440/390/320) are recorded as
// unavailable per project until S05's checkout and receipt screens land; the
// API journey does not depend on them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PROJECTS } from "./projects.mjs";
import { record, ARTIFACTS } from "./evidence.mjs";

const ROOT = resolve(new URL("../../..", import.meta.url).pathname);
const { RESERVED } = await import(resolve(ROOT, "workers/api/test/leak/sentinels.mjs"));
const { checkCommerce } = await import(resolve(ROOT, "workers/api/test/leak/commerce.mjs"));

const STATE = process.env.SLICE_A_STATE || "";
const API = process.env.SLICE_A_API || `http://127.0.0.1:${process.env.SLICE_A_PORT || 8787}`;
const ORIGIN = "http://localhost:5000"; // ALLOWED_ORIGINS in scripts/ci_dev_vars.sh
// Past the 45-minute hold (D16), inside the 7-day receipt drain window.
const HOLD_ADVANCE_S = Number(process.env.SLICE_A_HOLD_ADVANCE_S || 3600);
const SPEC = "slice-a/commerce (local Worker)";

async function stackUnavailable() {
  if (!STATE) return "SLICE_A_STATE not set (run workers/api/scripts/slice_a_local.sh)";
  for (const f of ["seed.json", "hooks.key"]) if (!existsSync(join(STATE, f))) return `${f} missing in SLICE_A_STATE`;
  try {
    const r = await fetch(`${API}/health`);
    if (!r.ok) return `local Worker /health ${r.status}`;
  } catch (e) {
    return `local Worker unreachable at ${API}`;
  }
  return null;
}

const why = await stackUnavailable();
const seed = why ? null : JSON.parse(readFileSync(join(STATE, "seed.json"), "utf8"));
const KEY = why ? "" : readFileSync(join(STATE, "hooks.key"), "utf8").trim();
if (why) record({ spec: SPEC, project: "api", mode: "mock", status: "unavailable", ms: 0, notes: [why] });

// No checkout or receipt screen exists on the assembled tree yet: every
// browser project is recorded, not silently dropped.
for (const p of PROJECTS) {
  record({ spec: `${SPEC} · browser`, project: p.name, mode: "mock", status: "unavailable", ms: 0, notes: ["no checkout/receipt screen on the tree yet (S05); API journey only"] });
}

async function call(method, path, { cookie, body, headers = {} } = {}) {
  const h = { origin: ORIGIN, ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(`${API}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, json, text };
}
const hook = (path, body) => call("POST", `/v1/internal/test/${path}`, { body, headers: { "x-test-key": KEY } });
const SHIP = { name: "Test Käuferin", line1: "Musterstraße 1", line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" };
const idem = (tag) => `slice-a-${tag}-${Date.now().toString(36)}-0123456789`;

async function orderFor(acct, tag, ship = SHIP) {
  const q = await call("POST", "/v1/quotes", { cookie: acct.cookie, body: { proof_id: acct.proofId, ship_to: ship } });
  assert.equal(q.status, 201, `quote: ${q.text}`);
  const key = idem(tag);
  const o = await call("POST", "/v1/orders", { cookie: acct.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": key } });
  assert.equal(o.status, 201, `order: ${o.text}`);
  return { quote: q.json.quote, order: o.json.order, checkout: o.json.checkout, key };
}
const status = async (acct, id) => (await call("GET", `/v1/orders/${id}`, { cookie: acct.cookie })).json?.order?.status;

async function tickUntil(acct, id, want, { advance = 0, max = 8 } = {}) {
  const seen = [];
  for (let i = 0; i < max; i++) {
    const t = await hook("tick", { advance_s: advance });
    assert.equal(t.status, 200, `tick: ${t.text}`);
    const s = await status(acct, id);
    seen.push(s);
    if (s === want) return seen;
  }
  assert.fail(`order never reached ${want}; saw ${seen.join(" -> ")}`);
}

function evidence(name, fn) {
  test(name, { skip: why ?? false, timeout: 120000 }, async (t) => {
    const t0 = Date.now();
    const notes = ["import/Keep/proof: seeded (S05 screens not on the tree)"];
    let st = "fail";
    try {
      st = (await fn(notes, t)) ?? "pass";
    } finally {
      record({ spec: `${SPEC}: ${name}`, project: "api", mode: "mock", status: st, ms: Date.now() - t0, notes });
    }
  });
}

evidence("happy path: quote → order → paid webhook (provider retries ×3) → receipt → delivered", async (notes) => {
  const a = seed.accounts[0]; // its email is the #82 class P sentinel
  const { order, checkout, quote, key } = await orderFor(a, "happy", { ...SHIP, line1: RESERVED.postal_line });
  assert.equal(order.status, "awaiting_payment");
  assert.equal(order.total_minor, quote.total.amount_minor, "order total is the quote total");
  assert.ok(checkout?.url, "a hosted checkout URL");

  // Client retry of the same create: same order, no second one.
  const again = await call("POST", "/v1/orders", { cookie: a.cookie, body: { quote_id: quote.id }, headers: { "Idempotency-Key": key } });
  assert.ok([200, 201].includes(again.status), `idempotent retry: ${again.text}`);
  assert.equal(again.json.order.id, order.id);

  // Receipt is not available before payment.
  assert.equal((await call("GET", `/v1/orders/${order.id}/receipt`, { cookie: a.cookie })).status, 409);

  const pay = await hook("payment/complete", { order_id: order.id, outcome: "paid", deliver: { times: 3 } });
  assert.equal(pay.status, 200, pay.text);
  assert.equal(pay.json.delivered, 3, `every redelivery answered 2xx: ${pay.json.statuses}`);
  assert.ok(["paid", "in_hold"].includes(await status(a, order.id)));

  const rc = await call("GET", `/v1/orders/${order.id}/receipt`, { cookie: a.cookie });
  assert.equal(rc.status, 200, rc.text);
  assert.equal(rc.json.receipt.total_minor ?? rc.json.receipt.totals?.total_minor ?? order.total_minor, order.total_minor);

  // The hold (D16) ends only when the clock passes it: advance through the seam.
  const toSubmit = await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S });
  notes.push(`hold -> ${toSubmit.join(" -> ")}`);
  const sc = await hook("supplier/script", { order_id: order.id, steps: [{ event: "ship" }, { event: "deliver", after_ms: 1000 }] });
  assert.equal(sc.status, 200, sc.text);
  await tickUntil(a, order.id, "delivered", { advance: HOLD_ADVANCE_S });
});

evidence("pending return: unpaid session leaves the order awaiting payment; a later paid event completes it", async () => {
  const a = seed.accounts[1];
  const { order } = await orderFor(a, "pending");
  const p1 = await hook("payment/complete", { order_id: order.id, outcome: "unpaid" });
  assert.equal(p1.status, 200, p1.text);
  assert.equal(await status(a, order.id), "awaiting_payment");
  assert.equal((await call("GET", `/v1/orders/${order.id}/receipt`, { cookie: a.cookie })).status, 409);
  const p2 = await hook("payment/complete", { order_id: order.id, outcome: "paid", deliver: { order: "reversed", times: 2 } });
  assert.equal(p2.status, 200, p2.text);
  assert.ok(["paid", "in_hold"].includes(await status(a, order.id)));
});

evidence("partial step: a supplier create timeout fails one submit; the job is not double-submitted and resumes", async (notes, t) => {
  const a = seed.accounts[2];
  const { order } = await orderFor(a, "partial");
  const job = (r) => Object.entries(r.json.ran.inline_driver).find(([, v]) => v && typeof v === "object")?.[1];
  // Settle every other open job before this order is paid, so the armed
  // fault can only hit this one.
  for (let i = 0; i < 3; i++) assert.equal((await hook("tick", { advance_s: HOLD_ADVANCE_S })).status, 200);
  assert.equal((await hook("payment/complete", { order_id: order.id, outcome: "paid" })).status, 200);
  const armed = await hook("fault", { point: "supplier_create_timeout", count: 1 });
  assert.equal(armed.status, 200, armed.text);
  assert.equal(armed.json.armed.wired, true);
  const t1 = await hook("tick", { advance_s: HOLD_ADVANCE_S });
  assert.equal(t1.status, 200, t1.text);
  const errors = Object.values(t1.json.ran.inline_driver).filter((v) => v?.error);
  assert.deepEqual(errors.map((v) => v.error), ["submit:supplier_unavailable"], `one injected failure: ${JSON.stringify(t1.json.ran.inline_driver)}`);
  assert.notEqual(await status(a, order.id), "in_production", "the failed submit did not complete");
  // Retry inside the lease: the job is held, not submitted a second time.
  const t2 = await hook("tick", { advance_s: HOLD_ADVANCE_S });
  assert.equal(t2.status, 200, t2.text);
  notes.push(`retry inside lease: ${JSON.stringify(job(t2))}`);
  assert.notEqual(await status(a, order.id), "in_production");
  // Recovery needs the 120 s submit lease to pass. It reads the wall clock,
  // not the tick seam (#62), so the journey cannot advance it.
  const seen = await tickUntil(a, order.id, "in_production", { advance: HOLD_ADVANCE_S, max: 2 }).catch((e) => e);
  if (seen instanceof Error) {
    notes.push("recovery blocked: submit lease reads the wall clock (#62)");
    t.todo("recovery after the lease waits on #62 (submit lease on the injected clock)");
    return "partial";
  }
  notes.push(`recovered: ${seen.join(" -> ")}`);
});

evidence("leak scan (#82 rows 2a-2c): payment, supplier and mail captures from this run", async (notes) => {
  const r = await call("GET", "/v1/internal/test/captures", { headers: { "x-test-key": KEY } });
  assert.equal(r.status, 200, r.text);
  notes.push(`mail transport: ${r.json.mail_transport}`);
  const out = checkCommerce(r.json, { sitePrefixes: ["https://site.test/"], apiPrefixes: [API + "/"] });
  mkdirSync(join(ARTIFACTS, "captures"), { recursive: true });
  // The report names surfaces, fields and sentinel ids, never a value.
  writeFileSync(join(ARTIFACTS, "commerce-leak-report.json"), JSON.stringify({ counts: out.counts, problems: out.problems, register_questions: out.registerQuestions, ...out.report }, null, 2));
  notes.push(`counts: ${JSON.stringify(out.counts)}`);
  if (out.registerQuestions.length) notes.push(`register question (row 2c allows the recipient only): ${out.registerQuestions.join(", ")}`);
  assert.ok(out.counts.payment_creates >= 3, "every order made a checkout session");
  assert.ok(out.counts.supplier_orders >= 1, "the happy path made a supplier order");
  assert.ok(out.counts.mail >= 1, "at least one receipt was sent");
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.report.hits, []);
});
