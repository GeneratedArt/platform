// REL-508 (#86): certificate ids and the issue and revoke statements.
// Id: 'GA-C-' + 16 Crockford base32 characters from the CSPRNG + 1 check
// character. It is not a function of the order, piece, recipe or any hash.
import type { Env } from "../types";

const CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const EXAMPLE_PREFIX = "GA-EXAMPLE-C-";
export const CERT_RE = /^GA-C-[0-9A-HJKMNP-TV-Z]{17}$/;

export const certificatesEnabled = (env: Env) => env.CERTIFICATES_ENABLED === "1";

// The check character is a Damm-style check over GF(32) (field polynomial
// x^5 + x^2 + 1): s -> 2*s XOR v for each character, check = 2*s, so that one
// more step over the whole id gives 0. Multiplying by 2 is a bijection and
// 2 XOR 1 = 3 is non-zero, so every single-character substitution and every
// swap of two adjacent different characters (check character included) is
// rejected. It stays in the 32-symbol alphabet. (#86; the earlier
// (s*32 + v) % 31 was a plain digit sum, since 32 = 1 mod 31.)
const times2 = (s: number) => (s & 16 ? ((s << 1) ^ 0b100101) & 31 : s << 1);
function check(body: string): string {
  let s = 0;
  for (const ch of body) s = times2(s) ^ CROCK.indexOf(ch);
  return CROCK[times2(s)];
}

export function newCertificateId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const b = random(16);
  const body = [...b].map((x) => CROCK[x & 31]).join("");
  return `GA-C-${body}${check(body)}`;
}

export function validCertificateId(id: unknown): id is string {
  if (typeof id !== "string" || !CERT_RE.test(id)) return false;
  return check(id.slice(5, 21)) === id[21];
}

// Joined to the first shipped transition's batch, guarded on that
// transition having applied; ON CONFLICT keeps one per order (repeated
// callbacks, a reprint).
export function certificateStatement(db: D1Database, orderId: string, now: number, guard: { sql: string; binds: unknown[] }, id = newCertificateId()): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO certificates (id, order_id, product_name, size_label, paper, order_month, status, issued_at)
       SELECT ?, s.order_id, s.product_title, s.size_label, COALESCE(v.paper, ''), strftime('%Y-%m', o.paid_at, 'unixepoch'), 'valid', ?
         FROM order_snapshots s JOIN orders o ON o.id = s.order_id LEFT JOIN variants v ON v.id = s.variant_id
        WHERE s.order_id = ? AND o.paid_at IS NOT NULL AND ${guard.sql}
       ON CONFLICT (order_id) DO NOTHING`,
    )
    .bind(id, now, orderId, ...guard.binds);
}

export function revokeStatement(db: D1Database, orderId: string, now: number, reason: "full_refund" | "operator"): D1PreparedStatement {
  return db.prepare(`UPDATE certificates SET status = 'revoked', revoked_at = ?, revoked_reason = ? WHERE order_id = ? AND status = 'valid'`).bind(now, reason, orderId);
}

// For REL-309 (#77) account deletion: titles of the account's orders go
// back to NULL; certificates stay valid.
export function clearTitlesStatement(db: D1Database, accountId: string): D1PreparedStatement {
  return db.prepare(`UPDATE certificates SET public_title = NULL WHERE order_id IN (SELECT id FROM orders WHERE account_id = ?)`).bind(accountId);
}
