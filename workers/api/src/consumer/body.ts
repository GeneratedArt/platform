// Strict JSON body reader for consumer routes. Checks Content-Length
// before parsing, rejects non-objects and any key outside `allowed`.
import type { Context } from "hono";

export type StrictBody =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: 400 | 413; error: "invalid_body" | "unknown_field" | "body_too_large"; field?: string };

export async function readStrictJson(
  c: Context,
  allowed: readonly string[],
  maxBytes = 1024,
): Promise<StrictBody> {
  const declared = c.req.header("content-length");
  if (declared !== undefined && Number(declared) > maxBytes) {
    return { ok: false, status: 413, error: "body_too_large" };
  }
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { ok: false, status: 413, error: "body_too_large" };
  }
  let data: unknown;
  try {
    data = text.length ? JSON.parse(text) : {};
  } catch {
    return { ok: false, status: 400, error: "invalid_body" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, status: 400, error: "invalid_body" };
  }
  for (const k of Object.keys(data)) {
    if (!allowed.includes(k)) return { ok: false, status: 400, error: "unknown_field", field: k };
  }
  return { ok: true, data: data as Record<string, unknown> };
}

export function strictError(c: Context, b: Exclude<StrictBody, { ok: true }>) {
  // The offending key name is not echoed: it may itself be data.
  return c.json({ error: b.error }, b.status);
}
