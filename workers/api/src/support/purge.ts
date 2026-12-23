// REL-507 (#85): photo retention. Daily:
//   - an upload never attached to a request within 24 h is deleted;
//   - photos of a resolved or closed request are deleted once
//     photos_delete_after passes (SUPPORT_PHOTO_RETENTION_DAYS after the
//     resolution; unset keeps them until the owner sets a value, which then
//     also counts for requests resolved before).
//   - requests of a deleted account that an open dispute kept go once it
//     has closed (deletion.ts).
// Each deletion removes the R2 object first, then marks the row, and leaves
// a deletion_ledger row (#77), so a restore can delete the photo again (#80).
import type { Env } from "../types";
import { recordLedger } from "../account/deletion";
import { policyConfig } from "./policy";
import { commerceLog } from "../lib/commerceLog";
import { eraseReleasedRequests } from "./deletion";

export async function purgeSupportPhotos(env: Env, now = Math.floor(Date.now() / 1000), limit = 200): Promise<{ unattached: number; retained: number }> {
  const db = env.CONSUMER_DB!;
  const out = { unattached: 0, retained: 0 };
  const stale = await db
    .prepare(`SELECT id, r2_key FROM support_photos WHERE request_id IS NULL AND deleted_at IS NULL AND created_at < ? LIMIT ?`)
    .bind(now - 86_400, limit)
    .all<{ id: string; r2_key: string }>();
  const expired = await db
    .prepare(
      `SELECT p.id, p.r2_key FROM support_photos p JOIN support_requests r ON r.id = p.request_id
        WHERE p.deleted_at IS NULL AND r.state IN ('resolved', 'closed') AND COALESCE(r.photos_delete_after, r.resolved_at + ? * 86400) <= ? LIMIT ?`,
    )
    .bind(policyConfig(env).photoRetentionDays, now, limit)
    .all<{ id: string; r2_key: string }>();
  for (const [rows, k] of [[stale.results ?? [], "unattached"], [expired.results ?? [], "retained"]] as const) {
    for (const p of rows) {
      await env.CONSUMER_BUCKET!.delete(p.r2_key);
      await recordLedger(env, null, [{ kind: "support_photo", id: p.id }], now);
      await db.prepare(`UPDATE support_photos SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`).bind(now, p.id).run();
      out[k]++;
    }
  }
  await recordLedger(env, null, await eraseReleasedRequests(env, now, limit), now);
  if (out.unattached + out.retained) commerceLog("support_photo", { state: "purged", count: out.unattached + out.retained }, "info");
  return out;
}
