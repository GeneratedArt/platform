/**
 * Who a Keep Idempotency-Key belongs to (REL-306 #52, S06 draft side).
 *
 * S05's Keep step (client/make/keep-model.ts) keeps one key per capture in
 * this tab's sessionStorage under `ga.keep.<capture_id>`, so a reload or a
 * Retry after a lost answer replays the same key and the server answers
 * with the same piece. The server scopes the key to the account
 * (UNIQUE (account_id, idempotency_key)), so a key can never return another
 * account's piece. This module adds the client half: a key minted while
 * one member was signed in is never sent for another.
 *
 * Rules:
 *  - Sign-out (any consumer sign-out button) forgets every key.
 *  - A member session records an owner tag: SHA-256 of the account id,
 *    truncated; never the id or an email. A different member in the same
 *    tab forgets every key first.
 *  - A guest session changes nothing: guests cannot keep (403
 *    member_required), so a key minted as a guest has no piece behind it
 *    and moves with the guest's upgrade or merge to the member it becomes.
 *  - "Clear this device" forgets every key with the drafts.
 */
export const KEEP_KEY_PREFIX = "ga.keep.";
export const KEEP_OWNER_KEY = "ga.keep-owner";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
export type KeepSession = { account: { id: string; kind: "guest" | "member" } } | null;

function tabStore(): Store | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null; // storage blocked
  }
}

/** Removes every `ga.keep.<capture_id>` and the owner tag. */
export function forgetKeepKeys(store: Store | null = tabStore()): number {
  if (!store) return 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && k.startsWith(KEEP_KEY_PREFIX)) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
    store.removeItem(KEEP_OWNER_KEY);
    return keys.length;
  } catch {
    return 0;
  }
}

export async function ownerTag(accountId: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ga.keep-owner:${accountId}`));
  return Array.from(new Uint8Array(d).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Call with the current session before a key is read or minted (S05's
 * keyFor) and on every page load of /make/. Returns what it did.
 */
export async function bindKeepKeys(session: KeepSession, store: Store | null = tabStore()): Promise<"none" | "kept" | "adopted" | "forgot"> {
  if (!store) return "none";
  if (!session) {
    // Signed out (or the session ended): nothing may be replayed for anyone.
    return forgetKeepKeys(store) > 0 ? "forgot" : "none";
  }
  if (session.account.kind !== "member") return "kept";
  const tag = await ownerTag(session.account.id);
  try {
    const have = store.getItem(KEEP_OWNER_KEY);
    if (have === tag) return "kept";
    let result: "adopted" | "forgot" = "adopted";
    if (have !== null) {
      forgetKeepKeys(store);
      result = "forgot";
    }
    store.setItem(KEEP_OWNER_KEY, tag);
    return result;
  } catch {
    return "none";
  }
}
