/**
 * One GET /v1/session per page load, shared across bundles (REL-107 #49 header, REL-306 #52 /make/).
 *
 * The header (ga-chrome / ga-consumer-chrome) and the /make/ draft (S06's make-draft, which binds
 * Keep keys on load) both need the session on load, and they ship in separate bundles. The read is
 * kept on `window` so whichever runs first starts it and the other reuses it.
 *
 * Rules:
 *  - The header always uses the page-load read.
 *  - getSession() (consumer/api.ts) uses it for its first call on the page only; every later call
 *    reads afresh, so a sign-in, sign-out or account switch in another tab is seen at Keep.
 *  - A read that failed in transport (status 0) is never reused: the next caller reads again.
 *  - Sign-out drops it (dropSessionRead), so nothing on the page reuses a session that ended.
 */
export interface SessionRead { status: number; body: unknown }

type Slot = { base: string; read: Promise<SessionRead>; firstGetTaken: boolean };
const KEY = "__gaSessionRead";

function slot(): Slot | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as Record<string, Slot | undefined>)[KEY];
}

function start(base: string): Slot {
  const read = fetch(`${base}/v1/session`, { credentials: "include" }).then(
    async (r) => ({ status: r.status, body: r.ok ? await r.json().catch(() => null) : null }),
    () => ({ status: 0, body: null }),
  );
  const s: Slot = { base, read, firstGetTaken: false };
  (window as unknown as Record<string, Slot>)[KEY] = s;
  // A transport failure is not kept: the next caller starts a new read.
  read.then((r) => { if (r.status === 0 && slot() === s) dropSessionRead(); });
  return s;
}

/** The page-load read, started now if nobody has started it (the header's path). */
export function sessionRead(base: string): Promise<SessionRead> {
  const s = slot();
  return (s && s.base === base ? s : start(base)).read;
}

/**
 * For getSession(): the page-load read the first time it is asked on this page, then null
 * (read afresh). Starts the read if the header has not yet, so the header then reuses it.
 */
export function takeFirstSessionRead(base: string): Promise<SessionRead> | null {
  if (typeof window === "undefined") return null;
  let s = slot();
  if (s && s.base !== base) return null;
  if (!s) s = start(base);
  if (s.firstGetTaken) return null;
  s.firstGetTaken = true;
  return s.read;
}

/** Forget the page-load read (sign-out): later readers ask the server again. */
export function dropSessionRead(): void {
  if (typeof window !== "undefined") delete (window as unknown as Record<string, unknown>)[KEY];
}
