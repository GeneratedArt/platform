// Synthetic commerce fixtures (REL-402 #57; reused by #58-#68).
// Every value is synthetic: fake account ids, the staging catalogue's
// SYN- SKUs, and addresses on reserved test streets. No real person.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { apiDir, D1Shim, applyMigrations } from "../../helpers/d1.mjs";
import { buildSql, TABLES } from "../../../scripts/catalog_apply.mjs";

export const CATALOG = JSON.parse(readFileSync(join(apiDir, "catalog", "catalog.staging.json"), "utf8"));
delete CATALOG._comment;
export const VARIANT_ID = CATALOG.variants[0].id;

import { PROOFS_SQL } from "../consumer/proofs_pieces.mjs";

export const ADDRESSES = {
  DE: { name: "Test Käuferin", line1: "Musterstraße 1", line2: "", city: "Berlin", region: "", postal_code: "10115", country: "DE" },
  GB: { name: "Test Buyer", line1: "1 Example Road", line2: "Flat 2", city: "London", region: "", postal_code: "SW1A 1AA", country: "GB" },
  US: { name: "Test Buyer", line1: "1 Example Ave", line2: "", city: "Springfield", region: "IL", postal_code: "62701", country: "US" },
  CH: { name: "Test Käufer", line1: "Beispielweg 3", line2: "", city: "Zürich", region: "", postal_code: "8001", country: "CH" },
};

// Consumer DB with the catalogue seeded and the proofs/pieces test tables.
/** The catalogue SQL for an older database: from before 0050 no region prices or rates per size, from before 0048 no sheet sizes. */
export const catalogSqlBefore0048 = (at) => catalogSqlBefore(48, at);
export function catalogSqlBefore(migration, at) {
  const without = (t, re) => ({ [t]: { ...TABLES[t], cols: TABLES[t].cols.filter((c) => !re.test(c)) } });
  return buildSql(CATALOG, at, { ...TABLES, ...(migration <= 48 ? without("variants", /^sheet_/) : {}), ...without("variant_regions", /^unit_amount/), ...without("shipping_rates", /^variant_id$/) }).join("\n");
}
export function commerceDb({ catalog = CATALOG, withProofs = true, at = 1_800_000_000 } = {}) {
  const db = applyMigrations(new D1Shim());
  db.raw.exec(buildSql(catalog, at).join("\n"));
  // The real pieces, master_renders, proofs and consent tables (REL-305,
  // REL-307, REL-308, REL-302) are in migrations-consumer on the assembled
  // tree; the stand-in SQL is only used where they are absent.
  const real = !!db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='proofs'").get();
  if (withProofs && !real) db.raw.exec(PROOFS_SQL);
  // withProofs:false means "the proof tables are absent": drop the real one.
  if (!withProofs && real) db.raw.exec("PRAGMA foreign_keys = OFF; DROP TABLE proofs; PRAGMA foreign_keys = ON;");
  return db;
}

const id = (p) => `${p}_${randomBytes(6).toString("hex")}`;

// Real-shaped rows for the REL-305/307/308 tables. An approved proof is
// immutable (trigger proofs_no_update_after_approval), so every fact the
// test needs is written at insert time.
function insertPiece(db, accountId, { status = "kept", sample = false, t }) {
  const piece = randomUUID(); // real piece ids are UUIDv4 (REL-305); the piece routes refuse anything else
  db.raw
    .prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
              VALUES (?, ?, ?, ?, 'flow', '1.0.0', 1, ?, ?, ?, ?)`)
    .run(piece, accountId, status, sample ? 1 : 0, id("idem"), t, status === "kept" ? t : null, t);
  // A kept piece always has its inputs row (REL-305); the piece routes read through it.
  db.raw
    .prepare(`INSERT INTO piece_inputs (piece_id, source_class, signal_kind, duration_band, coverage_band, point_count, kept_number, number_version, salt_version, recipe_key, ciphertext_sha256, key_version, created_at)
              VALUES (?, ?, 'heart_rate', '7–8 h', 'most', 120, 'GA-SYN-0001', 1, 1, ?, ?, 1, ?)`)
    .run(piece, sample ? "sample" : "import", `recipes/${piece}.bin`, "0".repeat(64), t);
  return piece;
}
function insertMaster(db, accountId, piece, { variantId, state = "ready", sha = MASTER_SHA, t }) {
  const master = id("mst");
  const ready = state === "ready";
  db.raw
    .prepare(`INSERT INTO master_renders (id, piece_id, account_id, variant_id, crop_json, crop_hash, engine_version, width_px, height_px, format, state, r2_key, sha256, bytes, renderer_version, created_at)
              VALUES (?, ?, ?, ?, '{"x":0,"y":0,"scale":1000}', ?, '1.0.0', 3600, 4800, 'png', ?, ?, ?, ?, 'synthetic-1', ?)`)
    .run(master, piece, accountId, variantId, "h".repeat(64), state, `masters/draft/${piece}/${master}.png`, ready ? sha : null, ready ? 1024 : null, t);
  return master;
}
function insertProof(db, accountId, piece, master, { variantId, approved, sha = MASTER_SHA, t }) {
  const proof = randomUUID(); // real proof ids are UUIDv4 too
  db.raw
    .prepare(`INSERT INTO proofs (id, piece_id, account_id, variant_id, version, crop_json, crop_hash, engine_version, master_id, master_key, master_sha256, renderer_version, ack_text_version, approved_at, created_at)
              VALUES (?, ?, ?, ?, 1, '{"x":0,"y":0,"scale":1000}', ?, '1.0.0', ?, ?, ?, 'synthetic-1', ?, ?, ?)`)
    .run(proof, piece, accountId, variantId, id("crop"), master, `masters/draft/${piece}/${master}.png`, sha, approved ? "proof-ack-v1" : null, approved ? t : null, t);
  return proof;
}

export function seedProof(db, accountId, { approved = true, sample = false, status = "kept", variantId = VARIANT_ID } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const piece = insertPiece(db, accountId, { status, sample, t });
  const master = insertMaster(db, accountId, piece, { variantId, t });
  const proof = insertProof(db, accountId, piece, master, { variantId, approved, t });
  return { pieceId: piece, proofId: proof };
}

// A stored quote row, priced from the staging catalogue (DE: 1234 + 111).
// `expired: true` gives one whose expiry is already past: the "expired quote"
// fixture. Use with `insertQuoteRow`.
export function quoteRow(accountId, proofId, { country = "DE", expired = false, state = "open", now = Math.floor(Date.now() / 1000), ...over } = {}) {
  const ship = ADDRESSES[country] ?? ADDRESSES.DE;
  return {
    id: "qt_" + randomBytes(16).toString("hex"),
    account_id: accountId,
    proof_id: proofId,
    piece_id: over.piece_id ?? "pc_fixture",
    variant_id: VARIANT_ID,
    region: "EU",
    supplier_sku: "SYN-GICLEE-30X40-EU",
    size_label: "30 × 40 cm",
    currency: "EUR",
    item_minor: 1234,
    shipping_minor: 111,
    shipping_method: "tracked",
    shipping_source: "table",
    tax_behavior: "inclusive",
    total_minor: 1345,
    delivery_days_min: 3,
    delivery_days_max: 6,
    supplier_quote_status: "ok",
    supplier_cost_json: JSON.stringify({ method: "Standard", items_minor: 500, shipping_minor: 300, currency: "EUR" }),
    ship_to_json: JSON.stringify(ship),
    country: ship.country,
    terms_version: "0.1.0-draft",
    state,
    idempotency_key: null,
    created_at: expired ? now - 3600 : now,
    expires_at: expired ? now - 60 : now + 1800,
    redeemed_at: null,
    redeemed_order_id: null,
    ...over,
  };
}

export function insertQuoteRow(db, row) {
  const cols = Object.keys(row);
  db.raw.prepare(`INSERT INTO quotes (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((k) => row[k]));
  return row;
}

// ── orders (REL-400 #58) ────────────────────────────────────────────────────
import { build } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

let commerceModules;
// Bundles the order/quote modules once, so tests share one copy.
export async function loadCommerce() {
  if (commerceModules) return commerceModules;
  const tmp = mkdtempSync(join(tmpdir(), "ga-commerce-"));
  const entry = join(tmp, "entry.ts");
  const src = (p) => JSON.stringify(join(apiDir, "src", p));
  writeFileSync(entry, ["orders/state", "db/orders", "db/quotes"].map((p) => `export * from ${src(p)};`).join("\n"));
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", target: "node20", outfile: join(tmp, "c.mjs"), logLevel: "silent" });
  commerceModules = await import(pathToFileURL(join(tmp, "c.mjs")).href);
  return commerceModules;
}

export function snapshotFor(quote, over = {}) {
  return {
    variant_id: quote.variant_id,
    product_title: "Giclée print",
    size_label: quote.size_label,
    supplier: "mock",
    supplier_sku: quote.supplier_sku,
    region: quote.region,
    currency: quote.currency,
    item_minor: quote.item_minor,
    shipping_minor: quote.shipping_minor,
    shipping_method: quote.shipping_method,
    tax_behavior: "inclusive",
    total_minor: quote.total_minor,
    delivery_days_min: quote.delivery_days_min,
    delivery_days_max: quote.delivery_days_max,
    proof_id: quote.proof_id,
    proof_version: 1,
    crop_json: JSON.stringify({ x: 0, y: 0, w: 1, h: 1 }),
    master_id: "mst_synthetic",
    master_key: "masters/synthetic.png",
    ordered_master_key: "ordered/synthetic.png",
    master_sha256: "0".repeat(64),
    master_width_px: 3600,
    master_height_px: 4800,
    master_format: "png",
    renderer_version: "synthetic-1",
    engine_version: "synthetic-1",
    ship_to_json: quote.ship_to_json,
    contact_email: "buyer@example.test",
    terms_version: quote.terms_version,
    terms_text_sha256: "1".repeat(64),
    print_consent_event_id: "cev_synthetic",
    supplier_cost_json: quote.supplier_cost_json,
    ...over,
  };
}

// An unpaid order over a fresh quote. Returns {orderId, quoteId, ...}.
export async function seedOrder(db, accountId, { now = Math.floor(Date.now() / 1000), snapshot = {}, quote = {} } = {}) {
  const C = await loadCommerce();
  const q = insertQuoteRow(db, quoteRow(accountId, `pf_${randomBytes(4).toString("hex")}`, { now, ...quote }));
  const orderId = C.newId("ord");
  // A test may stop at a migration from before order lines (0051).
  const lines = db.raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'order_lines'").get();
  await db.batch(
    C.createOrderStatements(db, {
      ...(lines ? {} : { lines: [] }),
      id: orderId,
      publicNumber: C.newPublicNumber(),
      accountId,
      pieceId: q.piece_id,
      quoteId: q.id,
      clientIdempotencyKey: `cik_${randomBytes(6).toString("hex")}`,
      snapshot: snapshotFor(q, snapshot),
      now,
    }),
  );
  return { orderId, quoteId: q.id, quote: q };
}

// Moves an order along legal transitions (BFS over TRANSITIONS) to `target`.
export async function driveTo(db, orderId, target, { captured = 1345 } = {}) {
  const C = await loadCommerce();
  const path = pathTo(C.TRANSITIONS, "awaiting_payment", target);
  if (!path) throw new Error(`unreachable ${target}`);
  db.raw.prepare("UPDATE orders SET captured_minor = ? WHERE id = ?").run(captured, orderId);
  for (const to of path) {
    const o = db.raw.prepare("SELECT status, version FROM orders WHERE id = ?").get(orderId);
    await db.batch(C.transitionStatements(db, { orderId, from: o.status, to, version: o.version, actor: { kind: "system" }, now: Math.floor(Date.now() / 1000) }));
  }
  return path;
}

export function pathTo(transitions, from, target) {
  if (from === target) return [];
  const prev = new Map([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const s = queue.shift();
    for (const t of transitions) {
      if (t.from !== s || prev.has(t.to)) continue;
      prev.set(t.to, s);
      if (t.to === target) {
        const out = [];
        for (let x = target; x !== from; x = prev.get(x)) out.unshift(x);
        return out;
      }
      queue.push(t.to);
    }
  }
  return null;
}

// ── checkout (REL-403 #59) ─────────────────────────────────────────────────
let commerceWorker;
// The real Worker plus handles on its in-isolate fakes (one bundle, so the
// test scripts the same fake instances the routes use).
export async function loadCommerceWorker() {
  if (commerceWorker) return commerceWorker;
  const tmp = mkdtempSync(join(tmpdir(), "ga-cworker-"));
  const entry = join(tmp, "entry.ts");
  const src = (p) => JSON.stringify(join(apiDir, "src", p));
  writeFileSync(
    entry,
    `export { default } from ${src("index")};
export { mockSupplier, resetMockSupplier } from ${src("suppliers/index")};
export { MockSupplier } from ${src("suppliers/mock")};
export { SupplierError } from ${src("suppliers/types")};
export { fakePayments, resetFakePayments } from ${src("payments/index")};
export { FakePayments } from ${src("payments/fake")};
export { PaymentError } from ${src("payments/types")};
export { submitJob, refreshJob, SubmitError, STAGE_RANK } from ${src("suppliers/jobs")};
export { jobTokens, deriveToken, tokenHash } from ${src("suppliers/tokens")};
export { buildOrderPayload, PAYLOAD_KEYS } from ${src("suppliers/payload")};
export { tick } from ${src("orders/driver.inline")};
export { advanceOrderStatus } from ${src("orders/status")};
export { startOrderWorkflow, recordFulfilment, WorkflowStartError } from ${src("orders/start")};
export * as steps from ${src("orders/steps")};
export { renderOrderShipped } from ${src("orders/notify")};
export { registerOrderMailer } from ${src("orders/mailer")};
export { mintStatusLink, attachOrderGrant } from ${src("orders/links")};
export { buildReceipt, receiptText, sendReceiptMail, drainReceiptMail } from ${src("orders/receipt")};
export { orderReceipt } from ${src("orders/templates/order_receipt")};
export { requestRefund, executeRefund, applyRefundEvent, settleOrder, RefundError } from ${src("orders/refunds")};
export { applyDisputeEvent } from ${src("orders/disputes")};
export { REFUND_FAILED_OPEN_SQL } from ${src("db/orders")};
export { runSweeper, pruneSweeperRuns, sweepConfig } from ${src("orders/sweeper")};
export { requestCancel, settleCancellation, settleOpenCancellations } from ${src("orders/cancel")};
export { autoRefund, onJobFailed, sweepFailedJobs } from ${src("orders/failsafe")};
export { orderCancelled } from ${src("orders/templates/order_cancelled")};
export { openAttention, expireAttention, resubmit, createReprintJob } from ${src("orders/attention")};
export { eraseOrderContact, eraseContactStatements, unlinkErasedOrders, isErasedShipTo, ERASED_RETAINS, UNLINKED_ACCOUNT } from ${src("orders/contact")};
export { mockDatapoints } from ${src("analytics/sinks")};
export { resetAccessKeyCache } from ${src("admin/access")};
export { runLedgerMatch, checkLedgerStale } from ${src("jobs/ledgerMatch")};
export { mockAlerts } from ${src("lib/alerts")};
export { sendMail } from ${src("mail/index")};
export { drainOutbox, notificationStatement } from ${src("notify/outbox")};
export { renderNotice } from ${src("notify/templates")};
export { NOTICE_TEMPLATE_DEFS } from ${src("notify/templateDefs")};
export { cleanPhoto, readCapped, MAX_PHOTO_BYTES } from ${src("support/photos")};
export { purgeSupportPhotos } from ${src("support/purge")};
export { supportDeletionParticipant } from ${src("support/deletion")};
export { drainSupportMail } from ${src("support/handlers")};
export { supportReceived } from ${src("support/template")};
export { newCertificateId, validCertificateId, lookupCertificateId, certificateIdVersion, clearTitlesStatement } from ${src("certificates/issue")};
export { JOBS, runScheduled } from ${src("cron")};
export { runOrderWorkflow, MAX_POLLS } from ${src("orders/workflow.run")};
export { recordErrors } from ${src("orders/workflow.errors")};
export { resetTestHooks, supplierQueue, hooksEnabled } from ${src("internal/testhooks")};
`,
  );
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outfile: join(tmp, "w.mjs"),
    logLevel: "silent",
    plugins: [
      {
        name: "stub-vendor",
        setup(b) {
          b.onResolve({ filter: /(^|\/)(p5|three)\.min\.js$/ }, (a) => ({ path: a.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `export default "";`, loader: "js" }));
          b.onResolve({ filter: /^cloudflare:workers$/ }, (a) => ({ path: a.path, namespace: "stub-cf" }));
          b.onLoad({ filter: /.*/, namespace: "stub-cf" }, () => ({ contents: `export class WorkflowEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }`, loader: "js" }));
        },
      },
    ],
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  commerceWorker = await import(pathToFileURL(join(tmp, "w.mjs")).href);
  return commerceWorker;
}

export const MASTER_SHA = "ab".repeat(32);

// A kept piece with a ready master, an approved proof over it and, unless
// told otherwise, a given print consent for the account.
export function seedOrderableProof(db, accountId, { consent = true, masterReady = true, sample = false, approved = true, variantId = VARIANT_ID, shaMismatch = false, masterSha = MASTER_SHA } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const piece = insertPiece(db, accountId, { sample, t });
  const master = insertMaster(db, accountId, piece, { variantId, state: masterReady ? "ready" : "rendering", sha: masterSha, t });
  const proof = insertProof(db, accountId, piece, master, { variantId, approved, sha: shaMismatch ? "cd".repeat(32) : masterSha, t });
  if (consent) giveConsent(db, accountId);
  return { pieceId: piece, proofId: proof, masterId: master };
}

export function giveConsent(db, accountId, type = "given") {
  const t = Math.floor(Date.now() / 1000);
  let p = db.raw.prepare("SELECT id FROM consent_principals WHERE account_id = ?").get(accountId)?.id;
  if (!p) {
    p = id("cp");
    db.raw.prepare("INSERT INTO consent_principals (id, account_id, created_at) VALUES (?, ?, ?)").run(p, accountId, t);
  }
  const e = id("cev");
  db.raw
    .prepare(`INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at)
              VALUES (?, ?, 'print_and_send_to_printer', ?, '0.1.0-draft', 'h', 'en', 1, '[]', '{}', ?)`)
    .run(e, p, type, t);
  return e;
}


// ── paid order with job 1 queued (REL-502b #62 onwards) ─────────────────────
import { createHmac } from "node:crypto";
import { R2Shim, sha256hex } from "./r2.mjs";
import { makeEnv, seedMember, seedSession } from "../../helpers/env.mjs";
import { caller } from "../../helpers/app.mjs";

export const WEBHOOK_SECRET = "whsec_test_fixture_0123456789";
export const TOKEN_KEY = "supplier-token-key-0123456789abcdef0123456789";
export const MASTER_BYTES = new TextEncoder().encode("\x89PNG synthetic master bytes for tests");

export function signWebhook(raw, secret = WEBHOOK_SECRET, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
}

let flowN = 0;
// Runs the real flow: quote -> order -> fake payment -> signed webhook.
// Puts the ordered master in the R2 shim unless `masterInBucket: false`.
// `deliver: false` completes the fake session but sends no webhook (the
// sweeper case, #64); `complete` is passed to the fake session.
export async function paidOrder({ env: over = {}, masterInBucket = true, masterAt = "ordered", ship = ADDRESSES.DE, deliver = true, complete = {}, catalog = CATALOG, variantId = VARIANT_ID } = {}) {
  const W = await loadCommerceWorker();
  const db = commerceDb({ catalog });
  const bucket = new R2Shim();
  const env = makeEnv({
    CONSUMER_DB: db, CONSUMER_BUCKET: bucket, SUPPLIER: "mock", PAYMENT_PROVIDER: "fake", CHECKOUT_ENABLED: "1",
    TERMS_VERSION: "0.1.0-draft", SITE_ORIGIN: "https://generatedart.com", STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    SUPPLIER_TOKEN_KEY: TOKEN_KEY, PUBLIC_API_BASE: "https://api.example.test", ...over,
  });
  const email = `p${++flowN}@example.test`;
  const account = seedMember(db, email);
  const s = seedSession(db, account);
  const call = caller(W.default, env);
  const proof = seedOrderableProof(db, account, { variantId, masterSha: sha256hex(MASTER_BYTES) });
  const q = await call("POST", "/v1/quotes", { cookie: s.cookie, body: { proof_id: proof.proofId, ship_to: ship } });
  if (q.status !== 201) throw new Error(q.text);
  const o = await call("POST", "/v1/orders", { cookie: s.cookie, body: { quote_id: q.json.quote.id }, headers: { "Idempotency-Key": `pf-${flowN}-0123456789abcdef` } });
  if (o.status !== 201) throw new Error(o.text);
  const orderId = o.json.order.id;
  const sid = db.raw.prepare("SELECT session_id FROM checkout_attempts WHERE order_id = ?").get(orderId).session_id;
  W.fakePayments().complete(sid, complete);
  const n = flowN;
  const deliverWebhook = async () => {
    const evt = JSON.stringify({ id: `evt_pf_${n}`, type: "checkout.session.completed", livemode: false, data: { object: { id: sid } } });
    const w = await call("POST", "/v1/webhooks/payments", { origin: null, body: evt, headers: { "Stripe-Signature": signWebhook(evt) } });
    if (w.status !== 200) throw new Error(w.text);
    return w;
  };
  if (!deliver) return { W, db, env, bucket, account, email, cookie: s.cookie, call, orderId, sid, deliverWebhook, proof };
  await deliverWebhook();
  const job = db.raw.prepare("SELECT * FROM production_jobs WHERE order_id = ?").get(orderId);
  const snap = db.raw.prepare("SELECT * FROM order_snapshots WHERE order_id = ?").get(orderId);
  if (masterInBucket) await bucket.put(masterAt === "draft" ? snap.master_key : snap.ordered_master_key, MASTER_BYTES, { httpMetadata: { contentType: "image/png" } });
  return { W, db, env, bucket, account, email, cookie: s.cookie, call, orderId, jobId: job.id, snap, proof, sid, deliverWebhook };
}
