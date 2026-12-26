// POST /v1/quotes and GET /v1/quotes/:id (REL-402 #57).
//
// A quote prices one approved proof for one delivery address. Every amount
// comes from the catalogue (REL-401 #36) and, for shipping without a table
// rate, from the supplier (REL-502a #55). The request carries only the proof
// id and the address; a price, currency, SKU or variant in the body is an
// unknown field and refused. One open quote per proof: a new quote supersedes
// the previous one. Checkout (REL-403 #59) redeems a quote once.
//
// With CART_ENABLED (REL-409 #89) the body may carry `items`, the lines of the
// cart, in place of `proof_id`. Such a quote is good only while the cart still
// holds exactly those lines.

import { saleTermsHash } from "../orders/terms";
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { checkRateLimit } from "../lib/rateLimit";
import { loadSaleCatalog } from "../db/catalog";
import { getSupplierClient } from "../suppliers";
import { SupplierError } from "../suppliers/types";
import { loadProofForQuote, type ProofForQuote } from "./proofs";
import { maskPostalCode, normaliseShipTo, type ShipTo } from "./address";
import { priceLines, sellableRegion, type SupplierOutcome } from "./price";
import { MAX_LINES, MAX_QUANTITY, cartHash, type CartItem } from "../db/cart";
import { cartEnabled } from "../cart/handlers";
import {
  effectiveState,
  findQuote,
  findQuoteByIdempotencyKey,
  insertQuote,
  quoteLines,
  type QuoteLineRow,
  type QuoteRow,
} from "../db/quotes";
import { commerceLog } from "../lib/commerceLog";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

const RATE = { limit: 10, windowSeconds: 60 };
const BODY_KEYS = new Set(["proof_id", "ship_to"]);
const CART_KEYS = new Set(["items", "ship_to"]);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const IDEM_RE = /^[\x21-\x7e]{8,128}$/;
const DEFAULT_TTL_MIN = 30;

export function quoteTtlSeconds(env: Pick<Env, "QUOTE_TTL_MIN">): number {
  const n = Number(env.QUOTE_TTL_MIN);
  return (Number.isInteger(n) && n >= 5 && n <= 120 ? n : DEFAULT_TTL_MIN) * 60;
}

function newQuoteId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return "qt_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function publicQuote(q: QuoteRow, now: number, lines: QuoteLineRow[]) {
  const ship = q.ship_to_json ? (JSON.parse(q.ship_to_json) as ShipTo) : null;
  return {
    id: q.id,
    state: effectiveState(q, now),
    proof_id: q.proof_id,
    piece_id: q.piece_id, // both callers answer only the account that owns the quote
    variant: { id: q.variant_id, size_label: q.size_label },
    currency: q.currency,
    item: { amount_minor: q.item_minor },
    lines: lines.map((l) => ({ line_no: l.line_no, proof_id: l.proof_id, variant: { id: l.variant_id, size_label: l.size_label }, quantity: l.quantity, unit_minor: l.unit_amount_minor })),
    ...(q.cart_hash ? { cart_hash: q.cart_hash } : {}),
    shipping: {
      amount_minor: q.shipping_minor,
      method: q.shipping_method,
      tracked: true,
      delivery_days: { min: q.delivery_days_min, max: q.delivery_days_max },
    },
    total: { amount_minor: q.total_minor, tax_included: true },
    ship_to: {
      country: q.country,
      region: ship?.region || null,
      postal_code_masked: ship ? maskPostalCode(ship.postal_code) : null,
    },
    terms_version: q.terms_version,
    created_at: q.created_at,
    expires_at: q.expires_at,
  };
}

async function askSupplier(env: Env, items: { sku: string; copies: number }[], ship: ShipTo, currency: string): Promise<{ outcome: SupplierOutcome; code?: string; source?: { supplier: string; api_version: string } }> {
  try {
    const client = getSupplierClient(env);
    const quotes = await client.quote({
      ...items[0],
      ...(items.length > 1 ? { more_items: items.slice(1) } : {}),
      destination: { country: ship.country, postal_code: ship.postal_code, ...(ship.region ? { region: ship.region } : {}) },
      currency,
    });
    return { outcome: quotes.length ? { status: "ok", quotes } : { status: "cannot_ship" }, source: { supplier: client.name, api_version: client.apiVersion } };
  } catch (e) {
    if (e instanceof SupplierError) {
      if (e.code === "not_found") return { outcome: { status: "sku_unavailable" }, code: e.code };
      return { outcome: { status: "unavailable" }, code: e.code };
    }
    throw e;
  }
}

// The supplier refused the parcel. Which line was it? Only for the message.
async function refusedLine(env: Env, skus: string[], country: string): Promise<number | undefined> {
  if (skus.length === 1) return 0;
  try {
    const client = getSupplierClient(env);
    for (const [i, sku] of skus.entries()) if (!(await client.checkAvailability({ sku, country })).available) return i;
  } catch (e) {
    if (!(e instanceof SupplierError)) throw e;
  }
  return undefined;
}

/** The lines asked for, or the refusal to answer with. */
function readItems(raw: unknown): { items: CartItem[] } | { error: string; field?: string } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_LINES) return { error: "invalid_items" };
  const items: CartItem[] = [];
  for (const i of raw) {
    if (!i || typeof i !== "object" || Array.isArray(i)) return { error: "invalid_items" };
    const extra = Object.keys(i).find((k) => k !== "proof_id" && k !== "quantity");
    if (extra) return { error: "unknown_field", field: extra };
    if (typeof i.proof_id !== "string" || !ID_RE.test(i.proof_id) || items.some((x) => x.proof_id === i.proof_id)) return { error: "invalid_items" };
    if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > MAX_QUANTITY) return { error: "invalid_quantity" };
    items.push({ proof_id: i.proof_id, quantity: i.quantity });
  }
  return { items };
}

export async function createQuoteHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  const env = c.env;
  const db = env.CONSUMER_DB!;

  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `quote:${consumer.accountId}`, ...RATE });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429);

  if (env.CHECKOUT_ENABLED !== "1") return c.json({ error: "checkout_closed" }, 503);
  const terms = (env.TERMS_VERSION ?? "").trim();
  // A version nobody registered has no text the buyer could have read.
  if (!saleTermsHash(env)) return c.json({ error: "checkout_closed", reason: "terms_unpublished" }, 503);

  let body: Record<string, unknown>;
  try {
    const raw = await c.req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return c.json({ error: "invalid_body" }, 400);
    body = raw as Record<string, unknown>;
  } catch {
    return c.json({ error: "invalid_body" }, 400);
  }
  const fromCart = cartEnabled(env) && "items" in body;
  for (const k of Object.keys(body)) if (!(fromCart ? CART_KEYS : BODY_KEYS).has(k)) return c.json({ error: "unknown_field", field: k }, fromCart ? 422 : 400);
  let items: CartItem[];
  if (fromCart) {
    const r = readItems(body.items);
    if ("error" in r) return c.json(r, 422);
    items = r.items;
  } else {
    if (typeof body.proof_id !== "string" || !ID_RE.test(body.proof_id)) return c.json({ error: "invalid_proof_id" }, 400);
    items = [{ proof_id: body.proof_id, quantity: 1 }];
  }

  const idemHeader = c.req.header("idempotency-key");
  if (idemHeader !== undefined && !IDEM_RE.test(idemHeader)) return c.json({ error: "invalid_idempotency_key" }, 400);
  const idemKey = idemHeader ? `quote:${consumer.accountId}:${idemHeader}` : null;

  const catalog = await loadSaleCatalog(env);
  const rules = new Map(catalog.countries.map((r) => [r.country, r]));
  const addr = normaliseShipTo(body.ship_to, (cc) => rules.get(cc) ?? null);
  if (!addr.ok) {
    if (addr.unknownField) return c.json({ error: "unknown_field", field: addr.unknownField }, 400);
    return c.json({ error: "invalid_address", fields: addr.fields }, 422);
  }
  const ship = addr.value;
  const shipJson = JSON.stringify(ship);
  const now = Math.floor(Date.now() / 1000);

  if (idemKey) {
    const prior = await findQuoteByIdempotencyKey(db, idemKey);
    if (prior) {
      const had = await quoteLines(db, prior);
      const same = !!prior.cart_hash === fromCart && had.length === items.length && had.every((l) => items.some((x) => x.proof_id === l.proof_id && x.quantity === l.quantity));
      if (!same || (prior.ship_to_json !== null && prior.ship_to_json !== shipJson)) return c.json({ error: "idempotency_conflict" }, 409);
      return c.json({ quote: publicQuote(prior, now, had), replayed: true }, 200, { "Cache-Control": "no-store" });
    }
  }

  // One print answers with the reason itself; a cart names the line as well.
  const refuse = (error: string, status: 409 | 422, line?: number) =>
    fromCart ? c.json({ error: "unquotable_item", reason: error, ...(line === undefined ? {} : { proof_id: items[line].proof_id }) }, 409) : c.json({ error }, status);
  const statusOf = (error: string) => (error === "unshippable_country" ? 422 : 409);

  const proofs: ProofForQuote[] = [];
  for (const [i, it] of items.entries()) {
    const p = await loadProofForQuote(db, consumer.accountId, it.proof_id);
    if (p.status === "unavailable") return c.json({ error: "checkout_closed", reason: "proofs_unavailable" }, 503);
    if (p.status === "not_found") return c.json({ error: "proof_not_found" }, 404);
    if (p.proof.is_sample) return refuse("sample_not_printable", 409, i);
    if (!p.proof.approved) return refuse("proof_not_approved", 409, i);
    proofs.push(p.proof);
  }
  const wanted = proofs.map((p, i) => ({ variant_id: p.variant_id, quantity: items[i].quantity }));

  const parcel: { sku: string; copies: number }[] = [];
  for (const [i, w] of wanted.entries()) {
    const region = sellableRegion(catalog, w.variant_id, ship.country);
    if (!region.ok) return refuse(region.error, statusOf(region.error), i);
    parcel.push({ sku: region.region.supplier_sku, copies: w.quantity });
  }
  const currency = catalog.variants.find((v) => v.id === wanted[0].variant_id)!.currency;

  const asked = await askSupplier(env, parcel, ship, currency);
  if (asked.code) commerceLog("quote_supplier_error", { code: asked.code, country: ship.country });
  const priced = priceLines(catalog, wanted, ship.country, asked.outcome);
  if (!priced.ok) {
    const refused = asked.outcome.status === "sku_unavailable" || asked.outcome.status === "cannot_ship";
    return refuse(priced.error, statusOf(priced.error), priced.line ?? (fromCart && refused ? await refusedLine(env, parcel.map((x) => x.sku), ship.country) : undefined));
  }
  const p = priced.quote;
  const cost =
    asked.outcome.status === "ok"
      ? asked.outcome.quotes
          .filter((q) => q.currency === p.currency)
          .sort((a, b) => a.shipping_minor - b.shipping_minor)
          .map((q) => ({ ...asked.source, quoted_at: now, method: q.method, items_minor: q.items_minor, shipping_minor: q.shipping_minor, currency: q.currency }))[0] ?? null
      : null;
  const lines: QuoteLineRow[] = priced.lines.map((l, i) => ({
    line_no: i + 1,
    proof_id: proofs[i].proof_id,
    piece_id: proofs[i].piece_id,
    variant_id: l.variant_id,
    supplier_sku: l.region.supplier_sku,
    size_label: l.region.size_label,
    quantity: l.quantity,
    unit_amount_minor: l.unit_minor,
  }));

  const row: Omit<QuoteRow, "redeemed_at" | "redeemed_order_id"> = {
    id: newQuoteId(),
    account_id: consumer.accountId,
    // The first line; the lines themselves are in quote_lines.
    proof_id: lines[0].proof_id,
    piece_id: lines[0].piece_id,
    variant_id: lines[0].variant_id,
    region: priced.lines[0].region.region,
    supplier_sku: lines[0].supplier_sku,
    size_label: lines[0].size_label,
    currency: p.currency,
    item_minor: p.item_minor,
    shipping_minor: p.shipping_minor,
    shipping_method: p.shipping_method,
    shipping_source: p.shipping_source,
    tax_behavior: "inclusive",
    total_minor: p.total_minor,
    delivery_days_min: p.delivery_days_min,
    delivery_days_max: p.delivery_days_max,
    supplier_quote_status: p.supplier_quote_status,
    supplier_cost_json: cost ? JSON.stringify(cost) : null,
    ship_to_json: shipJson,
    country: ship.country,
    terms_version: terms,
    cart_hash: fromCart ? await cartHash(items, ship.country) : null,
    state: "open",
    idempotency_key: idemKey,
    created_at: now,
    expires_at: now + quoteTtlSeconds(env),
  };
  try {
    await insertQuote(db, row, lines);
  } catch (e) {
    // Lost a race on the same Idempotency-Key: answer with the winner.
    if (idemKey && /UNIQUE/i.test((e as Error).message)) {
      const prior = await findQuoteByIdempotencyKey(db, idemKey);
      if (prior) return c.json({ quote: publicQuote(prior, now, await quoteLines(db, prior)), replayed: true }, 200, { "Cache-Control": "no-store" });
    }
    throw e;
  }
  commerceLog("quote_created", { quote_id: row.id, country: row.country, variant_id: row.variant_id, total_minor: row.total_minor, currency: row.currency, supplier_quote_status: row.supplier_quote_status }, "info");
  return c.json({ quote: publicQuote({ ...row, redeemed_at: null, redeemed_order_id: null }, now, lines) }, 201, { "Cache-Control": "no-store" });
}

export async function getQuoteHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  if (!/^qt_[0-9a-f]{32}$/.test(id)) return c.json({ error: "quote_not_found" }, 404);
  const q = await findQuote(c.env.CONSUMER_DB!, id);
  // Another account's quote is indistinguishable from a missing one.
  if (!q || q.account_id !== consumer.accountId) return c.json({ error: "quote_not_found" }, 404, { "Cache-Control": "no-store" });
  return c.json({ quote: publicQuote(q, Math.floor(Date.now() / 1000), await quoteLines(c.env.CONSUMER_DB!, q)) }, 200, { "Cache-Control": "no-store" });
}
