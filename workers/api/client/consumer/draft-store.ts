// Browser draft store (REL-102 #42): IndexedDB database `ga-make` v1,
// object store `draft` keyed by draft_id. One record holds what is needed
// to redraw a piece after a reload — never the raw imported series.
// Records expire 30 days after their last update (D12) and are deleted on
// load. "Clear this device" deletes every record.

export const DB_NAME = "ga-make";
export const DB_VERSION = 1;
export const STORE = "draft";
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_RECIPE_POINTS = 600;

// schema_version 2 (REL-306 #52): adds the optional `capture_id` of the
// capture chosen for Keep, so a reload or the sign-in round trip restores
// the same capture and the Keep request replays its Idempotency-Key (see
// keep-scope.ts) instead of keeping a second piece. Version 1 records are
// still read as they are and become version 2 on their next save; the
// IndexedDB store itself is unchanged (DB_VERSION 1).
export const SCHEMA_VERSION = 2;
// A UUIDv4, or S03's fallback for browsers without crypto.randomUUID
// (16 random bytes as 32 hex characters, client/make/captures.ts).
const CAPTURE_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9a-f]{32})$/;

// The kind of signal, as a closed band (REL-303 D4): the server's own
// KEEP_SIGNAL_KINDS (src/signals/schema.ts CONNECT_KINDS plus "other").
// Never a column name, unit, device or reading. Version 2 only, optional:
// a draft without it makes Keep send "other" for an import (S05's rule).
export const DRAFT_SIGNAL_KINDS = ["heart_rate", "sleep_stage", "workout_heart_rate", "other"] as const;
export type DraftSignalKind = (typeof DRAFT_SIGNAL_KINDS)[number];

export interface LocalDraft {
  draft_id: string;
  schema_version: 1 | 2;
  /** Random id minted with the capture (UUIDv4, or 32 random hex); never derived from data. */
  capture_id?: string;
  entry_path: "connect" | "import" | "sample";
  is_sample: boolean;
  style_id: string;
  step: number;
  recipe: number[];
  provenance: { source_class?: string; signal_kind?: DraftSignalKind; duration_band?: string; coverage_band?: string };
  capture_time: number | null;
  engine_version: string;
  updated_at: number;
  expires_at: number;
}

const ALLOWED_KEYS = new Set([
  "draft_id", "schema_version", "entry_path", "is_sample", "style_id", "step", "recipe",
  "provenance", "capture_time", "engine_version", "updated_at", "expires_at", "capture_id",
]);

// Refuses anything that is not a draft record, so a raw series or a label
// can never be persisted by mistake.
export function validateDraft(d: LocalDraft): void {
  for (const k of Object.keys(d)) if (!ALLOWED_KEYS.has(k)) throw new Error(`draft_unknown_field:${k}`);
  if (d.schema_version !== 1 && d.schema_version !== 2) throw new Error("draft_schema_version");
  if (d.capture_id !== undefined && (d.schema_version !== 2 || typeof d.capture_id !== "string" || !CAPTURE_ID.test(d.capture_id))) throw new Error("draft_capture_id");
  if (!Array.isArray(d.recipe) || d.recipe.length > MAX_RECIPE_POINTS) throw new Error("draft_recipe_too_long");
  for (const v of d.recipe) if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw new Error("draft_recipe_not_normalised");
  for (const k of Object.keys(d.provenance ?? {})) {
    if (!["source_class", "signal_kind", "duration_band", "coverage_band"].includes(k)) throw new Error(`draft_unknown_provenance:${k}`);
  }
  const sk = (d.provenance as Record<string, unknown> | undefined)?.signal_kind;
  if (sk !== undefined && (d.schema_version !== 2 || !(DRAFT_SIGNAL_KINDS as readonly unknown[]).includes(sk))) throw new Error("draft_signal_kind");
}

function open(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "draft_id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const s = t.objectStore(STORE);
    const req = fn(s);
    let result: T | undefined;
    if (req) req.onsuccess = () => (result = req.result);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function saveDraft(d: Omit<LocalDraft, "updated_at" | "expires_at" | "schema_version">, now = Date.now()): Promise<LocalDraft> {
  const rec: LocalDraft = { ...d, schema_version: SCHEMA_VERSION, updated_at: now, expires_at: now + DRAFT_TTL_MS };
  if (rec.capture_id === undefined) delete rec.capture_id;
  validateDraft(rec);
  const db = await open();
  try {
    await tx(db, "readwrite", (s) => s.put(rec));
  } finally {
    db.close();
  }
  return rec;
}

export async function loadDraft(id: string, now = Date.now()): Promise<LocalDraft | null> {
  const db = await open();
  try {
    const rec = (await tx<LocalDraft>(db, "readonly", (s) => s.get(id))) ?? null;
    if (rec && rec.expires_at <= now) {
      await tx(db, "readwrite", (s) => s.delete(id));
      return null;
    }
    return rec;
  } finally {
    db.close();
  }
}

// Deletes every record past its expiry. Run on page load.
export async function purgeExpired(now = Date.now()): Promise<number> {
  const db = await open();
  try {
    const all = (await tx<LocalDraft[]>(db, "readonly", (s) => s.getAll())) ?? [];
    const old = all.filter((r) => r.expires_at <= now);
    for (const r of old) await tx(db, "readwrite", (s) => s.delete(r.draft_id));
    return old.length;
  } finally {
    db.close();
  }
}

export async function countDrafts(): Promise<number> {
  const db = await open();
  try {
    return (await tx<number>(db, "readonly", (s) => s.count())) ?? 0;
  } finally {
    db.close();
  }
}

// "Clear this device": every local record goes.
export async function clearLocalDraft(): Promise<void> {
  const db = await open();
  try {
    await tx(db, "readwrite", (s) => s.clear());
  } finally {
    db.close();
  }
}
