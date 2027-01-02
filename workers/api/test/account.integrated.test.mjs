// S06 acceptance on the assembled tree (#158 + #182 pieces + #178 commerce):
// both account-lifecycle participants registered from src/index.ts at once
// (account/orderParticipant.ts and account/pieceParticipant.ts), the real
// order seams for lookup (orders/lookupAdapters.ts) and S07's order mail
// through the REL-110 adapter (mail/orderMail.ts).
//
//   #77 deletion with both participants, a retry across a failure boundary,
//       and the order records that must stay;
//   #94 export with both sections from real rows;
//   #78 guest lookup with an expired code, then a fresh one;
//   #33 order notifications delivered once through the mock transport.
//
// Fake payments, mock supplier, mock mail, in-memory D1 and R2. Every
// account, address and code is synthetic; addresses use example.test.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { consumerCookieFrom, loadModule } from "./helpers/app.mjs";
import { captureLogs } from "./helpers/env.mjs";
import { makePng } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";
import { loadCommerceWorker, paidOrder, seedOrder, seedProof, seedOrderableProof, driveTo, signWebhook, MASTER_BYTES, ADDRESSES } from "./fixtures/commerce/builders.mjs";
import { seedMember, seedSession } from "./helpers/env.mjs";
import { sha256hex } from "./fixtures/commerce/r2.mjs";
import { readFileSync } from "node:fs";
import { validate } from "./helpers/jsonschema.mjs";
const exportSchema = JSON.parse(readFileSync(new URL("../schemas/export.schema.json", import.meta.url), "utf8"));

const W = await loadCommerceWorker();
const OP = await loadModule("src/account/orderParticipant.ts", "order-participant-int");
let sup;
beforeEach(() => {
  sup = new W.MockSupplier();
  W.resetMockSupplier(sup);
  W.resetFakePayments(new W.FakePayments());
});

const PIECE_KEY = randomBytes(32).toString("base64");
const ENV = {
  // Mail (REL-110): the mock transport, recipients limited to example.test.
  MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", EMAIL_CODE_KEY: "e".repeat(48),
  TURNSTILE_MOCK: "1",
  // Pieces (REL-303/305): keep through the real route.
  PIECE_KEY_V1: PIECE_KEY, SIGNAL_SALT: "s".repeat(40), CONSUMER_KEEP_ENABLED: "1",
  // Lifecycle (REL-309/310) and lookup (REL-105).
  ACCOUNT_DELETE_ENABLED: "1", EXPORT_ENABLED: "1", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60",
  ORDER_LOOKUP_ENABLED: "1",
};
const now = () => Math.floor(Date.now() / 1000);
const q16 = (r) => r.points.map((p) => Math.round(p * 65535));
const n = (t, sql, ...b) => t.db.raw.prepare(sql).get(...b).n;
const reauth = (t) => t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), t.account);
const del = (t) => t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } });
const outbox = (t, template) => t.db.raw.prepare("SELECT * FROM mail_mock_outbox WHERE template = ?").all(template);

async function giveConsents(t) {
  const texts = (await t.call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const text = texts.texts.find((x) => x.purpose === purpose);
    const r = await t.call("POST", "/v1/consents", { cookie: t.cookie, body: { purpose, policy_version: texts.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.ok(r.status === 201 || r.status === 200, `consent ${purpose}: ${r.status} ${r.text}`);
  }
}
async function keep(t, seed) {
  const r = await t.call("POST", "/v1/pieces", {
    cookie: t.cookie,
    headers: { "Idempotency-Key": randomUUID() },
    body: {
      schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
      recipe: { points_q16: q16(syntheticRecipe(seed)) },
      provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
      preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
    },
  });
  assert.equal(r.status, 201, r.text);
  return r.json.piece.id;
}

// A member with a paid order (real quote → order → webhook), a second order
// already delivered, and a piece kept through POST /v1/pieces.
async function memberWithEverything() {
  const t = await paidOrder({ env: ENV });
  await giveConsents(t);
  const keptId = await keep(t, 7);
  const delivered = await seedOrder(t.db, t.account);
  await driveTo(t.db, delivered.orderId ?? delivered, "delivered");
  t.deliveredId = delivered.orderId ?? delivered;
  t.keptId = keptId;
  t.draftProof = seedProof(t.db, t.account, { approved: false });
  // The approved proof's draft master is still stored until its piece goes
  // (the builder stores only the ordered copy).
  const mk = t.db.raw.prepare("SELECT master_key k FROM proofs WHERE id = ?").get(t.proof.proofId).k;
  if (!(await t.bucket.head(mk))) await t.bucket.put(mk, new Uint8Array([137, 80, 78, 71]), { httpMetadata: { contentType: "image/png" } });
  // #182's builders give their stand-in pieces a piece_inputs row whose
  // recipe object is never stored. The export refuses a missing recipe
  // (recipe_missing, fail closed), so only the piece kept through the real
  // route keeps its inputs row here.
  t.db.raw.prepare("DELETE FROM piece_inputs WHERE piece_id IN (SELECT id FROM pieces WHERE account_id = ? AND id <> ?)").run(t.account, keptId);
  return t;
}

// ------------------------------------------------------------------ #94

test("export with both sections registered: the kept piece with its recipe and both orders, from real rows", async () => {
  const t = await memberWithEverything();
  reauth(t);
  const r = await t.call("POST", "/v1/account/exports", { cookie: t.cookie });
  assert.equal(r.status, 202, r.text);
  await W.JOBS["* * * * *"].consumer_exports(t.env);
  const man = await t.call("GET", `/v1/account/exports/${r.json.id}/manifest`, { cookie: t.cookie, origin: null });
  assert.equal(man.status, 200, man.text);
  assert.deepEqual(man.json.section_status, { pieces: "included", proofs: "included", orders: "included" });
  const kept = man.json.pieces.find((p) => p.id === t.keptId);
  assert.ok(kept, "the kept piece is exported");
  assert.deepEqual(kept.recipe.points_q16, q16(syntheticRecipe(7)), "decrypted recipe equals what was kept");
  assert.match(kept.kept_number, /^[0-9a-f]+$/);
  assert.deepEqual(man.json.orders.map((o) => o.status).sort(), ["delivered", "paid"]);
  // Proofs (REL-308 #54): the ordered proof (approved, bound to the master
  // bytes, image offered) and an unapproved draft (no hash, no file).
  const ordered = man.json.proofs.find((p) => p.id === t.proof.proofId);
  assert.ok(ordered, "the approved proof is exported");
  assert.equal(ordered.approved, true);
  assert.equal(ordered.master_sha256, t.db.raw.prepare("SELECT master_sha256 h FROM proofs WHERE id = ?").get(t.proof.proofId).h);
  assert.equal(typeof ordered.file_n, "number", "the approved proof's image is offered");
  assert.equal(man.json.files.find((f) => f.n === ordered.file_n).kind, "proof_image");
  const draft = man.json.proofs.find((p) => p.id === t.draftProof.proofId);
  assert.deepEqual([draft.approved, draft.master_sha256, draft.file_n], [false, null, null]);
  assert.ok(man.json.proofs.every((p) => !("master_id" in p) && !("master_key" in p)), "no master id or key");
  assert.doesNotMatch(man.text, /masters\/|previews\/|recipes\/|exports\//, "no object key reaches the member");
});

// ------------------------------------------------------------------ #77

test("delete with both participants: pieces go, the paid order in the hold is cancelled and refunded once (REL-406), order records and the ordered master stay", async () => {
  const t = await memberWithEverything();
  const orderedKey = t.snap.ordered_master_key;
  assert.ok(await t.bucket.head(orderedKey), "precondition: the ordered master is stored");
  reauth(t);
  const preview = await t.call("GET", "/v1/account/deletion-preview", { cookie: t.cookie, origin: null });
  assert.equal(preview.status, 200);
  const effects = Object.fromEntries(preview.json.orders.map((o) => [o.effect, o]));
  const today = new Date().toISOString().slice(0, 10);
  assert.ok(effects.already_terminal?.kept_until > today, "delivered order kept until terminal + REPRINT_WINDOW_DAYS");
  assert.ok(effects.already_terminal.kept.includes("snapshot"), "the order snapshot is a kept record");
  assert.equal(preview.json.reprint_window_days, Number(t.env.REPRINT_WINDOW_DAYS), "how long an unfinished order keeps its print file and address");

  const { result: r, lines } = await captureLogs(() => del(t));
  assert.equal(r.status, 202, r.text);
  assert.equal(r.json.state, "deferred");
  const req = t.db.raw.prepare("SELECT state, last_error FROM deletion_requests").get();
  assert.equal(req.last_error, null, "no participant failed");

  // Pieces participant: the kept piece (and the ordered piece) gone, rows and objects.
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE account_id = ?", t.account), 0);
  assert.equal(n(t, "SELECT COUNT(*) n FROM proofs WHERE account_id = ?", t.account), 0, "proofs go with their pieces");
  const left = [...t.bucket.objects.keys()];
  assert.deepEqual(left.filter((k) => /^(recipes|previews|masters\/draft)\//.test(k) || (k.includes(t.keptId) && !k.startsWith("ops/deletion-ledger/"))), [], "no recipe, preview or draft master object left");
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger WHERE subject_kind = 'piece' AND subject_id = ?", t.keptId), 1);

  // Orders participant: required order records stay (#77: order and tax records).
  for (const id of [t.orderId, t.deliveredId]) {
    assert.equal(n(t, "SELECT COUNT(*) n FROM orders WHERE id = ?", id), 1);
    assert.equal(n(t, "SELECT COUNT(*) n FROM order_snapshots WHERE order_id = ?", id), 1);
    assert.ok(n(t, "SELECT COUNT(*) n FROM order_events WHERE order_id = ?", id) >= 1);
  }
  assert.ok(await t.bucket.head(orderedKey), "the ordered master copy is the supplier's input and stays");
  assert.equal(t.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(t.orderId).status, "refund_pending", "cancelled through requestCancel");
  assert.equal(n(t, "SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId), 1);
  assert.equal(outbox(t, "order_cancelled").length, 1, "one cancellation mail");
  assert.ok(lines.some((l) => l.includes('"deletion_order_cancel"')));
  assert.ok(!lines.some((l) => l.includes("deletion_order_cancel_pending")), "no operator alert");
  assert.equal(t.db.raw.prepare("SELECT deletion_state FROM accounts WHERE id = ?").get(t.account).deletion_state, "pending_orders");
  assert.equal(n(t, "SELECT COUNT(*) n FROM identities WHERE account_id = ?", t.account), 0, "sign-in identity gone");
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
});

test("a failure between participants: the request is left failed, the daily run finishes it, nothing is done twice", async () => {
  const t = await memberWithEverything();
  const realList = t.bucket.list.bind(t.bucket);
  let failures = 1;
  t.bucket.list = async (o) => {
    if (failures-- > 0) throw new Error("r2 unavailable");
    return realList(o);
  };
  reauth(t);
  const { result: r, lines } = await captureLogs(() => del(t));
  assert.equal(r.status, 202);
  assert.ok(lines.some((l) => l.includes("deletion_incomplete")));
  const first = t.db.raw.prepare("SELECT state, step FROM deletion_requests").get();
  assert.equal(first.state, "failed");
  assert.equal(lines.filter((l) => l.includes('"deletion_order_cancel"')).length, 1, "orders participant ran before the pieces failure");
  const refundsBefore = n(t, "SELECT COUNT(*) n FROM refunds");
  const eventsBefore = n(t, "SELECT COUNT(*) n FROM order_events");
  const ledgerBefore = n(t, "SELECT COUNT(*) n FROM deletion_ledger");

  const { lines: run1 } = await captureLogs(() => W.JOBS["0 4 * * *"].consumer_retention(t.env));
  const after = t.db.raw.prepare("SELECT state, last_error FROM deletion_requests").get();
  assert.notEqual(after.state, "failed", JSON.stringify(after));
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE account_id = ?", t.account), 0, "pieces removed on resume");
  assert.equal(n(t, "SELECT COUNT(*) n FROM order_events"), eventsBefore, "no order transition repeated");
  assert.ok(n(t, "SELECT COUNT(*) n FROM deletion_ledger") > ledgerBefore);
  assert.equal(n(t, "SELECT COUNT(*) n FROM refunds"), refundsBefore, "no second refund");
  assert.equal(outbox(t, "order_cancelled").length, 1, "no second cancellation mail");
  assert.ok(!run1.some((l) => l.includes("deletion_order_cancel_pending")));

  const ledger1 = n(t, "SELECT COUNT(*) n FROM deletion_ledger");
  await captureLogs(() => W.JOBS["0 4 * * *"].consumer_retention(t.env));
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger"), ledger1, "a second run changes nothing");
  assert.equal(n(t, "SELECT COUNT(*) n FROM (SELECT subject_kind, subject_id FROM deletion_ledger GROUP BY 1, 2 HAVING COUNT(*) > 1)"), 0);
  assert.equal(n(t, "SELECT COUNT(*) n FROM orders WHERE account_id = ?", t.account), 2, "order records kept");
  assert.deepEqual(t.db.q("PRAGMA foreign_key_check"), []);
});

// ------------------------------------------------------------------ #78

let ipN = 0;
const ip = () => `203.0.113.${(ipN = (ipN % 250) + 1)}`;
const start = (t, order_number, email) => t.call("POST", "/v1/orders/lookup", { body: { order_number, email, turnstile_token: "mock-pass" }, ip: ip() });
const verify = (t, lookup_id, code) => t.call("POST", "/v1/orders/lookup/verify", { body: { lookup_id, code }, ip: ip() });
async function mailedCode(t, lookupId) {
  const r = await t.call("GET", `/v1/internal/mail-mock?idempotency_key=order_lookup:${lookupId}`);
  return r.json?.messages?.length ? /\b(\d{6})\b/.exec(r.json.messages[0].text)[1] : null;
}

test("guest lookup with an expired code: refused like any wrong code, no grant; a fresh code then opens the order", async () => {
  const t = await paidOrder({ env: ENV });
  const num = t.db.raw.prepare("SELECT public_number FROM orders WHERE id = ?").get(t.orderId).public_number;
  const s1 = await start(t, num, t.email);
  assert.equal(s1.status, 202);
  const c1 = await mailedCode(t, s1.json.lookup_id);
  assert.ok(c1);
  t.db.raw.prepare("UPDATE order_lookups SET expires_at = ? WHERE order_id = ?").run(now() - 1, t.orderId);
  const expired = await verify(t, s1.json.lookup_id, c1);
  assert.equal(expired.status, 400);
  assert.equal(expired.json.error, "invalid_or_expired");
  assert.equal(consumerCookieFrom(expired.setCookies), null, "no guest session for an expired code");
  assert.equal(n(t, "SELECT COUNT(*) n FROM order_grants WHERE order_id = ? AND source = 'lookup'", t.orderId), 0);

  const s2 = await start(t, num, t.email);
  const c2 = await mailedCode(t, s2.json.lookup_id);
  assert.notEqual(s2.json.lookup_id, s1.json.lookup_id);
  const ok = await verify(t, s2.json.lookup_id, c2);
  assert.equal(ok.status, 200, ok.text);
  const guest = consumerCookieFrom(ok.setCookies);
  assert.ok(guest);
  assert.equal(n(t, "SELECT COUNT(*) n FROM order_grants WHERE order_id = ? AND source = 'lookup'", t.orderId), 1);
  const o = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: `__Host-ga_c=${guest}`, origin: null });
  assert.equal(o.status, 200);
  // A limited view: the lookup grant shows this order's state, not the
  // buyer's details or the owner's actions; nothing else opens with it.
  const view = o.json.order;
  assert.deepEqual([view.destination.name, view.destination.postal_code], [null, null], "no name or full postcode");
  assert.equal(view.actions.can_cancel, false);
  assert.equal(view.actions.can_fix_address, false);
  const full = t.db.raw.prepare("SELECT ship_to_json FROM order_snapshots WHERE order_id = ?").get(t.orderId).ship_to_json;
  const addr = JSON.parse(full);
  for (const v of [addr.name, addr.line1, addr.postal_code, t.email].filter(Boolean)) assert.ok(!o.text.includes(v), `guest view hides ${String(v).slice(0, 2)}…`);
  const other = await seedOrder(t.db, t.account);
  assert.equal((await t.call("GET", `/v1/orders/${other.orderId}`, { cookie: `__Host-ga_c=${guest}`, origin: null })).status, 404, "another order of the same buyer stays closed");
  assert.equal((await t.call("GET", "/v1/account/exports", { cookie: `__Host-ga_c=${guest}`, origin: null })).status, 403, "no member surfaces");
  // The first, expired code still does nothing after a later success.
  assert.equal((await verify(t, s1.json.lookup_id, c1)).status, 400);
});

// ------------------------------------------------------------------ #33

test("order notifications through the registered transport: one receipt and one shipped mail, however often the steps replay", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal(outbox(t, "order_receipt").length, 1, "receipt sent once at the paid claim");
  let polls = 0;
  const job = () => t.db.raw.prepare("SELECT supplier_order_id FROM production_jobs WHERE id = ?").get(t.jobId).supplier_order_id;
  const cache = new Map();
  const step = {
    async do(name, a, b) {
      const fn = typeof a === "function" ? a : b;
      if (cache.has(name)) return structuredClone(cache.get(name));
      const r = JSON.parse(JSON.stringify((await fn()) ?? null));
      cache.set(name, r);
      return structuredClone(r);
    },
    async sleep(name) {
      if (!name.startsWith("poll-")) return;
      polls++;
      if (polls === 1) sup.advance(job(), "shipped", { id: "shp_int" });
      if (polls === 2) sup.advance(job(), "delivered");
    },
    async sleepUntil() {},
  };
  assert.equal(await W.runOrderWorkflow(t.env, { order_id: t.orderId, job_id: t.jobId }, step), "delivered");
  assert.equal(outbox(t, "order_shipped").length, 1);
  // A fresh run with no stored step results (an evicted instance) and the drain.
  const fresh = { ...step, do: async (name, a, b) => JSON.parse(JSON.stringify((await (typeof a === "function" ? a : b)()) ?? null)) };
  await W.runOrderWorkflow(t.env, { order_id: t.orderId, job_id: t.jobId }, fresh);
  for (let i = 1; i <= 2; i++) await W.drainReceiptMail(t.env, now() + 120 * i);
  assert.equal(outbox(t, "order_receipt").length, 1);
  assert.equal(outbox(t, "order_shipped").length, 1);
  const [shipped] = outbox(t, "order_shipped");
  assert.equal(shipped.to_address, t.email);
  assert.doesNotMatch(shipped.text, /[?&]t=/, "status link token only in the fragment");
});

// ------------------------------------------------- #77 × REL-307/REL-503

test("deleting during the hold with a dispute open: the order is not cancellable and is left to S07; its master is secured before the piece goes (disputed counts as live)", async () => {
  // The master is still only under masters/draft/ (hold not over yet).
  const t = await paidOrder({ env: ENV, masterAt: "draft" });
  const pi = t.db.raw.prepare("SELECT payment_intent_id p FROM orders WHERE id = ?").get(t.orderId).p;
  await captureLogs(() => W.applyDisputeEvent(t.env, W.fakePayments().dispute(pi)));
  const fulfil = () => t.db.raw.prepare("SELECT master_copied_at FROM job_fulfilment WHERE job_id = ?").get(t.jobId);
  assert.equal(fulfil()?.master_copied_at ?? null, null, "precondition: not copied yet");
  reauth(t);
  const { result: r, lines } = await captureLogs(() => del(t));
  assert.equal(r.status, 202, r.text);
  assert.equal(t.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(t.orderId).status, "disputed", "not cancellable: left to finish");
  assert.ok(!lines.some((l) => l.includes('"deletion_order_cancel"')));
  assert.equal(n(t, "SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?", t.orderId), 0);
  assert.equal(n(t, "SELECT COUNT(*) n FROM refunds WHERE order_id = ?", t.orderId), 0);
  assert.equal(t.db.raw.prepare("SELECT last_error FROM deletion_requests").get().last_error, null);
  assert.equal(await t.bucket.head(t.snap.master_key), null, "the draft master went with the piece");
  assert.ok(await t.bucket.head(t.snap.ordered_master_key), "the ordered copy exists");
  assert.ok(fulfil().master_copied_at, "S07's step recorded the copy");
  // The hold ends; the workflow submits from the ordered copy.
  let polls = 0;
  const step = {
    async do(_n, a, b) { return JSON.parse(JSON.stringify((await (typeof a === "function" ? a : b)()) ?? null)); },
    async sleep(name) { if (name.startsWith("poll-") && ++polls === 1) sup.advance(t.db.raw.prepare("SELECT supplier_order_id s FROM production_jobs WHERE id = ?").get(t.jobId).s, "delivered"); },
    async sleepUntil() {},
  };
  // S07 (#61): a disputed order's job is held, not submitted; the ordered
  // copy is in place for whatever the dispute's outcome needs.
  assert.equal(await W.runOrderWorkflow(t.env, { order_id: t.orderId, job_id: t.jobId }, step), "job_held");
  assert.ok(await t.bucket.head(t.snap.ordered_master_key));
});

test("secureOrderedMasters by piece (the call S04's disconnect-delete and S05's piece delete make first): copies once, defers a missing draft", async () => {
  const t = await paidOrder({ env: ENV, masterAt: "draft" });
  const first = await OP.secureOrderedMasters(t.env, { pieceId: t.proof.pieceId });
  assert.deepEqual(first, { secured: [t.orderId], unsecured: [] });
  assert.deepEqual(await OP.secureOrderedMasters(t.env, { pieceId: t.proof.pieceId }), { secured: [], unsecured: [] }, "already copied: nothing to do");
  assert.deepEqual(await OP.secureOrderedMasters(t.env, { pieceId: "pc_unrelated" }), { secured: [], unsecured: [] });

  // The draft is already gone: nothing to copy, so the piece must be deferred.
  // S07's step holds the job and raises master_unavailable; nothing is lost silently.
  const u = await paidOrder({ env: ENV, masterAt: "draft", masterInBucket: false });
  const { result: r, lines } = await captureLogs(() => OP.secureOrderedMasters(u.env, { pieceId: u.proof.pieceId }));
  assert.deepEqual(r, { secured: [], unsecured: [u.orderId] });
  assert.equal(u.db.raw.prepare("SELECT state FROM production_jobs WHERE id = ?").get(u.jobId).state, "held");
  assert.ok(lines.some((l) => l.includes("master_unavailable")));
});

// ------------------------------------------------------- #77 × #94 joined

// A second member in the same database: a paid order through the real flow
// (quote → order → fake payment → signed webhook) and a piece kept through
// POST /v1/pieces.
let otherN = 0;
async function otherMember(t) {
  const email = `other${++otherN}@example.test`;
  const account = seedMember(t.db, email);
  const s = seedSession(t.db, account);
  const u = { ...t, email, account, cookie: s.cookie };
  const sha = sha256hex(MASTER_BYTES);
  const proof = seedOrderableProof(t.db, account, { masterSha: sha });
  if (t.db.raw.prepare("SELECT master_sha256 AS h FROM proofs WHERE id = ?").get(proof.proofId).h !== sha) {
    t.db.raw.prepare("UPDATE master_renders SET sha256 = ? WHERE id = ?").run(sha, proof.masterId);
    t.db.raw.prepare("UPDATE proofs SET master_sha256 = ? WHERE id = ?").run(sha, proof.proofId);
  }
  const q = await t.call("POST", "/v1/quotes", { cookie: u.cookie, body: { proof_id: proof.proofId, ship_to: ADDRESSES.DE } });
  assert.equal(q.status, 201, q.text);
  const o = await t.call("POST", "/v1/orders", { cookie: u.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `other-${otherN}-0123456789abcdef` } });
  assert.equal(o.status, 201, o.text);
  u.orderId = o.json.order.id;
  const sid = t.db.raw.prepare("SELECT session_id FROM checkout_attempts WHERE order_id = ?").get(u.orderId).session_id;
  W.fakePayments().complete(sid);
  const evt = JSON.stringify({ id: `evt_other_${otherN}`, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
  const w = await captureLogs(() => t.call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } }));
  assert.equal(w.result.status, 200, w.result.text);
  u.jobId = t.db.raw.prepare("SELECT id FROM production_jobs WHERE order_id = ?").get(u.orderId).id;
  u.snap = t.db.raw.prepare("SELECT * FROM order_snapshots WHERE order_id = ?").get(u.orderId);
  await t.bucket.put(u.snap.ordered_master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  await giveConsents(u);
  u.keptId = await keep(u, 11);
  // As for A: the builder's stand-in piece has no stored recipe (see memberWithEverything).
  t.db.raw.prepare("DELETE FROM piece_inputs WHERE piece_id IN (SELECT id FROM pieces WHERE account_id = ? AND id <> ?)").run(account, u.keptId);
  return u;
}

async function exportOf(u) {
  reauth(u);
  const r = await u.call("POST", "/v1/account/exports", { cookie: u.cookie });
  assert.equal(r.status, 202, r.text);
  await W.JOBS["* * * * *"].consumer_exports(u.env);
  const man = await u.call("GET", `/v1/account/exports/${r.json.id}/manifest`, { cookie: u.cookie, origin: null });
  assert.equal(man.status, 200, man.text);
  return man;
}

test("joined #77/#94: deleting A (paid order in the hold) cancels and refunds once and keeps A's records and ordered copy; B is untouched; replays add nothing; A's contact never leaves the order record", async () => {
  const a = await memberWithEverything();
  const b = await otherMember(a);
  const aRef = a.db.raw.prepare("SELECT public_number p FROM orders WHERE id = ?").get(a.orderId).p;
  const bRef = a.db.raw.prepare("SELECT public_number p FROM orders WHERE id = ?").get(b.orderId).p;

  // Exports are per member: A sees A's orders, B sees only B's.
  const ea = await exportOf(a);
  assert.ok(ea.json.orders.some((o) => o.ref === aRef));
  assert.ok(!ea.text.includes(bRef) && !ea.text.includes(b.email), "A's export holds nothing of B");
  const bPieceIds = a.db.q("SELECT id FROM pieces WHERE account_id = ?", b.account).map((r) => r.id);
  const bProofIds = a.db.q("SELECT id FROM proofs WHERE account_id = ?", b.account).map((r) => r.id);
  for (const id of [...bPieceIds, ...bProofIds]) assert.ok(!ea.text.includes(id), "A's export holds none of B's pieces or proofs");
  const eb0 = await exportOf(b);
  assert.deepEqual(eb0.json.orders.map((o) => o.ref), [bRef]);
  assert.ok(!eb0.text.includes(aRef) && !eb0.text.includes(a.email), "B's export holds nothing of A");
  assert.deepEqual(eb0.json.pieces.map((p) => p.id), [b.keptId]);
  for (const p of eb0.json.proofs) assert.ok(bProofIds.includes(p.id), "B's export lists only B's proofs");

  // B's piece-bound rows, whole, before A is deleted: proofs and master
  // renders cascade from pieces, so a wrong cascade would show here.
  const bRows = () => ({
    pieces: a.db.q("SELECT * FROM pieces WHERE account_id = ? ORDER BY id", b.account),
    proofs: a.db.q("SELECT * FROM proofs WHERE account_id = ? ORDER BY id", b.account),
    masters: a.db.q("SELECT * FROM master_renders WHERE account_id = ? ORDER BY id", b.account),
  });
  const bBefore = bRows();
  assert.ok(bBefore.proofs.length >= 1 && bBefore.masters.length >= 1, "B has a proof and a master to keep");

  // Delete A.
  reauth(a);
  const all = [];
  const step = async (fn) => {
    const { result, lines } = await captureLogs(fn);
    all.push(...lines);
    return result;
  };
  const preview = await step(() => a.call("GET", "/v1/account/deletion-preview", { cookie: a.cookie, origin: null }));
  assert.equal(preview.status, 200);
  assert.equal(preview.json.orders.find((o) => o.order_ref === aRef).effect, "cancel_and_refund");
  const r = await step(() => del(a));
  assert.equal(r.status, 202, r.text);
  const after1 = {
    status: a.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(a.orderId).status,
    refunds: n(a, "SELECT COUNT(*) n FROM refunds WHERE order_id = ?", a.orderId),
    cancellations: n(a, "SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?", a.orderId),
    events: n(a, "SELECT COUNT(*) n FROM order_events WHERE order_id = ?", a.orderId),
  };
  assert.deepEqual(after1, { ...after1, status: "refund_pending", refunds: 1, cancellations: 1 });

  // Replays: the daily retention run twice, and the participant step itself again.
  await step(() => W.JOBS["0 4 * * *"].consumer_retention(a.env));
  await step(() => W.JOBS["0 4 * * *"].consumer_retention(a.env));
  await step(() => OP.ordersDeletionParticipant.immediate(a.env, { accountId: a.account, now: now() }));
  await step(() => W.settleOpenCancellations(a.env, now() + 600));
  assert.equal(n(a, "SELECT COUNT(*) n FROM refunds WHERE order_id = ?", a.orderId), 1, "one refund across replays");
  assert.equal(n(a, "SELECT COUNT(*) n FROM order_cancellations WHERE order_id = ?", a.orderId), 1);
  assert.equal(n(a, "SELECT COUNT(*) n FROM order_events WHERE order_id = ?", a.orderId), after1.events, "no transition repeated");
  assert.deepEqual(outbox(a, "order_cancelled").map((m) => m.to_address), [a.email], "one cancellation mail, to A's order contact");
  assert.equal(n(a, "SELECT COUNT(*) n FROM (SELECT subject_kind, subject_id FROM deletion_ledger GROUP BY 1, 2 HAVING COUNT(*) > 1)"), 0);

  // A's required records stay: order, snapshot (with its contact, until the
  // deferred erasure), events, refund and the ordered master copy.
  assert.equal(n(a, "SELECT COUNT(*) n FROM order_snapshots WHERE order_id = ?", a.orderId), 1);
  assert.ok(await a.bucket.head(a.snap.ordered_master_key), "A's ordered copy kept");
  assert.equal(n(a, "SELECT COUNT(*) n FROM pieces WHERE account_id = ?", a.account), 0);
  assert.equal(n(a, "SELECT COUNT(*) n FROM identities WHERE account_id = ?", a.account), 0);

  // A's contact appears in no response, log line or ledger row.
  const addr = ADDRESSES.DE;
  const surfaces = [preview.text, r.text, all.join("\n"), JSON.stringify(a.db.q("SELECT * FROM deletion_ledger")), JSON.stringify(a.db.q("SELECT * FROM deletion_requests"))].join("\n");
  for (const secret of [a.email, addr.line1, addr.postal_code, addr.name].filter(Boolean)) {
    assert.ok(!surfaces.includes(secret), `A's contact not exposed: ${secret.slice(0, 3)}…`);
  }

  // Only A's piece-bound rows went; B's are byte-for-byte what they were.
  assert.equal(n(a, "SELECT COUNT(*) n FROM proofs WHERE account_id = ?", a.account), 0, "A's proofs went with A's pieces");
  assert.equal(n(a, "SELECT COUNT(*) n FROM master_renders WHERE account_id = ?", a.account), 0, "A's master renders went with A's pieces");
  assert.deepEqual(bRows(), bBefore, "B's pieces, proofs and master renders unchanged");

  // B is untouched.
  assert.equal(a.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(b.orderId).status, "paid");
  assert.equal(n(a, "SELECT COUNT(*) n FROM refunds WHERE order_id = ?", b.orderId), 0);
  assert.equal(n(a, "SELECT COUNT(*) n FROM pieces WHERE id = ?", b.keptId), 1, "B's kept piece stays");
  assert.ok(await a.bucket.head(b.snap.ordered_master_key));
  assert.equal(outbox(a, "order_cancelled").filter((m) => m.to_address === b.email).length, 0);
  // One export per member per window (owner's rate limit, unchanged): the
  // first export row is cleared so B can export again in the same test.
  a.db.raw.prepare("DELETE FROM data_exports WHERE account_id = ?").run(b.account);
  const eb1 = await exportOf(b);
  assert.deepEqual(eb1.json.orders.map((o) => o.ref), [bRef]);
  assert.deepEqual(eb1.json.pieces.map((p) => p.id), [b.keptId]);
  assert.ok(!eb1.text.includes(aRef) && !eb1.text.includes(a.email));
  assert.deepEqual(a.db.q("PRAGMA foreign_key_check"), []);
});

test("#94 two members export in the same job run: nothing before a request; each manifest is schema-valid and holds only its own rows; proofs carry the promised hash fields only when approved; a re-download returns the same bytes; job logs carry no ids", async () => {
  const a = await memberWithEverything();
  const b = await otherMember(a);
  reauth(a);
  reauth(b);
  for (const u of [a, b]) {
    const none = await u.call("GET", "/v1/account/exports", { cookie: u.cookie, origin: null });
    assert.deepEqual(none.json.exports, [], "no export before a request");
  }
  const ra = await a.call("POST", "/v1/account/exports", { cookie: a.cookie });
  const rb = await b.call("POST", "/v1/account/exports", { cookie: b.cookie });
  assert.deepEqual([ra.status, rb.status], [202, 202]);
  // Both queued, one job run builds both.
  const job = await captureLogs(() => W.JOBS["* * * * *"].consumer_exports(a.env));
  const secrets = [a.account, b.account, a.email, b.email, a.keptId, b.keptId, a.orderId, b.orderId];
  for (const s of secrets) assert.ok(!job.lines.join("\n").includes(s), `job logs carry no ${s.slice(0, 4)}…`);

  const own = (u) => ({
    // Kept pieces with stored inputs (the builder's stand-in pieces have none).
    pieces: u.db.q("SELECT p.id FROM pieces p JOIN piece_inputs i ON i.piece_id = p.id WHERE p.account_id = ? AND p.status = 'kept' ORDER BY p.id", u.account).map((r) => r.id),
    proofs: u.db.q("SELECT id FROM proofs WHERE account_id = ? ORDER BY id", u.account).map((r) => r.id),
    orders: u.db.q("SELECT public_number p FROM orders WHERE account_id = ? ORDER BY 1", u.account).map((r) => r.p),
  });
  for (const [u, r, other] of [[a, ra, b], [b, rb, a]]) {
    const man = await u.call("GET", `/v1/account/exports/${r.json.id}/manifest`, { cookie: u.cookie, origin: null });
    assert.equal(man.status, 200, man.text);
    assert.deepEqual(validate(exportSchema, man.json), [], "real sections match the published schema");
    const mine = own(u);
    assert.deepEqual(man.json.pieces.map((p) => p.id).sort(), mine.pieces);
    assert.deepEqual(man.json.proofs.map((p) => p.id).sort(), mine.proofs);
    assert.deepEqual(man.json.orders.map((o) => o.ref).sort(), mine.orders);
    const theirs = own(other);
    for (const id of [...theirs.pieces, ...theirs.proofs, ...theirs.orders, other.email]) assert.ok(!man.text.includes(id), "nothing of the other member");
    for (const p of man.json.proofs) {
      // Hash fields are promised only for an approved proof (REL-308).
      if (p.approved) assert.ok(/^[0-9a-f]{64}$/.test(p.master_sha256) && typeof p.renderer_version === "string", JSON.stringify(p));
      else assert.deepEqual([p.master_sha256, p.renderer_version, p.file_n], [null, null, null]);
    }
    assert.doesNotMatch(man.text, /masters\/|previews\/|recipes\/|exports\//);
    // An interrupted download is simply asked for again: the same bytes.
    const n = man.json.files[0].n;
    const f1 = await u.call("GET", `/v1/account/exports/${r.json.id}/files/${n}`, { cookie: u.cookie, origin: null });
    const f2 = await u.call("GET", `/v1/account/exports/${r.json.id}/files/${n}`, { cookie: u.cookie, origin: null });
    assert.deepEqual([f1.status, f2.status], [200, 200]);
    assert.ok(f1.text.length > 0);
    assert.equal(f2.text, f1.text);
    // The other member cannot open it.
    const cross = await other.call("GET", `/v1/account/exports/${r.json.id}/manifest`, { cookie: other.cookie, origin: null });
    assert.equal(cross.status, 404);
  }
});
