/**
 * /make/ draft persistence (REL-102 #42), kept out of make.ts so the
 * flow owner wires it with three calls:
 *
 *   const d = await attachMakeDraft({ snapshot, restore, notice });
 *   d.onStep(step)    // after every step change
 *   d.clear()         // "Clear this device"
 *
 * - The piece (recipe, style, step) lives in IndexedDB only. The server
 *   gets entry path, style and step via PUT /v1/drafts/current, so a
 *   signed-in member can be told the draft exists elsewhere.
 * - ?d=<draft_id> names the local record (random UUID, nothing personal);
 *   each step is a history entry, so Back/Forward move between steps and a
 *   reload lands on the same step. The entry is made as the step changes and
 *   gets ?d= once the record is written, so Back works while a save is slow
 *   and the address never names a draft that does not exist.
 * - ?d= with no local record → the "Return to your original tab" state:
 *   same-browser only, by design (D12). A piece of the visitor's own started
 *   there gets a new id; the one in the link is never sent or written.
 */
import { api } from "./api";
import { loadDraft, purgeExpired, saveDraft, type LocalDraft } from "./draft-store";
import { renderOtherDevice } from "./other-device";
import { ensureGuest } from "./session";
import { bindKeepKeys } from "./keep-scope";
import { clearDevice, type Cleared } from "./clear-device";
import { getSession } from "./api";

export type DraftSnapshot = Omit<LocalDraft, "draft_id" | "updated_at" | "expires_at" | "schema_version" | "step">;

export interface MakeDraftHooks {
  /** Current piece, or null when there is nothing worth keeping yet. */
  snapshot(): DraftSnapshot | null;
  /** Redraw from a stored record and go to `step`. */
  restore(d: LocalDraft, step: number): void;
  /** Go to a step without changing the piece (Back/Forward). */
  goStep(step: number): void;
  /** Where the other-device state renders (usually the flow root). */
  notice: HTMLElement;
}

export interface MakeDraft {
  draftId(): string | null;
  /** Makes the history entry before it returns; resolves when saved, rejects when the local save fails. */
  onStep(step: number): Promise<void>;
  clear(): Promise<Cleared>;
  /** What attach found; "other_device" turns "fresh" when the visitor starts a piece of their own. */
  readonly state: "restored" | "other_device" | "fresh";
}

function uuid(): string {
  return crypto.randomUUID();
}

function urlWith(id: string | null, step: number | null): string {
  const u = new URL(location.href);
  if (id) u.searchParams.set("d", id);
  else u.searchParams.delete("d");
  u.hash = step ? `step-${step}` : "";
  return u.pathname + u.search + u.hash;
}

function stepFromHash(): number | null {
  const m = /^#step-([1-5])$/.exec(location.hash);
  return m ? Number(m[1]) : null;
}

export async function attachMakeDraft(hooks: MakeDraftHooks): Promise<MakeDraft> {
  await purgeExpired().catch(() => 0);
  // A Keep key minted for another member, or before a sign-out, is never
  // replayed (keep-scope.ts). Reading the session does not create one.
  await bindKeepKeys(await getSession().catch(() => null)).catch(() => "none");
  const param = new URL(location.href).searchParams.get("d");
  let id: string | null = null;
  let state: MakeDraft["state"] = "fresh";
  /** The local record for `id` exists, so the address may name it. */
  let saved = false;
  /** "Clear this device" is under way: the page still holds the piece, and no step may save it again. */
  let clearing = false;

  if (param && /^[0-9a-f-]{36}$/i.test(param)) {
    const rec = await loadDraft(param).catch(() => null);
    if (rec) {
      id = rec.draft_id;
      saved = true;
      hooks.restore(rec, stepFromHash() ?? rec.step);
      state = "restored";
    } else {
      hooks.notice.hidden = false;
      renderOtherDevice(hooks.notice);
      state = "other_device";
    }
  } else if (param) {
    history.replaceState(null, "", urlWith(null, null));
  }

  window.addEventListener("popstate", (e) => {
    const step = (e.state && typeof e.state.step === "number" ? e.state.step : stepFromHash()) ?? 1;
    hooks.goStep(step);
    nameDraft();
  });

  /** Put ?d= on the entry being shown; one made before the first save finished has none yet. */
  function nameDraft(): void {
    const step = history.state?.step;
    if (!id || !saved || typeof step !== "number") return;
    if (new URL(location.href).searchParams.get("d") !== id) history.replaceState(history.state, "", urlWith(id, step));
  }

  /** The history entry for `step`, made synchronously. The same step adds none. */
  function enter(step: number): void {
    const named = saved ? id : null;
    const at = typeof history.state?.step === "number" ? history.state.step : stepFromHash() ?? 1;
    // The entry the visitor arrived on carries no step yet.
    if (typeof history.state?.step !== "number") history.replaceState({ step: at }, "", urlWith(named, at));
    if (at !== step) history.pushState({ step }, "", urlWith(named, step));
  }

  // Saves run one after another, in the order the steps changed: side by side, an earlier step's
  // save could finish last and leave the record on the wrong step.
  let chain: Promise<unknown> = Promise.resolve();
  let writing: Promise<unknown> = Promise.resolve();

  function onStep(step: number): Promise<void> {
    const snap = clearing ? null : hooks.snapshot();
    if (!snap) return Promise.resolve();
    if (state === "other_device") {
      if (snap.is_sample) return Promise.resolve();
      state = "fresh";
      hooks.notice.replaceChildren();
      // The entry of the link becomes step 1 of this piece: its own step was the other person's.
      history.replaceState({ step: 1 }, "", urlWith(null, 1));
    }
    const draft_id = (id ??= uuid());
    enter(step);
    const run = chain.then(() => save(snap, draft_id, step));
    chain = run.catch(() => undefined);
    return run;
  }

  async function save(snap: DraftSnapshot, draft_id: string, step: number): Promise<void> {
    if (id !== draft_id) return; // cleared while waiting
    const write = saveDraft({ ...snap, draft_id, step });
    writing = write.catch(() => undefined);
    await write;
    if (id !== draft_id) return;
    saved = true;
    nameDraft();
    // Server side: step only, best effort. A failed guest session or PUT
    // never blocks the flow; the local draft is the source of truth.
    const s = await ensureGuest().catch(() => null);
    if (s) await bindKeepKeys(s).catch(() => "none");
    if (s && id === draft_id) await api("PUT", "/v1/drafts/current", { draft_id, entry_path: snap.entry_path, style_id: snap.style_id, step });
  }

  async function clear(): Promise<Cleared> {
    // First, so a save still waiting its turn does not write the draft back.
    const had = { id, saved };
    clearing = true;
    id = null;
    saved = false;
    await writing; // a write already under way would bring the draft back
    const cleared = await clearDevice();
    clearing = false;
    if (cleared.browser) history.replaceState(null, "", urlWith(null, null));
    else ({ id, saved } = had); // the draft is still here, and so is its address
    return cleared;
  }

  return { draftId: () => id, onStep, clear, get state() { return state; } };
}
