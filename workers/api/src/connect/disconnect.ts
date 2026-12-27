// REL-207 (#73): DELETE /v1/connect/:provider — disconnect, revoke and the keep-or-delete choice.
//
// Order of work:
//   1. If the page still holds the one-shot token, one provider revoke call (the Worker relays
//      it: a browser call to the provider's revoke endpoint is not known to work, grade C).
//   2. One D1 batch: the latest granted attempt → revoked with our reason; for user_disconnect,
//      disconnected_at and pieces_choice set once, and one connection_revoked event.
//   3. For the delete choice: the REL-305 deletion service for every piece of source class
//      `connect` made up to disconnected_at (and after the previous disconnect).
// A repeated call writes no second event, answers already_disconnected:true and finishes any
// deletion the first call did not reach. So does the daily job (rule disconnected_pieces) once
// RETENTION_ENABLED is on; `deletes_later` tells the page. Without a token, or when the provider refuses, local
// state still changes and the answer says provider_action:"manual".
//
// The request body (it may carry access_token) is never logged and never stored; Sentry drops
// request bodies (lib/sentry.ts).
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { ensurePrincipal } from "../db/consents";
import {
  connectPieceIds,
  connectionEventFor,
  deletesLater,
  insertConnectionEventStmt,
  latestConnection,
  markDisconnectedStmt,
  previousDisconnectAt,
  revokeStmt,
  type PiecesChoice,
  type RevokeReason,
} from "../db/connect";
import { deletePiece } from "../consumer/pieces/delete";
import { secureOrderedMasters } from "../account/orderParticipant";
import { checkRateLimit } from "../lib/rateLimit";
import { logEvent } from "../lib/log";
import type { ProviderAdapter } from "./providers";

type C = Context<{ Bindings: Env; Variables: AuthVariables }>;

const REASONS = ["user_disconnect", "after_import", "provider_401"] as const;
type RequestReason = (typeof REASONS)[number];
const MAX_TOKEN = 4096;

export interface DisconnectDeps {
  provider: (c: C) => ProviderAdapter | null;
  now: () => number;
  fetch: typeof fetch;
  /** The connect event sink for this request's env; connection_revoked carries no property (REL-604a allow-list). */
  emit: (env: Env) => (event: "connection_revoked", props: Record<string, never>) => void;
}

export interface DisconnectResult {
  provider: string;
  provider_revoked: boolean;
  provider_action: null | "manual";
  choice_applied: PiecesChoice | null;
  overridden: boolean;
  pieces: { deleted: number; deferred_live_order: number; kept: number; failed: number };
  /** The daily job deletes what is counted as deferred or failed here. */
  deletes_later: boolean;
  consent_event_id: string | null;
  already_disconnected: boolean;
}

function parse(body: unknown): { reason: RequestReason; pieces?: PiecesChoice; token?: string } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (!REASONS.includes(b.reason as RequestReason)) return null;
  if (b.pieces !== undefined && b.pieces !== "keep" && b.pieces !== "delete") return null;
  if (b.access_token !== undefined && (typeof b.access_token !== "string" || !b.access_token || b.access_token.length > MAX_TOKEN)) return null;
  return { reason: b.reason as RequestReason, pieces: b.pieces as PiecesChoice | undefined, token: b.access_token as string | undefined };
}

function log(fields: { attempt_id: string; provider: string; reason: string; provider_revoked: boolean; deleted?: number; failed?: number; replay: boolean }) {
  logEvent("connect_disconnect", fields);
}

/**
 * Paid-order holds (REL-207 #73, D12/D13 in REL-004b #26). A Delete choice never deletes a
 * piece that an order still needs: such pieces are counted as deferred_live_order and left
 * in place. Two checks run before each delete:
 *   - secureOrderedMasters (S06, REL-309 #77) copies the print master of every paid order still
 *     in its hold, so deleting the draft never leaves an order with nothing to print; a piece
 *     whose order could not be secured is deferred.
 *   - registered holds: the retention rule itself (D12/D13 in #26, an owner decision that is
 *     still open) belongs to commerce (REL-400 #58) and the deletion service, which register
 *     it here; until one does, nothing beyond the master copy is held.
 */
export type OrderHold = (env: Env, pieceId: string) => Promise<boolean>;
const ORDER_HOLDS: OrderHold[] = [];
export function registerOrderHold(fn: OrderHold): () => void {
  if (!ORDER_HOLDS.includes(fn)) ORDER_HOLDS.push(fn);
  return () => { const i = ORDER_HOLDS.indexOf(fn); if (i >= 0) ORDER_HOLDS.splice(i, 1); };
}
async function heldByOrder(env: Env, pieceId: string): Promise<boolean> {
  for (const h of ORDER_HOLDS) if (await h(env, pieceId)) return true;
  return false;
}

export function disconnectHandler(deps: DisconnectDeps) {
  return async (c: C) => {
    c.header("Cache-Control", "no-store");
    c.header("Pragma", "no-cache");
    const p = deps.provider(c);
    if (!p) return c.json({ error: "unknown_provider" }, 404);
    if (!c.env.CONSUMER_DB) return c.json({ error: "connect_unconfigured" }, 503);
    const req = parse(await c.req.json().catch(() => null));
    if (!req) return c.json({ error: "invalid_request" }, 400);
    const forced = p.deletePiecesOnDisconnect === true;
    if (req.reason === "user_disconnect" && !forced && !req.pieces) return c.json({ error: "invalid_request", field: "pieces" }, 400);
    if (req.reason !== "user_disconnect" && req.pieces) return c.json({ error: "invalid_request", field: "pieces" }, 400);

    const consumer = c.get("consumer")!;
    const db = c.env.CONSUMER_DB;
    const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `connect_disconnect:${consumer.accountId}`, limit: 20, windowSeconds: 3600 });
    if (!rl.ok) return c.json({ error: "rate_limited" }, 429);

    // Another account's connection reads exactly like no connection.
    const a = await latestConnection(db, consumer.accountId, p.key);
    if (!a) return c.json({ error: "no_connection" }, 404);

    // 1. Provider revoke: at most one call, and only with a token the page still holds.
    let providerRevoked = false;
    if (req.token) {
      try {
        providerRevoked = await p.revoke(req.token, { env: c.env, fetch: deps.fetch });
      } catch {
        providerRevoked = false;
      }
    }

    const t = deps.now();
    const result: DisconnectResult = {
      provider: p.key,
      provider_revoked: providerRevoked,
      provider_action: providerRevoked ? null : "manual",
      choice_applied: null,
      overridden: false,
      pieces: { deleted: 0, deferred_live_order: 0, kept: 0, failed: 0 },
      deletes_later: false,
      consent_event_id: null,
      already_disconnected: false,
    };

    if (req.reason !== "user_disconnect") {
      // after_import / provider_401: the grant ends here; no choice, no event, no piece touched.
      // A 401 is treated as expiry, not proof of revocation, so it never forces deletion.
      const r = await revokeStmt(db, a.id, req.reason as RevokeReason, t).run();
      result.already_disconnected = (r.meta?.changes ?? 0) === 0;
      log({ attempt_id: a.id, provider: p.key, reason: req.reason, provider_revoked: providerRevoked, replay: result.already_disconnected });
      if (!result.already_disconnected) deps.emit(c.env)("connection_revoked", {});
      return c.json(result);
    }

    // 2. One batch: revoke (if still granted), mark the disconnect once, one event per attempt.
    const choice: PiecesChoice = forced ? "delete" : req.pieces!;
    const overridden = forced && req.pieces === "keep";
    const principal = await ensurePrincipal(db, consumer.accountId, t);
    const eventId = crypto.randomUUID();
    await db.batch([
      revokeStmt(db, a.id, "user_disconnect", t),
      markDisconnectedStmt(db, a.id, choice, t),
      insertConnectionEventStmt(db, { id: eventId, principal_id: principal, attempt_id: a.id, provider: p.key, choice, overridden, created_at: t }),
    ]);
    const [row, ev] = await Promise.all([latestConnection(db, consumer.accountId, p.key), connectionEventFor(db, a.id)]);
    const applied: PiecesChoice = (row?.id === a.id ? row.pieces_choice : null) ?? choice;
    const disconnectedAt = (row?.id === a.id ? row.disconnected_at : null) ?? t;
    result.already_disconnected = ev?.id !== eventId;
    result.choice_applied = applied;
    result.overridden = ev ? ev.overridden === 1 : overridden;
    result.consent_event_id = result.already_disconnected ? null : eventId;

    // 3. Pieces made from this connection: delete (resuming any earlier attempt) or count as kept.
    const after = await previousDisconnectAt(db, consumer.accountId, p.key, a.id, disconnectedAt);
    const pieces = await connectPieceIds(db, consumer.accountId, after, disconnectedAt);
    if (applied === "delete") {
      result.deletes_later = await deletesLater(c.env, consumer.accountId);
      for (const piece of pieces) {
        // The disconnect is already written: a piece whose check or delete fails is counted, and the rest go on.
        try {
          if (await heldByOrder(c.env, piece.id)) { result.pieces.deferred_live_order++; continue; }
          if (!c.env.CONSUMER_BUCKET) { result.pieces.failed++; continue; }
          // REL-309 (#77, S06): a paid order whose hold has not ended still reads its print master
          // from masters/draft/{piece}/. Copy it to masters/ordered/{order}/ first (S07's own
          // idempotent, hash-checked step). If any order could not be secured, keep the piece:
          // S07 holds that job and alerts, and a repeated disconnect or the daily job tries again.
          const { unsecured } = await secureOrderedMasters(c.env, { pieceId: piece.id });
          if (unsecured.length) { result.pieces.deferred_live_order++; continue; }
          await deletePiece(c.env, piece.id);
          result.pieces.deleted++;
        } catch {
          result.pieces.failed++;
        }
      }
    } else {
      result.pieces.kept = pieces.filter((x) => x.status === "kept").length;
    }

    log({ attempt_id: a.id, provider: p.key, reason: "user_disconnect", provider_revoked: providerRevoked, deleted: result.pieces.deleted, failed: result.pieces.failed, replay: result.already_disconnected });
    if (!result.already_disconnected) deps.emit(c.env)("connection_revoked", {});
    return c.json(result);
  };
}
