// POST /v1/orders, POST /v1/orders/:id/checkout, GET /v1/orders/:id
// (REL-403 #59). The order and its snapshot are written in one batch that
// also redeems the quote; the hosted payment session is created after it,
// keyed checkout:{order_id}:{attempt_no}. A new attempt first expires the
// previous session and reads it back. Nothing here trusts the return URL:
// the return page reads GET /v1/orders/:id.
//
// Never logged: the session URL, the email, any address field, the secret
// key, provider bodies. Logged: order id, attempt number, error code.

import { saleTermsHash } from "./terms";
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { checkRateLimit } from "../lib/rateLimit";
import { effectiveState, findQuote, quoteLines, redeemQuoteStatement } from "../db/quotes";
import { emptyCartStatement } from "../db/cart";
import { orderLines, type OrderLineInput } from "../db/orderLines";
import {
  createOrderStatements,
  findOrder,
  findSnapshot,
  newId,
  newPublicNumber,
  type CheckoutAttemptRow,
  type OrderRow,
  type SnapshotRow,
} from "../db/orders";
import { orderEventStatements } from "./state";
import { loadOrderable, verifiedEmail, type Orderable } from "./orderable";
import { fulfilCheckout } from "./claim";
import { getPaymentClient } from "../payments";
import { PaymentError, type CheckoutSession, type PaymentClient } from "../payments/types";
import { maskPostalCode, type ShipTo } from "../quotes/address";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

const NOT_FOUND = { error: "not_found" } as const;
const NO_STORE = { "Cache-Control": "no-store" };
const IDEM_RE = /^[\x21-\x7e]{16,64}$/;
const ID_RE = /^[A-Za-z0-9_]{1,64}$/;
const BODY_KEYS = new Set(["quote_id", "confirm_duplicate"]);
const nowS = () => Math.floor(Date.now() / 1000);

export function sessionTtlSeconds(env: Env): number {
  const n = Number(env.CHECKOUT_SESSION_TTL_MIN);
  return (Number.isInteger(n) && n >= 30 && n <= 1440 ? n : 30) * 60;
}
// The provider wants an expiry at least 30 minutes away, so an attempt gets
// 10 minutes of retries on top of the session's lifetime.
const RETRY_S = 600;
function attemptExpiry(env: Env, a: { created_at: number }): number {
  return Math.min(a.created_at + sessionTtlSeconds(env) + RETRY_S, a.created_at + 86400);
}
export function payableSeconds(env: Env): number {
  const n = Number(env.ORDER_PAYABLE_HOURS);
  return (Number.isInteger(n) && n >= 1 && n <= 168 ? n : 24) * 3600;
}

const log = commerceLog;

async function currentAttempt(db: D1Database, orderId: string): Promise<CheckoutAttemptRow | null> {
  return db.prepare(`SELECT * FROM checkout_attempts WHERE order_id = ? ORDER BY attempt_no DESC LIMIT 1`).bind(orderId).first<CheckoutAttemptRow>();
}

async function taxCodeFor(db: D1Database, variantId: string): Promise<string | null> {
  const r = await db.prepare(`SELECT p.tax_code FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`).bind(variantId).first<{ tax_code: string }>();
  return r?.tax_code ?? null;
}

// Opens (or re-opens with the same key) the provider session for an attempt
// in `creating`, then records it as open. Throws PaymentError on failure,
// leaving the attempt in `creating` so a retry reuses the same key.
async function openSession(env: Env, db: D1Database, client: PaymentClient, order: OrderRow, snap: SnapshotRow, attempt: CheckoutAttemptRow, forBuyer = true): Promise<CheckoutSession> {
  const ship = JSON.parse(snap.ship_to_json) as ShipTo;
  const now = nowS();
  const lines = await orderLines(db, order.id);
  const items = await Promise.all(
    lines.map(async (l) => ({ unitAmountMinor: l.unit_amount_minor, productName: `${l.product_title}, ${l.size_label}`, taxCode: await taxCodeFor(db, l.variant_id), quantity: l.quantity })),
  );
  const { quantity, ...first } = items[0];
  const session = await client.createCheckoutSession({
    idempotencyKey: attempt.idempotency_key,
    orderId: order.id,
    attemptNo: attempt.attempt_no,
    currency: snap.currency,
    ...first,
    ...(quantity > 1 ? { quantity } : {}),
    ...(items.length > 1 ? { moreItems: items.slice(1) } : {}),
    shippingAmountMinor: snap.shipping_minor,
    shippingLabel: "Tracked delivery",
    deliveryDays: { min: snap.delivery_days_min, max: snap.delivery_days_max },
    country: ship.country,
    customerEmail: snap.contact_email ?? "",
    // From the attempt, not the clock: a retry under the same key must carry
    // the same parameters, or the provider refuses it.
    expiresAt: attemptExpiry(env, attempt),
    successUrl: `${env.SITE_ORIGIN}/checkout/return/?o=${order.id}`,
    cancelUrl: `${env.SITE_ORIGIN}/checkout/return/?o=${order.id}`,
  });
  const fresh = (await findOrder(db, order.id))!;
  const [opened] = await db.batch([
    db
      .prepare(`UPDATE checkout_attempts SET status = 'open', session_id = ?, expires_at = ? WHERE id = ? AND status = 'creating'`)
      .bind(session.id, session.expiresAt, attempt.id),
    ...orderEventStatements(db, {
      orderId: order.id,
      version: fresh.version,
      kind: "attempt_opened",
      actor: { kind: "customer" },
      detail: { attempt_no: attempt.attempt_no, provider: client.name },
      now,
    }),
  ]);
  if (forBuyer && opened.meta.changes === 1) await checkoutStarted(env, db, attempt, snap);
  return session;
}

function closedGate(env: Env): Response | null {
  if (env.CHECKOUT_ENABLED !== "1" || !env.SITE_ORIGIN || !(env.TERMS_VERSION ?? "").trim()) {
    return Response.json({ error: "checkout_closed" }, { status: 503 });
  }
  return null;
}

function orderSummary(o: OrderRow) {
  return { id: o.id, public_number: o.public_number, status: o.status, total_minor: o.total_minor, currency: o.currency };
}

export async function createOrderHandler(c: Ctx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const consumer = c.get("consumer")!;
  const closed = closedGate(env);
  if (closed) return closed;

  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `order:${consumer.accountId}`, limit: 10, windowSeconds: 60 });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429);

  const key = c.req.header("idempotency-key");
  if (!key || !IDEM_RE.test(key)) return c.json({ error: "idempotency_key_required" }, 400);

  let body: Record<string, unknown>;
  try {
    const raw = await c.req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error: "invalid_body" }, 400);
    body = raw as Record<string, unknown>;
  } catch {
    return c.json({ error: "invalid_body" }, 400);
  }
  for (const k of Object.keys(body)) if (!BODY_KEYS.has(k)) return c.json({ error: "unknown_field", field: k }, 400);
  const quoteId = body.quote_id;
  if (typeof quoteId !== "string" || !ID_RE.test(quoteId)) return c.json({ error: "invalid_quote_id" }, 400);
  if (body.confirm_duplicate !== undefined && typeof body.confirm_duplicate !== "boolean") return c.json({ error: "invalid_body" }, 400);
  const confirmDuplicate = body.confirm_duplicate === true;

  const email = await verifiedEmail(db, consumer.accountId);
  if (!email) return c.json({ error: "email_verification_required" }, 403);

  // Replay of the same key: the same order, and the same URL while open.
  const prior = await db
    .prepare(`SELECT * FROM orders WHERE account_id = ? AND client_idempotency_key = ?`)
    .bind(consumer.accountId, key)
    .first<OrderRow>();
  if (prior) return resumeExisting(c, prior, 200);

  const quote = await findQuote(db, quoteId);
  if (!quote || quote.account_id !== consumer.accountId) return c.json(NOT_FOUND, 404);
  const now = nowS();
  if (quote.state === "redeemed") {
    // Two tabs: the quote already became an order for this account.
    const winner = quote.redeemed_order_id ? await findOrder(db, quote.redeemed_order_id) : null;
    if (winner && winner.account_id === consumer.accountId) return resumeExisting(c, winner, 200);
    return c.json({ error: "quote_already_used" }, 409);
  }
  if (effectiveState(quote, now) !== "open" || quote.terms_version !== env.TERMS_VERSION!.trim()) {
    return c.json({ error: "quote_expired" }, 409);
  }

  const orderId = newId("ord");
  const attemptId = newId("ca");
  const bought = await quoteLines(db, quote);
  const lines: OrderLineInput[] = [];
  let o!: Orderable, master!: NonNullable<Orderable["master"]>; // the first line's, for the order's header
  for (const l of bought) {
    const orderable = await loadOrderable(db, consumer.accountId, l.proof_id);
    if (orderable.status === "unavailable") return c.json({ error: "checkout_closed" }, 503);
    if (orderable.status === "not_found") return c.json(NOT_FOUND, 404);
    const v = orderable.value;
    if (v.is_sample) return c.json({ error: "sample_not_printable" }, 409);
    if (!v.approved) return c.json(NOT_FOUND, 404);
    if (!v.print_consent_event_id) return c.json({ error: "consent_required" }, 403);
    if (!v.master) return c.json({ error: "master_unavailable" }, 409);
    const product = await db.prepare(`SELECT p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`).bind(l.variant_id).first<{ name: string }>();
    if (!lines.length) [o, master] = [v, v.master];
    lines.push({
      proof_id: v.proof_id,
      piece_id: v.piece_id,
      variant_id: l.variant_id,
      product_title: product?.name ?? "Print",
      size_label: l.size_label,
      supplier_sku: l.supplier_sku,
      quantity: l.quantity,
      unit_amount_minor: l.unit_amount_minor,
      currency: quote.currency,
      proof_version: v.proof_version,
      crop_json: v.crop_json,
      master_id: v.master.id,
      master_key: v.master.key,
      // Key the ordered copy will live under; the copy itself is made by the
      // workflow before submission (#62/#63), which checks the hash.
      ordered_master_key: `masters/ordered/${orderId}/${v.master.sha256}.${v.master.format}`,
      master_sha256: v.master.sha256,
    });
  }

  // Orders of this account that already hold one of these prints.
  const ordersWith = async () =>
    (
      await db
        .prepare(
          `SELECT DISTINCT o.id, o.status, o.captured_minor, o.created_at FROM orders o JOIN order_lines l ON l.order_id = o.id
            WHERE o.account_id = ? AND l.proof_id IN (${bought.map(() => "?").join(", ")}) ORDER BY o.created_at DESC`,
        )
        .bind(consumer.accountId, ...bought.map((l) => l.proof_id))
        .all<{ id: string; status: string; captured_minor: number }>()
    ).results;
  const existing = await ordersWith();
  const open = existing.find((r) => r.status === "awaiting_payment");
  if (open) return c.json({ error: "open_order_exists", order_id: open.id }, 409);
  const paid = existing.find((r) => r.captured_minor > 0 || !["awaiting_payment", "cancelled"].includes(r.status));
  if (paid && !confirmDuplicate) return c.json({ error: "paid_order_exists", order_id: paid.id }, 409);

  const prints = lines.reduce((n, l) => n + l.quantity, 0);
  const snapshot = {
    // For more than one print the header is a summary: "3 prints, 30 × 40 cm".
    // Mails, lists and the operator's view show it; the lines are what counts.
    variant_id: lines[0].variant_id,
    product_title: prints > 1 ? `${prints} prints` : lines[0].product_title,
    size_label: [...new Set(lines.map((l) => l.size_label))].join(", "),
    supplier: (env.SUPPLIER ?? "unset").trim() || "unset",
    supplier_sku: lines[0].supplier_sku,
    region: quote.region,
    currency: quote.currency,
    item_minor: quote.item_minor,
    shipping_minor: quote.shipping_minor,
    shipping_method: quote.shipping_method,
    tax_behavior: "inclusive" as const,
    total_minor: quote.total_minor,
    delivery_days_min: quote.delivery_days_min,
    delivery_days_max: quote.delivery_days_max,
    proof_id: o.proof_id,
    proof_version: o.proof_version,
    crop_json: o.crop_json,
    master_id: master.id,
    master_key: master.key,
    ordered_master_key: lines[0].ordered_master_key,
    master_sha256: master.sha256,
    master_width_px: master.width_px,
    master_height_px: master.height_px,
    master_format: master.format,
    renderer_version: master.renderer_version,
    engine_version: o.engine_version,
    ship_to_json: quote.ship_to_json ?? "{}",
    contact_email: email,
    terms_version: quote.terms_version,
    terms_text_sha256: saleTermsHash(env),
    print_consent_event_id: o.print_consent_event_id,
    supplier_cost_json: quote.supplier_cost_json,
  };
  if (!quote.ship_to_json) return c.json({ error: "quote_expired" }, 409);

  try {
    await db.batch([
      redeemQuoteStatement(db, { quoteId: quote.id, accountId: consumer.accountId, orderId, now }),
      ...createOrderStatements(db, {
        id: orderId,
        publicNumber: newPublicNumber(),
        accountId: consumer.accountId,
        pieceId: o.piece_id,
        quoteId: quote.id,
        clientIdempotencyKey: key,
        snapshot,
        lines,
        now,
        requireRedeemedQuote: true,
        currentAttemptNo: 1,
      }),
      db
        .prepare(
          `INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, idempotency_key, status, created_at)
           VALUES (?, ?, 1, ?, ?, 'creating', ?)`,
        )
        .bind(attemptId, orderId, (env.PAYMENT_PROVIDER ?? "").trim() || "unset", `checkout:${orderId}:1`, now),
      ...(quote.cart_hash ? [emptyCartStatement(db, consumer.accountId)] : []),
    ]);
  } catch (e) {
    // Lost a race: same key (UNIQUE account+key) or same quote. Answer with
    // the winner when it belongs to this account.
    const again =
      (await db.prepare(`SELECT * FROM orders WHERE account_id = ? AND client_idempotency_key = ?`).bind(consumer.accountId, key).first<OrderRow>()) ??
      (await db.prepare(`SELECT * FROM orders WHERE quote_id = ? AND account_id = ?`).bind(quote.id, consumer.accountId).first<OrderRow>());
    if (again) return resumeExisting(c, again, 200);
    const q2 = await findQuote(db, quote.id);
    if (q2 && effectiveState(q2, nowS()) !== "open") return c.json({ error: q2.state === "redeemed" ? "quote_already_used" : "quote_expired" }, 409);
    // Still open: the cart is not what was quoted, or another tab has just
    // ordered one of these prints.
    const other = (await ordersWith()).find((r) => r.status === "awaiting_payment");
    if (other) return c.json({ error: "open_order_exists", order_id: other.id }, 409);
    if (quote.cart_hash) return c.json({ error: "cart_changed" }, 409);
    throw e;
  }
  const order = (await findOrder(db, orderId))!;
  return resumeExisting(c, order, 201);
}

// Answers with the order and the URL of its open attempt, opening the
// session for an attempt still in `creating` (first create, or a create
// whose outcome was unknown: same provider key).
async function resumeExisting(c: Ctx, order: OrderRow, status: 200 | 201) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const attempt = await currentAttempt(db, order.id);
  if (order.status !== "awaiting_payment" || !attempt) return c.json({ order: orderSummary(order), checkout: null }, status, NO_STORE);
  let client: PaymentClient;
  try {
    client = getPaymentClient(env);
  } catch {
    log("order_payment_unconfigured", { order_id: order.id });
    return c.json({ error: "payment_provider_unavailable", order_id: order.id }, 502);
  }
  try {
    if (attempt.status === "creating") {
      const s = await openCreating(env, db, client, order, attempt);
      return c.json({ order: orderSummary(order), checkout: { url: s.url, expires_at: s.expiresAt } }, status, NO_STORE);
    }
    if (attempt.status === "open" && attempt.session_id) {
      const s = await client.retrieveSession(attempt.session_id);
      if (s.status === "open") return c.json({ order: orderSummary(order), checkout: { url: s.url, expires_at: s.expiresAt } }, status, NO_STORE);
    }
  } catch (e) {
    if (e instanceof PaymentError) {
      log("order_payment_error", { order_id: order.id, attempt_no: attempt.attempt_no, code: e.code, status: e.status });
      return c.json({ error: "payment_provider_unavailable", order_id: order.id }, 502);
    }
    if (!(e instanceof NotPayable)) throw e;
    order = (await findOrder(db, order.id))!;
  }
  return c.json({ order: orderSummary(order), checkout: null }, status, NO_STORE);
}

class NotPayable extends Error {}

// Attempt n is closed: mark it expired and open attempt n+1 in one batch.
async function openNextAttempt(env: Env, db: D1Database, client: PaymentClient, order: OrderRow, attempt: CheckoutAttemptRow): Promise<CheckoutSession> {
  const now = nowS();
  const fresh = (await findOrder(db, order.id))!;
  if (fresh.status !== "awaiting_payment") throw new NotPayable(); // cancelled in another tab: no new page for it
  const next = attempt.attempt_no + 1;
  const nextId = newId("ca");
  await db.batch([
    db.prepare(`UPDATE checkout_attempts SET status = 'expired', closed_at = ? WHERE id = ? AND status IN ('creating', 'open', 'expired')`).bind(now, attempt.id),
    ...orderEventStatements(db, {
      orderId: order.id,
      version: fresh.version,
      kind: "attempt_closed",
      actor: { kind: "customer" },
      detail: { attempt_no: attempt.attempt_no, status: "expired" },
      now,
      set: { current_attempt_no: next },
    }),
    db
      .prepare(`INSERT INTO checkout_attempts (id, order_id, attempt_no, provider, idempotency_key, status, created_at) VALUES (?, ?, ?, ?, ?, 'creating', ?)`)
      .bind(nextId, order.id, next, client.name, `checkout:${order.id}:${next}`, now),
  ]).catch(async (e) => {
    throw (await findOrder(db, order.id))!.status === "awaiting_payment" ? e : new NotPayable();
  });
  const created = (await currentAttempt(db, order.id))!;
  return openSession(env, db, client, (await findOrder(db, order.id))!, (await findSnapshot(db, order.id))!, created);
}

// Opens the session of an attempt still in `creating`: the first create, or a
// retry of one whose answer was lost. Past the retry window the provider
// refuses the old expiry, which also proves that it holds no session for this
// key; then, or when the session it held has run out, the next attempt opens.
async function openCreating(env: Env, db: D1Database, client: PaymentClient, order: OrderRow, attempt: CheckoutAttemptRow): Promise<CheckoutSession> {
  const snap = (await findSnapshot(db, order.id))!;
  try {
    const s = await openSession(env, db, client, order, snap, attempt);
    if (s.expiresAt > nowS()) return s;
  } catch (e) {
    if (!(e instanceof PaymentError && e.code === "invalid_request" && attempt.created_at + RETRY_S <= nowS())) throw e;
  }
  return openNextAttempt(env, db, client, order, attempt);
}

/** Before a cancel: a page whose id never arrived is asked for again under its
 *  own key, so that it can be closed by id. True when the attempt has moved on. */
export async function settleCreating(env: Env, order: OrderRow): Promise<boolean> {
  const db = env.CONSUMER_DB!;
  const attempt = await currentAttempt(db, order.id);
  if (attempt?.status !== "creating" || closedGate(env)) return false;
  try {
    await openSession(env, db, getPaymentClient(env), order, (await findSnapshot(db, order.id))!, attempt, false);
  } catch (e) {
    if (!(e instanceof PaymentError && e.code === "invalid_request" && attempt.created_at + RETRY_S <= nowS())) throw e;
    // As in openCreating: the provider holds no page for this key.
    await db.prepare(`UPDATE checkout_attempts SET status = 'expired', closed_at = ? WHERE id = ? AND status = 'creating'`).bind(nowS(), attempt.id).run();
  }
  return true;
}

/** Why an order cannot be paid now. */
const unpayable = (o: OrderRow) => ({ error: o.paid_at === null && ["awaiting_payment", "cancelled"].includes(o.status) ? "not_payable" : "already_paid" });

async function ownedOrder(c: Ctx): Promise<OrderRow | null> {
  const id = c.req.param("id") ?? "";
  if (!/^ord_[0-9a-f]{32}$/.test(id)) return null;
  const o = await findOrder(c.env.CONSUMER_DB!, id);
  return o && o.account_id === c.get("consumer")!.accountId ? o : null;
}

export async function resumeCheckoutHandler(c: Ctx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const closed = closedGate(env);
  if (closed) return closed;
  const order = await ownedOrder(c);
  if (!order) return c.json(NOT_FOUND, 404);
  const now = nowS();
  if (order.status !== "awaiting_payment" || order.created_at + payableSeconds(env) <= now) return c.json(unpayable(order), 409);
  const attempt = await currentAttempt(db, order.id);
  if (!attempt) return c.json({ error: "not_payable" }, 409);

  let client: PaymentClient;
  try {
    client = getPaymentClient(env);
  } catch {
    return c.json({ error: "payment_provider_unavailable", order_id: order.id }, 502);
  }
  try {
    if (attempt.status === "creating") {
      const s = await openCreating(env, db, client, order, attempt);
      return c.json({ checkout: { url: s.url, expires_at: s.expiresAt } }, 200, NO_STORE);
    }
    if (attempt.status === "open" && attempt.session_id) {
      const cur = await client.retrieveSession(attempt.session_id);
      if (cur.status === "open" && cur.expiresAt > now + 60) return c.json({ checkout: { url: cur.url, expires_at: cur.expiresAt } }, 200, NO_STORE);
      // Expire, then read back: a session paid in the meantime must not get a second attempt.
      try {
        await client.expireSession(attempt.session_id);
      } catch (e) {
        if (!(e instanceof PaymentError && e.code === "invalid_request")) throw e;
      }
      const back = await client.retrieveSession(attempt.session_id);
      if (back.status === "complete") {
        await fulfilCheckout(env, db, back, "resume");
        return c.json({ error: "already_paid" }, 409);
      }
      if (back.status !== "expired") return c.json({ error: "payment_provider_unavailable", order_id: order.id }, 502);
    }
    const s = await openNextAttempt(env, db, client, order, attempt);
    return c.json({ checkout: { url: s.url, expires_at: s.expiresAt } }, 200, NO_STORE);
  } catch (e) {
    if (e instanceof PaymentError) {
      log("order_payment_error", { order_id: order.id, attempt_no: attempt.attempt_no, code: e.code, status: e.status });
      return c.json({ error: "payment_provider_unavailable", order_id: order.id }, 502);
    }
    if (e instanceof NotPayable) return c.json(unpayable((await findOrder(db, order.id))!), 409);
    throw e;
  }
}

/** `checking`: a refresh was asked for and the provider's answer is not known. */
export type DisplayState = "paid" | "pending" | "declined" | "expired" | "abandoned" | "checking" | null;

// The answer of the last provider read, for a refresh inside the 5 s limit
// (a reload, a second tab, "Check now"). A state name and a time only.
const LAST_READ_MAX_AGE_S = 10;
type ReadState = "pending" | "declined" | "expired" | "abandoned";
const lastReadKey = (attemptId: string) => `order_read:${attemptId}`;
async function lastRead(env: Env, attemptId: string, now: number): Promise<ReadState | null> {
  try {
    const raw = await env.RATE_LIMIT.get(lastReadKey(attemptId));
    const v = raw ? (JSON.parse(raw) as { state: ReadState; at: number }) : null;
    return v && now - v.at <= LAST_READ_MAX_AGE_S ? v.state : null;
  } catch {
    return null;
  }
}
async function rememberRead(env: Env, attemptId: string, state: ReadState, now: number): Promise<void> {
  try {
    await env.RATE_LIMIT.put(lastReadKey(attemptId), JSON.stringify({ state, at: now }), { expirationTtl: 60 });
  } catch { /* only a cache: the next refresh answers `checking` */ }
}

export async function getOrderHandler(c: Ctx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  // Access is checked by requireOrderAccess (#65): owner, order grant or
  // status-link cookie. Only the owner may resume payment.
  const access = (c as unknown as { get(k: "orderAccess"): { orderId: string; via: string } }).get("orderAccess");
  let order = await findOrder(db, access.orderId);
  if (!order) return c.json(NOT_FOUND, 404, NO_STORE);
  const isOwner = access.via === "owner";
  const snap = (await findSnapshot(db, order.id))!;
  const attempt = await currentAttempt(db, order.id);
  const now = nowS();

  let display: DisplayState = null;
  if (order.status !== "awaiting_payment") {
    display = order.status === "paid_unfulfillable" ? null : "paid";
  } else if (attempt) {
    let session: CheckoutSession | null = null;
    const asked = c.req.query("refresh") === "1" && attempt.session_id !== null;
    if (asked) {
      const rl = await checkRateLimit(env.RATE_LIMIT, { key: `order_refresh:${order.id}`, limit: 1, windowSeconds: 5 });
      if (rl.ok) {
        try {
          session = await getPaymentClient(env).retrieveSession(attempt.session_id!);
          if (session.status === "complete" && session.paymentStatus === "paid") {
            await fulfilCheckout(env, db, session, "return_refresh");
            order = (await findOrder(db, order.id))!;
          }
        } catch (e) {
          if (!(e instanceof PaymentError)) throw e;
          log("order_refresh_error", { order_id: order.id, code: e.code });
        }
      }
    }
    if (order.status !== "awaiting_payment") display = "paid";
    else if (session?.status === "complete") display = "pending";
    else if (attempt.status === "expired" || session?.status === "expired" || (attempt.expires_at !== null && attempt.expires_at <= now)) display = "expired";
    else if (session?.lastPaymentError) display = "declined";
    else if (asked && !session) display = (await lastRead(env, attempt.id, now)) ?? "checking";
    else display = "abandoned";
    if (session && display !== "paid") {
      await rememberRead(env, attempt.id, display as ReadState, now);
      if (display === "pending" || display === "declined" || display === "abandoned") await readResult(env, attempt.id, display);
    }
  }
  const payUntil = order.created_at + payableSeconds(env);
  const payable = isOwner && order.status === "awaiting_payment" && payUntil > now;
  if (display === "expired" && !payable) display = null;
  if (order.status === "cancelled" && order.paid_at === null) display = null; // closed before any payment
  const ship = JSON.parse(snap.ship_to_json) as ShipTo;
  // REL-410 (#61): refund states and a neutral review flag; never a
  // provider id, reason code or dispute detail.
  const refundRows = await db
    .prepare(`SELECT payment_intent_id AS pi, amount_minor, state, created_at, order_line_id FROM refunds WHERE order_id = ? AND state <> 'cancelled' ORDER BY created_at, rowid`)
    .bind(order.id)
    .all<{ pi: string; amount_minor: number; state: string; created_at: number; order_line_id: string | null }>();
  const refunds = (refundRows.results ?? []).map((r) => ({
    amount_minor: r.amount_minor,
    state: (r.state === "succeeded" ? "done" : r.state === "failed" ? "failed" : "pending") as "done" | "failed" | "pending",
    created_at: r.created_at,
    // The order was paid more than once, and this returns a payment that is not the one it goes on with.
    ...(order.payment_intent_id !== null && r.pi !== order.payment_intent_id ? { second_payment: true as const } : {}),
  }));
  const lines = await orderLines(db, order.id);
  // Only the owner sees the paper, the piece's id and until when the order can be paid.
  const papers = new Map<string, string>();
  if (isOwner) {
    const r = await db.prepare(`SELECT DISTINCT v.id, v.paper FROM order_lines l JOIN variants v ON v.id = l.variant_id WHERE l.order_id = ?`).bind(order.id).all<{ id: string; paper: string }>();
    for (const v of r.results ?? []) papers.set(v.id, v.paper);
  }
  const lineRefund = (id: string) => {
    const r = (refundRows.results ?? []).find((x) => x.order_line_id === id && x.state !== "failed");
    return r ? { refund: r.state === "succeeded" ? ("done" as const) : ("pending" as const) } : {};
  };
  const underReview = (order.status === "disputed" && order.dispute_outcome === null) || (await hasOpenDispute(db, order.id));
  // #66: only the owner (a member session) may cancel; others see the state.
  const cx = await cancelView(env, order);
  if (!isOwner) cx.actions = { can_cancel: false, cancel_until: null };
  const attention = await attentionView(env, order.id); // #67
  // #68: timeline, shipments, delivery; the latest address revision (#67)
  // in full for the owner, city and country for any other reader.
  const issues = await issueSummary(env, order);
  const owed = await owedMinor(db, order);
  // The timeline has one refund step: the failed one while it is open, else what was made or is under way.
  // A second payment that goes back is no step of the order.
  const failedOpen = owed !== 0 && refunds.some((r) => r.state === "failed");
  const tl = await loadTimeline(env, order, { issues_open: issues.open_since, under_review: underReview, refunds: refunds.filter((r) => (failedOpen ? r.state === "failed" : r.state !== "failed" && !r.second_payment)), delivery_days: { min: snap.delivery_days_min ?? null, max: snap.delivery_days_max ?? null } });
  const rev = await db.prepare(`SELECT ship_to_json FROM order_addresses WHERE order_id = ? ORDER BY seq DESC LIMIT 1`).bind(order.id).first<{ ship_to_json: string }>();
  const cur = rev ? (JSON.parse(rev.ship_to_json) as ShipTo) : ship;
  const destination = isOwner
    ? { name: cur.name, city: cur.city, postal_code: cur.postal_code, country: cur.country }
    : { name: null, city: cur.city, postal_code: null, country: cur.country };
  const canFix = isOwner && attention?.reason === "address";
  // "You reported a problem" is said only to the owner, and only of their own report (here or on /support/) made before the reprint.
  const reported = isOwner && tl.reprint
    ? !!(await db
        .prepare(
          `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM order_issues WHERE order_id = ?1 AND source = 'customer' AND created_at <= ?2 AND idempotency_key LIKE 'a:' || ?3 || ':%')
              OR EXISTS (SELECT 1 FROM support_requests WHERE order_id = ?1 AND created_at <= ?2 AND account_id = ?3)`,
        )
        .bind(order.id, tl.reprint.since, order.account_id)
        .first())
    : false;
  // #68: what the picture looks like, from the style alone (no value, time or
  // device). The image only for the owner, and only while the piece is kept.
  // An order of several pieces shows none of them here.
  const piece = order.piece_id && lines.length === 1
    ? await db.prepare(`SELECT style_id, preview_key FROM pieces WHERE id = ? AND status = 'kept'`).bind(order.piece_id).first<{ style_id: string; preview_key: string | null }>()
    : null;
  const artwork = {
    description: describeArtwork(piece?.style_id ?? ""),
    preview_url: isOwner && piece?.preview_key ? `/v1/pieces/${order.piece_id}/preview` : null,
  };
  return c.json(
    {
      order: {
        id: order.id,
        public_number: order.public_number,
        status: order.status,
        display_state: display,
        total_minor: order.total_minor,
        currency: order.currency,
        created_at: order.created_at,
        items: lines.map((l) => ({ title: l.product_title, size_label: l.size_label, qty: l.quantity, unit_minor: l.unit_amount_minor, paper: papers.get(l.variant_id) ?? null, ...lineRefund(l.id) })),
        shipping_minor: snap.shipping_minor,
        destination_masked: { country: ship.country, postal_code: maskPostalCode(ship.postal_code ?? "") },
        attempt: attempt ? { state: attempt.status, expires_at: attempt.expires_at } : null,
        can_resume: payable,
        pay_until: payable ? payUntil : null,
        piece_id: isOwner && piece ? order.piece_id : null,
        refunds,
        owed_minor: owed,
        refund_with_team: await refundWithTeam(db, order.id),
        reprint: tl.reprint ? { reported } : null,
        partner_has: await partnerHas(db, order.id),
        under_review: underReview,
        actions: { ...cx.actions, can_fix_address: canFix, can_report: issues.can_report },
        attention,
        cancellation: cx.cancellation,
        timeline: tl.timeline,
        shipments: tl.shipments,
        delivery: tl.delivery,
        destination,
        // The whole address, to correct it: the owner only, and only while it can be corrected.
        fix_address: canFix ? cur : null,
        artwork,
      },
    },
    200,
    NO_STORE,
  );
}

// GET /v1/orders/:id answers one fixed 404 for an unknown id, another
// account's order and a missing or expired session (never 401 or 403), so
// the return page cannot be used to probe order ids. Cookie clearing from
// requireConsumer is kept.
import type { MiddlewareHandler } from "hono";
import { hasOpenDispute } from "./disputes";
import { cancelView } from "./cancel";
import { attentionView } from "./attention";
import { owedMinor, partnerHas, refundWithTeam } from "./facts";
import { loadTimeline } from "./timeline";
import { describeArtwork } from "../../client/lib/describe";
import { issueSummary } from "./issues";
import { requireConsumer } from "../consumer/middleware";
import { checkoutStarted, readResult } from "./telemetry";
import { commerceLog } from "../lib/commerceLog";
export const consumerOr404: MiddlewareHandler<{ Bindings: Env; Variables: AuthVariables }> = async (c, next) => {
  const res = await requireConsumer(c, next);
  if (res instanceof Response && res.status === 401) {
    const headers = new Headers(res.headers);
    headers.set("Content-Type", "application/json");
    headers.set("Cache-Control", "no-store");
    return new Response(JSON.stringify(NOT_FOUND), { status: 404, headers });
  }
  return res;
};
