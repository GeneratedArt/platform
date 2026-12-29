/**
 * REL-305 (#46): kept pieces.
 *
 *   POST   /v1/pieces              keep (REL-303 derivation, encrypted recipe, cleaned preview)
 *   GET    /v1/pieces              the caller's kept pieces
 *   GET    /v1/pieces/:id          one piece with its recipe and its orders (owner only)
 *   GET    /v1/pieces/:id/preview  preview PNG (owner only); ?size=small is the
 *                                  library's small JPEG, which the list links to
 *   DELETE /v1/pieces/:id          delete (owner only)
 *
 * The kept number appears only in the JSON body of the owner's POST and
 * GET /:id, always with Cache-Control: no-store. Recipe points, the kept
 * number, preview bytes and request bodies are never logged.
 * An unknown id, another account's piece and a piece in `saving` or
 * `deleting` all get the same 404 body.
 */
import type { Context } from "hono";
import type { Env } from "../../types";
import type { AuthVariables } from "../../auth/middleware";
import { checkRateLimit } from "../../lib/rateLimit";
import { deriveAtKeep, DerivationUnconfigured, type Derived } from "../derive";
import { KeepError, MAX_KEEP_BYTES } from "../recipe";
import { encryptRecipe, decryptRecipe, pieceKeys as keys, PieceCryptoError } from "./crypto";
import { cleanPreviewPng, decodeBase64, PreviewError } from "./png";
import { keptForPiece, orderEffectOfPiece, ordersOfPiece } from "../../account/orderParticipant";
import { smallPreview } from "./thumb";
import { removePiece, removePieces } from "../../account/pieceRemoval";
import { PaymentError } from "../../payments/types";
import { registerMergeRule } from "../merge";
import { emit } from "../../analytics/emit";
import { registerWithdrawEffect } from "../../consent/service";
import { nowSeconds } from "../session";
import {
  byIdempotencyKey, countKept, insertSavingStatements, listKept, markKeptStatements, ownedAnyStatus, ownedKept, pieceIdsOf,
  previewKey, recipeKey, smallPreviewKey, type PieceWithInputs,
} from "../../db/consumer/pieces";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const KEEPS_PER_HOUR = 20;
export const MAX_PIECES = 50;
export const PAGE_SIZE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Guest pieces move to the member on merge; withdrawing keep_recipe deletes them.
registerMergeRule({ table: "pieces", column: "account_id", mode: "repoint" });
registerWithdrawEffect("keep_recipe", async (env, accountId) => {
  const r = await removePieces(env, await pieceIdsOf(env.CONSUMER_DB!, accountId));
  return [`pieces_deleted:${r.deleted}`, ...(r.deferred ? [`pieces_deferred:${r.deferred}`] : [])];
});

const err = (c: Ctx, status: number, error: string) => c.json({ error }, status as 400);
const notFound = (c: Ctx) => c.json({ error: "not_found" }, 404);
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (b: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", b));

function storageReady(env: Env): boolean {
  if (!env.CONSUMER_BUCKET || !env.CONSUMER_DB) return false;
  try { return atob(keys(env)[writeVersion(env)] ?? "").length === 32; } catch { return false; }
}
/** New recipes use the newest key; older objects name the key that opens them. */
function writeVersion(env: Env): 1 | 2 { return env.PIECE_KEY_V2 ? 2 : 1; }

const provenanceOf = (p: PieceWithInputs) => ({ source_class: p.source_class, signal_kind: p.signal_kind, duration_band: p.duration_band, coverage_band: p.coverage_band });

function publicPiece(p: PieceWithInputs, withNumber: boolean) {
  return {
    id: p.id,
    status: p.status,
    is_sample: !!p.is_sample,
    orderable: !p.is_sample,
    style_id: p.style_id,
    engine_version: p.engine_version,
    ...(withNumber ? { kept_number: p.kept_number } : {}),
    provenance: provenanceOf(p),
    kept_at: p.kept_at,
    preview_url: `/v1/pieces/${p.id}/preview`,
  };
}

/** Finish a `saving` piece from the first missing step. Puts overwrite. False: the piece was deleted meanwhile, and nothing of it is left. */
async function completeKeep(env: Env, accountId: string, pieceId: string, d: Derived, preview: Uint8Array): Promise<boolean> {
  try {
    await storeKeep(env, accountId, pieceId, d, preview);
  } catch (e) {
    await clearIfGone(env, pieceId).catch(() => {}); // the save's own error is the one to report
    throw e;
  }
  return !(await clearIfGone(env, pieceId));
}

/** A delete may have cleared the bucket before the save's puts, and nothing points at the files then. */
async function clearIfGone(env: Env, pieceId: string): Promise<boolean> {
  const p = await env.CONSUMER_DB!.prepare("SELECT status FROM pieces WHERE id = ?").bind(pieceId).first<{ status: string }>();
  if (p && p.status !== "deleting") return false;
  await env.CONSUMER_BUCKET!.delete([recipeKey(pieceId), previewKey(pieceId), smallPreviewKey(pieceId)]);
  return true;
}

async function storeKeep(env: Env, accountId: string, pieceId: string, d: Derived, preview: Uint8Array): Promise<void> {
  const r = d.request;
  const version = writeVersion(env);
  const obj = await encryptRecipe(keys(env)[version], version, pieceId, {
    schema_version: r.schema_version, engine_version: r.engine_version, style_id: r.style_id, capture_t_ms: r.capture_t_ms, points_q16: r.recipe.points_q16,
  });
  await env.CONSUMER_BUCKET!.put(recipeKey(pieceId), obj, { httpMetadata: { contentType: "application/octet-stream" } });
  await env.CONSUMER_DB!.prepare("UPDATE piece_inputs SET ciphertext_sha256 = ?, key_version = ? WHERE piece_id = ?").bind(await sha256(obj), version, pieceId).run();
  await env.CONSUMER_BUCKET!.put(previewKey(pieceId), preview, { httpMetadata: { contentType: "image/png" } });
  await env.CONSUMER_DB!.batch(markKeptStatements(env.CONSUMER_DB!, pieceId, accountId, nowSeconds()));
}

export async function createPieceHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const env = c.env;
  if (env.CONSUMER_KEEP_ENABLED !== "1") return err(c, 503, "keep_unavailable");
  const consumer = c.get("consumer")!;
  const idem = c.req.header("idempotency-key");
  if (!idem || !UUID.test(idem)) return err(c, 400, "idempotency_key_required");

  const declared = c.req.header("content-length");
  if (declared !== undefined && Number(declared) > MAX_KEEP_BYTES) return err(c, 413, "body_too_large");
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > MAX_KEEP_BYTES) return err(c, 413, "body_too_large");
  let body: unknown;
  try { body = JSON.parse(text); } catch { return err(c, 400, "invalid_body"); }

  let d: Derived;
  try {
    d = await deriveAtKeep(env.SIGNAL_SALT, body);
  } catch (e) {
    if (e instanceof KeepError) return err(c, e.status, e.code);
    if (e instanceof DerivationUnconfigured) return err(c, 503, "derivation_unconfigured");
    throw e;
  }
  if (!storageReady(env)) return err(c, 503, "storage_unconfigured");
  if (!d.request.preview) return err(c, 400, "invalid_preview");
  let preview;
  try {
    preview = cleanPreviewPng(decodeBase64(d.request.preview.png_base64), { width: d.request.preview.width, height: d.request.preview.height });
  } catch (e) {
    if (e instanceof PreviewError) return err(c, 400, "invalid_preview");
    throw e;
  }

  const db = env.CONSUMER_DB!;
  const existing = await byIdempotencyKey(db, consumer.accountId, idem);
  if (existing) {
    if (existing.kept_number !== d.kept_number) return err(c, 409, "idempotency_conflict");
    if (existing.status === "deleting") return err(c, 409, "idempotency_conflict");
    if (existing.status === "saving" && !(await completeKeep(env, consumer.accountId, existing.id, d, preview.png))) return err(c, 409, "idempotency_conflict");
    const done = await ownedKept(db, existing.id, consumer.accountId);
    return c.json({ piece: publicPiece(done!, true) }, 200);
  }

  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `keep:${consumer.accountId}`, limit: KEEPS_PER_HOUR, windowSeconds: 3600 });
  if (!rl.ok) return err(c, 429, "rate_limited");
  if ((await countKept(db, consumer.accountId)) >= MAX_PIECES) return err(c, 409, "piece_limit");

  const id = crypto.randomUUID();
  const now = nowSeconds();
  try {
    await db.batch(insertSavingStatements(db, {
      id, account_id: consumer.accountId, is_sample: d.source_class === "sample" ? 1 : 0, style_id: d.request.style_id,
      engine_version: d.request.engine_version, schema_version: d.request.schema_version,
      preview_key: previewKey(id), preview_sha256: await sha256(preview.png), preview_w: preview.width, preview_h: preview.height,
      idempotency_key: idem, created_at: now,
    }, {
      piece_id: id, source_class: d.source_class, signal_kind: d.request.provenance.signal_kind,
      duration_band: d.request.provenance.duration_band, coverage_band: d.request.provenance.coverage_band,
      point_count: d.point_count, kept_number: d.kept_number, number_version: d.number_version, salt_version: d.salt_version,
      recipe_key: recipeKey(id), ciphertext_sha256: "", key_version: writeVersion(env), created_at: now,
    }));
  } catch (e) {
    // A concurrent request with the same key won the UNIQUE claim: resume it.
    const raced = await byIdempotencyKey(db, consumer.accountId, idem);
    if (!raced) {
      const a = await db.prepare("SELECT deletion_state FROM accounts WHERE id = ?").bind(consumer.accountId).first<{ deletion_state: string }>();
      if (a?.deletion_state !== "active") return err(c, 401, "unauthenticated"); // deleted while this save was on its way
      throw e;
    }
    if (raced.kept_number !== d.kept_number) return err(c, 409, "idempotency_conflict");
    if (raced.status === "saving" && !(await completeKeep(env, consumer.accountId, raced.id, d, preview.png))) return err(c, 409, "idempotency_conflict");
    const done = await ownedKept(db, raced.id, consumer.accountId);
    return c.json({ piece: publicPiece(done!, true) }, 200);
  }
  if (!(await completeKeep(env, consumer.accountId, id, d, preview.png))) return err(c, 409, "idempotency_conflict");
  // REL-604a (#41): once per new piece (an idempotent replay above does not count); no id or property.
  emit(env, "piece_kept");
  const piece = await ownedKept(db, id, consumer.accountId);
  return c.json({ piece: publicPiece(piece!, true) }, 201);
}

export async function listPiecesHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  let cursor: { created_at: number; id: string } | null = null;
  const raw = c.req.query("cursor");
  if (raw) {
    const m = /^(\d{1,12})\.([0-9a-f-]{36})$/.exec(raw);
    if (!m) return err(c, 400, "invalid_cursor");
    cursor = { created_at: Number(m[1]), id: m[2] };
  }
  const rows = await listKept(c.env.CONSUMER_DB!, consumer.accountId, cursor, PAGE_SIZE);
  const page = rows.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  return c.json({
    pieces: page.map((p) => ({
      id: p.id, is_sample: !!p.is_sample, orderable: !p.is_sample, style_id: p.style_id,
      engine_version: p.engine_version, provenance: provenanceOf(p), kept_at: p.kept_at, preview_url: `/v1/pieces/${p.id}/preview?size=small`,
    })),
    next_cursor: rows.length > PAGE_SIZE && last ? `${last.created_at}.${last.id}` : null,
  });
}

export async function getPieceHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  if (!ID.test(id)) return notFound(c);
  const p = await ownedKept(c.env.CONSUMER_DB!, id, consumer.accountId);
  if (!p || !c.env.CONSUMER_BUCKET) return notFound(c);
  const obj = await c.env.CONSUMER_BUCKET.get(p.recipe_key);
  if (!obj) return err(c, 503, "storage_unavailable");
  let plain;
  try { plain = await decryptRecipe(keys(c.env), p.id, new Uint8Array(await obj.arrayBuffer())); }
  catch (e) { if (e instanceof PieceCryptoError) return err(c, 503, "storage_unavailable"); throw e; }
  const [on_delete, orders] = await Promise.all([orderEffectOfPiece(c.env, consumer.accountId, id), ordersOfPiece(c.env, consumer.accountId, id)]);
  return c.json({ piece: { ...publicPiece(p, true), schema_version: plain.schema_version, capture_t_ms: plain.capture_t_ms, recipe: { points_q16: plain.points_q16 }, on_delete, orders } });
}

export async function getPiecePreviewHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  c.header("Cache-Control", "private, no-store");
  if (!ID.test(id)) return notFound(c);
  const p = await ownedKept(c.env.CONSUMER_DB!, id, consumer.accountId);
  if (!p || !c.env.CONSUMER_BUCKET) return notFound(c);
  const image = (body: BodyInit, type: string) => new Response(body, { headers: { "content-type": type, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
  if (c.req.query("size") === "small") {
    const small = await smallPreview(c.env, id);
    if (small) return image(small as BodyInit, "image/jpeg");
  }
  const obj = await c.env.CONSUMER_BUCKET.get(previewKey(id));
  return obj ? image(obj.body as ReadableStream, "image/png") : notFound(c);
}

export async function deletePieceHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  const id = c.req.param("id") ?? "";
  c.header("Cache-Control", "no-store");
  if (!ID.test(id)) return notFound(c);
  if (!c.env.CONSUMER_BUCKET) return err(c, 503, "storage_unconfigured");
  const p = await ownedAnyStatus(c.env.CONSUMER_DB!, id, consumer.accountId);
  if (!p) return notFound(c);
  // REL-309 (#77): orders first (src/account/pieceRemoval.ts). Refused, the
  // piece stays: a payment that just went through is claimed and a later
  // retry deletes the piece; an order whose print file could not be copied is
  // held by its own step, which has alerted.
  const kept = await keptForPiece(c.env, consumer.accountId, id);
  let outcome;
  try {
    outcome = await removePiece(c.env, id);
  } catch (e) {
    // The provider could not be asked, or a checkout is being opened now.
    if (e instanceof PaymentError || /^(attempt_creating|session_not_expired)$/.test((e as Error).message)) return err(c, 503, "payment_unavailable");
    throw e;
  }
  if (outcome !== "deleted") return err(c, 409, outcome);
  emit(c.env, "piece_deleted");
  return kept ? c.json({ deleted: true, ...kept }) : c.body(null, 204);
}
