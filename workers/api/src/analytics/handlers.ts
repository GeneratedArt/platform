// POST /v1/events (REL-604a #41): the three browser-side events only.
// No auth; cookies are never read and none are set. Origin and media type
// are checked by requireAllowedOrigin before this runs.

import type { Context } from "hono";
import type { Env } from "../types";
import { EVENTS } from "./events";
import { emit } from "./emit";
import { checkRateLimit } from "../lib/rateLimit";
import { truncateIp } from "../lib/ip";

export const EVENTS_MAX_BYTES = 512;
export const EVENTS_PER_MINUTE = 60;

export async function eventsHandler(c: Context<{ Bindings: Env }>) {
  const ip = truncateIp(c.req.header("cf-connecting-ip")) ?? "unknown";
  try {
    const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `ev:${ip}`, limit: EVENTS_PER_MINUTE, windowSeconds: 60 });
    if (!rl.ok) return c.json({ error: "rate_limited" }, 429);
  } catch {
    // KV outage: analytics is best-effort, fail open.
  }
  const ct = (c.req.header("content-type") || "").split(";")[0].trim().toLowerCase();
  if (ct !== "application/json") return c.json({ error: "unsupported_media_type" }, 415);
  const raw = await c.req.raw.arrayBuffer();
  if (raw.byteLength > EVENTS_MAX_BYTES) return c.json({ error: "payload_too_large" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return c.json({ error: "invalid_props" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "invalid_props" }, 400);
  const { event, props, ...rest } = body as Record<string, unknown>;
  if (typeof event !== "string" || !EVENTS[event]?.browser) return c.json({ error: "unknown_event" }, 400);
  if (Object.keys(rest).length) return c.json({ error: "invalid_props" }, 400);
  const result = emit({ ...c.env, LOG_STRICT: undefined }, event, (props ?? {}) as Record<string, unknown>);
  if (result === "unknown_event" || result === "invalid_props") return c.json({ error: result }, 400);
  return c.body(null, 204);
}
