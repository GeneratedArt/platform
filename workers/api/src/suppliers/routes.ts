// Supplier-facing routes (REL-502b #62). Callers are the supplier's servers:
// no cookie, no Origin check, the per-job token in the path is the only
// authentication. The route template is logged, never the path.
//
// GET|HEAD /v1/supplier/assets/:token     the ordered master, streamed
// POST     /v1/webhooks/supplier/:token   any body; read, discarded, re-fetch

import type { Context } from "hono";
import type { Env } from "../types";
import { alert } from "../lib/alerts";
import { checkRateLimit, releaseRateLimit } from "../lib/rateLimit";
import { countEvent } from "../db/ops";
import { TOKEN_RE, tokenHash, tokenRevoked } from "./tokens";
import { objectSha256, refreshJob, SubmitError } from "./jobs";
import { commerceAlert } from "../lib/commerceLog";
import { wakeOrderWorkflow } from "../orders/wake";

const NOT_FOUND = { error: "not_found" } as const;
const TERMINAL = new Set(["delivered", "cancelled", "failed"]);
export const CALLBACK_MAX = 64 * 1024;

type Ctx = Context<{ Bindings: Env }>;

export async function supplierAssetHandler(c: Ctx) {
  const env = c.env;
  const token = c.req.param("token") ?? "";
  if (!env.CONSUMER_BUCKET || !env.CONSUMER_DB) return c.json({ error: "storage_unconfigured" }, 503);
  if (!TOKEN_RE.test(token)) return c.json(NOT_FOUND, 404);
  const h = await tokenHash(token);
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `sasset:${h.slice(0, 16)}`, limit: 60, windowSeconds: 60, onStoreError: "allow" });
  if (!rl.ok) return c.json({ error: "rate_limited" }, 429);
  // The job's first print, or a further one (#89), each by its own token.
  const row = await env.CONSUMER_DB
    .prepare(
      `SELECT sj.job_id, sj.master_key, sj.master_sha256, sj.token_version, pj.state, NULL AS line_id
         FROM supplier_jobs sj JOIN production_jobs pj ON pj.id = sj.job_id WHERE sj.asset_token_hash = ?1
       UNION ALL
       SELECT sj.job_id, l.ordered_master_key, l.master_sha256, sj.token_version, pj.state, l.id
         FROM production_job_lines p JOIN supplier_jobs sj ON sj.job_id = p.job_id JOIN production_jobs pj ON pj.id = p.job_id JOIN order_lines l ON l.id = p.order_line_id
        WHERE p.asset_token_hash = ?1 LIMIT 1`,
    )
    .bind(h)
    .first<{ job_id: string; master_key: string; master_sha256: string; token_version: number; state: string; line_id: string | null }>();
  if (!row || TERMINAL.has(row.state) || !row.master_key.startsWith("masters/ordered/")) return c.json(NOT_FOUND, 404);
  if (await tokenRevoked(env, "asset", row.line_id ? `${row.job_id}:${row.line_id}` : row.job_id, row.token_version, token)) {
    commerceAlert("supplier_token_revoked", { job_id: row.job_id }); // the supplier still holds the old file address
    return c.json(NOT_FOUND, 404);
  }
  const obj = await env.CONSUMER_BUCKET.get(row.master_key);
  if (!obj) return c.json(NOT_FOUND, 404);
  if (objectSha256(obj as never) !== row.master_sha256) {
    await alert(env, { key: `master_hash_mismatch:${row.job_id}`, severity: "page", summary: "master_hash_mismatch", fields: { job_id: row.job_id } });
    return c.json(NOT_FOUND, 404);
  }
  const ext = row.master_key.endsWith(".jpeg") || row.master_key.endsWith(".jpg") ? "jpg" : "png";
  const headers = new Headers({
    "Content-Type": obj.httpMetadata?.contentType ?? (ext === "png" ? "image/png" : "image/jpeg"),
    "Content-Length": String(obj.size),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `attachment; filename=print-file.${ext}`,
  });
  if (c.req.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(obj.body, { status: 200, headers });
}

export async function supplierCallbackHandler(c: Ctx) {
  const env = c.env;
  const token = c.req.param("token") ?? "";
  if (!env.CONSUMER_DB) return c.json({ error: "storage_unconfigured" }, 503);
  if (Number(c.req.header("content-length") ?? "0") > CALLBACK_MAX) return c.json({ error: "payload_too_large" }, 413);
  // Read and discard: the body is never parsed for state, logged or stored.
  const body = await c.req.arrayBuffer();
  if (body.byteLength > CALLBACK_MAX) return c.json({ error: "payload_too_large" }, 413);
  if (!TOKEN_RE.test(token)) return c.json(NOT_FOUND, 404);
  const h = await tokenHash(token);
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `scb:${h.slice(0, 16)}`, limit: 60, windowSeconds: 60 });
  if (!rl.ok) return c.json({ error: "rate_limited" }, 429);
  const row = await env.CONSUMER_DB.prepare(`SELECT job_id, token_version FROM supplier_jobs WHERE callback_token_hash = ?`).bind(h).first<{ job_id: string; token_version: number }>();
  if (!row || (await tokenRevoked(env, "callback", row.job_id, row.token_version, token))) return c.json(NOT_FOUND, 404);
  // At most one re-fetch per job per 30 s; polling covers the rest.
  // Uncounted when KV fails: a refusal here would answer ok and drop the news.
  const once = { key: `scb_job:${row.job_id}`, limit: 1, windowSeconds: 30, onStoreError: "allow" as const };
  const throttle = await checkRateLimit(env.RATE_LIMIT, once);
  if (!throttle.ok) return c.json({ ok: true });
  try {
    await refreshJob(env, row.job_id, "callback");
  } catch (e) {
    await releaseRateLimit(env.RATE_LIMIT, once, throttle); // nothing was read: the supplier's retry must not be skipped
    await countEvent(env.CONSUMER_DB, "supplier_callback_error"); // #81 W5
    if (e instanceof SubmitError) return c.json({ error: "supplier_unavailable" }, 502);
    throw e;
  }
  await wakeOrderWorkflow(env, row.job_id); // #63: the order status and the shipped mail follow now, not at the next poll
  return c.json({ ok: true });
}
