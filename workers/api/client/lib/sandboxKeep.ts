/**
 * Sandbox → Studio handoff (REL-601, #95). "Keep it" on /sandbox/ used to
 * link to the wallet page and drop the sketch. Now the sketch rides along in
 * this tab's sessionStorage (never sent anywhere until the maker chooses to
 * create a project) and /studio/new/?from=sandbox offers to commit it.
 */

export const KEEP_KEY = "ga:sandbox:keep";
/** A sketch larger than this is not carried over (the sandbox is for sketches). */
export const KEEP_MAX = 64 * 1024;
/** A kept sketch older than this is ignored and cleared. */
export const KEEP_TTL_MS = 24 * 60 * 60 * 1000;

export interface Kept { code: string; seed: number; at: number }

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function saveKept(store: Store | null | undefined, code: string, seed: number, now = Date.now()): "ok" | "too_large" | "empty" | "unavailable" {
  if (!code.trim()) return "empty";
  if (code.length > KEEP_MAX) return "too_large";
  if (!store) return "unavailable";
  try {
    store.setItem(KEEP_KEY, JSON.stringify({ code, seed: Number.isFinite(seed) ? Math.floor(seed) : 0, at: now }));
    return "ok";
  } catch {
    return "unavailable";
  }
}

export function readKept(store: Store | null | undefined, now = Date.now()): Kept | null {
  if (!store) return null;
  let raw: string | null = null;
  try { raw = store.getItem(KEEP_KEY); } catch { return null; }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Kept>;
    const ok = typeof v.code === "string" && v.code.trim() !== "" && v.code.length <= KEEP_MAX
      && typeof v.seed === "number" && Number.isFinite(v.seed)
      && typeof v.at === "number" && now - v.at >= 0 && now - v.at <= KEEP_TTL_MS;
    if (ok) return { code: v.code as string, seed: v.seed as number, at: v.at as number };
  } catch { /* fall through */ }
  clearKept(store);
  return null;
}

export function clearKept(store: Store | null | undefined): void {
  try { store?.removeItem(KEEP_KEY); } catch { /* ignore */ }
}

/** sessionStorage, or null where the browser refuses it. */
export function tabStore(): Store | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}
