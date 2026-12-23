// GET /v1/cart, PUT and DELETE /v1/cart/items/:proof_id (REL-409 #89).
// Off unless CART_ENABLED is "1". The body carries a quantity and nothing
// else: price, size and currency come from the proof and the catalogue.

import type { Context, MiddlewareHandler } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { checkRateLimit } from "../lib/rateLimit";
import { loadSaleCatalog, type CatalogData } from "../db/catalog";
import { MAX_QUANTITY, cartHash, putCartItem, readCart, removeCartItem } from "../db/cart";
import { loadProofForQuote } from "../quotes/proofs";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
const NO_STORE = { "Cache-Control": "no-store" };
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const cartEnabled = (env: Env) => env.CART_ENABLED === "1";
export const requireCart: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => (cartEnabled(c.env) ? next() : c.json({ error: "not_found" }, 404, NO_STORE));

const onSale = (d: CatalogData, id: string) => d.variants.some((v) => v.id === id) && d.regions.some((r) => r.variant_id === id && r.available === 1);

async function view(env: Env, accountId: string) {
  const db = env.CONSUMER_DB!;
  const [items, catalog] = [await readCart(db, accountId), await loadSaleCatalog(env)];
  return {
    items: items.map((i) => {
      const v = catalog.variants.find((x) => x.id === i.variant_id);
      const available = i.approved && onSale(catalog, i.variant_id);
      return {
        proof_id: i.proof_id, piece_id: i.piece_id, variant_id: i.variant_id, size_name: v?.name ?? null, quantity: i.quantity,
        unit_amount: v?.unit_amount_minor ?? null, currency: v?.currency ?? null, available,
      };
    }),
    // No country yet: this only tells the page whether its lines changed.
    cart_hash: await cartHash(items, ""),
  };
}

export async function getCartHandler(c: Ctx) {
  return c.json(await view(c.env, c.get("consumer")!.accountId), 200, NO_STORE);
}

export async function putCartItemHandler(c: Ctx) {
  const env = c.env, db = env.CONSUMER_DB!, accountId = c.get("consumer")!.accountId;
  const proofId = c.req.param("proof_id") ?? "";
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `cart:${accountId}`, limit: 60, windowSeconds: 60 });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429, NO_STORE);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "invalid_body" }, 400, NO_STORE);
  const extra = Object.keys(body).find((k) => k !== "quantity");
  if (extra) return c.json({ error: "unknown_field", field: extra }, 422, NO_STORE);
  const quantity = body.quantity;
  if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_QUANTITY) return c.json({ error: "invalid_quantity", max: MAX_QUANTITY }, 422, NO_STORE);
  if (!ID_RE.test(proofId)) return c.json({ error: "proof_not_found" }, 404, NO_STORE);
  const p = await loadProofForQuote(db, accountId, proofId);
  if (p.status === "unavailable") return c.json({ error: "checkout_closed", reason: "proofs_unavailable" }, 503, NO_STORE);
  if (p.status === "not_found") return c.json({ error: "proof_not_found" }, 404, NO_STORE);
  if (p.proof.is_sample) return c.json({ error: "sample_not_orderable" }, 409, NO_STORE);
  if (!p.proof.approved) return c.json({ error: "proof_not_approved" }, 409, NO_STORE);
  if (!onSale(await loadSaleCatalog(env), p.proof.variant_id)) return c.json({ error: "variant_unavailable" }, 409, NO_STORE);
  if (!(await putCartItem(db, accountId, { proof_id: proofId, quantity: quantity as number }, Math.floor(Date.now() / 1000)))) return c.json({ error: "cart_full" }, 422, NO_STORE);
  return c.json(await view(env, accountId), 200, NO_STORE);
}

export async function deleteCartItemHandler(c: Ctx) {
  const gone = await removeCartItem(c.env.CONSUMER_DB!, c.get("consumer")!.accountId, c.req.param("proof_id") ?? "");
  return gone ? new Response(null, { status: 204, headers: NO_STORE }) : c.json({ error: "not_found" }, 404, NO_STORE);
}
