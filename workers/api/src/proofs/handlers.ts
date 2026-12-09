/**
 * REL-308 (#54): proofs, numbered per piece and variant, immutable once approved.
 *
 *   POST /v1/pieces/:id/proofs                   {variant_id, crop} → 201 (200 for the same crop)
 *   GET  /v1/pieces/:id/proofs                   newest first
 *   GET  /v1/pieces/:id/proofs/:pid              one proof with its master facts
 *   GET  /v1/pieces/:id/proofs/:pid/preview      the REL-307 preview of this proof's master
 *   POST /v1/pieces/:id/proofs/:pid/approve      {acknowledged:true}
 *
 * Every proof points at exactly one master (REL-307 #53); approval copies
 * that master's key, SHA-256 and renderer version into the row, and the
 * SQL triggers in 0010_proofs refuse any later change. Unknown ids and
 * other accounts' pieces or proofs all get the same 404 body.
 */
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { nowSeconds } from "../consumer/session";
import { assertOrderable, PieceNotFound, SampleNotOrderable } from "../consumer/pieces/guard";
import { MasterError, processQueue, rendererFor, requestMaster, validateCrop, cropHash } from "../masters/service";
import { emit } from "../analytics/emit";
import { approveProof, insertProof, listProofs, ownedProof, proofByCrop, type ProofView } from "../db/proofs";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_BODY = 2048;
const DPI = 300;
/**
 * Version of the acknowledgement text the buyer ticks. The wording is
 * counsel's (REL-004c #27); bump this with every wording change.
 */
export const ACK_TEXT_VERSION = "proof-ack-draft-1";

const notFound = (c: Ctx) => c.json({ error: "not_found" }, 404);
const closed = (env: Env) => env.PROOFS_ENABLED !== "1";

export type ProofState = "rendering" | "ready" | "failed" | "approved";
export function proofState(p: ProofView): ProofState {
  if (p.approved_at !== null) return "approved";
  if (p.m_state === "ready") return "ready";
  if (p.m_state === "failed" || p.m_state === "expired") return "failed";
  return "rendering";
}

interface VariantFacts { name: string | null; safe_area_mm: number | null }
async function variantFacts(db: D1Database, id: string): Promise<VariantFacts> {
  try {
    return (await db.prepare("SELECT name, safe_area_mm FROM variants WHERE id = ?").bind(id).first<VariantFacts>()) ?? { name: null, safe_area_mm: null };
  } catch { return { name: null, safe_area_mm: null }; }
}

async function publicProof(db: D1Database, p: ProofView) {
  const state = proofState(p);
  const v = await variantFacts(db, p.variant_id);
  return {
    id: p.id, version: p.version, state, crop: JSON.parse(p.crop_json),
    variant: { id: p.variant_id, size_label: v.name },
    master: { width_px: p.m_width_px, height_px: p.m_height_px, renderer_version: p.renderer_version ?? p.m_renderer_version },
    safe_inset_px: v.safe_area_mm === null ? null : Math.round((v.safe_area_mm / 25.4) * DPI),
    preview_url: state === "ready" || state === "approved" ? `/v1/pieces/${p.piece_id}/proofs/${p.id}/preview` : null,
    approved_at: p.approved_at,
    failure: state === "failed" ? { code: p.m_state === "expired" ? "expired" : p.m_error_code, retryable: true } : null,
  };
}

async function readBody(c: Ctx): Promise<Record<string, unknown> | null> {
  const text = await c.req.text();
  if (text.length > MAX_BODY) return null;
  try { const b = JSON.parse(text); return b && typeof b === "object" && !Array.isArray(b) ? b : null; } catch { return null; }
}

export async function createProofHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  if (closed(c.env)) return c.json({ error: "proofs_closed" }, 503);
  const consumer = c.get("consumer")!;
  const pieceId = c.req.param("id") ?? "";
  if (!ID.test(pieceId)) return notFound(c);
  const body = await readBody(c);
  if (!body) return c.json({ error: "invalid_body" }, 400);
  const db = c.env.CONSUMER_DB!;
  try {
    const crop = validateCrop(body.crop);
    await assertOrderable(db, pieceId, consumer.accountId);
    // the master is created first (or found, or retried in place when it failed)
    const { master, created } = await requestMaster(c.env, consumer.accountId, pieceId, { variant_id: body.variant_id, crop }, nowSeconds());
    const ch = await cropHash(crop);
    let proof = await proofByCrop(db, pieceId, master.variant_id, ch, master.engine_version);
    let status = 200;
    if (!proof) {
      const row = {
        id: crypto.randomUUID(), piece_id: pieceId, account_id: consumer.accountId, variant_id: master.variant_id,
        crop_json: master.crop_json, crop_hash: ch, engine_version: master.engine_version, master_id: master.id, created_at: nowSeconds(),
      };
      // a concurrent create may take the same version number: retry once
      try { await insertProof(db, row); } catch { if (!(await proofByCrop(db, pieceId, master.variant_id, ch, master.engine_version))) await insertProof(db, row); }
      proof = await proofByCrop(db, pieceId, master.variant_id, ch, master.engine_version);
      status = 201;
    }
    const renderer = rendererFor(c.env);
    if (created && renderer) {
      const work = processQueue(c.env, renderer, nowSeconds, 1).catch(() => undefined);
      try { c.executionCtx.waitUntil(work); } catch { await work; }
    }
    const out = await publicProof(db, proof!);
    // the creation response reports `rendering` even if the mock finished in the background
    return c.json({ proof: status === 201 ? { ...out, state: out.state === "approved" ? out.state : "rendering" } : out }, status as 200);
  } catch (e) {
    if (e instanceof PieceNotFound) return notFound(c);
    if (e instanceof SampleNotOrderable) return c.json({ error: "sample_not_printable" }, 409);
    if (e instanceof MasterError) {
      if (e.code === "invalid_crop") return c.json({ error: "invalid_crop" }, 400);
      if (e.code === "invalid_variant") return c.json({ error: "variant_unavailable" }, 409);
      if (e.code === "rate_limited" || e.code === "render_in_progress") return c.json({ error: "render_quota" }, 429);
      if (e.code === "engine_unsupported") return c.json({ error: "engine_unsupported" }, 409);
      return c.json({ error: "proofs_closed" }, 503);
    }
    throw e;
  }
}

export async function listProofsHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const pieceId = c.req.param("id") ?? "";
  if (!ID.test(pieceId)) return notFound(c);
  const owns = await c.env.CONSUMER_DB!.prepare("SELECT 1 FROM pieces WHERE id = ? AND account_id = ? AND status = 'kept'").bind(pieceId, consumer.accountId).first();
  if (!owns) return notFound(c);
  const rows = await listProofs(c.env.CONSUMER_DB!, pieceId, consumer.accountId);
  return c.json({ proofs: rows.map((p) => ({ id: p.id, version: p.version, state: proofState(p), variant_id: p.variant_id, approved_at: p.approved_at })) });
}

export async function getProofHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  const pieceId = c.req.param("id") ?? "", pid = c.req.param("pid") ?? "";
  if (!ID.test(pieceId) || !ID.test(pid)) return notFound(c);
  const p = await ownedProof(c.env.CONSUMER_DB!, pid, pieceId, consumer.accountId);
  if (!p) return notFound(c);
  return c.json({ proof: await publicProof(c.env.CONSUMER_DB!, p) });
}

export async function getProofPreviewHandler(c: Ctx) {
  const consumer = c.get("consumer")!;
  const pieceId = c.req.param("id") ?? "", pid = c.req.param("pid") ?? "";
  c.header("Cache-Control", "private, no-store");
  if (!ID.test(pieceId) || !ID.test(pid)) return notFound(c);
  const p = await ownedProof(c.env.CONSUMER_DB!, pid, pieceId, consumer.accountId);
  if (!p) return notFound(c);
  if (p.m_state !== "ready" || !p.m_preview_key) return c.json({ error: "not_ready" }, 409);
  const obj = c.env.CONSUMER_BUCKET ? await c.env.CONSUMER_BUCKET.get(p.m_preview_key) : null;
  if (!obj) return notFound(c);
  return new Response(obj.body as ReadableStream, { headers: { "content-type": "image/png", "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}

export async function approveProofHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  if (closed(c.env)) return c.json({ error: "proofs_closed" }, 503);
  const consumer = c.get("consumer")!;
  const pieceId = c.req.param("id") ?? "", pid = c.req.param("pid") ?? "";
  if (!ID.test(pieceId) || !ID.test(pid)) return notFound(c);
  const db = c.env.CONSUMER_DB!;
  const before = await ownedProof(db, pid, pieceId, consumer.accountId);
  if (!before) return notFound(c);
  const body = await readBody(c);
  if (before.approved_at !== null) return c.json({ proof: await publicProof(db, before) });
  if (!body || body.acknowledged !== true) return c.json({ error: "ack_required" }, 422);
  try { await assertOrderable(db, pieceId, consumer.accountId); }
  catch (e) { if (e instanceof SampleNotOrderable) return c.json({ error: "sample_not_printable" }, 409); return notFound(c); }
  // REL-604a (#41): one event per approval that changed the row; no id or property.
  if (await approveProof(db, pid, consumer.accountId, ACK_TEXT_VERSION, nowSeconds())) emit(c.env, "proof_approved");
  const after = (await ownedProof(db, pid, pieceId, consumer.accountId))!;
  const state = proofState(after);
  if (state === "approved") return c.json({ proof: await publicProof(db, after) });
  if (state === "failed") return c.json({ error: "proof_failed" }, 409);
  return c.json({ error: "proof_not_ready" }, 409);
}
