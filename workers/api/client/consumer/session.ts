// Guest session on first save (REL-102 #42). A visitor gets a consumer
// session only when there is something to keep: the first step change on
// /make/, never on page load. Concurrent callers share one request.
import { api, getSession, type SessionView } from "./api";
import { turnstileToken } from "./turnstile";

let pending: Promise<SessionView | null> | null = null;

export function ensureGuest(): Promise<SessionView | null> {
  if (!pending) {
    pending = (async () => {
      const s = await getSession();
      if (s) return s;
      const token = await turnstileToken("guest_session");
      if (!token) return null;
      const r = await api("POST", "/v1/session/guest", { turnstile_token: token });
      return r.status === 201 ? getSession() : null;
    })().finally(() => {
      // A failure can be retried on the next step change.
      window.setTimeout(() => (pending = null), 0);
    });
  }
  return pending;
}
