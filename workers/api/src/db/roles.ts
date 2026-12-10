// REL-509 (#76): operator roles. Read from D1 on every request (no cache),
// so a revoke applies to the operator's next request.

import type { Role } from "../admin/permissions";

export async function activeRoles(db: D1Database, accountId: string): Promise<Role[]> {
  const r = await db.prepare(`SELECT role FROM roles WHERE account_id = ? AND revoked_at IS NULL ORDER BY role`).bind(accountId).all<{ role: Role }>();
  return (r.results ?? []).map((x) => x.role);
}

// The account behind a verified email identity, or null.
export async function accountForEmail(db: D1Database, email: string): Promise<string | null> {
  const subject = email.trim().toLowerCase().normalize("NFC");
  const r = await db
    .prepare(`SELECT account_id FROM identities WHERE type = 'email' AND subject = ? AND verified_at IS NOT NULL`)
    .bind(subject)
    .first<{ account_id: string }>();
  return r?.account_id ?? null;
}

export function newRoleId(): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return "rol_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
