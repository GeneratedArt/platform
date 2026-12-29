// Guest → member merge (REL-103 #43).
//
// When a guest verifies an address that already belongs to member M, the
// guest's rows move to M in one D1 batch and the empty guest account is
// deleted. Each issue that adds an account-owned table registers it here:
//   - drafts               (REL-102 #42): the guest's draft replaces M's
//   - consent_principals   (REL-302 #44): re-pointed, nothing replaced
//   - pieces               (REL-305 #46): add when it lands
// A table not listed here is lost with the guest account (ON DELETE
// CASCADE), so registering is required for every account-owned table.

export interface MergeRule {
  table: string;
  column: string;
  // replace_one: one row per account, the guest's row wins.
  // repoint: every guest row moves to the member.
  mode: "replace_one" | "repoint";
}

export const MERGE_RULES: MergeRule[] = [{ table: "drafts", column: "account_id", mode: "replace_one" }];

export function registerMergeRule(rule: MergeRule): void {
  if (!MERGE_RULES.some((r) => r.table === rule.table)) MERGE_RULES.push(rule);
}

const IDENT = /^[a-z_]+$/;

export function mergeGuestStatements(db: D1Database, guestId: string, memberId: string): D1PreparedStatement[] {
  // When these consents joined the account: jobs/retention.ts, withdrawn_pieces.
  const out: D1PreparedStatement[] = [db.prepare("UPDATE consent_principals SET merged_at = unixepoch() WHERE account_id = ?").bind(guestId)];
  for (const r of MERGE_RULES) {
    if (!IDENT.test(r.table) || !IDENT.test(r.column)) throw new Error("bad_merge_rule");
    if (r.mode === "replace_one") {
      out.push(
        db
          .prepare(
            `DELETE FROM ${r.table} WHERE ${r.column} = ?1 AND EXISTS (SELECT 1 FROM ${r.table} WHERE ${r.column} = ?2)`,
          )
          .bind(memberId, guestId),
      );
    }
    out.push(db.prepare(`UPDATE ${r.table} SET ${r.column} = ?1 WHERE ${r.column} = ?2`).bind(memberId, guestId));
  }
  out.push(db.prepare("DELETE FROM accounts WHERE id = ? AND kind = 'guest'").bind(guestId));
  return out;
}
