// GET /v1/catalog (REL-401 #36). Public; reads no cookie. The only source
// of a displayed price: the client formats `amount_minor`, never computes.
// No fallback price: with no active variant the answer is 503.

import { cartEnabled } from "../cart/handlers";
import { proofsEnabled } from "../proofs/handlers";
import type { Context } from "hono";
import type { Env } from "../types";
import { checkRateLimit } from "../lib/rateLimit";
import { normaliseCountry } from "../lib/iso3166";
import { loadSaleCatalog, toPublicCatalog } from "../db/catalog";

const RATE = { limit: 120, windowSeconds: 60 };

async function etagOf(body: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hex = [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `"${hex}"`;
}

export async function catalogHandler(c: Context<{ Bindings: Env }>) {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `catalog:${ip}`, ...RATE, onStoreError: "allow" });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429);

  const rawCountry = c.req.query("country");
  let country: string | null = null;
  if (rawCountry !== undefined) {
    country = normaliseCountry(rawCountry);
    if (!country) return c.json({ error: "invalid_country" }, 400);
  }

  const db = c.env.CONSUMER_DB;
  if (!db) return c.json({ error: "catalog_unconfigured" }, 503);
  const data = await loadSaleCatalog(c.env);
  if (data.variants.length === 0) return c.json({ error: "catalog_unconfigured" }, 503);

  // The version is the content hash of the country-independent catalogue,
  // so a price or availability change shows as a new version.
  const version = (await etagOf(JSON.stringify(toPublicCatalog(data, null, "")))).slice(1, 13);
  // `cart` appears only once the owner opens the cart (#89); the proof page reads it.
  // `proofs` says whether a print can be started; the piece page reads it. Always present, so a
  // client can tell "closed" from a server that does not say.
  const body = JSON.stringify({ ...toPublicCatalog(data, country, version), proofs: proofsEnabled(c.env), ...(cartEnabled(c.env) ? { cart: true } : {}) });
  const etag = await etagOf(body);
  const headers = {
    "Cache-Control": "public, max-age=60",
    ETag: etag,
    Vary: "Origin",
  };
  if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
  return c.body(body, 200, { ...headers, "Content-Type": "application/json; charset=UTF-8" });
}
