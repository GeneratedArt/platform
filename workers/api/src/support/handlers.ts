// REL-507 (#85): support intake. Contract for S05 in
// docs/release/commerce-contract.md (Support section).
//   POST /v1/support/uploads        requireAllowedOrigin + requireConsumer; X-Order-Ref
//   POST /v1/support/requests       requireAllowedOrigin; session for an order, else Turnstile + email
//   GET  /v1/support/requests/:ref  the creating session, its account, or a reader of its order
// Customer text (description, contact email) and photo bytes never reach a
// log line, alert, analytics event or mail.

import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import { CONSUMER_COOKIE } from "../lib/cookies";
import { findSession } from "../db/consumer";
import { hashSessionToken, isWellFormedToken } from "../consumer/session";
import { findOrder, findSnapshot } from "../db/orders";
import { checkRateLimit } from "../lib/rateLimit";
import { alert } from "../lib/alerts";
import { emit } from "../analytics/emit";
import { commerceLog } from "../lib/commerceLog";
import { verifyTurnstile } from "../lib/turnstile";
import { sha256Hex } from "../orders/links";
import { orderMailer } from "../orders/mailer";
import { MAX_OPEN_ISSUES } from "../orders/issues";
import { cleanPhoto, MAX_PHOTO_BYTES, PhotoError, readCapped } from "./photos";
import { nextSteps, policyConfig, policyFlag, SUPPORT_CATEGORIES, type PolicyFlag, type SupportCategory } from "./policy";

type Ctx = Context<{ Bindings: Env; Variables: any }>;
const NO_STORE = { "Cache-Control": "private, no-store" };
const NOT_FOUND = { error: "not_found" };
const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;
const ORDER_RE = /^ord_[0-9a-f]{32}$/;
const PHOTO_RE = /^sph_[0-9a-f]{32}$/;
const REF_RE = /^SR-[0-9A-HJKMNP-TV-Z]{10}$/;
const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;
const MAX_PHOTOS = 4;
const DAY = 86_400;
const nowS = () => Math.floor(Date.now() / 1000);

const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");
const CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function newRef(): string {
  const b = crypto.getRandomValues(new Uint8Array(10));
  return "SR-" + [...b].map((x) => CROCK[x % 32]).join("");
}

export const supportEnabled = (env: Env) => env.SUPPORT_INTAKE_ENABLED === "1";

// Category → the order_issues type the ops queue already knows (#68).
const ISSUE_TYPE: Record<SupportCategory, "damage" | "not_received" | "other"> = {
  damaged: "damage",
  wrong_item: "damage",
  quality: "damage",
  not_arrived: "not_received",
  return: "other",
  order_question: "other",
  privacy: "other",
  other: "other",
};

interface Session {
  accountId: string;
  sessionHash: string;
}
async function optionalSession(c: Ctx): Promise<Session | null> {
  const t = getCookie(c, CONSUMER_COOKIE);
  if (!t || !isWellFormedToken(t)) return null;
  const h = await hashSessionToken(t);
  const row = await findSession(c.env.CONSUMER_DB!, h);
  if (!row || row.revoked_at !== null || row.expires_at <= nowS()) return null;
  return { accountId: row.account_id, sessionHash: h };
}

// Owner or unexpired grant: the two consumer-session paths of requireOrderAccess.
async function canWrite(db: D1Database, accountId: string, orderId: string): Promise<boolean> {
  const o = await db.prepare(`SELECT account_id FROM orders WHERE id = ?`).bind(orderId).first<{ account_id: string }>();
  if (!o) return false;
  if (o.account_id === accountId) return true;
  const g = await db
    .prepare(`SELECT 1 AS ok FROM order_grants WHERE account_id = ? AND order_id = ? AND revoked_at IS NULL AND expires_at > ?`)
    .bind(accountId, orderId, nowS())
    .first();
  return !!g;
}

// ── POST /v1/support/uploads ─────────────────────────────────────────────
export async function uploadPhotoHandler(c: Ctx) {
  const env = c.env;
  if (!supportEnabled(env)) return c.json(NOT_FOUND, 404, NO_STORE);
  const db = env.CONSUMER_DB!;
  const consumer = c.get("consumer") as Session;
  const orderId = c.req.header("x-order-ref") ?? "";
  if (!ORDER_RE.test(orderId) || !(await canWrite(db, consumer.accountId, orderId))) return c.json(NOT_FOUND, 404, NO_STORE);
  const declared = Number(c.req.header("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > MAX_PHOTO_BYTES) return c.json({ error: "too_large" }, 413, NO_STORE);
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `support_upload:${consumer.sessionHash}`, limit: 20, windowSeconds: DAY });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429, NO_STORE);
  let clean: ReturnType<typeof cleanPhoto>;
  try {
    const { bytes } = await readCapped(c.req.raw.body);
    clean = cleanPhoto(bytes);
  } catch (e) {
    if (e instanceof PhotoError) {
      if (e.code === "too_large") return c.json({ error: "too_large" }, 413, NO_STORE);
      return c.json({ error: "unsupported_type" }, 415, NO_STORE);
    }
    throw e;
  }
  const id = `sph_${hex(16)}`;
  const key = `support/${id}.${clean.type === "image/png" ? "png" : "jpg"}`;
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", clean.bytes))].map((x) => x.toString(16).padStart(2, "0")).join("");
  await env.CONSUMER_BUCKET!.put(key, clean.bytes, { httpMetadata: { contentType: clean.type, cacheControl: "private, no-store" } });
  await db
    .prepare(`INSERT INTO support_photos (id, order_id, uploader_session_hash, r2_key, content_type, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, orderId, consumer.sessionHash, key, clean.type, clean.bytes.byteLength, sha, nowS())
    .run();
  commerceLog("support_photo", { order_id: orderId, state: "stored", count: 1 }, "info");
  return c.json({ photo_id: id }, 201, NO_STORE);
}

// ── POST /v1/support/requests ────────────────────────────────────────────
interface Parsed {
  category: SupportCategory;
  order_ref: string | null;
  description: string;
  contact_email: string | null;
  photo_ids: string[];
  idempotency_key: string;
  turnstile_token: unknown;
}
const FIELDS = new Set(["category", "order_ref", "description", "contact_email", "photo_ids", "idempotency_key", "turnstile_token"]);
function parse(raw: unknown): Parsed | { field: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { field: "body" };
  const b = raw as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!FIELDS.has(k)) return { field: k };
  if (!(SUPPORT_CATEGORIES as readonly unknown[]).includes(b.category)) return { field: "category" };
  if (b.order_ref !== undefined && b.order_ref !== null && (typeof b.order_ref !== "string" || !ORDER_RE.test(b.order_ref))) return { field: "order_ref" };
  if (typeof b.description !== "string" || b.description.trim().length < 1 || b.description.trim().length > 2000) return { field: "description" };
  if (b.contact_email !== undefined && b.contact_email !== null && (typeof b.contact_email !== "string" || b.contact_email.length > 254 || !EMAIL_RE.test(b.contact_email.trim()))) return { field: "contact_email" };
  const photos = b.photo_ids ?? [];
  if (!Array.isArray(photos) || photos.length > MAX_PHOTOS || photos.some((p) => typeof p !== "string" || !PHOTO_RE.test(p)) || new Set(photos).size !== photos.length) return { field: "photo_ids" };
  if (typeof b.idempotency_key !== "string" || !KEY_RE.test(b.idempotency_key)) return { field: "idempotency_key" };
  return {
    category: b.category as SupportCategory,
    order_ref: (b.order_ref as string | undefined) ?? null,
    description: b.description.trim(),
    contact_email: typeof b.contact_email === "string" ? b.contact_email.trim().toLowerCase() : null,
    photo_ids: photos as string[],
    idempotency_key: b.idempotency_key,
    turnstile_token: b.turnstile_token,
  };
}

interface RequestRow {
  id: string;
  ref: string;
  account_id: string | null;
  session_hash: string | null;
  order_id: string | null;
  order_issue_id: string | null;
  category: SupportCategory;
  description: string;
  contact_email: string | null;
  policy_flag: PolicyFlag;
  state: string;
  resolution: string | null;
  mail_state: string;
  mail_attempts: number;
  created_at: number;
}

function created(env: Env, r: Pick<RequestRow, "ref" | "category" | "policy_flag" | "order_id">) {
  return { request_ref: r.ref, policy: r.policy_flag, next_steps: nextSteps(r.category, r.policy_flag, !!r.order_id), reply_within_days: policyConfig(env).replyWithinDays };
}

export async function createRequestHandler(c: Ctx) {
  const env = c.env;
  if (!supportEnabled(env)) return c.json(NOT_FOUND, 404, NO_STORE);
  const db = env.CONSUMER_DB!;
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_input", field: "body" }, 400, NO_STORE);
  }
  const p = parse(raw);
  if ("field" in p) return c.json({ error: "invalid_input", field: p.field }, 400, NO_STORE);
  const session = await optionalSession(c);

  // Who is asking decides the key scope: a session, or the email.
  let scope: string;
  if (p.order_ref) {
    if (!session) return c.json({ error: "unauthenticated" }, 401, NO_STORE);
    if (!(await canWrite(db, session.accountId, p.order_ref))) return c.json(NOT_FOUND, 404, NO_STORE);
    scope = `s:${session.sessionHash}`;
  } else {
    if (p.photo_ids.length) return c.json({ error: "invalid_input", field: "photo_ids" }, 400, NO_STORE);
    if (!p.contact_email) return c.json({ error: "invalid_input", field: "contact_email" }, 400, NO_STORE);
    scope = `e:${await sha256Hex(`support-email:${p.contact_email}`)}`;
  }
  const scopedKey = `support:${scope}:${p.idempotency_key}`;
  const prior = await db.prepare(`SELECT * FROM support_requests WHERE idempotency_key = ?`).bind(scopedKey).first<RequestRow>();
  // A retry gets the first answer. The same key with another report is a new
  // report: answering 201 would lose it without a word.
  const same = async (r: RequestRow) => {
    if (r.order_id !== p.order_ref || r.category !== p.category || r.description !== p.description) return false;
    const has = ((await db.prepare(`SELECT id FROM support_photos WHERE request_id = ?`).bind(r.id).all<{ id: string }>()).results ?? []).map((x) => x.id);
    return has.length === p.photo_ids.length && p.photo_ids.every((x) => has.includes(x));
  };
  const mismatch = () => c.json({ error: "idempotency_mismatch" }, 409, NO_STORE);
  if (prior) return (await same(prior)) ? c.json(created(env, prior), 201, NO_STORE) : mismatch();

  if (!p.order_ref) {
    const v = await verifyTurnstile(env, p.turnstile_token, { action: "support_request", remoteIp: c.req.header("cf-connecting-ip") ?? null });
    if (!v.ok) return c.json({ error: v.code }, v.code === "turnstile_unconfigured" ? 503 : 403, NO_STORE);
  }
  const rl = await checkRateLimit(env.RATE_LIMIT, { key: `support_request:${scope}`, limit: 5, windowSeconds: DAY });
  if (!rl.ok) return c.json({ error: "rate_limited", reset_at: rl.resetAt }, 429, NO_STORE);

  const now = nowS();
  let deliveredAt: number | null = null;
  if (p.order_ref) {
    const o = await findOrder(db, p.order_ref);
    if (!o || o.paid_at === null) return c.json({ error: "order_not_paid" }, 409, NO_STORE);
    const d = await db.prepare(`SELECT MAX(delivered_at) AS d FROM job_fulfilment WHERE order_id = ?`).bind(p.order_ref).first<{ d: number | null }>();
    deliveredAt = d?.d ?? (o as unknown as { delivered_at?: number | null }).delivered_at ?? null;
    if (p.photo_ids.length) {
      const ph = await db
        .prepare(`SELECT id FROM support_photos WHERE id IN (${p.photo_ids.map(() => "?").join(",")}) AND order_id = ? AND uploader_session_hash = ? AND request_id IS NULL AND deleted_at IS NULL`)
        .bind(...p.photo_ids, p.order_ref, session!.sessionHash)
        .all<{ id: string }>();
      if ((ph.results ?? []).length !== p.photo_ids.length) return c.json({ error: "photo_not_yours" }, 409, NO_STORE);
    }
  }
  const flag = policyFlag(env, p.category, deliveredAt, now);
  const id = `sr_${hex(16)}`;
  const ref = newRef();
  const issueId = `iss_${hex(16)}`;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO support_requests (id, ref, account_id, session_hash, order_id, category, description, contact_email, policy_flag, state, idempotency_key, mail_state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, 'pending', ?)`,
      )
      .bind(id, ref, session?.accountId ?? null, session?.sessionHash ?? null, p.order_ref, p.category, p.description, p.order_ref ? null : p.contact_email, flag, scopedKey, now),
  ];
  if (p.order_ref) {
    // An issue row for the ops queue (#68), within the open-issue limit; at
    // the limit the request joins the oldest open issue.
    stmts.push(
      db
        .prepare(
          `INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at)
           SELECT ?, ?, 'customer', ?, ?, 'open', ?, ?
            WHERE (SELECT COUNT(*) FROM order_issues WHERE order_id = ? AND source = 'customer' AND state = 'open') < ?`,
        )
        .bind(issueId, p.order_ref, ISSUE_TYPE[p.category], `Support request ${ref}`, `support:${id}`, now, p.order_ref, MAX_OPEN_ISSUES),
      db
        .prepare(
          `UPDATE support_requests SET order_issue_id = COALESCE((SELECT id FROM order_issues WHERE idempotency_key = ?),
             (SELECT id FROM order_issues WHERE order_id = ? AND source = 'customer' AND state = 'open' ORDER BY created_at LIMIT 1)) WHERE id = ?`,
        )
        .bind(`support:${id}`, p.order_ref, id),
      ...p.photo_ids.map((pid, i) =>
        db.prepare(`UPDATE support_photos SET request_id = ?, seq = ? WHERE id = ? AND request_id IS NULL AND uploader_session_hash = ?`).bind(id, i + 1, pid, session!.sessionHash),
      ),
    );
  }
  try {
    await db.batch(stmts);
  } catch (e) {
    if (/UNIQUE/i.test(String((e as Error).message))) {
      const again = await db.prepare(`SELECT * FROM support_requests WHERE idempotency_key = ?`).bind(scopedKey).first<RequestRow>();
      if (again) return (await same(again)) ? c.json(created(env, again), 201, NO_STORE) : mismatch();
    }
    throw e;
  }
  // A photo claimed by a parallel request: undo this one and refuse.
  if (p.photo_ids.length) {
    const n = await db.prepare(`SELECT COUNT(*) AS n FROM support_photos WHERE request_id = ?`).bind(id).first<{ n: number }>();
    if ((n?.n ?? 0) !== p.photo_ids.length) {
      await db.batch([
        db.prepare(`UPDATE support_photos SET request_id = NULL, seq = NULL WHERE request_id = ?`).bind(id),
        db.prepare(`DELETE FROM order_issues WHERE idempotency_key = ?`).bind(`support:${id}`),
        db.prepare(`UPDATE support_requests SET state = 'closed', resolution = 'none', resolved_at = ?, mail_state = 'skipped' WHERE id = ?`).bind(now, id),
      ]);
      return c.json({ error: "photo_not_yours" }, 409, NO_STORE);
    }
  }
  if (p.order_ref) {
    await alert(env, { key: `order_issue_reported:${p.order_ref}`, severity: "warn", summary: "order_issue_reported", fields: { order_id: p.order_ref, check: ISSUE_TYPE[p.category], count: p.photo_ids.length } });
  }
  emit(env, "order_issue", { type: ISSUE_TYPE[p.category] });
  commerceLog("support_request", { order_id: p.order_ref, type: p.category, state: "received", count: p.photo_ids.length }, "info");
  await sendSupportReceived(env, id, now);
  return c.json(created(env, { ref, category: p.category, policy_flag: flag, order_id: p.order_ref }), 201, NO_STORE);
}

// ── mail: support_received (reference and next steps only) ───────────────
export async function sendSupportReceived(env: Env, requestId: string, now = nowS()): Promise<"sent" | "pending" | "failed" | "skipped"> {
  const db = env.CONSUMER_DB!;
  const r = await db.prepare(`SELECT * FROM support_requests WHERE id = ?`).bind(requestId).first<RequestRow>();
  if (!r || r.mail_state !== "pending") return "skipped";
  const send = orderMailer();
  if (!send) return "pending";
  let to = r.contact_email;
  if (!to && r.order_id) to = (await findSnapshot(db, r.order_id))?.contact_email ?? null;
  if (!to) {
    await db.prepare(`UPDATE support_requests SET mail_state = 'skipped' WHERE id = ?`).bind(r.id).run();
    return "skipped";
  }
  const origin = (env.SITE_ORIGIN ?? "https://generatedart.com").replace(/\/+$/, "");
  let res: { ok: boolean; code?: string };
  try {
    res = await send(
      { template: "support_received", idempotencyKey: `support:${r.ref}`, to, params: { request_ref: r.ref, reply_within_days: policyConfig(env).replyWithinDays, support_url: `${origin}/support/` } },
      env,
    );
  } catch {
    res = { ok: false, code: "send_error" };
  }
  const attempts = r.mail_attempts + 1;
  const state = res.ok ? "sent" : res.code === "suppressed" || attempts >= 5 ? "failed" : "pending";
  await db.prepare(`UPDATE support_requests SET mail_state = ?, mail_attempts = ? WHERE id = ? AND mail_state = 'pending'`).bind(state, attempts, r.id).run();
  void now;
  return state as "sent" | "pending" | "failed";
}

export async function drainSupportMail(env: Env, now = nowS(), limit = 20): Promise<number> {
  const db = env.CONSUMER_DB;
  if (!db || !orderMailer()) return 0;
  const rows = await db.prepare(`SELECT id FROM support_requests WHERE mail_state = 'pending' AND created_at > ? ORDER BY created_at LIMIT ?`).bind(now - 2 * DAY, limit).all<{ id: string }>();
  let n = 0;
  for (const r of rows.results ?? []) if ((await sendSupportReceived(env, r.id, now)) === "sent") n++;
  return n;
}

// ── GET /v1/support/requests/:ref ────────────────────────────────────────
export async function getRequestHandler(c: Ctx) {
  const env = c.env;
  if (!supportEnabled(env)) return c.json(NOT_FOUND, 404, NO_STORE);
  const ref = c.req.param("ref") ?? "";
  const session = await optionalSession(c);
  if (!REF_RE.test(ref) || !session) return c.json(NOT_FOUND, 404, NO_STORE);
  const db = env.CONSUMER_DB!;
  const r = await db.prepare(`SELECT * FROM support_requests WHERE ref = ?`).bind(ref).first<RequestRow>();
  const mine = !!r && (r.session_hash === session.sessionHash || (r.account_id !== null && r.account_id === session.accountId) || (r.order_id !== null && (await canWrite(db, session.accountId, r.order_id))));
  if (!r || !mine) return c.json(NOT_FOUND, 404, NO_STORE);
  const photos = await db.prepare(`SELECT COUNT(*) AS n FROM support_photos WHERE request_id = ? AND deleted_at IS NULL`).bind(r.id).first<{ n: number }>();
  return c.json(
    { request_ref: r.ref, category: r.category, order_id: r.order_id, state: r.state, resolution: r.resolution, policy: r.policy_flag, photo_count: photos?.n ?? 0, created_at: r.created_at },
    200,
    NO_STORE,
  );
}
