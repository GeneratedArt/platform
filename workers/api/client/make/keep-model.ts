/**
 * Keep on /make/ (REL-306 #52, step 03): pure model. The request is S05's
 * REL-305 (#46) POST /v1/pieces; this file builds its body from what the
 * page already holds and turns every answer into one state with words.
 *
 * Nothing here reads a file, a column name, a time or a device: the body is
 * the normalised recipe (as unsigned 16-bit points), the style, the engine
 * version, the position in the drawing, the provenance bands the window
 * picker computed and the captured preview PNG.
 */

export type KeepSource = "file_import" | "oauth_api" | "sample";

export interface KeepCapture {
  capture_id: string;
  source_class: KeepSource;
  is_example: boolean;
  style: string;
  engine_version: string;
  t_ms: number;
  /** data:image/png;base64,… */
  src: string;
}

export interface KeepInput {
  capture: KeepCapture;
  /** The normalised recipe, every point in [0, 1]. */
  recipe: number[];
  provenance: { signal_kind: string; duration_band: string; coverage_band: string };
  draftId?: string | null;
}

export class KeepInputError extends Error {
  constructor(public code: "example" | "recipe" | "preview" | "provenance") { super(code); this.name = "KeepInputError"; }
}

/** [0, 1] → 0…65535, the form the server derives the kept number from. */
export function toQ16(recipe: number[]): number[] {
  if (!Array.isArray(recipe) || recipe.length < 2 || recipe.length > 600) throw new KeepInputError("recipe");
  return recipe.map((v) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw new KeepInputError("recipe");
    return Math.round(v * 65535);
  });
}

export function previewOf(src: string): { png_base64: string } {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(src);
  if (!m) throw new KeepInputError("preview");
  return { png_base64: m[1] };
}

/**
 * REL-303 (#45) closed list of signal kinds Keep accepts (server: KEEP_SIGNAL_KINDS,
 * pinned by a unit test). An imported column of any other kind is `other`; a
 * connected source always names its own kind, so an unknown one is refused here.
 */
export const KEEP_SIGNAL_KINDS = ["heart_rate", "sleep_stage", "workout_heart_rate", "other"] as const;
export function keepSignalKind(sourceClass: "import" | "connect", kind: string | null | undefined): string {
  if (kind && (KEEP_SIGNAL_KINDS as readonly string[]).includes(kind) && !(sourceClass === "connect" && kind === "other")) return kind;
  if (sourceClass === "import") return "other";
  throw new KeepInputError("provenance");
}

/** The POST /v1/pieces body. An example is never sent (the server refuses one as well). */
export function keepBody(input: KeepInput, size: { width: number; height: number }) {
  const c = input.capture;
  if (c.is_example || c.source_class === "sample") throw new KeepInputError("example");
  const sourceClass = c.source_class === "oauth_api" ? "connect" as const : "import" as const;
  return {
    schema_version: 1,
    engine_version: c.engine_version,
    style_id: c.style,
    capture_t_ms: Math.max(0, Math.round(c.t_ms)),
    recipe: { points_q16: toQ16(input.recipe) },
    provenance: {
      source_class: sourceClass,
      signal_kind: keepSignalKind(sourceClass, input.provenance.signal_kind),
      duration_band: input.provenance.duration_band,
      coverage_band: input.provenance.coverage_band,
    },
    preview: { ...previewOf(c.src), width: size.width, height: size.height },
    ...(input.draftId ? { draft_id: input.draftId } : {}),
  };
}

// ── the progress list ──────────────────────────────────────────────────
export const STEP_LABELS = ["Consent recorded", "Recipe encrypted", "Number issued", "Preview stored"] as const;
export type StepState = "waiting" | "working" | "done" | "not_done";
export const STEP_WORDS: Record<StepState, string> = { waiting: "waiting", working: "in progress", done: "done", not_done: "not done" };

export type KeepState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "kept"; pieceId: string; sample: boolean }
  | { kind: "failed"; message: string; retry: boolean; signIn?: boolean; consent?: boolean; newKey?: boolean }
  | { kind: "offline"; message: string };

export const NOTHING_LOST = "Your piece is still here in this browser; nothing was lost.";
export const OFFLINE = `You are offline, so the piece was not kept yet. ${NOTHING_LOST} Keep it again when you are back online.`;
export const EXAMPLE_GUARD = "An example cannot be kept or ordered. If one were sent to us anyway, our server would refuse it.";

/** One HTTP answer (or a transport failure: status 0) → one state. */
export function keepFailure(status: number, code: string, retryAfter: number | null = null): KeepState {
  if (status === 0 && code === "offline") return { kind: "offline", message: OFFLINE };
  if (status === 0) return { kind: "failed", retry: true, message: `The connection dropped before we answered. ${NOTHING_LOST} Keep it again; it will not be kept twice.` };
  if (status === 401) return { kind: "failed", retry: false, signIn: true, message: `Your sign-in has ended. ${NOTHING_LOST} Sign in again, then keep it.` };
  if (status === 403 && code === "member_required") return { kind: "failed", retry: false, signIn: true, message: `Keeping a piece needs an account. ${NOTHING_LOST} Sign in with your email, then keep it.` };
  if (status === 403) return { kind: "failed", retry: false, consent: true, message: `Keeping a piece needs your agreement to keep its recipe. ${NOTHING_LOST} Tick the box, then keep it.` };
  if (status === 429) {
    const m = retryAfter ? Math.max(1, Math.ceil(retryAfter / 60)) : 60;
    return { kind: "failed", retry: true, message: `You have kept many pieces in the last hour. ${NOTHING_LOST} Try again in about ${m} minute${m === 1 ? "" : "s"}.` };
  }
  if (status === 409 && code === "piece_limit") return { kind: "failed", retry: false, message: `Your library is full. ${NOTHING_LOST} Delete a piece you no longer want, then keep this one.` };
  if (status === 409 && code === "idempotency_conflict") return { kind: "failed", retry: true, newKey: true, message: `This capture changed since the last try. ${NOTHING_LOST} Keep it again to save the current version.` };
  if (status === 400 || status === 413 || status === 422) return { kind: "failed", retry: false, message: `This capture could not be kept as it is. ${NOTHING_LOST} Take a new capture and keep that one.` };
  return { kind: "failed", retry: true, message: `We could not keep the piece just now. ${NOTHING_LOST} Keep it again; it will not be kept twice.` };
}

// ── the Idempotency-Key: one per capture, kept in this tab until the piece is kept
const KEY_PREFIX = "ga.keep.";

/**
 * The identity a pending Keep is stored under: the recipe (as sent, Q16),
 * style and engine version, not the capture id. A capture lives in memory
 * only, so after a reload the visitor captures again and gets a new id; if
 * the first answer was lost after the server kept the piece, the same
 * window and style must replay the same Idempotency-Key (the server matches
 * a replay by the recipe's number) instead of keeping a second piece. The
 * key is forgotten once Keep succeeds, so a later, deliberate Keep is new.
 * Not secret and never sent: a 32-bit FNV-1a digest, used as a storage name.
 */
export function keepIdentity(input: Pick<KeepInput, "recipe"> & { capture: Pick<KeepCapture, "style" | "engine_version"> }): string {
  let h = 0x811c9dc5;
  const mix = (n: number) => { h ^= n & 0xff; h = Math.imul(h, 0x01000193); h ^= (n >>> 8) & 0xff; h = Math.imul(h, 0x01000193); };
  let q: number[];
  try { q = toQ16(input.recipe); } catch { q = []; }
  for (const v of q) mix(v);
  for (const ch of `|${input.capture.style}|${input.capture.engine_version}`) mix(ch.charCodeAt(0));
  return "r" + (h >>> 0).toString(16).padStart(8, "0") + "." + q.length;
}
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function keyFor(store: Store | null, identity: string, fresh: () => string): string {
  const k = KEY_PREFIX + identity;
  try {
    const have = store?.getItem(k);
    if (have && UUID.test(have)) return have;
    const v = fresh();
    store?.setItem(k, v);
    return v;
  } catch { return fresh(); }
}
export function forgetKey(store: Store | null, identity: string): void {
  try { store?.removeItem(KEY_PREFIX + identity); } catch { /* private mode */ }
}
