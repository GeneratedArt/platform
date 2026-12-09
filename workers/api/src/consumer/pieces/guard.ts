/**
 * REL-305 (#46): the sample guard. Proof creation (REL-308 #54), quote
 * (REL-402 #57), order creation (REL-403 #59) and the paid claim (REL-404
 * #60) must call it; test/sample-guard.callsites.test.mjs enforces that.
 */
export class SampleNotOrderable extends Error {
  code = "sample_not_orderable" as const;
  status = 422 as const;
  constructor() { super("sample_not_orderable"); this.name = "SampleNotOrderable"; }
}
export class PieceNotFound extends Error {
  code = "not_found" as const;
  status = 404 as const;
  constructor() { super("not_found"); this.name = "PieceNotFound"; }
}

/** Returns for an own-data kept piece of `accountId`; throws otherwise. */
export async function assertOrderable(db: D1Database, pieceId: string, accountId: string): Promise<void> {
  const row = await db
    .prepare("SELECT is_sample FROM pieces WHERE id = ? AND account_id = ? AND status = 'kept'")
    .bind(pieceId, accountId)
    .first<{ is_sample: number }>();
  if (!row) throw new PieceNotFound();
  if (row.is_sample) throw new SampleNotOrderable();
}
