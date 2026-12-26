// Order issues (REL-504 #68): 'Report a problem' on the order page.
//   POST /v1/orders/:id/issues   requireAllowedOrigin + requireOrderAccess
//   GET  /v1/orders/:id/issues   requireOrderAccess
// The description is customer free text: stored in order_issues only and
// returned only to the owner. It never reaches a log line, alert, analytics
// event, mail or supplier payload. An issue an operator opened (source 'ops')
// is internal: the customer's reads and limit leave it out.

import type { Context } from "hono";
import type { Env } from "../types";
import type { OrderAccessVariables } from "./access";
import { findOrder } from "../db/orders";
import { checkRateLimit } from "../lib/rateLimit";
import { alert } from "../lib/alerts";
import { emit } from "../analytics/emit";
import { commerceLog } from "../lib/commerceLog";

type Ctx = Context<{ Bindings: Env; Variables: OrderAccessVariables }>;
const NO_STORE = { "Cache-Control": "no-store" };
const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;
export const ISSUE_TYPES = ["damage", "not_received", "address", "other"] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];
export const MAX_OPEN_ISSUES = 3;
const DAY = 86_400;

interface IssueRow {
  id: string;
  order_id: string;
  type: IssueType;
  description: string;
  state: "open" | "closed";
  idempotency_key: string;
  created_at: number;
  closed_at: number | null;
}

const nowS = () => Math.floor(Date.now() / 1000);
function newIssueId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return "iss_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const view = (r: IssueRow) => ({ id: r.id, type: r.type, state: r.state, created_at: r.created_at });

// For GET /v1/orders/:id: the earliest open issue (timeline) and whether
// the reader may report another one.
export async function issueSummary(env: Env, o: { id: string; paid_at: number | null }): Promise<{ open_since: number | null; can_report: boolean }> {
  const r = await env.CONSUMER_DB!
    .prepare(`SELECT COUNT(*) AS n, MIN(created_at) AS first FROM order_issues WHERE order_id = ? AND source = 'customer' AND state = 'open'`)
    .bind(o.id)
    .first<{ n: number; first: number | null }>();
  return { open_since: r?.first ?? null, can_report: o.paid_at !== null && (r?.n ?? 0) < MAX_OPEN_ISSUES };
}

function parse(raw: unknown): { type: IssueType; description: string } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const b = raw as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== "type" && k !== "description") return null;
  if (!(ISSUE_TYPES as readonly string[]).includes(b.type as string)) return null;
  if (typeof b.description !== "string") return null;
  const d = b.description.trim();
  if (d.length < 1 || d.length > 1000) return null;
  return { type: b.type as IssueType, description: d };
}

export async function reportIssueHandler(c: Ctx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const access = c.get("orderAccess");
  const key = c.req.header("idempotency-key") ?? "";
  if (!KEY_RE.test(key)) return c.json({ error: "invalid_request", field: "idempotency_key" }, 422, NO_STORE);
  // One reader scope per key: an owner or grant session by account, a
  // status-link session by order.
  const scope = access.accountId ? `a:${access.accountId}` : `o:${access.orderId}`;
  const scopedKey = `${scope}:${key}`;
  const prior = await db.prepare(`SELECT * FROM order_issues WHERE idempotency_key = ?`).bind(scopedKey).first<IssueRow>();
  if (prior) {
    if (prior.order_id !== access.orderId) return c.json({ error: "not_found" }, 404, NO_STORE);
    return c.json({ issue: view(prior) }, 200, NO_STORE);
  }
  let body: { type: IssueType; description: string } | null = null;
  try {
    body = parse(await c.req.json());
  } catch {
    body = null;
  }
  if (!body) return c.json({ error: "invalid_request" }, 422, NO_STORE);

  const order = await findOrder(db, access.orderId);
  if (!order) return c.json({ error: "not_found" }, 404, NO_STORE);
  if (order.paid_at === null) return c.json({ error: "order_not_paid" }, 409, NO_STORE);
  const pre = await db.prepare(`SELECT COUNT(*) AS n FROM order_issues WHERE order_id = ? AND source = 'customer' AND state = 'open'`).bind(order.id).first<{ n: number }>();
  if ((pre?.n ?? 0) >= MAX_OPEN_ISSUES) return c.json({ error: "issue_limit" }, 409, NO_STORE);
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `issue:${scope}`, limit: 5, windowSeconds: DAY });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429, NO_STORE);

  const id = newIssueId();
  const now = nowS();
  // The issue row and its order_events note commit together; the insert is
  // conditional on the version bump and on fewer than 3 open issues.
  for (let attempt = 0; attempt < 3; attempt++) {
    const o = attempt === 0 ? order : await findOrder(db, access.orderId);
    if (!o) return c.json({ error: "not_found" }, 404, NO_STORE);
    // Issue first (guarded on the version and the open-issue limit), then
    // the version bump and the note event, both guarded on the issue row.
    const insert = db
      .prepare(
        `INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at)
         SELECT ?, ?, 'customer', ?, ?, 'open', ?, ?
          WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ?)
            AND (SELECT COUNT(*) FROM order_issues WHERE order_id = ? AND source = 'customer' AND state = 'open') < ?`,
      )
      .bind(id, o.id, body.type, body.description, scopedKey, now, o.id, o.version, o.id, MAX_OPEN_ISSUES);
    const bump = db
      .prepare(`UPDATE orders SET version = version + 1, updated_at = ? WHERE id = ? AND version = ? AND EXISTS (SELECT 1 FROM order_issues WHERE id = ?)`)
      .bind(now, o.id, o.version, id);
    const event = db
      .prepare(
        `INSERT INTO order_events (order_id, seq, kind, actor_kind, actor_ref, detail_json, created_at)
         SELECT ?, ?, 'note', 'customer', NULL, ?, ?
          WHERE EXISTS (SELECT 1 FROM order_issues WHERE id = ?) AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND version = ?)`,
      )
      .bind(o.id, o.version + 1, JSON.stringify({ issue_id: id, issue_type: body.type }), now, id, o.id, o.version + 1);
    const open = await db.prepare(`SELECT COUNT(*) AS n FROM order_issues WHERE order_id = ? AND source = 'customer' AND state = 'open'`).bind(o.id).first<{ n: number }>();
    if ((open?.n ?? 0) >= MAX_OPEN_ISSUES) return c.json({ error: "issue_limit" }, 409, NO_STORE);
    let res: D1Result[];
    try {
      res = await db.batch([insert, bump, event]);
    } catch (e) {
      if (/UNIQUE/i.test(String((e as Error).message))) {
        const again = await db.prepare(`SELECT * FROM order_issues WHERE idempotency_key = ?`).bind(scopedKey).first<IssueRow>();
        if (again && again.order_id === o.id) return c.json({ issue: view(again) }, 200, NO_STORE);
      }
      throw e;
    }
    if ((res[0].meta.changes ?? 0) === 1) {
      await alert(env, { key: `order_issue_reported:${o.id}`, severity: "warn", summary: "order_issue_reported", fields: { order_id: o.id, check: body.type } });
      emit(env, "order_issue", { type: body.type });
      commerceLog("issue_reported", { order_id: o.id, type: body.type }, "info");
      return c.json({ issue: { id, type: body.type, state: "open", created_at: now } }, 201, NO_STORE);
    }
    // Nothing was written: the version moved (retry) or the limit was hit
    // (answered by the count check at the top of the next pass).
  }
  return c.json({ error: "busy" }, 503, NO_STORE);
}

export async function listIssuesHandler(c: Ctx) {
  const access = c.get("orderAccess");
  const rows = await c.env.CONSUMER_DB!
    .prepare(`SELECT * FROM order_issues WHERE order_id = ? AND source = 'customer' ORDER BY created_at, id`)
    .bind(access.orderId)
    .all<IssueRow>();
  const owner = access.via === "owner";
  return c.json(
    {
      issues: (rows.results ?? []).map((r) => ({
        ...view(r),
        closed_at: r.closed_at,
        ...(owner ? { description: r.description } : {}),
      })),
    },
    200,
    NO_STORE,
  );
}
