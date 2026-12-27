// REL-203 (#70): provider-neutral, one-shot wearable connection (D3).
//
//   GET  /v1/connect                      providers, scopes and this account's connection state
//   GET  /v1/connect/:provider/start      302 to the provider (state + PKCE S256, no offline access)
//   GET  /v1/connect/:provider/callback   always 303 to /make/ or /account/connections/ ?connect=…
//   POST /v1/connect/:provider/token      the one moment a token exists in the Worker: exchanged,
//                                         handed to the page once, never stored
//   POST /v1/connect/:provider/invite     binds one invite code to the account
//   DELETE /v1/connect/:provider          disconnect: revoke, keep-or-delete choice (REL-207, disconnect.ts)
//
// Nothing secret is written to a table, KV key or log: not the code, state, verifier, token,
// provider error text, callback query string, Authorization header, cookie or invite code.
// Allowed in logs: attempt id, provider key, status, error_code, scope keys, upstream status.
import { logEvent } from "../lib/log";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../types";
import type { AuthVariables } from "../auth/middleware";
import { requireAllowedOrigin, requireConsumer } from "../consumer/middleware";
import { CONSUMER_COOKIE } from "../lib/cookies";
import { hashSessionToken, isWellFormedToken, nowSeconds, randomId } from "../consumer/session";
import { findSession } from "../db/consumer";
import { checkConsents } from "../consent/service";
import { latestEventForAccount } from "../db/consents";
import { checkRateLimit } from "../lib/rateLimit";
import {
  connectPieceIds,
  createAttempt,
  deletesLater,
  getAttempt,
  inviteFor,
  latestAttempt,
  previousDisconnectAt,
  redeemInvite,
  transition,
  type AttemptRow,
  type ReturnTo,
} from "../db/connect";
import {
  FLOW_COOKIE,
  RETURNED_TTL_S,
  START_TTL_S,
  clearFlowCookieHeader,
  flowCookieHeader,
  hmacHex,
  pkcePair,
  randomB64url,
  safeEqual,
  seal,
  sha256hex,
  stateKeyUsable,
  unseal,
} from "./state";
import { accessFor, defaultProviders, isProductionEnv, mockEnabled, ProviderError, type ProviderAdapter, type ProviderResolver } from "./providers";
import { callbackUrl, mockRoutes } from "./providers/mock";
import { disconnectHandler } from "./disconnect";
import { emit as analyticsEmit } from "../analytics/emit";

type Ctx = { Bindings: Env; Variables: AuthVariables };
type C = Context<Ctx>;

export interface ConnectOptions {
  providers?: ProviderResolver;
  /** Clock in unix seconds (tests pass a fake one). */
  now?: () => number;
  /** fetch used for provider token and revoke calls (tests pass a counting fake). */
  fetch?: typeof fetch;
  /**
   * Sink for the connect events (tests pass a recorder). Default: the REL-604a emitter
   * (src/analytics/emit.ts), which validates every event against the allow-list in
   * src/analytics/events.ts. The props here are exactly that list's: provider_auth_result carries
   * `result` only, connection_revoked carries nothing.
   */
  emit?: ConnectEmit;
}

export type ConnectEmit = {
  (event: "provider_auth_result", props: { result: "granted" | "partial" | "denied" | "error" | "expired" }): void;
  /** REL-207 (#73): no property (events.ts allows none; the reason stays in the row and the log). */
  (event: "connection_revoked", props: Record<string, never>): void;
};

const RESULT_PARAM = ["returned", "denied", "error", "expired"] as const;
type ResultParam = (typeof RESULT_PARAM)[number];

function log(fields: { attempt_id?: string; provider: string; status: string; error_code?: string; scopes?: string[]; upstream_status?: number }) {
  logEvent("connect", fields);
}

function returnUrl(env: Env, to: ReturnTo, result: ResultParam): string {
  const base = (env.CONNECT_RETURN_ORIGIN ?? "").replace(/\/+$/, "");
  return `${base}${to === "make" ? "/make/" : "/account/connections/"}?connect=${result}`;
}

function wiring(env: Env): "ok" | "connect_unconfigured" {
  return stateKeyUsable(env.CONNECT_STATE_KEY) && !!env.CONNECT_RETURN_ORIGIN && !!env.CONNECT_CALLBACK_BASE && !!env.CONSUMER_DB ? "ok" : "connect_unconfigured";
}

/** How many of the pieces are named in the answer; the rest are a count. */
const NAMED_PIECES = 6;

/**
 * The kept pieces a disconnect would keep or delete now: the same selection as disconnect.ts step 3.
 * After a disconnect, what is left of that selection. Null while there is no connection to end.
 * `earlier` counts the kept pieces from before the previous disconnect, which this one leaves alone.
 * `deletes_later`: the daily job finishes a delete that an order holds back.
 * Never the kept number, a value or a time of the window.
 */
async function connectionPieces(env: Env, accountId: string, provider: string, a: AttemptRow, t: number) {
  const db = env.CONSUMER_DB!;
  const upTo = a.disconnected_at ?? t;
  const after = await previousDisconnectAt(db, accountId, provider, a.id, upTo);
  const keptIn = async (from: number, to: number) => (await connectPieceIds(db, accountId, from, to)).filter((p) => p.status === "kept");
  const kept = await keptIn(after, upTo);
  return {
    count: kept.length,
    earlier: after ? (await keptIn(0, after)).length : 0,
    deletes_later: await deletesLater(env, accountId),
    latest: kept.slice(-NAMED_PIECES).reverse().map((p) => ({ id: p.id, style_id: p.style_id, kept_at: p.kept_at, preview_url: `/v1/pieces/${p.id}/preview?size=small` })),
  };
}

/** The consumer behind __Host-ga_c, without answering (the callback never answers with JSON). */
async function sessionOf(c: C, now: number): Promise<{ accountId: string; sessionHash: string } | null> {
  const token = getCookie(c, CONSUMER_COOKIE);
  if (!token || !isWellFormedToken(token) || !c.env.CONSUMER_DB) return null;
  const h = await hashSessionToken(token);
  const row = await findSession(c.env.CONSUMER_DB, h);
  if (!row || row.revoked_at !== null || row.expires_at <= now) return null;
  return { accountId: row.account_id, sessionHash: h };
}

function noStore(c: C) {
  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");
}

export function connectRoutes(opts: ConnectOptions = {}) {
  const resolve = opts.providers ?? defaultProviders;
  const now = opts.now ?? nowSeconds;
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const emitFor = (env: Env): ConnectEmit => opts.emit ?? (((event: string, props: Record<string, string>) => { analyticsEmit(env, event, props); }) as ConnectEmit);
  const r = new Hono<Ctx>();

  // CONNECT_MOCK in production is refused on every /v1/connect route.
  r.use("*", async (c, next) => {
    if (mockEnabled(c.env) && isProductionEnv(c.env)) {
      noStore(c);
      return c.json({ error: "connect_misconfigured" }, 503);
    }
    await next();
  });

  r.route("/mock/provider", mockRoutes());

  const provider = (c: C): ProviderAdapter | null => resolve(c.env).find((p) => p.key === c.req.param("provider")) ?? null;

  // ---------- list ----------
  r.get("/", requireConsumer, async (c) => {
    noStore(c);
    const consumer = c.get("consumer")!;
    const db = c.env.CONSUMER_DB!;
    const t = now();
    const providers = [];
    for (const p of resolve(c.env)) {
      const a = await latestAttempt(db, consumer.accountId, p.key);
      let state: "none" | "pending" | "live" | "ended" | "disconnected" = "none";
      if (a) {
        // pending = went to the provider and has not come back. An attempt that returned but was
        // never exchanged (the token request was lost, the tab closed) is not "abandoned": the
        // person came back, so the Connect card opens normally and a retry starts afresh.
        if (a.status === "started") state = a.expires_at > t ? "pending" : "none";
        else if (a.status === "granted") state = a.token_expires_at && a.token_expires_at > t ? "live" : "ended";
        else if (a.status === "revoked") state = "disconnected";
      }
      providers.push({
        key: p.key,
        configured: p.isConfigured(c.env) && wiring(c.env) === "ok",
        access: accessFor(c.env, p),
        invited: accessFor(c.env, p) === "open" ? true : await inviteFor(db, p.key, consumer.accountId),
        scopes: p.scopes,
        delete_on_revoke: p.deleteOnRevoke,
        delete_pieces_on_disconnect: p.deletePiecesOnDisconnect === true,
        connection: {
          state,
          attempt_id: a && state !== "none" ? a.id : null,
          revoke_reason: a?.status === "revoked" ? a.revoke_reason : null,
          disconnected_at: a?.status === "revoked" ? (a.disconnected_at ?? null) : null,
          pieces_choice: a?.status === "revoked" ? (a.pieces_choice ?? null) : null,
        },
        pieces: a && (a.status === "granted" || a.status === "revoked") ? await connectionPieces(c.env, consumer.accountId, p.key, a, t) : null,
      });
    }
    return c.json({ providers });
  });

  // ---------- start ----------
  /** A navigation gets a 303 to the return page instead of a JSON error. */
  const navigateErrors: MiddlewareHandler<Ctx> = async (c, next) => {
    await next();
    if (c.req.header("sec-fetch-mode") === "navigate" && c.res.status >= 400 && c.env.CONNECT_RETURN_ORIGIN) {
      const to: ReturnTo = c.req.query("return") === "connections" ? "connections" : "make";
      c.res = new Response(null, { status: 303, headers: { Location: returnUrl(c.env, to, "error"), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
    }
  };

  const sameSiteOnly: MiddlewareHandler<Ctx> = async (c, next) => {
    if (c.req.header("sec-fetch-site") === "cross-site") return c.json({ error: "forbidden_origin" }, 403);
    await next();
  };

  r.get("/:provider/start", navigateErrors, sameSiteOnly, requireConsumer, async (c) => {
    noStore(c);
    const p = provider(c);
    if (!p) return c.json({ error: "unknown_provider" }, 404);
    if (!p.isConfigured(c.env) || wiring(c.env) !== "ok") return c.json({ error: "connect_unconfigured" }, 503);
    const ret = c.req.query("return");
    if (ret !== "make" && ret !== "connections") return c.json({ error: "invalid_return" }, 400);
    const consumer = c.get("consumer")!;
    const db = c.env.CONSUMER_DB!;

    const consent = await checkConsents(db, consumer.accountId, ["make_artwork"]);
    const ev = consent.ok ? await latestEventForAccount(db, consumer.accountId, "make_artwork") : null;
    if (!consent.ok || !ev) return c.json({ error: "consent_required", purpose: "make_artwork" }, 403);
    if (accessFor(c.env, p) === "invite_only" && !(await inviteFor(db, p.key, consumer.accountId))) return c.json({ error: "connect_invite_required" }, 403);

    const ip = c.req.header("cf-connecting-ip") ?? "unknown";
    const rl1 = await checkRateLimit(c.env.RATE_LIMIT, { key: `connect_start:${consumer.accountId}`, limit: 10, windowSeconds: 3600 });
    if (!rl1.ok) return c.json({ error: "rate_limited" }, 429);
    const rl2 = await checkRateLimit(c.env.RATE_LIMIT, { key: `connect_start_ip:${ip}`, limit: 30, windowSeconds: 3600 });
    if (!rl2.ok) return c.json({ error: "rate_limited" }, 429);

    const t = now();
    const state = randomB64url(32);
    const { verifier, challenge } = await pkcePair();
    const id = randomId(16);
    const scopes = p.scopes.map((s) => s.key);
    await createAttempt(db, {
      id,
      account_id: consumer.accountId,
      session_id_hash: consumer.sessionHash,
      provider: p.key,
      state_hash: await sha256hex(state),
      return_to: ret,
      scopes_requested: scopes,
      consent_event_id: ev.id,
      created_at: t,
      expires_at: t + START_TTL_S,
    });
    const sealed = await seal(c.env.CONNECT_STATE_KEY!, { v: 1, phase: "started", attempt_id: id, state, code_verifier: verifier, exp: t + START_TTL_S });
    c.header("Set-Cookie", flowCookieHeader(sealed, START_TTL_S), { append: true });
    c.header("Referrer-Policy", "no-referrer");
    log({ attempt_id: id, provider: p.key, status: "started", scopes });
    return c.redirect(p.authorizeUrl(c.env, { redirectUri: callbackUrl(c.env, p.key), state, codeChallenge: challenge, scopes }), 302);
  });

  // ---------- callback ----------
  r.get("/:provider/callback", async (c) => {
    const p = provider(c);
    const done = (to: ReturnTo, result: ResultParam, clear = true) => {
      const headers = new Headers({ Location: returnUrl(c.env, to, result), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      if (clear) headers.append("Set-Cookie", clearFlowCookieHeader());
      return new Response(null, { status: 303, headers });
    };
    if (!p || wiring(c.env) !== "ok" || !p.isConfigured(c.env)) {
      // Nothing to change and no JSON: back to /make/ with an error.
      return c.env.CONNECT_RETURN_ORIGIN ? done("make", "error") : c.json({ error: p ? "connect_unconfigured" : "unknown_provider" }, p ? 503 : 404);
    }
    const t = now();
    const db = c.env.CONSUMER_DB!;
    const key = c.env.CONNECT_STATE_KEY!;
    const cookie = await unseal(key, getCookie(c, FLOW_COOKIE), -Infinity); // authenticity first; expiry below
    const who = await sessionOf(c, t);
    if (!cookie || cookie.phase !== "started" || !who) return done("make", "error");
    const a = await getAttempt(db, cookie.attempt_id);
    if (!a || a.provider !== p.key || a.account_id !== who.accountId || !safeEqual(a.session_id_hash, who.sessionHash)) return done("make", "error");
    const to = a.return_to;
    if (a.status !== "started") return done(to, "error"); // replay: no row change, never a second exchange

    const q = c.req.query();
    const stateOk = typeof q.state === "string" && safeEqual(q.state, cookie.state) && safeEqual(await sha256hex(q.state), a.state_hash);
    if (!stateOk) {
      await transition(db, a.id, "started", "error", { error_code: "state_mismatch" });
      log({ attempt_id: a.id, provider: p.key, status: "error", error_code: "state_mismatch" });
      emitFor(c.env)("provider_auth_result", { result: "error" });
      return done(to, "error");
    }
    if (t >= a.expires_at || cookie.exp <= t) {
      await transition(db, a.id, "started", "expired", { error_code: "expired_at_callback" });
      log({ attempt_id: a.id, provider: p.key, status: "expired" });
      emitFor(c.env)("provider_auth_result", { result: "expired" });
      return done(to, "expired");
    }
    if (typeof q.error === "string") {
      const denied = q.error === "access_denied";
      await transition(db, a.id, "started", denied ? "denied" : "error", { error_code: denied ? "access_denied" : "provider_error" });
      log({ attempt_id: a.id, provider: p.key, status: denied ? "denied" : "error", error_code: denied ? "access_denied" : "provider_error" });
      emitFor(c.env)("provider_auth_result", { result: denied ? "denied" : "error" });
      return done(to, denied ? "denied" : "error");
    }
    if (typeof q.code !== "string" || q.code.length === 0 || q.code.length > 2048) {
      await transition(db, a.id, "started", "error", { error_code: "missing_code" });
      return done(to, "error");
    }
    if (!(await transition(db, a.id, "started", "returned", { returned_at: t }))) return done(to, "error");
    const sealed = await seal(key, { v: 1, phase: "returned", attempt_id: a.id, code: q.code, code_verifier: cookie.code_verifier, exp: t + RETURNED_TTL_S });
    log({ attempt_id: a.id, provider: p.key, status: "returned" });
    const res = done(to, "returned", false);
    res.headers.append("Set-Cookie", flowCookieHeader(sealed, RETURNED_TTL_S));
    return res;
  });

  // ---------- token ----------
  const STATUS_ERROR: Partial<Record<AttemptRow["status"], string>> = {
    started: "connect_not_returned",
    denied: "connect_denied",
    error: "connect_error",
    expired: "connect_expired",
    exchanging: "connect_already_used",
    granted: "connect_already_used",
    revoked: "connect_already_used",
  };

  r.post("/:provider/token", requireAllowedOrigin, requireConsumer, async (c) => {
    noStore(c);
    const p = provider(c);
    if (!p) return c.json({ error: "unknown_provider" }, 404);
    if (!p.isConfigured(c.env) || wiring(c.env) !== "ok") return c.json({ error: "connect_unconfigured" }, 503);
    const consumer = c.get("consumer")!;
    const db = c.env.CONSUMER_DB!;
    const t = now();
    const clear = () => c.header("Set-Cookie", clearFlowCookieHeader(), { append: true });

    const cookie = await unseal(c.env.CONNECT_STATE_KEY!, getCookie(c, FLOW_COOKIE), -Infinity);
    let a: AttemptRow | null = cookie ? await getAttempt(db, cookie.attempt_id) : await latestAttempt(db, consumer.accountId, p.key);
    if (a && (a.provider !== p.key || a.account_id !== consumer.accountId || !safeEqual(a.session_id_hash, consumer.sessionHash))) {
      // Another account or session: refused, nothing changes, nothing is exchanged.
      return c.json({ error: "connect_error" }, 409);
    }
    if (!a) return c.json({ error: "connect_not_returned" }, 409);
    if (a.status === "returned" && (a.returned_at ?? 0) + RETURNED_TTL_S <= t) {
      await transition(db, a.id, "returned", "expired", { error_code: "expired_before_token" });
      emitFor(c.env)("provider_auth_result", { result: "expired" });
      a = { ...a, status: "expired" };
    }
    if (a.status !== "returned") {
      if (a.status === "started" && a.expires_at <= t) return c.json({ error: "connect_expired" }, 409);
      clear();
      // make_artwork was withdrawn while the person was at the provider (REL-608b #74): say so,
      // so the page asks for consent again instead of reporting a failed connection.
      if (a.status === "error" && a.error_code === "consent_withdrawn") return c.json({ error: "consent_required", purpose: "make_artwork" }, 403);
      return c.json({ error: STATUS_ERROR[a.status] ?? "connect_error" }, 409);
    }
    if (!cookie || cookie.phase !== "returned" || cookie.exp <= t) return c.json({ error: "connect_not_returned" }, 409);

    const consent = await checkConsents(db, consumer.accountId, ["make_artwork"]);
    if (!consent.ok) return c.json({ error: "consent_required", purpose: "make_artwork" }, 403);
    const rl = await checkRateLimit(c.env.RATE_LIMIT, { key: `connect_token:${consumer.accountId}`, limit: 10, windowSeconds: 3600 });
    if (!rl.ok) return c.json({ error: "rate_limited" }, 429);

    // Single use: only one request moves returned → exchanging.
    if (!(await transition(db, a.id, "returned", "exchanging"))) {
      clear();
      return c.json({ error: "connect_already_used" }, 409);
    }
    let result;
    try {
      result = await p.exchangeCode(cookie.code, cookie.code_verifier, { env: c.env, attemptId: a.id, redirectUri: callbackUrl(c.env, p.key), fetch: doFetch });
    } catch (e) {
      const code = e instanceof ProviderError ? e.code : "provider_exchange_failed";
      await transition(db, a.id, "exchanging", "error", { error_code: code });
      log({ attempt_id: a.id, provider: p.key, status: "error", error_code: code, upstream_status: e instanceof ProviderError ? e.upstreamStatus : undefined });
      emitFor(c.env)("provider_auth_result", { result: "error" });
      clear();
      return c.json({ error: code }, 502);
    }
    if (result.refresh_token_present) {
      // D3: a refresh token must never exist. Revoke the grant, store nothing, return nothing.
      await p.revoke(result.access_token, { env: c.env, fetch: doFetch });
      await transition(db, a.id, "exchanging", "error", { error_code: "provider_misconfigured" });
      log({ attempt_id: a.id, provider: p.key, status: "error", error_code: "provider_misconfigured" });
      emitFor(c.env)("provider_auth_result", { result: "error" });
      clear();
      return c.json({ error: "provider_misconfigured" }, 502);
    }
    const requested: string[] = JSON.parse(a.scopes_requested);
    const granted = requested.filter((k) => result.scopes_granted.includes(k));
    const missing = requested.filter((k) => !granted.includes(k));
    const expiresIn = Math.max(0, Math.min(Math.floor(result.expires_in), 3600));
    await transition(db, a.id, "exchanging", "granted", { granted_at: t, token_expires_at: t + expiresIn, scopes_granted: JSON.stringify(granted) });
    log({ attempt_id: a.id, provider: p.key, status: "granted", scopes: granted });
    emitFor(c.env)("provider_auth_result", { result: missing.length ? "partial" : "granted" });
    clear();
    return c.json({
      access_token: result.access_token,
      token_type: "Bearer",
      expires_in: expiresIn,
      scopes_granted: granted,
      scopes_missing: missing,
      api_base: p.apiBase(c.env),
      attempt_id: a.id,
    });
  });

  // ---------- disconnect (REL-207 #73) ----------
  r.delete("/:provider", requireAllowedOrigin, requireConsumer, disconnectHandler({ provider, now, fetch: doFetch, emit: (env) => emitFor(env) }));

  // ---------- invite ----------
  r.post("/:provider/invite", requireAllowedOrigin, requireConsumer, async (c) => {
    noStore(c);
    const p = provider(c);
    if (!p) return c.json({ error: "unknown_provider" }, 404);
    if (wiring(c.env) !== "ok") return c.json({ error: "connect_unconfigured" }, 503);
    const consumer = c.get("consumer")!;
    const ip = c.req.header("cf-connecting-ip") ?? "unknown";
    for (const key of [`connect_invite:${consumer.accountId}`, `connect_invite_ip:${ip}`]) {
      if (!(await checkRateLimit(c.env.RATE_LIMIT, { key, limit: 5, windowSeconds: 3600 })).ok) return c.json({ error: "rate_limited" }, 429);
    }
    const body = (await c.req.json().catch(() => null)) as { code?: unknown } | null;
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    if (!code || code.length > 128) return c.json({ error: "invite_invalid" }, 403);
    const hash = await inviteCodeHash(c.env.CONNECT_STATE_KEY!, code);
    const ok = await redeemInvite(c.env.CONSUMER_DB!, p.key, hash, consumer.accountId, now());
    if (!ok) return c.json({ error: "invite_invalid" }, 403);
    return c.json({ invited: true });
  });

  return r;
}

/** HMAC-SHA-256 of the code under CONNECT_STATE_KEY with an `invite:` prefix (connect_invites.code_hash). */
export function inviteCodeHash(key: string, code: string): Promise<string> {
  return hmacHex(key, "invite:" + code);
}
