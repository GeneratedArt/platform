/**
 * REL-307 (#53): a verified master per piece, variant, crop and engine version.
 *
 * Lifecycle: queued → rendering → ready | failed; ready → expired (retention).
 * - request: sample guard (assertOrderable), active variant, quotas, one row per
 *   (piece, variant, crop_hash, engine_version), so a repeated request returns the same master.
 * - claim: conditional UPDATE, so at most MASTER_RENDER_MAX_CONCURRENT render at once
 *   across all isolates (counted in D1, not memory).
 * - run: render → put to masters/draft/{piece}/{id}.png → read the STORED object back
 *   and verify it as a stream (verify.ts). Only a verified object becomes `ready`
 *   with its SHA-256; anything else is deleted and the row fails with a code.
 * - dispatch: the minute cron (runMasterQueue) reaps, then runs what is queued: every Browser Run
 *   render, and any render that went back to the queue after a failed or stuck attempt.
 * - reap: a `rendering` row older than 15 min goes back to the queue, failing after 3 attempts.
 * - copyMasterToOrdered: copies the stored bytes (never re-renders) to
 *   masters/ordered/{order_id}/ and checks the hash of what it copied.
 */
import type { Env } from "../types";
import { assertOrderable } from "../consumer/pieces/guard";
import { verifyMasterStream } from "./verify";
import { mockRenderer } from "./mock";
import { browserRenderer } from "./browser";
export { browserRenderer };
import { RenderRefused, type Crop, type MasterJob, type MasterRenderer } from "./types";

export const MASTER_RENDER_PER_ACCOUNT_HOUR = 6;
export const MASTER_RENDER_MAX_CONCURRENT = 4;
export const MASTER_RENDER_TIMEOUT_S = 15 * 60;
export const MASTER_RENDER_MAX_ATTEMPTS = 3;
export const SUPPORTED_ENGINE_VERSIONS = ["1.0.0"] as const;
export const IDENTITY_CROP: Crop = { x: 0, y: 0, scale: 1000 };

export type MasterState = "queued" | "rendering" | "ready" | "failed" | "expired";
export interface MasterRow {
  id: string; piece_id: string; account_id: string; variant_id: string; crop_json: string; crop_hash: string;
  engine_version: string; width_px: number; height_px: number; format: "png" | "jpeg"; state: MasterState;
  attempts: number; r2_key: string | null; preview_key: string | null; sha256: string | null; bytes: number | null;
  renderer_version: string | null; error_code: string | null; created_at: number; started_at: number | null; finished_at: number | null;
}

export class MasterError extends Error {
  constructor(public code: string, public status: number) { super(code); this.name = "MasterError"; }
}

export const masterKey = (pieceId: string, id: string) => `masters/draft/${pieceId}/${id}.png`;
export const masterPreviewKey = (pieceId: string, id: string) => `masters/draft/${pieceId}/${id}.preview.png`;
export const orderedKey = (orderId: string, id: string) => `masters/ordered/${orderId}/${id}.png`;

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

/** Crop in thousandths of the artwork: scale ≥ 1000 zooms in; x, y offset the window. */
export function validateCrop(raw: unknown): Crop {
  if (raw === undefined || raw === null) return { ...IDENTITY_CROP };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new MasterError("invalid_crop", 400);
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !["x", "y", "scale"].includes(k))) throw new MasterError("invalid_crop", 400);
  const { x, y, scale } = o;
  if (![x, y, scale].every((v) => Number.isInteger(v))) throw new MasterError("invalid_crop", 400);
  const s = scale as number, cx = x as number, cy = y as number;
  if (s < 1000 || s > 4000 || cx < 0 || cy < 0 || cx > s - 1000 || cy > s - 1000) throw new MasterError("invalid_crop", 400);
  return { x: cx, y: cy, scale: s };
}
export const cropJson = (c: Crop) => JSON.stringify({ scale: c.scale, x: c.x, y: c.y });
export async function cropHash(c: Crop): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cropJson(c))));
}

/**
 * The mock (never in production), else the Browser Run page when its binding and what it needs
 * are configured, else none: requests then answer 503 and nothing is queued.
 */
export function rendererFor(env: Env): MasterRenderer | null {
  if (env.MASTER_RENDER_MOCK === "1" && env.ENVIRONMENT !== "production") return mockRenderer;
  return browserRenderer(env);
}

interface VariantRow { id: string; master_px_w: number; master_px_h: number; active: number }
/** Read seam on S07's catalogue (REL-401 #114, migration 0030). */
export async function loadVariant(db: D1Database, variantId: string): Promise<VariantRow | null> {
  try {
    return await db.prepare("SELECT id, master_px_w, master_px_h, active FROM variants WHERE id = ?").bind(variantId).first<VariantRow>();
  } catch (e) {
    if (/no such table/i.test(String((e as Error).message))) throw new MasterError("catalogue_unavailable", 503);
    throw e;
  }
}

export function jobOf(r: MasterRow): MasterJob {
  return {
    id: r.id, piece_id: r.piece_id, variant_id: r.variant_id, crop: JSON.parse(r.crop_json), crop_hash: r.crop_hash,
    engine_version: r.engine_version, width_px: r.width_px, height_px: r.height_px,
  };
}

export async function requestMaster(
  env: Env, accountId: string, pieceId: string, input: { variant_id?: unknown; crop?: unknown }, now: number,
): Promise<{ master: MasterRow; created: boolean }> {
  const db = env.CONSUMER_DB!;
  if (!rendererFor(env) || !env.CONSUMER_BUCKET) throw new MasterError("renderer_unconfigured", 503);
  if (typeof input.variant_id !== "string" || !/^[a-z0-9_]{1,64}$/.test(input.variant_id)) throw new MasterError("invalid_variant", 400);
  const crop = validateCrop(input.crop);
  await assertOrderable(db, pieceId, accountId);
  const v = await loadVariant(db, input.variant_id);
  if (!v || !v.active) throw new MasterError("invalid_variant", 400);
  const piece = await db.prepare("SELECT engine_version FROM pieces WHERE id = ?").bind(pieceId).first<{ engine_version: string }>();
  const engine = piece!.engine_version;
  if (!(SUPPORTED_ENGINE_VERSIONS as readonly string[]).includes(engine)) throw new MasterError("engine_unsupported", 409);
  const ch = await cropHash(crop);

  const existing = await db.prepare("SELECT * FROM master_renders WHERE piece_id = ? AND variant_id = ? AND crop_hash = ? AND engine_version = ?")
    .bind(pieceId, v.id, ch, engine).first<MasterRow>();
  if (existing && existing.state !== "failed" && existing.state !== "expired") return { master: existing, created: false };

  const recent = await db.prepare("SELECT COUNT(*) AS n FROM master_renders WHERE account_id = ? AND created_at > ?")
    .bind(accountId, now - 3600).first<{ n: number }>();
  if ((recent?.n ?? 0) >= MASTER_RENDER_PER_ACCOUNT_HOUR) throw new MasterError("rate_limited", 429);
  const inflight = await db.prepare("SELECT COUNT(*) AS n FROM master_renders WHERE account_id = ? AND state IN ('queued', 'rendering')")
    .bind(accountId).first<{ n: number }>();
  if ((inflight?.n ?? 0) >= 1) throw new MasterError("render_in_progress", 409);

  if (existing) {
    // a failed or expired render is retried in place: same id, fresh attempt budget
    await db.prepare(`UPDATE master_renders SET state = 'queued', attempts = 0, error_code = NULL, r2_key = NULL, preview_key = NULL,
      sha256 = NULL, bytes = NULL, created_at = ?, started_at = NULL, finished_at = NULL WHERE id = ?`).bind(now, existing.id).run();
    return { master: (await getMasterRow(db, existing.id))!, created: true };
  }
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO master_renders (id, piece_id, account_id, variant_id, crop_json, crop_hash, engine_version, width_px, height_px, format, state, attempts, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'png', 'queued', 0, ?)`)
    .bind(id, pieceId, accountId, v.id, cropJson(crop), ch, engine, v.master_px_w, v.master_px_h, now).run();
  return { master: (await getMasterRow(db, id))!, created: true };
}

export function getMasterRow(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM master_renders WHERE id = ?").bind(id).first<MasterRow>();
}
export function ownedMaster(db: D1Database, id: string, pieceId: string, accountId: string) {
  return db.prepare(`SELECT m.* FROM master_renders m JOIN pieces p ON p.id = m.piece_id
    WHERE m.id = ? AND m.piece_id = ? AND m.account_id = ? AND p.status = 'kept'`).bind(id, pieceId, accountId).first<MasterRow>();
}

/** Claim the oldest queued render if fewer than `max` are rendering. One statement, so races are safe. */
export async function claimNext(db: D1Database, now: number, max = MASTER_RENDER_MAX_CONCURRENT): Promise<MasterRow | null> {
  return db.prepare(`UPDATE master_renders SET state = 'rendering', started_at = ?1, attempts = attempts + 1
    WHERE id = (SELECT id FROM master_renders WHERE state = 'queued' ORDER BY created_at, id LIMIT 1)
      AND (SELECT COUNT(*) FROM master_renders WHERE state = 'rendering') < ?2
    RETURNING *`).bind(now, max).first<MasterRow>();
}

async function finish(db: D1Database, id: string, set: Partial<MasterRow>, now: number) {
  const cols = Object.keys(set);
  await db.prepare(`UPDATE master_renders SET ${cols.map((k) => `${k} = ?`).join(", ")}, finished_at = ? WHERE id = ? AND state = 'rendering'`)
    .bind(...cols.map((k) => (set as Record<string, unknown>)[k]), now, id).run();
}

/** Run one claimed render to a verified stored master, or fail it with a code. */
export async function runMasterRender(env: Env, row: MasterRow, renderer: MasterRenderer, now: () => number): Promise<MasterRow | null> {
  const db = env.CONSUMER_DB!, bucket = env.CONSUMER_BUCKET!;
  const job = jobOf(row);
  const key = masterKey(row.piece_id, row.id), pkey = masterPreviewKey(row.piece_id, row.id);
  let out;
  try {
    out = await renderer.render(job);
  } catch (e) {
    // a refusal is final; anything else (browser gone, timeout, damaged transfer) is tried again
    const refused = e instanceof RenderRefused;
    const retry = !refused && row.attempts < MASTER_RENDER_MAX_ATTEMPTS;
    await db.prepare(`UPDATE master_renders SET state = ?, error_code = ?, started_at = NULL, finished_at = ? WHERE id = ? AND state = 'rendering' AND attempts = ?`)
      .bind(retry ? "queued" : "failed", refused ? e.code : "render_error", retry ? null : now(), row.id, row.attempts).run();
    return getMasterRow(db, row.id);
  }
  // A render takes seconds, and the piece can be deleted or this attempt reaped meanwhile. Its
  // objects may only be written while the row is still this attempt's.
  const version = out.version ?? renderer.version;
  if (!(await stillOurs(db, row))) return getMasterRow(db, row.id);
  await bucket.put(key, out.master, { httpMetadata: { contentType: "image/png" } });
  if (!(await stillOurs(db, row))) return dropped(env, row);
  const stored = await bucket.get(key);
  const v = stored ? await verifyMasterStream(stored.body as ReadableStream<Uint8Array>, { width: row.width_px, height: row.height_px }) : null;
  if (!v || !v.ok) {
    await bucket.delete(key);
    await finish(db, row.id, { state: "failed", error_code: `verify_${v?.code ?? "missing"}`, renderer_version: version }, now());
    return getMasterRow(db, row.id);
  }
  await bucket.put(pkey, out.preview, { httpMetadata: { contentType: "image/png" } });
  await finish(db, row.id, {
    state: "ready", r2_key: key, preview_key: pkey, sha256: v.sha256, bytes: v.bytes, renderer_version: version, error_code: null,
  }, now());
  return (await stillThere(db, row.id)) ? getMasterRow(db, row.id) : dropped(env, row);
}

const stillThere = async (db: D1Database, id: string) => (await db.prepare("SELECT 1 AS x FROM master_renders WHERE id = ?").bind(id).first()) !== null;
const stillOurs = async (db: D1Database, row: MasterRow) =>
  (await db.prepare("SELECT 1 AS x FROM master_renders WHERE id = ? AND state = 'rendering' AND attempts = ?").bind(row.id, row.attempts).first()) !== null;
/** The row went (piece deleted) while its objects were being written: remove them. A row that another attempt took over keeps its own. */
async function dropped(env: Env, row: MasterRow): Promise<MasterRow | null> {
  const now = await getMasterRow(env.CONSUMER_DB!, row.id);
  if (!now) await env.CONSUMER_BUCKET!.delete([masterKey(row.piece_id, row.id), masterPreviewKey(row.piece_id, row.id)]);
  return now;
}

/** Run queued renders, oldest first. Returns the rows it ran (a row deleted meanwhile is left out). */
export async function processQueue(env: Env, renderer: MasterRenderer, now: () => number, limit = 10): Promise<MasterRow[]> {
  const done: MasterRow[] = [];
  for (let i = 0; i < limit; i++) {
    const row = await claimNext(env.CONSUMER_DB!, now());
    if (!row) break;
    const r = await runMasterRender(env, row, renderer, now);
    if (r) done.push(r);
  }
  return done;
}

/**
 * The minute cron: return stuck renders to the queue, then run the oldest queued one. One per tick
 * keeps one master (tens of megabytes) per run in memory and leaves a minute between attempts.
 * claimNext holds the global cap, so ticks that overlap are safe.
 */
export async function runMasterQueue(env: Env, now: () => number, renderer = rendererFor(env)): Promise<void> {
  if (!env.CONSUMER_DB) return;
  await reapStuck(env.CONSUMER_DB, now());
  if (!renderer || !env.CONSUMER_BUCKET) return;
  await processQueue(env, renderer, now, 1);
}

/** Renders queued ahead of this one, plus those running, for a queued row. */
export async function queuedAhead(db: D1Database, m: MasterRow): Promise<number> {
  if (m.state !== "queued") return 0;
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM master_renders WHERE state = 'rendering'
    OR (state = 'queued' AND (created_at < ?1 OR (created_at = ?1 AND id < ?2)))`).bind(m.created_at, m.id).first<{ n: number }>();
  return r?.n ?? 0;
}

/** Return stuck renders to the queue; fail them after MASTER_RENDER_MAX_ATTEMPTS. */
export async function reapStuck(db: D1Database, now: number): Promise<number> {
  const cutoff = now - MASTER_RENDER_TIMEOUT_S;
  const r1 = await db.prepare(`UPDATE master_renders SET state = 'failed', error_code = 'timeout', finished_at = ?
    WHERE state = 'rendering' AND started_at < ? AND attempts >= ?`).bind(now, cutoff, MASTER_RENDER_MAX_ATTEMPTS).run();
  const r2 = await db.prepare(`UPDATE master_renders SET state = 'queued', started_at = NULL, error_code = 'timeout'
    WHERE state = 'rendering' AND started_at < ?`).bind(cutoff).run();
  return (r1.meta?.changes ?? 0) + (r2.meta?.changes ?? 0);
}

/**
 * Copy a ready master's stored bytes to masters/ordered/{order_id}/ for the
 * supplier (REL-403/404). Never re-renders. Fails closed if the bytes read
 * do not hash to the recorded SHA-256.
 */
export async function copyMasterToOrdered(env: Env, masterId: string, orderId: string): Promise<{ key: string; sha256: string; bytes: number }> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) throw new MasterError("invalid_order", 400);
  const db = env.CONSUMER_DB!, bucket = env.CONSUMER_BUCKET!;
  const m = await getMasterRow(db, masterId);
  if (!m || m.state !== "ready" || !m.r2_key || !m.sha256) throw new MasterError("master_not_ready", 409);
  const obj = await bucket.get(m.r2_key);
  if (!obj) throw new MasterError("master_missing", 503);
  const bytes = new Uint8Array(await obj.arrayBuffer());
  const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
  if (sha !== m.sha256) throw new MasterError("master_hash_mismatch", 503);
  const key = orderedKey(orderId, m.id);
  await bucket.put(key, bytes, { httpMetadata: { contentType: "image/png" }, sha256: sha } as R2PutOptions);
  return { key, sha256: sha, bytes: bytes.length };
}
