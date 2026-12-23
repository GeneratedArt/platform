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
import { effectiveState, findQuote, redeemQuote } from "../db/quotes";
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
import { loadOrderable, verifiedEmail } from "./orderable";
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
async function openSession(env: Env, db: D1Database, client: PaymentClient, order: OrderRow, snap: SnapshotRow, attempt: CheckoutAttemptRow): Promise<CheckoutSession> {
  const ship = JSON.parse(snap.ship_to_json) as ShipTo;
  const now = nowS();
  const session = await client.createCheckoutSession({
    idempotencyKey: attempt.idempotency_key,
    orderId: order.id,
    attemptNo: attempt.attempt_no,
    currency: snap.currency,
    unitAmountMinor: snap.item_minor,
    productName: `${snap.product_title}, ${snap.size_label}`,
    taxCode: await taxCodeFor(db, snap.variant_id),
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
  if (attempt.attempt_no === 1 && opened.meta.changes === 1) await checkoutStarted(env, db, snap.variant_id, snap.currency);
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

  const orderable = await loadOrderable(db, consumer.accountId, quote.proof_id);
  if (orderable.status === "unavailable") return c.json({ error: "checkout_closed" }, 503);
  if (orderable.status === "not_found") return c.json(NOT_FOUND, 404);
  const o = orderable.value;
  if (o.is_sample) return c.json({ error: "sample_not_printable" }, 409);
  if (!o.approved) return c.json(NOT_FOUND, 404);
  if (!o.print_consent_event_id) return c.json({ error: "consent_required" }, 403);
  if (!o.master) return c.json({ error: "master_unavailable" }, 409);

  const existing = await db
    .prepare(`SELECT id, status, captured_minor FROM orders WHERE account_id = ? AND proof_id = ? ORDER BY created_at DESC`)
    .bind(consumer.accountId, quote.proof_id)
    .all<{ id: string; status: string; captured_minor: number }>();
  const open = existing.results.find((r) => r.status === "awaiting_payment");
  if (open) return c.json({ error: "open_order_exists", order_id: open.id }, 409);
  const paid = existing.results.find((r) => r.captured_minor > 0 || !["awaiting_payment", "cancelled"].includes(r.status));
  if (paid && !confirmDuplicate) return c.json({ error: "paid_order_exists", order_id: paid.id }, 409);

  const product = await db
    .prepare(`SELECT p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`)
    .bind(quote.variant_id)
    .first<{ name: string }>();
  const orderId = newId("ord");
  const attemptId = newId("ca");
  const snapshot = {
    variant_id: quote.variant_id,
    product_title: product?.name ?? "Print",
    size_label: quote.size_label,
    supplier: (env.SUPPLIER ?? "unset").trim() || "unset",
    supplier_sku: quote.supplier_sku,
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
    master_id: o.master.id,
    master_key: o.master.key,
    // Key the ordered copy will live under; the copy itself is made by the
    // workflow before submission (#62/#63), which checks the hash.
    ordered_master_key: `masters/ordered/${orderId}/${o.master.sha256}.${o.master.format}`,
    master_sha256: o.master.sha256,
    master_width_px: o.master.width_px,
    master_height_px: o.master.height_px,
    master_format: o.master.format,
    renderer_version: o.master.renderer_version,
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
      db
        .prepare(
          `UPDATE quotes SET state = 'redeemed', redeemed_at = ?, redeemed_order_id = ?
            WHERE id = ? AND account_id = ? AND state = 'open' AND expires_at > ?`,
        )
        .bind(now, orderId, quote.id, consumer.accountId, now),
      ...createOrderStatements(db, {
        id: orderId,
        publicNumber: newPublicNumber(),
        accountId: consumer.accountId,
        pieceId: o.piece_id,
        quoteId: quote.id,
        clientIdempotencyKey: key,
        snapshot,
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
    throw e;
  }
  return c.json({ order: orderSummary(order), checkout: null }, status, NO_STORE);
}

// Attempt n is closed: mark it expired and open attempt n+1 in one batch.
async function openNextAttempt(env: Env, db: D1Database, client: PaymentClient, order: OrderRow, attempt: CheckoutAttemptRow): Promise<CheckoutSession> {
  const now = nowS();
  const fresh = (await findOrder(db, order.id))!;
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
  ]);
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
  if (order.status !== "awaiting_payment" || order.created_at + payableSeconds(env) <= now) return c.json({ error: "not_payable" }, 409);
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
  const payable = isOwner && order.status === "awaiting_payment" && order.created_at + payableSeconds(env) > now;
  if (display === "expired" && !payable) display = null;
  const ship = JSON.parse(snap.ship_to_json) as ShipTo;
  // REL-410 (#61): refund states and a neutral review flag; never a
  // provider id, reason code or dispute detail.
  const refundRows = await db
    .prepare(`SELECT amount_minor, state, created_at FROM refunds WHERE order_id = ? AND state <> 'cancelled' ORDER BY created_at, id`)
    .bind(order.id)
    .all<{ amount_minor: number; state: string; created_at: number }>();
  const refunds = (refundRows.results ?? []).map((r) => ({
    amount_minor: r.amount_minor,
    state: (r.state === "succeeded" ? "done" : r.state === "failed" ? "failed" : "pending") as "done" | "failed" | "pending",
    created_at: r.created_at,
  }));
  const underReview = (order.status === "disputed" && order.dispute_outcome === null) || (await hasOpenDispute(db, order.id));
  // #66: only the owner (a member session) may cancel; others see the state.
  const cx = await cancelView(env, order);
  if (!isOwner) cx.actions = { can_cancel: false, cancel_until: null };
  const attention = await attentionView(env, order.id); // #67
  // #68: timeline, shipments, delivery; the latest address revision (#67)
  // in full for the owner, city and country for any other reader.
  const issues = await issueSummary(env, order);
  const tl = await loadTimeline(env, order, { issues_open: issues.open_since, under_review: underReview, refunds, delivery_days: { min: snap.delivery_days_min ?? null, max: snap.delivery_days_max ?? null } });
  const rev = await db.prepare(`SELECT ship_to_json FROM order_addresses WHERE order_id = ? ORDER BY seq DESC LIMIT 1`).bind(order.id).first<{ ship_to_json: string }>();
  const cur = rev ? (JSON.parse(rev.ship_to_json) as ShipTo) : ship;
  const destination = isOwner
    ? { name: cur.name, city: cur.city, postal_code: cur.postal_code, country: cur.country }
    : { name: null, city: cur.city, postal_code: null, country: cur.country };
  // #68: what the picture looks like, from the style alone (no value, time or
  // device). The image only for the owner, and only while the piece is kept.
  const piece = order.piece_id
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
        items: [{ title: snap.product_title, size_label: snap.size_label, qty: 1, unit_minor: snap.item_minor }],
        shipping_minor: snap.shipping_minor,
        destination_masked: { country: ship.country, postal_code: maskPostalCode(ship.postal_code ?? "") },
        attempt: attempt ? { state: attempt.status, expires_at: attempt.expires_at } : null,
        can_resume: payable,
        refunds,
        under_review: underReview,
        actions: { ...cx.actions, can_fix_address: isOwner && attention?.reason === "address", can_report: issues.can_report },
        attention,
        cancellation: cx.cancellation,
        timeline: tl.timeline,
        shipments: tl.shipments,
        delivery: tl.delivery,
        destination,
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
