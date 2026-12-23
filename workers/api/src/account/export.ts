/**
 * Self-serve export of a member's own data (REL-310 #94).
 *
 *   POST /v1/account/exports                 request (member, Origin, reauth ≤ 10 min)
 *   GET  /v1/account/exports                 list
 *   GET  /v1/account/exports/:id/manifest    JSON attachment (owner only)
 *   GET  /v1/account/exports/:id/files/:n    file n of the manifest (owner only)
 *
 * The job runs right after the request (waitUntil) and from the minute cron
 * (queued rows left behind, stalled builds, expiry). The manifest is sealed
 * with AES-256-GCM in the REL-305 envelope layout (format byte, key version,
 * 12-byte IV, ciphertext+tag) using the PIECE_KEY_V* ring with its own AAD
 * `ga-export-v1|{export_id}`, so it cannot be swapped for a recipe object
 * or another export. Object keys of the listed files are kept inside the
 * sealed object and are never returned, logged or mailed.
 *
 * Pieces (REL-305), proofs (REL-308) and orders (REL-400) are not known
 * here: their owners call registerExportSection. Until a section is
 * registered the manifest says so in `section_status` instead of
 * pretending the member has none.
 */
import { logEvent } from "../lib/log";
import type { Context, MiddlewareHandler } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { nowSeconds, randomId } from "../consumer/session";
import { sendMail } from "../mail";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export const EXPORT_SCHEMA_VERSION = 1;
/** Same window as DELETE /v1/account (handlers.ts REAUTH_WINDOW_S). */
const REAUTH_WINDOW_S = 600;
export const EXPORT_RATE_WINDOW_S = 24 * 3600;
export const EXPORT_STALL_S = 15 * 60;
export const EXPORT_SECTION_NAMES = ["pieces", "proofs", "orders"] as const;
export type ExportSectionName = (typeof EXPORT_SECTION_NAMES)[number];

// ------------------------------------------------------------------ registry

export interface ExportFileRef {
  kind: "preview" | "proof_image" | "master" | "other";
  /** Object key in CONSUMER_BUCKET. Never leaves the sealed object. */
  key: string;
  content_type: string;
}

export interface ExportSection {
  name: ExportSectionName;
  /** Rows for this member. Call addFile for each object to offer; it returns
   *  the file number to reference from the row (`file_n`). */
  collect(env: Env, ctx: { accountId: string; addFile(f: ExportFileRef): number }): Promise<unknown[]>;
}

export const EXPORT_SECTIONS: ExportSection[] = [];

export function registerExportSection(s: ExportSection): void {
  const i = EXPORT_SECTIONS.findIndex((x) => x.name === s.name);
  if (i >= 0) EXPORT_SECTIONS[i] = s;
  else EXPORT_SECTIONS.push(s);
}

// ------------------------------------------------------------------ sealing

const SEAL_FORMAT = 1;

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function keyRing(env: Env): Record<number, string | undefined> {
  const e = env as unknown as Record<string, string | undefined>;
  return { 1: e.PIECE_KEY_V1, 2: e.PIECE_KEY_V2 };
}

async function importKey(b64: string | undefined): Promise<CryptoKey> {
  if (!b64) throw new Error("key_unconfigured");
  let raw: Uint8Array;
  try {
    raw = b64decode(b64);
  } catch {
    throw new Error("key_unconfigured");
  }
  if (raw.length !== 32) throw new Error("key_unconfigured");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

const aad = (exportId: string) => new TextEncoder().encode(`ga-export-v1|${exportId}`);

export async function sealExport(env: Env, exportId: string, plain: unknown): Promise<Uint8Array> {
  const ring = keyRing(env);
  const version = ring[2] ? 2 : 1;
  const key = await importKey(ring[version]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(exportId) }, key, new TextEncoder().encode(JSON.stringify(plain))),
  );
  const out = new Uint8Array(14 + ct.length);
  out[0] = SEAL_FORMAT;
  out[1] = version;
  out.set(iv, 2);
  out.set(ct, 14);
  return out;
}

export async function openExport<T>(env: Env, exportId: string, obj: Uint8Array): Promise<T> {
  if (obj.length < 14 + 16 || obj[0] !== SEAL_FORMAT) throw new Error("bad_object");
  const key = await importKey(keyRing(env)[obj[1]!]);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: obj.subarray(2, 14), additionalData: aad(exportId) }, key, obj.subarray(14));
  return JSON.parse(new TextDecoder().decode(pt)) as T;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------ rows

export interface ExportRow {
  id: string;
  account_id: string;
  status: "queued" | "building" | "ready" | "failed" | "expired";
  requested_at: number;
  started_at: number | null;
  ready_at: number | null;
  expires_at: number | null;
  manifest_key: string | null;
  manifest_sha256: string | null;
  bytes: number | null;
  file_count: number | null;
  error_code: string | null;
}

const publicRow = (r: ExportRow) => ({
  id: r.id,
  status: r.status,
  requested_at: r.requested_at,
  ready_at: r.ready_at,
  expires_at: r.expires_at,
  bytes: r.bytes,
  file_count: r.file_count,
});

export function exportTtlDays(env: Env): number {
  const n = Number(env.EXPORT_TTL_DAYS);
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : 7;
}

const prefixFor = (accountId: string, exportId?: string) => `exports/${accountId}/${exportId ? exportId + "/" : ""}`;

interface Sealed {
  manifest: Record<string, unknown>;
  files: ExportFileRef[];
}

// ------------------------------------------------------------------ build

async function collectManifest(env: Env, row: ExportRow, now: number): Promise<Sealed> {
  const db = env.CONSUMER_DB!;
  const accountId = row.account_id;
  const account = await db.prepare("SELECT id, kind, created_at FROM accounts WHERE id = ?").bind(accountId).first<{ id: string; kind: string; created_at: number }>();
  if (!account) throw new Error("account_gone");
  const identities = await db
    .prepare("SELECT type, subject, verified_at, created_at FROM identities WHERE account_id = ? AND type IN ('email','wallet') ORDER BY created_at")
    .bind(accountId)
    .all<{ type: string; subject: string; verified_at: number | null; created_at: number }>();
  const passkeys = await db
    .prepare("SELECT label, device_type, backed_up, created_at, last_used_at FROM passkey_credentials WHERE account_id = ? ORDER BY created_at")
    .bind(accountId)
    .all<{ label: string | null; device_type: string | null; backed_up: number | null; created_at: number; last_used_at: number | null }>();
  // History order: ids are random, so same-second events (given, withdrawn,
  // given again) are ordered by insertion, as src/db/consents.ts reads them.
  const consents = await db
    .prepare(
      `SELECT e.purpose, e.event_type, e.policy_version, e.text_hash, e.locale, e.created_at
         FROM consent_events e JOIN consent_principals p ON p.id = e.principal_id
        WHERE p.account_id = ? ORDER BY e.created_at, e.rowid`,
    )
    .bind(accountId)
    .all<Record<string, unknown>>();

  const files: ExportFileRef[] = [];
  const addFile = (f: ExportFileRef) => {
    files.push({ kind: f.kind, key: f.key, content_type: f.content_type });
    return files.length;
  };
  const sections: Record<string, unknown[]> = {};
  const sectionStatus: Record<string, "included" | "unavailable"> = {};
  for (const name of EXPORT_SECTION_NAMES) {
    const s = EXPORT_SECTIONS.find((x) => x.name === name);
    if (!s) {
      sections[name] = [];
      sectionStatus[name] = "unavailable";
      continue;
    }
    sections[name] = await s.collect(env, { accountId, addFile });
    sectionStatus[name] = "included";
  }

  const fileList: { n: number; kind: string; content_type: string; bytes: number | null }[] = [];
  for (let i = 0; i < files.length; i++) {
    const head = env.CONSUMER_BUCKET ? await env.CONSUMER_BUCKET.head(files[i]!.key) : null;
    fileList.push({ n: i + 1, kind: files[i]!.kind, content_type: files[i]!.content_type, bytes: head ? head.size : null });
  }

  const manifest = {
    schema: "generatedart-export",
    schema_version: EXPORT_SCHEMA_VERSION,
    export_id: row.id,
    generated_at: now,
    account: { id: account.id, kind: account.kind, created_at: account.created_at },
    identities: (identities.results ?? []).map((i) => ({ type: i.type, value: i.subject, verified_at: i.verified_at, created_at: i.created_at })),
    passkeys: (passkeys.results ?? []).map((p) => ({
      label: p.label,
      device_type: p.device_type,
      backed_up: p.backed_up === null ? null : p.backed_up === 1,
      created_at: p.created_at,
      last_used_at: p.last_used_at,
    })),
    consents: consents.results ?? [],
    pieces: sections.pieces,
    proofs: sections.proofs,
    orders: sections.orders,
    section_status: sectionStatus,
    files: fileList,
    not_included: ["other people's data", "operator audit entries", "payment provider internals"],
  };
  return { manifest, files };
}

/** queued → building → ready (or failed). Safe to call twice. */
export async function buildExport(env: Env, exportId: string, now = nowSeconds()): Promise<ExportRow["status"] | null> {
  const db = env.CONSUMER_DB!;
  const claimed = await db
    .prepare("UPDATE data_exports SET status = 'building', started_at = ? WHERE id = ? AND status = 'queued'")
    .bind(now, exportId)
    .run();
  if ((claimed.meta?.changes ?? 0) !== 1) return null;
  const row = (await db.prepare("SELECT * FROM data_exports WHERE id = ?").bind(exportId).first<ExportRow>())!;
  try {
    if (!env.CONSUMER_BUCKET) throw new Error("storage_unconfigured");
    const sealedPlain = await collectManifest(env, row, now);
    const sealed = await sealExport(env, row.id, sealedPlain);
    const key = `${prefixFor(row.account_id, row.id)}manifest.json`;
    await env.CONSUMER_BUCKET.put(key, sealed, { httpMetadata: { contentType: "application/octet-stream" } });
    const manifestBytes = new TextEncoder().encode(JSON.stringify(sealedPlain.manifest));
    const sha = await sha256Hex(manifestBytes);
    const totalBytes =
      manifestBytes.byteLength +
      (sealedPlain.manifest.files as { bytes: number | null }[]).reduce((a, f) => a + (f.bytes ?? 0), 0);
    const expiresAt = now + exportTtlDays(env) * 86400;
    const done = await db
      .prepare(
        "UPDATE data_exports SET status = 'ready', ready_at = ?, expires_at = ?, manifest_key = ?, manifest_sha256 = ?, bytes = ?, file_count = ? WHERE id = ? AND status = 'building'",
      )
      .bind(now, expiresAt, key, sha, totalBytes, sealedPlain.files.length, row.id)
      .run();
    if ((done.meta?.changes ?? 0) !== 1) {
      // The account was deleted, or this build was given up, while it ran:
      // no row points at the object, so nothing else would ever remove it.
      await env.CONSUMER_BUCKET.delete(key);
      return null;
    }
    const email = await db
      .prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL ORDER BY created_at LIMIT 1")
      .bind(row.account_id)
      .first<{ subject: string }>();
    if (email) {
      await sendMail(env, {
        template: "export_ready",
        to: email.subject,
        params: { expires_days: exportTtlDays(env) },
        idempotencyKey: `export:${row.id}`,
      }).catch(() => undefined);
    }
    return "ready";
  } catch (e) {
    const code = (e as Error).message;
    const safe = /^[a-z_]{3,40}$/.test(code) ? code : "build_failed";
    await db.prepare("UPDATE data_exports SET status = 'failed', error_code = ? WHERE id = ? AND status = 'building'").bind(safe, row.id).run();
    // Only the code: never the manifest, a key or a value.
    logEvent("export_failed", { error_code: safe }, "error");
    return "failed";
  }
}

async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<number> {
  let n = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    const keys = page.objects.map((o) => o.key);
    if (keys.length) await bucket.delete(keys);
    n += keys.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return n;
}

/** Removes every export row and object of an account (REL-309 deletion). */
export async function purgeAccountExports(env: Env, accountId: string): Promise<{ rows: number; objects: number }> {
  // Objects only exist under a row; no row means nothing to list.
  const any = await env.CONSUMER_DB!.prepare("SELECT 1 AS x FROM data_exports WHERE account_id = ? LIMIT 1").bind(accountId).first();
  if (!any) return { rows: 0, objects: 0 };
  const objects = env.CONSUMER_BUCKET ? await deletePrefix(env.CONSUMER_BUCKET, prefixFor(accountId)) : 0;
  const r = await env.CONSUMER_DB!.prepare("DELETE FROM data_exports WHERE account_id = ?").bind(accountId).run();
  return { rows: r.meta?.changes ?? 0, objects };
}

/** Cron: build queued rows, fail stalled builds, expire and purge old ones. */
export async function runExportJobs(env: Env, now = nowSeconds()): Promise<{ built: number; failed: number; expired: number }> {
  if (!env.CONSUMER_DB) return { built: 0, failed: 0, expired: 0 };
  const db = env.CONSUMER_DB;
  const stalled = await db
    .prepare("UPDATE data_exports SET status = 'failed', error_code = 'stalled' WHERE status = 'building' AND started_at < ?")
    .bind(now - EXPORT_STALL_S)
    .run();
  let built = 0;
  const queued = await db.prepare("SELECT id FROM data_exports WHERE status = 'queued' ORDER BY requested_at LIMIT 5").all<{ id: string }>();
  for (const q of queued.results ?? []) if ((await buildExport(env, q.id, now)) === "ready") built++;
  const due = await db
    .prepare("SELECT id, account_id FROM data_exports WHERE status = 'ready' AND expires_at <= ? LIMIT 50")
    .bind(now)
    .all<{ id: string; account_id: string }>();
  let expired = 0;
  for (const d of due.results ?? []) {
    if (env.CONSUMER_BUCKET) await deletePrefix(env.CONSUMER_BUCKET, prefixFor(d.account_id, d.id));
    const r = await db.prepare("UPDATE data_exports SET status = 'expired', manifest_key = NULL WHERE id = ? AND status = 'ready'").bind(d.id).run();
    expired += r.meta?.changes ?? 0;
  }
  return { built, failed: stalled.meta?.changes ?? 0, expired };
}

// ------------------------------------------------------------------ handlers

const enabled = (env: Env) => env.EXPORT_ENABLED === "1";

/** First on every export route: 404 while EXPORT_ENABLED is not "1". */
export const exportGate: MiddlewareHandler<{ Bindings: Env; Variables: AuthVariables }> = async (c, next) =>
  enabled(c.env) ? next() : c.json({ error: "not_found" }, 404);

export async function requestExportHandler(c: Ctx) {
  if (!enabled(c.env)) return c.json({ error: "not_found" }, 404);
  c.header("Cache-Control", "no-store");
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const consumer = c.get("consumer")!;
  const now = nowSeconds();

  const s = await db.prepare("SELECT reauth_at FROM sessions WHERE id_hash = ?").bind(consumer.sessionHash).first<{ reauth_at: number | null }>();
  if (!s?.reauth_at || s.reauth_at < now - REAUTH_WINDOW_S) return c.json({ error: "reauth_required" }, 403);

  const acct = await db.prepare("SELECT deletion_state FROM accounts WHERE id = ?").bind(consumer.accountId).first<{ deletion_state: string }>();
  if (!acct || acct.deletion_state !== "active") return c.json({ error: "deletion_pending" }, 409);

  const open = await db
    .prepare("SELECT id, status FROM data_exports WHERE account_id = ? AND status IN ('queued','building')")
    .bind(consumer.accountId)
    .first<{ id: string; status: string }>();
  if (open) return c.json({ id: open.id, status: open.status }, 200);

  const recent = await db
    .prepare("SELECT requested_at FROM data_exports WHERE account_id = ? AND status IN ('ready','expired') AND requested_at > ? ORDER BY requested_at DESC LIMIT 1")
    .bind(consumer.accountId, now - EXPORT_RATE_WINDOW_S)
    .first<{ requested_at: number }>();
  if (recent) {
    const retry = recent.requested_at + EXPORT_RATE_WINDOW_S;
    c.header("Retry-After", String(Math.max(1, retry - now)));
    return c.json({ error: "export_rate_limited", retry_at: retry }, 429);
  }

  const id = `exp_${randomId(12)}`;
  const ins = await db
    .prepare("INSERT OR IGNORE INTO data_exports (id, account_id, status, requested_at) VALUES (?, ?, 'queued', ?)")
    .bind(id, consumer.accountId, now)
    .run();
  if ((ins.meta?.changes ?? 0) !== 1) {
    // Lost a race with a parallel request: the partial unique index kept one.
    const other = await db
      .prepare("SELECT id, status FROM data_exports WHERE account_id = ? AND status IN ('queued','building')")
      .bind(consumer.accountId)
      .first<{ id: string; status: string }>();
    if (other) return c.json({ id: other.id, status: other.status }, 200);
  }
  try {
    c.executionCtx.waitUntil(buildExport(env, id).catch(() => undefined));
  } catch {
    // No execution context (unit harness): the minute cron builds it.
  }
  return c.json({ id, status: "queued" }, 202);
}

export async function listExportsHandler(c: Ctx) {
  if (!enabled(c.env)) return c.json({ error: "not_found" }, 404);
  c.header("Cache-Control", "private, no-store");
  const consumer = c.get("consumer")!;
  const rows = await c.env.CONSUMER_DB!
    .prepare("SELECT * FROM data_exports WHERE account_id = ? ORDER BY requested_at DESC LIMIT 10")
    .bind(consumer.accountId)
    .all<ExportRow>();
  return c.json({ exports: (rows.results ?? []).map(publicRow), ttl_days: exportTtlDays(c.env) });
}

async function loadOwnReady(c: Ctx): Promise<{ row: ExportRow; sealed: Sealed } | Response> {
  if (!enabled(c.env)) return c.json({ error: "not_found" }, 404);
  c.header("Cache-Control", "private, no-store");
  const consumer = c.get("consumer")!;
  const row = await c.env.CONSUMER_DB!
    .prepare("SELECT * FROM data_exports WHERE id = ? AND account_id = ?")
    .bind(c.req.param("id"), consumer.accountId)
    .first<ExportRow>();
  if (!row) return c.json({ error: "not_found" }, 404);
  if (row.status === "expired" || (row.expires_at !== null && row.expires_at <= nowSeconds())) return c.json({ error: "export_expired" }, 410);
  if (row.status !== "ready" || !row.manifest_key) return c.json({ error: "not_ready", status: row.status }, 409);
  const obj = c.env.CONSUMER_BUCKET ? await c.env.CONSUMER_BUCKET.get(row.manifest_key) : null;
  if (!obj) return c.json({ error: "export_expired" }, 410);
  const sealed = await openExport<Sealed>(c.env, row.id, new Uint8Array(await obj.arrayBuffer()));
  return { row, sealed };
}

export async function exportManifestHandler(c: Ctx) {
  const r = await loadOwnReady(c);
  if (r instanceof Response) return r;
  c.header("Content-Disposition", 'attachment; filename="generatedart-export.json"');
  c.header("X-Content-Type-Options", "nosniff");
  return c.body(JSON.stringify(r.sealed.manifest, null, 2), 200, { "Content-Type": "application/json; charset=utf-8" });
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/tiff": "tif", "application/pdf": "pdf" };

export async function exportFileHandler(c: Ctx) {
  const r = await loadOwnReady(c);
  if (r instanceof Response) return r;
  const n = Number(c.req.param("n"));
  const ref = Number.isInteger(n) && n >= 1 ? r.sealed.files[n - 1] : undefined;
  if (!ref) return c.json({ error: "not_found" }, 404);
  const obj = c.env.CONSUMER_BUCKET ? await c.env.CONSUMER_BUCKET.get(ref.key) : null;
  if (!obj) return c.json({ error: "not_found" }, 404);
  c.header("Content-Disposition", `attachment; filename="generatedart-export-${n}.${EXT[ref.content_type] ?? "bin"}"`);
  c.header("X-Content-Type-Options", "nosniff");
  return c.body(obj.body as ReadableStream, 200, { "Content-Type": ref.content_type });
}
