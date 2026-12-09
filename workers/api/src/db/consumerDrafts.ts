// `drafts` queries (REL-102 #42), consumer database only.
export interface DraftRow {
  account_id: string;
  draft_id: string;
  entry_path: "connect" | "import" | "sample";
  style_id: string;
  step: number;
  created_at: number;
  updated_at: number;
  expires_at: number;
}

export async function upsertDraft(
  db: D1Database,
  d: { accountId: string; draftId: string; entryPath: string; styleId: string; step: number; now: number; expiresAt: number },
): Promise<DraftRow> {
  // A new draft_id replaces the row (created_at resets); the same
  // draft_id only moves step / style / path forward.
  const row = await db
    .prepare(
      `INSERT INTO drafts (account_id, draft_id, entry_path, style_id, step, created_at, updated_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7)
       ON CONFLICT(account_id) DO UPDATE SET
         created_at = CASE WHEN drafts.draft_id = excluded.draft_id THEN drafts.created_at ELSE excluded.created_at END,
         draft_id   = excluded.draft_id,
         entry_path = excluded.entry_path,
         style_id   = excluded.style_id,
         step       = excluded.step,
         updated_at = excluded.updated_at,
         expires_at = excluded.expires_at
       RETURNING *`,
    )
    .bind(d.accountId, d.draftId, d.entryPath, d.styleId, d.step, d.now, d.expiresAt)
    .first<DraftRow>();
  return row!;
}

export async function getDraft(db: D1Database, accountId: string): Promise<DraftRow | null> {
  return db.prepare("SELECT * FROM drafts WHERE account_id = ?").bind(accountId).first<DraftRow>();
}

export async function deleteDraft(db: D1Database, accountId: string): Promise<void> {
  await db.prepare("DELETE FROM drafts WHERE account_id = ?").bind(accountId).run();
}
