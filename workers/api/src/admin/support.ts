// REL-507 (#85): support requests in the workbench.
//   GET  /v1/admin/support                       view_support: queue
//   GET  /v1/admin/support/:ref                  view_support: detail (description, photo list; email masked for support)
//   GET  /v1/admin/support/:ref/photos/:n        view_support: photo bytes, private, no-store
//   POST /v1/admin/support/:ref/state            review_support (in_review) / resolve_support (resolved, closed)
// Money and production move only through the existing audited order
// actions (#76): a reprint or refund resolution needs one applied after the
// request was made.
import { auditStatement, auditByKey, newAuditId } from "../db/audit";
import { type AdminCtx, NO_STORE, denied, gate, keyOk, nowS, primaryRole, readJson, reasonOk } from "./handlers";
import { can } from "./permissions";
import { policyConfig } from "../support/policy";

const REF_RE = /^SR-[0-9A-HJKMNP-TV-Z]{10}$/;
const NF = { error: "not_found" };
const STATES = ["received", "in_review", "resolved", "closed"] as const;

const maskEmail = (e: string | null) => (e ? e.replace(/^(.).*(@.).*(\.[^.]+)$/, "$1***$2***$3") : null);

export async function adminSupportListHandler(c: AdminCtx) {
  const db = c.env.CONSUMER_DB!;
  const state = c.req.query("state") ?? "open";
  if (state !== "open" && !(STATES as readonly string[]).includes(state)) return c.json({ error: "invalid_query" }, 400, NO_STORE);
  const cursor = c.req.query("cursor") ?? null;
  if (cursor !== null && !/^\d{1,12}\|SR-[0-9A-Z]{10}$/.test(cursor)) return c.json({ error: "invalid_query" }, 400, NO_STORE);
  const [cAt, cRef] = cursor ? cursor.split("|") : [null, null];
  const rows = await db
    .prepare(
      `SELECT r.ref, r.category, r.order_id, o.public_number, r.state, r.resolution, r.policy_flag, r.created_at,
              (SELECT COUNT(*) FROM support_photos p WHERE p.request_id = r.id AND p.deleted_at IS NULL) AS photo_count
         FROM support_requests r LEFT JOIN orders o ON o.id = r.order_id
        WHERE ((? = 'open' AND r.state IN ('received', 'in_review')) OR r.state = ?)
          AND (? IS NULL OR r.created_at > ? OR (r.created_at = ? AND r.ref > ?))
        ORDER BY r.created_at, r.ref LIMIT 101`,
    )
    .bind(state, state, cRef, Number(cAt), Number(cAt), cRef)
    .all<{ ref: string; created_at: number }>();
  const items = (rows.results ?? []).slice(0, 100);
  const last = items[99];
  return c.json({ items, next_cursor: (rows.results ?? []).length > 100 ? `${last.created_at}|${last.ref}` : null }, 200, NO_STORE);
}

async function load(c: AdminCtx) {
  const ref = c.req.param("ref") ?? "";
  if (!REF_RE.test(ref)) return null;
  return c.env.CONSUMER_DB!.prepare(`SELECT r.*, o.public_number FROM support_requests r LEFT JOIN orders o ON o.id = r.order_id WHERE r.ref = ?`).bind(ref).first<Record<string, any>>();
}

export async function adminSupportDetailHandler(c: AdminCtx) {
  const r = await load(c);
  if (!r) return c.json(NF, 404, NO_STORE);
  const op = c.get("operator");
  const photos = await c.env.CONSUMER_DB!.prepare(`SELECT seq, content_type, bytes, created_at FROM support_photos WHERE request_id = ? AND deleted_at IS NULL ORDER BY seq`).bind(r.id).all();
  return c.json(
    {
      request: {
        ref: r.ref,
        category: r.category,
        order_id: r.order_id,
        public_number: r.public_number,
        order_issue_id: r.order_issue_id,
        description: r.description,
        contact_email: can(op.roles, "resolve_support") ? r.contact_email : maskEmail(r.contact_email),
        policy: r.policy_flag,
        state: r.state,
        resolution: r.resolution,
        mail_state: r.mail_state,
        created_at: r.created_at,
        resolved_at: r.resolved_at,
      },
      photos: photos.results ?? [],
    },
    200,
    NO_STORE,
  );
}

export async function adminSupportPhotoHandler(c: AdminCtx) {
  const r = await load(c);
  const n = Number(c.req.param("n"));
  if (!r || !Number.isInteger(n) || n < 1 || n > 4) return c.json(NF, 404, NO_STORE);
  const p = await c.env.CONSUMER_DB!.prepare(`SELECT r2_key, content_type FROM support_photos WHERE request_id = ? AND seq = ? AND deleted_at IS NULL`).bind(r.id, n).first<{ r2_key: string; content_type: string }>();
  if (!p) return c.json(NF, 404, NO_STORE);
  const obj = await c.env.CONSUMER_BUCKET!.get(p.r2_key);
  if (!obj) return c.json(NF, 404, NO_STORE);
  return new Response(obj.body, { status: 200, headers: { "Content-Type": p.content_type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" } });
}

export async function adminSupportStateHandler(c: AdminCtx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const op = c.get("operator");
  const r = await load(c);
  if (!r) return c.json(NF, 404, NO_STORE);
  const body = await readJson(c);
  if (!body) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const to = body.state as string;
  if (!["in_review", "resolved", "closed"].includes(to)) return c.json({ error: "invalid_params", field: "state" }, 422, NO_STORE);
  if (!gate(c, to === "in_review" ? "review_support" : "resolve_support")) return denied(c, `support_${to}`, "support_request", r.ref, body.reason);
  if (!reasonOk(body.reason)) return c.json({ error: "reason_required" }, 422, NO_STORE);
  if (!keyOk(body.idempotency_key)) return c.json({ error: "invalid_params" }, 422, NO_STORE);
  const resolution = to === "resolved" ? (body.resolution as string) : to === "closed" ? "none" : null;
  if (to === "resolved" && !["reprint", "refund", "none"].includes(resolution!)) return c.json({ error: "invalid_params", field: "resolution" }, 422, NO_STORE);
  const key = `admin:support:${r.ref}:${body.idempotency_key}`;
  const prior = await auditByKey(db, key);
  if (prior) return c.json({ audit_id: prior.id, ...(JSON.parse(prior.after_json ?? "{}") as object) }, 200, NO_STORE);
  if (r.state === "resolved" || r.state === "closed") return c.json({ error: "invalid_state" }, 409, NO_STORE);

  // Evidence: the reprint or refund itself went through the order actions.
  if ((resolution === "reprint" || resolution === "refund") && r.order_id) {
    const done = await db
      .prepare(`SELECT id FROM audit_log WHERE target_kind = 'order' AND target_id = ? AND action = ? AND outcome = 'applied' AND at >= ? LIMIT 1`)
      .bind(r.order_id, resolution, r.created_at)
      .first();
    if (!done) return c.json({ error: "resolution_not_applied", detail: `run the ${resolution} order action first` }, 409, NO_STORE);
  } else if (resolution === "reprint" || resolution === "refund") return c.json({ error: "invalid_params", field: "resolution" }, 422, NO_STORE);

  const now = nowS();
  const auditId = newAuditId();
  const retention = policyConfig(env).photoRetentionDays;
  const after = { state: to, resolution };
  const final = to !== "in_review";
  await db.batch([
    auditStatement(db, { id: auditId, at: now, actorAccountId: op.accountId, actorRole: primaryRole(op.roles), action: `support_${to}`, targetKind: "support_request", targetId: r.ref, reason: (body.reason as string).trim(), before: { state: r.state }, after, outcome: "applied", idempotencyKey: key }).stmt,
    db
      .prepare(
        `UPDATE support_requests SET state = ?, resolution = COALESCE(?, resolution), resolve_audit_id = ?, resolved_at = CASE WHEN ? THEN ? ELSE resolved_at END,
           photos_delete_after = CASE WHEN ? AND ? IS NOT NULL THEN ? + ? * 86400 ELSE photos_delete_after END
         WHERE id = ? AND state IN ('received', 'in_review')`,
      )
      .bind(to, resolution, auditId, final ? 1 : 0, now, final ? 1 : 0, retention, now, retention ?? 0, r.id),
    ...(final && r.order_issue_id
      ? [db.prepare(`UPDATE order_issues SET state = 'closed', closed_reason = 'resolved', closed_at = ? WHERE id = ? AND state = 'open' AND NOT EXISTS (SELECT 1 FROM support_requests WHERE order_issue_id = ? AND id <> ? AND state IN ('received', 'in_review'))`).bind(now, r.order_issue_id, r.order_issue_id, r.id)]
      : []),
  ]);
  return c.json({ audit_id: auditId, ...after }, 200, NO_STORE);
}
