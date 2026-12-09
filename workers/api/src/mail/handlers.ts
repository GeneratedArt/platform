// GET /v1/internal/mail-mock (REL-110 #33): read the mock outbox.
// Registered only when MAIL_TRANSPORT=mock and the environment is not
// production; 404 `not_found` in every other configuration. CI, smoke and
// Playwright runs read sign-in codes and receipts back through it.
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { isProductionEnv } from "./index";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;

export function mailMockEnabled(env: Env): boolean {
  return env.MAIL_TRANSPORT === "mock" && !isProductionEnv(env) && !!env.CONSUMER_DB;
}

export async function mailMockReadHandler(c: Ctx) {
  if (!mailMockEnabled(c.env)) return c.json({ error: "not_found" }, 404);
  const key = c.req.query("idempotency_key");
  const template = c.req.query("template");
  const to = c.req.query("to");
  const where: string[] = [];
  const args: string[] = [];
  if (key) { where.push("idempotency_key = ?"); args.push(key); }
  if (template) { where.push("template = ?"); args.push(template); }
  if (to) { where.push("to_address = ?"); args.push(to.trim().toLowerCase()); }
  if (where.length === 0) return c.json({ error: "filter_required" }, 400);
  const { results } = await c.env
    .CONSUMER_DB!.prepare(
      `SELECT id, template, to_address AS "to", subject, text, html, created_at FROM mail_mock_outbox WHERE ${where.join(" AND ")} ORDER BY created_at, rowid LIMIT 100`,
    )
    .bind(...args)
    .all();
  c.header("Cache-Control", "no-store");
  return c.json({ messages: results });
}
