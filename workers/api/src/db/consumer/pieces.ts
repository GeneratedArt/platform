// `pieces` / `piece_inputs` queries (REL-305 #46), consumer database only.
export interface PieceRow {
  id: string;
  account_id: string;
  status: "saving" | "kept" | "deleting";
  is_sample: number;
  style_id: string;
  engine_version: string;
  schema_version: number;
  preview_key: string | null;
  preview_sha256: string | null;
  preview_w: number | null;
  preview_h: number | null;
  idempotency_key: string;
  created_at: number;
  kept_at: number | null;
  updated_at: number;
}
export interface PieceInputRow {
  piece_id: string;
  source_class: "import" | "connect" | "sample";
  signal_kind: string;
  duration_band: string;
  coverage_band: string;
  point_count: number;
  kept_number: string;
  number_version: number;
  salt_version: number;
  recipe_key: string;
  ciphertext_sha256: string;
  key_version: number;
  created_at: number;
}
export type PieceWithInputs = PieceRow & Omit<PieceInputRow, "piece_id" | "created_at">;

export const recipeKey = (id: string) => `recipes/${id}.bin`;
export const previewKey = (id: string) => `previews/${id}.png`;
/** The library's small copy of the preview (consumer/pieces/thumb.ts). */
export const smallPreviewKey = (id: string) => `previews/${id}.small.jpg`;
export const draftMasterPrefix = (id: string) => `masters/draft/${id}/`;

const JOIN = `SELECT p.*, i.source_class, i.signal_kind, i.duration_band, i.coverage_band, i.point_count,
  i.kept_number, i.number_version, i.salt_version, i.recipe_key, i.ciphertext_sha256, i.key_version
  FROM pieces p JOIN piece_inputs i ON i.piece_id = p.id`;

/** No row for an account that is being deleted: the second insert then fails on its foreign key. */
export function insertSavingStatements(db: D1Database, p: Omit<PieceRow, "status" | "kept_at" | "updated_at">, i: PieceInputRow): D1PreparedStatement[] {
  return [
    db.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, preview_key, preview_sha256, preview_w, preview_h, idempotency_key, created_at, kept_at, updated_at)
      SELECT ?1, id, 'saving', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, ?12 FROM accounts WHERE id = ?2 AND deletion_state = 'active'`)
      .bind(p.id, p.account_id, p.is_sample, p.style_id, p.engine_version, p.schema_version, p.preview_key, p.preview_sha256, p.preview_w, p.preview_h, p.idempotency_key, p.created_at),
    db.prepare(`INSERT INTO piece_inputs (piece_id, source_class, signal_kind, duration_band, coverage_band, point_count, kept_number, number_version, salt_version, recipe_key, ciphertext_sha256, key_version, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`)
      .bind(i.piece_id, i.source_class, i.signal_kind, i.duration_band, i.coverage_band, i.point_count, i.kept_number, i.number_version, i.salt_version, i.recipe_key, i.ciphertext_sha256, i.key_version, i.created_at),
  ];
}

export function byIdempotencyKey(db: D1Database, accountId: string, key: string) {
  return db.prepare(`${JOIN} WHERE p.account_id = ? AND p.idempotency_key = ?`).bind(accountId, key).first<PieceWithInputs>();
}

/** Owner's piece in any status (delete resumes a `deleting` row). */
export function ownedAnyStatus(db: D1Database, id: string, accountId: string) {
  return db.prepare(`${JOIN} WHERE p.id = ? AND p.account_id = ?`).bind(id, accountId).first<PieceWithInputs>();
}

/** Owner's piece, `kept` only: every other status reads as not found. */
export function ownedKept(db: D1Database, id: string, accountId: string) {
  return db.prepare(`${JOIN} WHERE p.id = ? AND p.account_id = ? AND p.status = 'kept'`).bind(id, accountId).first<PieceWithInputs>();
}

export async function isKept(db: D1Database, id: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 AS ok FROM pieces WHERE id = ? AND status = 'kept'").bind(id).first());
}

export async function listKept(db: D1Database, accountId: string, cursor: { created_at: number; id: string } | null, limit: number) {
  const r = cursor
    ? await db.prepare(`${JOIN} WHERE p.account_id = ? AND p.status = 'kept' AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?)) ORDER BY p.created_at DESC, p.id DESC LIMIT ?`)
        .bind(accountId, cursor.created_at, cursor.created_at, cursor.id, limit + 1).all<PieceWithInputs>()
    : await db.prepare(`${JOIN} WHERE p.account_id = ? AND p.status = 'kept' ORDER BY p.created_at DESC, p.id DESC LIMIT ?`).bind(accountId, limit + 1).all<PieceWithInputs>();
  return r.results ?? [];
}

export async function countKept(db: D1Database, accountId: string): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM pieces WHERE account_id = ? AND status IN ('saving', 'kept')").bind(accountId).first<{ n: number }>();
  return r?.n ?? 0;
}

export function markKeptStatements(db: D1Database, id: string, accountId: string, now: number): D1PreparedStatement[] {
  return [
    db.prepare("UPDATE pieces SET status = 'kept', kept_at = ?1, updated_at = ?1 WHERE id = ?2 AND status = 'saving'").bind(now, id),
    db.prepare("DELETE FROM drafts WHERE account_id = ?").bind(accountId),
  ];
}

export function markDeleting(db: D1Database, id: string, now: number) {
  return db.prepare("UPDATE pieces SET status = 'deleting', updated_at = ? WHERE id = ?").bind(now, id).run();
}

export function deleteRowsStatements(db: D1Database, id: string): D1PreparedStatement[] {
  return [db.prepare("DELETE FROM piece_inputs WHERE piece_id = ?").bind(id), db.prepare("DELETE FROM pieces WHERE id = ?").bind(id)];
}

export async function pieceIdsOf(db: D1Database, accountId: string): Promise<string[]> {
  const r = await db.prepare("SELECT id FROM pieces WHERE account_id = ?").bind(accountId).all<{ id: string }>();
  return (r.results ?? []).map((x) => x.id);
}
