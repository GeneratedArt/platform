/**
 * REL-307 (#53): master routes (owner only, kept own-data pieces only).
 *
 *   POST /v1/pieces/:id/masters                 { variant_id, crop? } → 202 queued (200 when it exists)
 *   GET  /v1/pieces/:id/masters/:mid            state, size, sha256 when ready
 *   GET  /v1/pieces/:id/masters/:mid/preview    ≤ 1200 px preview of a ready master
 *
 * The master file itself is never served to the browser: it goes to the
 * supplier through copyMasterToOrdered at order time.
 */
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { nowSeconds } from "../consumer/session";
import { PieceNotFound, SampleNotOrderable } from "../consumer/pieces/guard";
import { registerPieceDeleteHook } from "../consumer/pieces/delete";
import { MasterError, ownedMaster, processQueue, rendererFor, requestMaster, type MasterRow } from "./service";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_BODY = 2048;

// Piece deletion removes the rows; the objects go with masters/draft/{piece}/.
registerPieceDeleteHook(async (env, pieceId) => {
  await env.CONSUMER_DB!.prepare("DELETE FROM master_renders WHERE piece_id = ?").bind(pieceId).run();
});

const notFound = (c: Ctx) => c.json({ error: "not_found" }, 404);
export function publicMaster(m: MasterRow) {
  return {
    id: m.id, piece_id: m.piece_id, variant_id: m.variant_id, crop: JSON.parse(m.crop_json), engine_version: m.engine_version,
    width_px: m.width_px, height_px: m.height_px, format: m.format, state: m.state,
    ...(m.state === "ready" ? { sha256: m.sha256, bytes: m.bytes, preview_url: `/v1/pieces/${m.piece_id}/masters/${m.id}/preview` } : {}),
    ...(m.state === "failed" ? { error_code: m.error_code } : {}),
  };
}

export async function requestMasterHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  if (!ID.test(id)) return notFound(c);
  const text = await c.req.text();
  if (text.length > MAX_BODY) return c.json({ error: "body_too_large" }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return c.json({ error: "invalid_body" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "invalid_body" }, 400);
  try {
    const { master, created } = await requestMaster(c.env, consumer.accountId, id, body, nowSeconds());
    const renderer = rendererFor(c.env);
    if (created && renderer) {
      // Mock path only: render in the background of this request. The Browser Run
      // Workflow (S02 bindings) replaces this with its own trigger.
      const work = processQueue(c.env, renderer, nowSeconds, 1).catch(() => undefined);
      try { c.executionCtx.waitUntil(work); } catch { await work; }
    }
    return c.json({ master: publicMaster(master) }, created ? 202 : 200);
  } catch (e) {
    if (e instanceof PieceNotFound) return notFound(c);
    if (e instanceof SampleNotOrderable) return c.json({ error: e.code }, 422);
    if (e instanceof MasterError) return c.json({ error: e.code }, e.status as 400);
    throw e;
  }
}

export async function getMasterHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "", mid = c.req.param("mid") ?? "";
  if (!ID.test(id) || !ID.test(mid)) return notFound(c);
  const m = await ownedMaster(c.env.CONSUMER_DB!, mid, id, consumer.accountId);
  if (!m) return notFound(c);
  return c.json({ master: publicMaster(m) });
}

export async function getMasterPreviewHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "", mid = c.req.param("mid") ?? "";
  c.header("Cache-Control", "private, no-store");
  if (!ID.test(id) || !ID.test(mid)) return notFound(c);
  const m = await ownedMaster(c.env.CONSUMER_DB!, mid, id, consumer.accountId);
  const obj = m && m.state === "ready" && m.preview_key && c.env.CONSUMER_BUCKET ? await c.env.CONSUMER_BUCKET.get(m.preview_key) : null;
  if (!obj) return notFound(c);
  return new Response(obj.body as ReadableStream, { headers: { "content-type": "image/png", "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
