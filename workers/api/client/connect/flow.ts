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
export function armPagehideRevoke(provider: string, getToken: () => string | null, target: Pick<Window, "addEventListener" | "removeEventListener"> = window): () => void {
  const onHide = () => {
    const token = getToken();
    if (!token) return;
    void disconnectRequest(provider, { reason: "after_import", access_token: token }, true).catch(() => {});
  };
  target.addEventListener("pagehide", onHide);
  return () => target.removeEventListener("pagehide", onHide);
}
