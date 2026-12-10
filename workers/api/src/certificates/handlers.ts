// REL-508 (#86): certificate lookup and owner controls.
//   POST  /v1/certificates/lookup        public, 30 per IP per 10 min; id in the body only
//   GET   /v1/certificates/status        public: {issuing}
//   GET   /v1/orders/:id/certificate     owner or grant session
//   PATCH /v1/orders/:id/certificate     owner member session + Origin: public title
//   POST  /v1/admin/certificates/:order/revoke   admin, audited (target certificate)
// The lookup reads named columns of `certificates` only and joins nothing.
// The id and the title never reach a log line or analytics.
import type { Context } from "hono";
import type { Env } from "../types";
import { checkRateLimit } from "../lib/rateLimit";
import { auditStatement, auditByKey, newAuditId } from "../db/audit";
import { type AdminCtx, NO_STORE as ADMIN_NO_STORE, denied, gate, keyOk, primaryRole, readJson, reasonOk } from "../admin/handlers";
import { certificatesEnabled, EXAMPLE_PREFIX, lookupCertificateId, revokeStatement } from "./issue";

type Ctx = Context<{ Bindings: Env; Variables: any }>;
const NO_STORE = { "Cache-Control": "no-store" };
const ORDER_RE = /^ord_[0-9a-f]{32}$/;
const nowS = () => Math.floor(Date.now() / 1000);
// One fixed body for unknown, malformed and disabled.
const notFound = (c: Ctx) => c.body('{"error":"not_found"}', 404, { ...NO_STORE, "Content-Type": "application/json" });

interface CertRow {
  id: string;
  order_id: string;
  product_name: string;
  size_label: string;
  paper: string;
  order_month: string;
  public_title: string | null;
  status: "valid" | "revoked";
  issued_at: number;
}

export async function lookupHandler(c: Ctx) {
  const env = c.env;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `cert_lookup:${ip}`, limit: 30, windowSeconds: 600 });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429, NO_STORE);
  let id: unknown;
  try {
    id = ((await c.req.json()) as { id?: unknown })?.id;
  } catch {
    return notFound(c);
  }
  if (typeof id === "string" && id.startsWith(EXAMPLE_PREFIX) && id.length <= 40) return c.json({ status: "example" }, 200, NO_STORE);
  if (!certificatesEnabled(env) || !lookupCertificateId(id)) return notFound(c);
  const r = await env.CONSUMER_DB!.prepare(`SELECT id, product_name, size_label, paper, order_month, public_title, status FROM certificates WHERE id = ?`).bind(id).first<CertRow>();
  if (!r) return notFound(c);
  if (r.status === "revoked") return c.json({ status: "revoked", certificate_id: r.id }, 200, NO_STORE);
  return c.json(
    { status: "valid", certificate_id: r.id, title: r.public_title, edition: "1 of 1", product: { name: r.product_name, size_label: r.size_label, paper: r.paper }, order_month: r.order_month },
    200,
    NO_STORE,
  );
}

export function statusHandler(c: Ctx) {
  return c.json({ issuing: certificatesEnabled(c.env) }, 200, { "Cache-Control": "public, max-age=60" });
}

async function owns(db: D1Database, accountId: string, orderId: string, grants: boolean): Promise<boolean> {
  const o = await db.prepare(`SELECT account_id FROM orders WHERE id = ?`).bind(orderId).first<{ account_id: string }>();
  if (!o) return false;
  if (o.account_id === accountId) return true;
  if (!grants) return false;
  return !!(await db.prepare(`SELECT 1 AS ok FROM order_grants WHERE account_id = ? AND order_id = ? AND revoked_at IS NULL AND expires_at > ?`).bind(accountId, orderId, nowS()).first());
}

export async function ownerReadHandler(c: Ctx) {
  const db = c.env.CONSUMER_DB!;
  const id = c.req.param("id") ?? "";
  // requireOrderAccess("404") has already resolved owner, grant or status
  // link for exactly this order; anything else never reaches here.
  const access = c.get("orderAccess") as { orderId: string } | undefined;
  if (!ORDER_RE.test(id) || access?.orderId !== id) return c.json({ error: "not_found" }, 404, NO_STORE);
  const r = await db.prepare(`SELECT id, status, public_title, issued_at FROM certificates WHERE order_id = ?`).bind(id).first<CertRow>();
  if (!r) return c.json({ error: "not_found" }, 404, NO_STORE);
  return c.json({ certificate_id: r.id, status: r.status, public_title: r.public_title, issued_at: r.issued_at }, 200, NO_STORE);
}

export function titleOk(t: unknown): t is string | null {
  if (t === null) return true;
  if (typeof t !== "string") return false;
  const s = t.trim();
  return s.length >= 1 && s.length <= 60 && !/[\u0000-\u001f\u007f-\u009f<>]/.test(s) && !/&[#a-z0-9]+;/i.test(s);
}

export async function titleHandler(c: Ctx) {
  const db = c.env.CONSUMER_DB!;
  const id = c.req.param("id") ?? "";
  const consumer = c.get("consumer") as { accountId: string };
  if (!ORDER_RE.test(id) || !(await owns(db, consumer.accountId, id, false))) return c.json({ error: "not_found" }, 404, NO_STORE);
  let body: Record<string, unknown> | null = null;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {}
  if (!body || Object.keys(body).some((k) => k !== "public_title") || !("public_title" in body) || !titleOk(body.public_title)) return c.json({ error: "invalid_title" }, 400, NO_STORE);
  const title = body.public_title === null ? null : (body.public_title as string).trim();
  const r = await db.prepare(`SELECT id, status FROM certificates WHERE order_id = ?`).bind(id).first<CertRow>();
  if (!r) return c.json({ error: "not_found" }, 404, NO_STORE);
  if (r.status === "revoked") return c.json({ error: "revoked" }, 409, NO_STORE);
  await db.prepare(`UPDATE certificates SET public_title = ? WHERE id = ? AND status = 'valid'`).bind(title, r.id).run();
  return c.json({ certificate_id: r.id, public_title: title }, 200, NO_STORE);
}

export async function adminRevokeHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  const op = c.get("operator");
  const orderId = c.req.param("order") ?? "";
  const body = await readJson(c);
  if (!ORDER_RE.test(orderId) || !body) return c.json({ error: "not_found" }, 404, ADMIN_NO_STORE);
  const r = await db.prepare(`SELECT id, status FROM certificates WHERE order_id = ?`).bind(orderId).first<CertRow>();
  if (!r) return c.json({ error: "not_found" }, 404, ADMIN_NO_STORE);
  if (!gate(c, "revoke_certificate")) return denied(c, "certificate_revoke", "certificate", orderId, body.reason);
  if (!reasonOk(body.reason)) return c.json({ error: "reason_required" }, 422, ADMIN_NO_STORE);
  if (!keyOk(body.idempotency_key)) return c.json({ error: "invalid_params" }, 422, ADMIN_NO_STORE);
  const key = `admin:certificate_revoke:${orderId}:${body.idempotency_key}`;
  const prior = await auditByKey(db, key);
  if (prior) return c.json({ audit_id: prior.id, status: "revoked" }, 200, ADMIN_NO_STORE);
  if (r.status === "revoked") return c.json({ error: "invalid_state" }, 409, ADMIN_NO_STORE);
  const now = nowS();
  const auditId = newAuditId();
  // The audit target is the order id: the certificate id is not written to the audit row.
  await db.batch([
    auditStatement(db, { id: auditId, at: now, actorAccountId: op.accountId, actorRole: primaryRole(op.roles), action: "certificate_revoke", targetKind: "certificate", targetId: orderId, reason: (body.reason as string).trim(), before: { status: "valid" }, after: { status: "revoked" }, outcome: "applied", idempotencyKey: key }).stmt,
    revokeStatement(db, orderId, now, "operator"),
  ]);
  return c.json({ audit_id: auditId, status: "revoked" }, 200, ADMIN_NO_STORE);
}
