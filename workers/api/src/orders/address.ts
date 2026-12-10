// POST /v1/orders/:id/address (REL-506a #67): the owner corrects the
// delivery address of an order held for an address problem. Same validator
// as POST /v1/quotes (#57); the country may not change (shipping and tax
// were priced for it, D8). Appends order_addresses seq+1; the snapshot is
// never edited. Three attempts per attention. The address is never logged.

import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { findOrder, findSnapshot } from "../db/orders";
import { loadCatalog } from "../db/catalog";
import { normaliseShipTo, type ShipTo } from "../quotes/address";
import { checkRateLimit } from "../lib/rateLimit";
import { AttentionError, openAttentionRow, resubmit } from "./attention";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
const NO_STORE = { "Cache-Control": "no-store" };
const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;
const MAX_TRIES = 3;

export async function fixAddressHandler(c: Ctx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  const notFound = () => c.json({ error: "not_found" }, 404, NO_STORE);
  if (!/^ord_[0-9a-f]{32}$/.test(id)) return notFound();
  const o = await findOrder(db, id);
  if (!o || o.account_id !== consumer.accountId) return notFound();
  const key = c.req.header("idempotency-key") ?? "";
  if (!KEY_RE.test(key)) return c.json({ error: "idempotency_key_required" }, 400);
  const scoped = `addr:${consumer.accountId}:${key}`;
  const done = await db.prepare(`SELECT resolution FROM order_attention WHERE address_key = ? AND order_id = ?`).bind(scoped, id).first<{ resolution: string }>();
  if (done) return c.json({ order: { status: (await findOrder(db, id))!.status }, attention: { state: "resolved", resolution: done.resolution } }, 200, NO_STORE);

  const att = await openAttentionRow(db, id);
  if (!att || att.reason !== "address") return c.json({ error: "no_action_needed" }, 409, NO_STORE);
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `addrfix:${consumer.accountId}`, limit: 10, windowSeconds: 60 });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429);
  const tries = await db.prepare(`UPDATE order_attention SET address_tries = address_tries + 1 WHERE id = ? AND resolved_at IS NULL AND address_tries < ?`).bind(att.id, MAX_TRIES).run();
  if ((tries.meta.changes ?? 0) === 0) return c.json({ error: "rate_limited" }, 429);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_body" }, 400);
  }
  const catalog = await loadCatalog(db);
  const rules = new Map(catalog.countries.map((r) => [r.country, r]));
  const addr = normaliseShipTo(body, (cc) => rules.get(cc) ?? null);
  if (!addr.ok) {
    if (addr.unknownField) return c.json({ error: "unknown_field", field: addr.unknownField }, 400);
    return c.json({ error: "invalid_address", fields: addr.fields }, 422);
  }
  const snap = (await findSnapshot(db, id))!;
  const quoted = (JSON.parse(snap.ship_to_json) as ShipTo).country;
  if (addr.value.country !== quoted) return c.json({ error: "country_change_not_allowed" }, 422);
  try {
    const r = await resubmit(env, id, { address: addr.value, by: "customer", addressKey: scoped });
    return c.json({ order: { status: r.status }, attention: { state: "resolved", resolution: "resubmitted" } }, 200, NO_STORE);
  } catch (e) {
    if (e instanceof AttentionError) return c.json({ error: e.code === "no_action_needed" ? "no_action_needed" : "invalid_state" }, 409, NO_STORE);
    throw e;
  }
}
