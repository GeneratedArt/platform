// Guest session on first save (REL-102 #42). A visitor gets a consumer
// session only when there is something to keep: the first step change on
// /make/, never on page load. Concurrent callers share one request.
import { api, getSession, type SessionView } from "./api";
import { stopTurnstile, turnstileToken } from "./turnstile";

let pending: Promise<SessionView | null> | null = null;

/**
 * `host`: where a check that asks the visitor something is shown (default: the end of the page).
 * A check left open by an earlier caller is ended first, so it shows there and cannot hold this one up.
 */
export async function ensureGuest(host?: HTMLElement): Promise<SessionView | null> {
  if (host && pending) {
    stopTurnstile();
    const s = await pending.catch(() => null);
    if (s) return s;
    pending = null;
  }
  if (!pending) {
    const run = (async () => {
      const s = await getSession();
      if (s) return s;
      const token = await turnstileToken("guest_session", host);
      if (!token) return null;
      const r = await api("POST", "/v1/session/guest", { turnstile_token: token });
      return r.status === 201 ? getSession() : null;
    })().finally(() => {
      // A failure can be retried on the next step change.
      window.setTimeout(() => {
        if (pending === run) pending = null;
      }, 0);
    });
    pending = run;
  }
  return pending;
}
