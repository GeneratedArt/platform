// REL-203 (#70): Google Health server adapter (authorise URL, code exchange, revoke).
// The browser-side reads belong to REL-204 (#71).
//
// D1: exactly three read scopes, no location (D14). D3: access_type=online, never
// offline; never openid, email or profile. Unconfigured unless both the client id and
// secret are present, in which case every route answers 503 connect_unconfigured.
import type { ProviderAdapter } from "./index";
import { ProviderError } from "./index";

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

/** Our scope key → Google scope URL. */
export const GOOGLE_SCOPES: Record<string, string> = {
  health_metrics: "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  sleep: "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  activity: "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
};

export const googleHealth: ProviderAdapter = {
  key: "google_health",
  scopes: [
    { key: "health_metrics", label: "Heart rate and other body measurements (read only)" },
    { key: "sleep", label: "Sleep (read only)" },
    { key: "activity", label: "Activity and workouts (read only)" },
  ],
  // invite_only until REL-213 (#87); CONNECT_GOOGLE_HEALTH_MODE="open" lifts it.
  access: "invite_only",
  deleteOnRevoke: "unknown",
  // Stays false, with the explicit choice shown, until REL-212 (#31) reads Google\'s terms.
  deletePiecesOnDisconnect: false,
  apiBase: () => "https://health.googleapis.com/v4",
  isConfigured: (env) => !!env.GOOGLE_HEALTH_CLIENT_ID && !!env.GOOGLE_HEALTH_CLIENT_SECRET,
  authorizeUrl(env, p) {
    const u = new URL(GOOGLE_AUTH_ENDPOINT);
    u.searchParams.set("client_id", env.GOOGLE_HEALTH_CLIENT_ID!);
    u.searchParams.set("redirect_uri", p.redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", p.scopes.map((k) => GOOGLE_SCOPES[k]).join(" "));
    u.searchParams.set("state", p.state);
    u.searchParams.set("code_challenge", p.codeChallenge);
    u.searchParams.set("code_challenge_method", "S256");
    u.searchParams.set("access_type", "online");
    u.searchParams.set("include_granted_scopes", "false");
    u.searchParams.set("prompt", "consent");
    return u.toString();
  },
  async exchangeCode(code, verifier, ctx) {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: ctx.redirectUri,
      client_id: ctx.env.GOOGLE_HEALTH_CLIENT_ID!,
      client_secret: ctx.env.GOOGLE_HEALTH_CLIENT_SECRET!,
    });
    let res: Response;
    try {
      res = await ctx.fetch(GOOGLE_TOKEN_ENDPOINT, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    } catch {
      throw new ProviderError("provider_exchange_failed");
    }
    if (!res.ok) throw new ProviderError("provider_exchange_failed", res.status);
    const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!j || typeof j.access_token !== "string") throw new ProviderError("provider_exchange_failed", res.status);
    const granted = String(j.scope ?? "").split(/\s+/);
    return {
      access_token: j.access_token,
      token_type: String(j.token_type ?? "Bearer"),
      expires_in: Number(j.expires_in ?? 3600),
      scopes_granted: Object.entries(GOOGLE_SCOPES).filter(([, url]) => granted.includes(url)).map(([k]) => k),
      refresh_token_present: typeof j.refresh_token === "string" && j.refresh_token.length > 0,
    };
  },
  async revoke(token, ctx) {
    try {
      const res = await ctx.fetch(GOOGLE_REVOKE_ENDPOINT, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) });
      return res.ok;
    } catch {
      return false;
    }
  },
};
