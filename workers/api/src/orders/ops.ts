// Operator routes for order exceptions (REL-506a #67), the P0 surface until
// the REL-509 (#76) workbench. Bearer OPS_ACTION_TOKEN compared in constant
// time; no cookie; unset secret -> 503 (fails closed). Every accepted action
// writes one append-only order_actions row with its reason; a repeated
// idempotency_key returns the stored result. The operator name is
// self-declared until #76 binds actions to an identity. The reason text,
// addresses and the token are never logged or listed.

import type { Context, MiddlewareHandler } from "hono";
import type { Env } from "../types";
import { findOrder, newId } from "../db/orders";
import { commerceLog } from "../lib/commerceLog";
import { AttentionError, closeJob, createReprintJob, extendDeadline, opsRefund, resubmit } from "./attention";

type Ctx = Context<{ Bindings: Env }>;
const NO_STORE = { "Cache-Control": "no-store" };
const ACTIONS = new Set(["resubmit", "reprint", "refund", "close_job", "extend_deadline"]);

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export const requireOpsToken: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const secret = c.env.OPS_ACTION_TOKEN;
  if (!secret || secret.length < 32) return c.json({ error: "ops_unconfigured" }, 503);
  const m = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "");
  if (!m || !safeEqual(m[1], secret)) return c.json({ error: "unauthorized" }, 401);
  await next();
};

export async function opsAttentionListHandler(c: Ctx) {
  const rows = await c.env.CONSUMER_DB!
    .prepare(`SELECT order_id, job_id, reason, detail_code, opened_at, deadline_at, blocked_at FROM order_attention WHERE resolved_at IS NULL ORDER BY deadline_at LIMIT 200`)
    .all();
  return c.json({ items: rows.results ?? [] }, 200, NO_STORE);
}

export async function opsActionHandler(c: Ctx) {
  const env = c.env;
  const db = env.CONSUMER_DB!;
  const id = c.req.param("id") ?? "";
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_request" }, 400);
  }
  const action = String(body.action ?? "");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  const key = typeof body.idempotency_key === "string" ? body.idempotency_key : "";
  const operator = typeof body.operator === "string" ? body.operator.trim() : "";
  const params = (body.params && typeof body.params === "object" ? body.params : {}) as { amount_minor?: unknown; hours?: unknown; without_supplier_cancel?: unknown; line_no?: unknown; line_nos?: unknown };
  if (!ACTIONS.has(action) || reason.length < 10 || reason.length > 500 || !/^[A-Za-z0-9_:-]{8,80}$/.test(key) || !/^[A-Za-z0-9_.@-]{1,60}$/.test(operator)) {
    return c.json({ error: "invalid_request" }, 400);
  }
  const lineNos = params.line_nos;
  if (lineNos !== undefined && !(Array.isArray(lineNos) && lineNos.length > 0 && lineNos.every((n) => Number.isInteger(n)))) return c.json({ error: "invalid_request" }, 400);
  if (params.line_no !== undefined && (!Number.isInteger(params.line_no) || params.amount_minor !== undefined)) return c.json({ error: "invalid_request" }, 400);
  const prior = await db.prepare(`SELECT result FROM order_actions WHERE idempotency_key = ?`).bind(key).first<{ result: string }>();
  if (prior) return c.json(JSON.parse(prior.result), 200, NO_STORE);
  if (!/^ord_[0-9a-f]{32}$/.test(id) || !(await findOrder(db, id))) return c.json({ error: "not_found" }, 404);

  let result: Record<string, unknown>;
  try {
    switch (action) {
      case "resubmit":
        result = { result: "resubmitted", ...(await resubmit(env, id, { by: "ops", actionId: key })) };
        break;
      case "reprint":
        result = { result: "reprinted", job: await createReprintJob(env, id, key, undefined, lineNos as number[] | undefined) };
        break;
      case "refund":
        if (params.amount_minor !== undefined && !Number.isInteger(params.amount_minor)) return c.json({ error: "invalid_request" }, 400);
        result = await opsRefund(env, id, { amountMinor: params.amount_minor as number | undefined, lineNo: params.line_no as number | undefined, withoutSupplierCancel: params.without_supplier_cancel === true, operator, actionKey: key });
        break;
      case "close_job":
        result = await closeJob(env, id);
        break;
      default:
        result = await extendDeadline(env, id, Number(params.hours));
    }
  } catch (e) {
    if (e instanceof AttentionError) return c.json({ error: e.code === "not_found" ? "not_found" : "invalid_state", detail: e.detail ?? e.code }, e.code === "not_found" ? 404 : 409);
    throw e;
  }
  const o = (await findOrder(db, id))!;
  const out = { ...result, order: { status: o.status } };
  await db
    .prepare(`INSERT INTO order_actions (id, order_id, action, reason, params_json, operator, idempotency_key, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(newId("act"), id, action, reason, JSON.stringify(params), operator, key, JSON.stringify(out), Math.floor(Date.now() / 1000))
    .run();
  commerceLog("ops_action", { order_id: id, op: action, outcome: String(result.result ?? "ok") }, "info");
  return c.json(out, 200, NO_STORE);
}
