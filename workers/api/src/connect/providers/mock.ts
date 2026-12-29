// REL-203 (#70): built-in mock provider. Active only when CONNECT_MOCK is exactly "1"
// (same opt-in convention as RENDER_MOCK); never in production (check_prod_config and
// the connect_misconfigured guard). Everything it serves is synthetic.
//
//   GET  /v1/connect/mock/provider/authorize   one button per scenario, or ?scenario= redirects at once
//   GET  /v1/connect/mock/provider/windows     Bearer mock token; ?data= picks a data scenario
//   GET  /v1/connect/mock/provider/windows/:id
//   POST /v1/connect/mock/provider/revoke      {token}
//
// The mock code carries the PKCE challenge, so the exchange really checks S256(verifier).
// The mock token is a signed string naming the attempt; whether it is valid is read from
// connect_attempts.status, so the token itself is never stored.
import { Hono } from "hono";
import type { Env } from "../../types";
import type { ProviderAdapter } from "./index";
import { ProviderError } from "./index";
import { b64url, fromB64url, hmacHex, pkceChallenge, safeEqual } from "../state";
import { getAttempt, transition } from "../../db/connect";

const MOCK_SCOPES = [
  { key: "heart_rate", label: "Heart rate (synthetic)" },
  { key: "sleep", label: "Sleep (synthetic)" },
  { key: "activity", label: "Workouts (synthetic)" },
];
export const MOCK_SCENARIOS = ["granted", "partial", "denied", "error", "slow", "not_listed"] as const;
export const MOCK_DATA = ["ok", "no_device", "empty", "partial_data", "stale", "timezone", "revoked_401", "rate_limited"] as const;
const TOKEN_TTL_S = 3600;

const enc = new TextEncoder();
const dec = new TextDecoder();
const nowS = () => Math.floor(Date.now() / 1000);

function key(env: Env): string {
  return env.CONNECT_STATE_KEY ?? "";
}

export function callbackUrl(env: Env, provider: string): string {
  return `${(env.CONNECT_CALLBACK_BASE ?? "").replace(/\/+$/, "")}/v1/connect/${provider}/callback`;
}

async function mockCode(env: Env, challenge: string, scopes: string[]): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ c: challenge, s: scopes, exp: nowS() + 300 })));
  return `mc.${body}.${await hmacHex(key(env), "mockcode:" + body)}`;
}

export async function mockToken(env: Env, attemptId: string): Promise<string> {
  return `mt.${attemptId}.${await hmacHex(key(env), "mocktoken:" + attemptId)}`;
}

async function attemptOfToken(env: Env, token: string): Promise<string | null> {
  const m = /^mt\.([A-Za-z0-9_-]{8,64})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return null;
  return safeEqual(m[2], await hmacHex(key(env), "mocktoken:" + m[1])) ? m[1] : null;
}

export const mockProvider: ProviderAdapter = {
  key: "mock",
  scopes: MOCK_SCOPES,
  access: "open",
  deleteOnRevoke: "provider_deletes",
  deletePiecesOnDisconnect: false,
  apiBase: (env) => `${(env.CONNECT_CALLBACK_BASE ?? "").replace(/\/+$/, "")}/v1/connect/mock/provider`,
  isConfigured: (env) => env.CONNECT_MOCK === "1",
  authorizeUrl(env, p) {
    const u = new URL(`${mockProvider.apiBase(env)}/authorize`);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", "mock-client");
    u.searchParams.set("redirect_uri", p.redirectUri);
    u.searchParams.set("scope", p.scopes.join(" "));
    u.searchParams.set("state", p.state);
    u.searchParams.set("code_challenge", p.codeChallenge);
    u.searchParams.set("code_challenge_method", "S256");
    return u.toString();
  },
  async exchangeCode(code, verifier, ctx) {
    const m = /^mc\.([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/.exec(code);
    if (!m || !safeEqual(m[2], await hmacHex(key(ctx.env), "mockcode:" + m[1]))) throw new ProviderError("provider_exchange_failed", 400);
    const raw = fromB64url(m[1]);
    const p = raw ? (JSON.parse(dec.decode(raw)) as { c: string; s: string[]; exp: number }) : null;
    if (!p || p.exp <= nowS()) throw new ProviderError("provider_exchange_failed", 400);
    if (!safeEqual(p.c, await pkceChallenge(verifier))) throw new ProviderError("provider_exchange_failed", 400);
    return {
      access_token: await mockToken(ctx.env, ctx.attemptId),
      token_type: "Bearer",
      expires_in: TOKEN_TTL_S,
      scopes_granted: p.s,
      refresh_token_present: false,
    };
  },
  async revoke(token, ctx) {
    const id = await attemptOfToken(ctx.env, token);
    if (!id || !ctx.env.CONSUMER_DB) return false;
    return transition(ctx.env.CONSUMER_DB, id, "granted", "revoked", { revoked_at: nowS(), revoke_reason: "provider_revoke" });
  },
};

// ---------- synthetic data ----------

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface MockWindow { id: string; kind: "sleep" | "workout"; start: number; end: number; utc_offset_s: number; zone: string; offset_changes?: { t: number; utc_offset_s: number }[] }

function windowsFor(data: string, base: number): MockWindow[] {
  if (data === "empty") return [];
  const day = 86400;
  const midnight = Math.floor(base / day) * day;
  const shift = data === "stale" ? 3 * day : 0;
  const out: MockWindow[] = [];
  for (let d = 1; d <= 3; d++) {
    const s = midnight - d * day - shift - 3600; // 23:00 local at +01:00
    out.push({ id: `n${d}`, kind: "sleep", start: s, end: s + 7.5 * 3600, utc_offset_s: 3600, zone: "Europe/Zurich" });
    out.push({ id: `w${d}`, kind: "workout", start: s + 18 * 3600, end: s + 18 * 3600 + 45 * 60, utc_offset_s: 3600, zone: "Europe/Zurich" });
  }
  if (data === "timezone") out[0] = { ...out[0], offset_changes: [{ t: out[0].start + 3 * 3600, utc_offset_s: 7200 }] };
  return out;
}

function samplesFor(w: MockWindow, data: string, seed: number) {
  const r = rng(seed);
  const every = w.kind === "sleep" ? 60 : 5;
  const out: { t: number; v: number }[] = [];
  for (let t = w.start; t <= w.end; t += every) {
    if (data === "partial_data" && t > w.start + (w.end - w.start) * 0.4 && t < w.start + (w.end - w.start) * 0.7) continue;
    const base = w.kind === "sleep" ? 55 : 135;
    out.push({ t, v: Math.round(base + 12 * Math.sin((t - w.start) / 1700) + r() * 5) });
  }
  return out;
}

// ---------- routes ----------

type Ctx = { Bindings: Env };

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head><body><main><p><strong>Mock provider.</strong> Synthetic data only. Not a real wearable account.</p>${body}</main></body></html>`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function mockRoutes() {
  const r = new Hono<Ctx>();
  r.use("*", async (c, next) => {
    if (c.env.CONNECT_MOCK !== "1") return c.json({ error: "unknown_provider" }, 404);
    await next();
    c.header("Cache-Control", "no-store");
  });

  r.get("/authorize", async (c) => {
    const q = c.req.query();
    const expected = callbackUrl(c.env, "mock");
    if (q.redirect_uri !== expected || q.response_type !== "code" || q.code_challenge_method !== "S256" || !q.code_challenge || !q.state) {
      return c.html(page("Mock provider", "<h1>This request is not valid.</h1><p>The redirect address, response type or PKCE parameters do not match.</p>"), 400);
    }
    const state = q.state;
    const scenario = q.scenario;
    const back = (params: Record<string, string>) => {
      const u = new URL(expected);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      u.searchParams.set("state", state);
      return u.toString();
    };
    const requested = String(q.scope ?? "").split(" ").filter(Boolean);
    if (scenario === "granted") return c.redirect(back({ code: await mockCode(c.env, q.code_challenge, requested) }), 302);
    if (scenario === "partial") return c.redirect(back({ code: await mockCode(c.env, q.code_challenge, requested.filter((s) => s !== "sleep")) }), 302);
    if (scenario === "denied") return c.redirect(back({ error: "access_denied" }), 302);
    if (scenario === "error") return c.redirect(back({ error: "server_error" }), 302);
    if (scenario === "not_listed") return c.html(page("Mock provider", "<h1>This app is not available to your account.</h1><p>The provider has not listed this app for you. There is no way back from this page; close it and return to GeneratedArt.</p>"));
    if (scenario === "slow") {
      // The caller follows this link after the attempt has expired (tests use a fake clock).
      return c.html(page("Mock provider", `<h1>Waiting.</h1><p>This scenario leaves the attempt to expire before returning.</p><p><a href="${esc(back({ code: await mockCode(c.env, q.code_challenge, requested) }))}">Return now</a></p>`));
    }
    const self = new URL(c.req.url);
    const buttons = MOCK_SCENARIOS.map((s) => {
      self.searchParams.set("scenario", s);
      return `<li><a href="${esc(self.pathname + self.search)}">${s}</a></li>`;
    }).join("");
    return c.html(page("Mock provider", `<h1>Allow GeneratedArt to read synthetic data?</h1><p>Requested: ${esc(requested.join(", "))}</p><ul>${buttons}</ul>`));
  });

  const authed = async (c: { env: Env; req: { header: (k: string) => string | undefined } }) => {
    const h = c.req.header("authorization") ?? "";
    const m = /^Bearer (\S+)$/.exec(h);
    if (!m) return null;
    const id = await attemptOfToken(c.env, m[1]);
    if (!id || !c.env.CONSUMER_DB) return null;
    const a = await getAttempt(c.env.CONSUMER_DB, id);
    if (!a || a.provider !== "mock" || a.status !== "granted" || !a.token_expires_at || a.token_expires_at <= nowS()) return null;
    return a;
  };

  const dataGuard = (data: string) => {
    if (data === "revoked_401") return { status: 401 as const, body: { error: "unauthenticated" } };
    if (data === "rate_limited") return { status: 429 as const, body: { error: "rate_limited" } };
    if (data === "no_device") return { status: 400 as const, body: { error: "not_linked" } };
    return null;
  };

  r.get("/windows", async (c) => {
    const a = await authed(c);
    if (!a) return c.json({ error: "unauthenticated" }, 401);
    const data = c.req.query("data") ?? "ok";
    const g = dataGuard(data);
    if (g) { if (g.status === 429) c.header("Retry-After", "30"); return c.json(g.body, g.status); }
    const ws = windowsFor(data, nowS());
    return c.json({ windows: ws, last_sync: data === "stale" ? nowS() - 3 * 86400 : nowS() - 600 });
  });

  r.get("/windows/:id", async (c) => {
    const a = await authed(c);
    if (!a) return c.json({ error: "unauthenticated" }, 401);
    const data = c.req.query("data") ?? "ok";
    const g = dataGuard(data);
    if (g) return c.json(g.body, g.status);
    const w = windowsFor(data, nowS()).find((x) => x.id === c.req.param("id"));
    if (!w) return c.json({ error: "not_found" }, 404);
    return c.json({ window: w, kind: "heart_rate", unit: "count/min", samples: samplesFor(w, data, w.start) });
  });

  r.post("/revoke", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { token?: string } | null;
    const ok = body?.token ? await mockProvider.revoke(body.token, { env: c.env, fetch }) : false;
    return c.json({ revoked: ok }, 200);
  });
  return r;
}
