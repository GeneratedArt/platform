// GET /health/ops (REL-604b #81): for an outside prober. 200 {ok:true} when
// the sweeper and alert-evaluator heartbeats are both newer than 15 minutes,
// else 503 {ok:false}. One boolean, no other field; never cached.

import type { Context } from "hono";
import type { Env } from "../types";
import { heartbeats } from "../db/ops";
import { checkRateLimit } from "./rateLimit";
import { truncateIp } from "./ip";

export const OPS_HEARTBEATS = ["sweeper", "alert_eval"] as const;
export const OPS_FRESH_SECONDS = 15 * 60;
export const HEALTH_OPS_PER_MINUTE = 30;

export async function opsHealthy(env: Env, now: number): Promise<boolean> {
  if (!env.CONSUMER_DB) return false;
  try {
    const hb = await heartbeats(env.CONSUMER_DB);
    return OPS_HEARTBEATS.every((n) => hb[n] !== undefined && now - hb[n] < OPS_FRESH_SECONDS);
  } catch {
    return false;
  }
}

export function healthOpsHandler(clock: () => number = () => Math.floor(Date.now() / 1000)) {
  return async (c: Context<{ Bindings: Env }>) => {
    c.header("Cache-Control", "no-store");
    const ip = truncateIp(c.req.header("cf-connecting-ip")) ?? "unknown";
    try {
      const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `hops:${ip}`, limit: HEALTH_OPS_PER_MINUTE, windowSeconds: 60 });
      if (!rl.ok) return c.json({ error: "rate_limited" }, 429);
    } catch {
      // KV outage: answer anyway; the body is one boolean.
    }
    const ok = await opsHealthy(c.env, clock());
    return c.json({ ok }, ok ? 200 : 503);
  };
}
