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
  constructor(public code: "example" | "recipe" | "preview" | "provenance" | "engine") { super(code); this.name = "KeepInputError"; }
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
  // An import of a known column of another kind (value, cadence, steps…) is `other`; a missing kind is not a claim.
  if (sourceClass === "import" && kind && kind !== "unknown") return "other";
  throw new KeepInputError("provenance");
}

/**
 * Engine versions the server keeps (src/consumer/recipe.ts ENGINE_VERSIONS; a
 * unit test pins the two lists together). A capture drawn by anything else,
 * such as the /make/ preview renderer, is refused here, before any request.
 */
export const KEEP_ENGINE_VERSIONS = ["1.0.0"] as const;

/** The POST /v1/pieces body. An example is never sent (the server refuses one as well). */
export function keepBody(input: KeepInput, size: { width: number; height: number }) {
  const c = input.capture;
  if (c.is_example || c.source_class === "sample") throw new KeepInputError("example");
  if (!(KEEP_ENGINE_VERSIONS as readonly string[]).includes(c.engine_version)) throw new KeepInputError("engine");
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
export type StepState = "waiting" | "working" | "done" | "not_done" | "unknown";
export const STEP_WORDS: Record<StepState, string> = { waiting: "waiting", working: "in progress", done: "done", not_done: "not done", unknown: "not known" };

export type KeepState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "kept"; pieceId: string; sample: boolean }
  | { kind: "failed"; message: string; retry: boolean; signIn?: boolean; consent?: boolean; newKey?: boolean; /** A send got no answer, so the server may have kept it. */ unsure?: boolean }
  | { kind: "offline"; message: string; unsure?: boolean };

export const NOTHING_LOST = "Your piece is still here in this browser; nothing was lost.";
export const OFFLINE = `You are offline, so the piece was not kept yet. ${NOTHING_LOST} Nothing is sent while you are offline. Keep it again when you are back online; until then the draft stays in this browser, for up to 30 days.`;
export const OFFLINE_UNSURE = `You are offline, and an earlier try got no answer. ${NOTHING_LOST} Nothing is sent while you are offline. Keep it again when you are back online; it will not be kept twice.`;
/** The heading of the Keep view for a state that did not end in a kept piece. */
export const keepHeading = (s: KeepState): string =>
  (s.kind === "offline" || s.kind === "failed") && s.unsure ? "We do not know yet whether the piece was kept."
    : s.kind === "offline" ? "You are offline. The piece is not kept yet."
    : s.kind === "failed" ? "The piece was not kept."
      : s.kind === "kept" ? "Your piece is kept." : "Keeping your piece";
export const EXAMPLE_GUARD = "An example cannot be kept or ordered. If one were sent to us anyway, our server would refuse it.";

/** What can stop the consent step other than an unticked box. None of these blames the visitor's agreement. */
export const KEEP_NOT_OPEN: KeepState = { kind: "failed", retry: false, message: `Keeping a piece is not available yet. ${NOTHING_LOST}` };
export const NO_SESSION: KeepState = { kind: "failed", retry: true, signIn: true, message: `The piece could not be kept just now. ${NOTHING_LOST} Keep it again, or sign in with your email first.` };
export const CONSENT_TEXT_DOWN: KeepState = { kind: "failed", retry: true, message: `The consent text could not be loaded. ${NOTHING_LOST} Keep it again in a moment.` };
export const CONSENT_NOT_RECORDED: KeepState = { kind: "failed", retry: true, message: `We could not record your consent just now. ${NOTHING_LOST} Keep it again in a moment.` };
export const CONSENT_CHANGED: KeepState = { kind: "failed", retry: false, consent: true, message: `The consent wording changed while this page was open. ${NOTHING_LOST} Read it again and tick the boxes, then keep it.` };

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
/** A Keep of this capture was started in this tab and not confirmed, so its recipe may have been sent. */
export function hasKey(store: Store | null, identity: string): boolean {
  try { return !!store?.getItem(KEY_PREFIX + identity); } catch { return false; }
}
// Beside the key and forgotten with it: a send got no answer. Until the piece is kept, the page does not say that it is not.
const NO_ANSWER = ".no-answer";
export function markUnanswered(store: Store | null, identity: string): void {
  try { store?.setItem(KEY_PREFIX + identity + NO_ANSWER, "1"); } catch { /* private mode */ }
}
export function isUnanswered(store: Store | null, identity: string): boolean {
  try { return store?.getItem(KEY_PREFIX + identity + NO_ANSWER) === "1"; } catch { return false; }
}
export function forgetKey(store: Store | null, identity: string): void {
  try { store?.removeItem(KEY_PREFIX + identity); store?.removeItem(KEY_PREFIX + identity + NO_ANSWER); } catch { /* private mode */ }
}
