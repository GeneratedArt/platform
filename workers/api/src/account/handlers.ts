// GET /v1/account/deletion-preview and DELETE /v1/account (REL-309 #77).
import { logEvent } from "../lib/log";
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { clearConsumerCookie } from "../lib/cookies";
import { readStrictJson, strictError } from "../consumer/body";
import { nowSeconds } from "../consumer/session";
import { openRequest, previewDeletion, runImmediatePhase, DELETED_NOW, DELETION_PARTICIPANTS } from "./deletion";

type Ctx = Context<{ Bindings: Env; Variables: AuthVariables }>;
export const REAUTH_WINDOW_S = 600;

export async function deletionPreviewHandler(c: Ctx) {
  c.header("Cache-Control", "no-store");
  const consumer = c.get("consumer")!;
  return c.json(await previewDeletion(c.env, consumer.accountId));
}

export async function deleteAccountHandler(c: Ctx) {
  if (c.env.ACCOUNT_DELETE_ENABLED !== "1") return c.json({ error: "not_found" }, 404);
  c.header("Cache-Control", "no-store");
  const env = c.env;
  const consumer = c.get("consumer")!;
  const body = await readStrictJson(c, ["confirm", "idempotency_key"]);
  if (!body.ok) return strictError(c, body);
  const key = body.data.idempotency_key;
  if (body.data.confirm !== "DELETE" || typeof key !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(key)) return c.json({ error: "invalid_confirm" }, 400);

  if (consumer.kind === "member") {
    const s = await env.CONSUMER_DB!.prepare("SELECT reauth_at FROM sessions WHERE id_hash = ?").bind(consumer.sessionHash).first<{ reauth_at: number | null }>();
    if (!s?.reauth_at || s.reauth_at < nowSeconds() - REAUTH_WINDOW_S) return c.json({ error: "reauth_required" }, 403);
  }

  const { row, created } = await openRequest(env, consumer.accountId, key);
  if (!created) return c.json({ error: "deletion_in_progress", deletion_ref: row.id }, 409);

  // The preview is read before step 2 changes what it would say.
  const preview = await previewDeletion(env, consumer.accountId);
  let state: "completed" | "deferred" | "requested" = "requested";
  try {
    state = await runImmediatePhase(env, row);
  } catch {
    // Left in 'failed'; the daily job resumes it. The user's sessions are
    // already revoked, so the response is still 202.
    logEvent("deletion_incomplete", { alert: true, participants: DELETION_PARTICIPANTS.length }, "error");
  }
  clearConsumerCookie(c);
  return c.json({ deletion_ref: row.id, state: state === "requested" ? "deferred" : state, deleted_now: [...DELETED_NOW], orders: preview.orders }, 202);
}
