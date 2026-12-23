// POST /v1/quotes and GET /v1/quotes/:id (REL-402 #57).
//
// A quote prices one approved proof for one delivery address. Every amount
// comes from the catalogue (REL-401 #36) and, for shipping without a table
// rate, from the supplier (REL-502a #55). The request carries only the proof
// id and the address; a price, currency, SKU or variant in the body is an
// unknown field and refused. One open quote per proof: a new quote supersedes
// the previous one. Checkout (REL-403 #59) redeems a quote once.

import { saleTermsHash } from "../orders/terms";
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { checkRateLimit } from "../lib/rateLimit";
import { loadSaleCatalog } from "../db/catalog";
import { getSupplierClient } from "../suppliers";
import { SupplierError } from "../suppliers/types";
import { loadProofForQuote } from "./proofs";
import { maskPostalCode, normaliseShipTo, type ShipTo } from "./address";
import { priceQuote, sellableRegion, type SupplierOutcome } from "./price";
import {
  effectiveState,
  findQuote,
  findQuoteByIdempotencyKey,
  insertQuote,
  type QuoteRow,
} from "../db/quotes";
import { commerceLog } from "../lib/commerceLog";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

const RATE = { limit: 10, windowSeconds: 60 };
const BODY_KEYS = new Set(["proof_id", "ship_to"]);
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

export function publicQuote(q: QuoteRow, now: number) {
  const ship = q.ship_to_json ? (JSON.parse(q.ship_to_json) as ShipTo) : null;
  return {
    id: q.id,
    state: effectiveState(q, now),
    proof_id: q.proof_id,
    variant: { id: q.variant_id, size_label: q.size_label },
    currency: q.currency,
    item: { amount_minor: q.item_minor },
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

async function askSupplier(env: Env, sku: string, ship: ShipTo, currency: string): Promise<{ outcome: SupplierOutcome; code?: string; source?: { supplier: string; api_version: string } }> {
  try {
    const client = getSupplierClient(env);
    const quotes = await client.quote({
      sku,
      copies: 1,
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
  for (const k of Object.keys(body)) if (!BODY_KEYS.has(k)) return c.json({ error: "unknown_field", field: k }, 400);
  const proofId = body.proof_id;
  if (typeof proofId !== "string" || !ID_RE.test(proofId)) return c.json({ error: "invalid_proof_id" }, 400);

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
      if (prior.proof_id !== proofId || (prior.ship_to_json !== null && prior.ship_to_json !== shipJson)) {
        return c.json({ error: "idempotency_conflict" }, 409);
      }
      return c.json({ quote: publicQuote(prior, now), replayed: true }, 200, { "Cache-Control": "no-store" });
    }
  }

  const proof = await loadProofForQuote(db, consumer.accountId, proofId);
  if (proof.status === "unavailable") return c.json({ error: "checkout_closed", reason: "proofs_unavailable" }, 503);
  if (proof.status === "not_found") return c.json({ error: "proof_not_found" }, 404);
  if (proof.proof.is_sample) return c.json({ error: "sample_not_printable" }, 409);
  if (!proof.proof.approved) return c.json({ error: "proof_not_approved" }, 409);

  const region = sellableRegion(catalog, proof.proof.variant_id, ship.country);
  if (!region.ok) return c.json({ error: region.error }, region.error === "unshippable_country" ? 422 : 409);
  const variant = catalog.variants.find((v) => v.id === proof.proof.variant_id)!;

  const asked = await askSupplier(env, region.region.supplier_sku, ship, variant.currency);
  if (asked.code) commerceLog("quote_supplier_error", { code: asked.code, country: ship.country });
  const priced = priceQuote(catalog, proof.proof.variant_id, ship.country, asked.outcome);
  if (!priced.ok) {
    const status = priced.error === "unshippable_country" ? 422 : 409;
    return c.json({ error: priced.error }, status);
  }
  const p = priced.quote;
  const cost =
    asked.outcome.status === "ok"
      ? asked.outcome.quotes
          .filter((q) => q.currency === p.currency)
          .sort((a, b) => a.shipping_minor - b.shipping_minor)
          .map((q) => ({ ...asked.source, quoted_at: now, method: q.method, items_minor: q.items_minor, shipping_minor: q.shipping_minor, currency: q.currency }))[0] ?? null
      : null;

  const row: Omit<QuoteRow, "redeemed_at" | "redeemed_order_id"> = {
    id: newQuoteId(),
    account_id: consumer.accountId,
    proof_id: proof.proof.proof_id,
    piece_id: proof.proof.piece_id,
    variant_id: p.variant_id,
    region: p.region.region,
    supplier_sku: p.region.supplier_sku,
    size_label: p.region.size_label,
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
    state: "open",
    idempotency_key: idemKey,
    created_at: now,
    expires_at: now + quoteTtlSeconds(env),
  };
  try {
    await insertQuote(db, row);
  } catch (e) {
    // Lost a race on the same Idempotency-Key: answer with the winner.
    if (idemKey && /UNIQUE/i.test((e as Error).message)) {
      const prior = await findQuoteByIdempotencyKey(db, idemKey);
      if (prior) return c.json({ quote: publicQuote(prior, now), replayed: true }, 200, { "Cache-Control": "no-store" });
    }
    throw e;
  }
  commerceLog("quote_created", { quote_id: row.id, country: row.country, variant_id: row.variant_id, total_minor: row.total_minor, currency: row.currency, supplier_quote_status: row.supplier_quote_status }, "info");
  return c.json({ quote: publicQuote({ ...row, redeemed_at: null, redeemed_order_id: null }, now) }, 201, { "Cache-Control": "no-store" });
}

export async function getQuoteHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  if (!/^qt_[0-9a-f]{32}$/.test(id)) return c.json({ error: "quote_not_found" }, 404);
  const q = await findQuote(c.env.CONSUMER_DB!, id);
  // Another account's quote is indistinguishable from a missing one.
  if (!q || q.account_id !== consumer.accountId) return c.json({ error: "quote_not_found" }, 404, { "Cache-Control": "no-store" });
  return c.json({ quote: publicQuote(q, Math.floor(Date.now() / 1000)) }, 200, { "Cache-Control": "no-store" });
}
