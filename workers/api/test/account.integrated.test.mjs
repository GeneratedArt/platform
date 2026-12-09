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
import { loadCommerceWorker, paidOrder, seedOrder, seedProof, driveTo } from "./fixtures/commerce/builders.mjs";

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

test("delete with both participants: pieces go, the paid order is held for cancel, order records and the ordered master stay", async () => {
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
  assert.equal(t.db.raw.prepare("SELECT status FROM orders WHERE id = ?").get(t.orderId).status, "paid", "paid order is not cancelled by S06");
  assert.ok(lines.some((l) => l.includes("deletion_order_cancel_pending")), "paid order before production alerts the operator");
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
  const alertsBefore = lines.filter((l) => l.includes("deletion_order_cancel_pending")).length;
  assert.equal(alertsBefore, 1, "orders participant ran before the pieces failure");
  const eventsBefore = n(t, "SELECT COUNT(*) n FROM order_events");
  const ledgerBefore = n(t, "SELECT COUNT(*) n FROM deletion_ledger");

  const { lines: run1 } = await captureLogs(() => W.JOBS["0 4 * * *"].consumer_retention(t.env));
  const after = t.db.raw.prepare("SELECT state, last_error FROM deletion_requests").get();
  assert.notEqual(after.state, "failed", JSON.stringify(after));
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE account_id = ?", t.account), 0, "pieces removed on resume");
  assert.equal(n(t, "SELECT COUNT(*) n FROM order_events"), eventsBefore, "no order transition repeated");
  assert.ok(n(t, "SELECT COUNT(*) n FROM deletion_ledger") > ledgerBefore);
  assert.ok(run1.filter((l) => l.includes("deletion_order_cancel_pending")).length <= 1);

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

test("deleting during the hold: the paid order's master is secured to masters/ordered/ before the piece goes; production still runs", async () => {
  // The master is still only under masters/draft/ (hold not over yet).
  const t = await paidOrder({ env: ENV, masterAt: "draft" });
  const fulfil = () => t.db.raw.prepare("SELECT master_copied_at FROM job_fulfilment WHERE job_id = ?").get(t.jobId);
  assert.equal(fulfil()?.master_copied_at ?? null, null, "precondition: not copied yet");
  reauth(t);
  const r = await del(t);
  assert.equal(r.status, 202, r.text);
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
  assert.equal(await W.runOrderWorkflow(t.env, { order_id: t.orderId, job_id: t.jobId }, step), "delivered");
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
