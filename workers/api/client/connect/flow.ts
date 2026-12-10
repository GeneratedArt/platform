/**
 * REL-207 (#73): the /make/ side of ending a one-shot connection. S03 wires these into the
 * /make/ shell; REL-204 (#71) calls reportProvider401 when a provider read answers 401.
 *
 * endAfterImport sends the one-shot token back to the Worker once, which relays it to the
 * provider's revoke endpoint and keeps nothing (a browser call to that endpoint is not known
 * to work, grade C). armPagehideRevoke sends the same request with keepalive when the page is
 * left before the import finished. Neither writes the token to storage, the URL or a log.
 */
import { apiBase } from "../consumer/api";

export interface EndResult { ok: boolean; provider_revoked: boolean; provider_action: null | "manual" }

function disconnectRequest(provider: string, body: Record<string, string>, keepalive: boolean): Promise<Response> {
  return fetch(`${apiBase()}/v1/connect/${encodeURIComponent(provider)}`, {
    method: "DELETE",
    credentials: "include",
    keepalive,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** After a finished import: revoke the grant at the provider and end it here. */
export async function endAfterImport(provider: string, token: string): Promise<EndResult> {
  try {
    const r = await disconnectRequest(provider, { reason: "after_import", access_token: token }, false);
    const j = (await r.json().catch(() => ({}))) as Partial<EndResult>;
    return { ok: r.ok, provider_revoked: j.provider_revoked === true, provider_action: r.ok && j.provider_action === null ? null : "manual" };
  } catch {
    return { ok: false, provider_revoked: false, provider_action: "manual" };
  }
}

/**
 * The visitor disconnects in mid-flow (REL-608b #74): revoke with the token still held, as a
 * user_disconnect. Nothing was kept from this connection yet, so the pieces choice is keep.
 */
export async function disconnectNow(provider: string, token: string | null): Promise<EndResult> {
  const body: Record<string, string> = { reason: "user_disconnect", pieces: "keep" };
  if (token) body.access_token = token;
  try {
    const r = await disconnectRequest(provider, body, false);
    const j = (await r.json().catch(() => ({}))) as Partial<EndResult>;
    return { ok: r.ok, provider_revoked: j.provider_revoked === true, provider_action: r.ok && j.provider_action === null ? null : "manual" };
  } catch {
    return { ok: false, provider_revoked: false, provider_action: "manual" };
  }
}

/** The provider answered 401: the grant is treated as ended there (expiry, not proof of revocation). */
export async function reportProvider401(provider: string): Promise<boolean> {
  try {
    return (await disconnectRequest(provider, { reason: "provider_401" }, false)).ok;
  } catch {
    return false;
  }
}

/**
 * While a token is held, leaving the page revokes it with a keepalive request. Returns a
 * function that disarms the listener (call it once endAfterImport has run). `getToken`
 * returns null once the token has been dropped.
 */
export function armPagehideRevoke(provider: string, getToken: () => string | null, target: Pick<Window, "addEventListener" | "removeEventListener"> = window, onRevoked?: () => void): () => void {
  const onHide = () => {
    const token = getToken();
    if (!token) return;
    void disconnectRequest(provider, { reason: "after_import", access_token: token }, true).catch(() => {});
    // The grant is over even if the page comes back from the back/forward cache.
    onRevoked?.();
  };
  target.addEventListener("pagehide", onHide);
  return () => target.removeEventListener("pagehide", onHide);
}

// ---------------------------------------------------------------------------------------------
// REL-205 (#72): entry decision, the navigation to the provider and the return.

export const RETURN_PARAM = "connect";
/** sessionStorage: the id of the control that began the flow. No health-derived value. */
export const ORIGIN_KEY = "ga.connect.origin";

export interface ProviderEntry {
  key: string;
  configured: boolean;
  access: "invite_only" | "open";
  invited: boolean;
  scopes: { key: string; label: string }[];
  connection: { state: "none" | "pending" | "live" | "ended" | "disconnected" };
}

export type EntryState = "not_open" | "abandoned" | "consent" | "invite" | "leaving";

/**
 * Which screen the Connect card opens. `abandoned`: an attempt is still `started`, so the
 * person went to the provider and never came back (for example an account the provider has
 * not listed for this app); it is only shown when the page did not load with a return.
 */
export function decideEntry(p: ProviderEntry | null | undefined, consentGiven: boolean, returning = false): EntryState {
  if (!p || !p.configured) return "not_open";
  if (!returning && p.connection.state === "pending") return "abandoned";
  if (!consentGiven) return "consent";
  if (p.access === "invite_only" && !p.invited) return "invite";
  return "leaving";
}

export function startUrl(provider: string, returnTo: "make" | "connections"): string {
  return `${apiBase()}/v1/connect/${encodeURIComponent(provider)}/start?return=${returnTo}`;
}

/** Records which control began the flow, then returns the URL the Continue link navigates to. */
export function beginLeaving(provider: string, returnTo: "make" | "connections", originId: string, store: Pick<Storage, "setItem"> = sessionStorage): string {
  try { store.setItem(ORIGIN_KEY, originId); } catch { /* storage off: focus falls back to the panel heading */ }
  return startUrl(provider, returnTo);
}

/** The control id saved before leaving, removed as it is read. */
export function takeOrigin(store: Pick<Storage, "getItem" | "removeItem"> = sessionStorage): string | null {
  try {
    const v = store.getItem(ORIGIN_KEY);
    store.removeItem(ORIGIN_KEY);
    return v;
  } catch {
    return null;
  }
}

/** True when the page loaded with ?connect=…; the value itself is never trusted. */
export function hasReturnParam(loc: Pick<Location, "search"> = location): boolean {
  return new URLSearchParams(loc.search).has(RETURN_PARAM);
}

/** Removes ?connect=… from the address bar without a navigation. */
export function clearReturnParam(loc: Pick<Location, "href"> = location, hist: Pick<History, "replaceState" | "state"> = history): void {
  const u = new URL(loc.href);
  if (!u.searchParams.has(RETURN_PARAM)) return;
  u.searchParams.delete(RETURN_PARAM);
  hist.replaceState(hist.state, "", u.pathname + (u.search === "?" ? "" : u.search) + u.hash);
}

export type ReturnState = "granted" | "partial" | "denied" | "error" | "expired" | "consent_required";
export interface ReturnOutcome {
  state: ReturnState;
  /** Only for granted and partial. Held by the caller in memory; never stored. */
  token?: string;
  api_base?: string;
  scopes_granted?: string[];
  scopes_missing?: string[];
}

/** Maps a POST /v1/connect/:provider/token answer to a return state (the issue's state table). */
export function outcomeOf(status: number, body: Record<string, unknown>): ReturnOutcome {
  if (status === 200 && typeof body.access_token === "string") {
    const missing = Array.isArray(body.scopes_missing) ? (body.scopes_missing as string[]) : [];
    return {
      state: missing.length ? "partial" : "granted",
      token: body.access_token,
      api_base: String(body.api_base ?? ""),
      scopes_granted: Array.isArray(body.scopes_granted) ? (body.scopes_granted as string[]) : [],
      scopes_missing: missing,
    };
  }
  const e = String(body.error ?? "");
  if (e === "connect_denied") return { state: "denied" };
  // The make_artwork consent was withdrawn while the person was at the provider: the Worker
  // refused the exchange, so no token exists. The panel asks for consent again.
  if (status === 403 && e === "consent_required") return { state: "consent_required" };
  // A reload after a grant (the code is spent) reads as expired: Reconnect.
  if (e === "connect_expired" || e === "connect_already_used") return { state: "expired" };
  return { state: "error" };
}

/** The one token exchange after a return. The outcome comes from this answer, not the query. */
export async function exchangeToken(provider: string): Promise<ReturnOutcome> {
  try {
    const r = await fetch(`${apiBase()}/v1/connect/${encodeURIComponent(provider)}/token`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return outcomeOf(r.status, j);
  } catch {
    return { state: "error" };
  }
}
