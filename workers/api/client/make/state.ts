/**
 * /make/ flow state (REL-106, #48). A pure reducer: no DOM, no storage, no network.
 *
 * - The page opens with nothing chosen: `path` and `windowId` are null.
 * - `?style=` preselects an engine style only. It never picks a path, a window or an example.
 * - A window belongs to the path it was chosen on. Choosing another path clears it.
 *
 * The draft mapping at the bottom follows S06's guest draft record (REL-102 #42,
 * client/consumer/draft-store.ts `LocalDraft`): it carries the path, style, step and the
 * normalised recipe only. Nothing here holds a file name, a column name, a time or a value.
 */
import type { CaptureRecord } from "./captures";

export type Path = "connect" | "import" | "example";
export const PATHS: readonly Path[] = ["connect", "import", "example"];

export interface MakeState {
  path: Path | null;
  /** The chosen window and the path it was chosen on. */
  windowId: string | null;
  windowPath: Path | null;
  style: string | null;
  step: number;
  captures: CaptureRecord[];
  /** Index into `captures` of the capture used for step 4, or -1. */
  useCap: number;
}

export type Action =
  | { type: "path"; path: Path }
  | { type: "window"; id: string; path: Path }
  | { type: "clearWindow" }
  | { type: "style"; id: string }
  | { type: "step"; step: number }
  | { type: "capture"; capture: CaptureRecord }
  | { type: "use"; index: number }
  /** "Use your own data": back to the three ways in, nothing chosen, captures kept. */
  | { type: "leaveExample" };

export const STEPS = 5;

/** Initial state from the query string. `knownStyles` is every style id the page offers. */
export function initialState(search: string, knownStyles: readonly string[]): MakeState {
  const q = new URLSearchParams(search).get("style");
  return {
    path: null,
    windowId: null,
    windowPath: null,
    style: q && knownStyles.includes(q) ? q : null,
    step: 1,
    captures: [],
    useCap: -1,
  };
}

export function reduce(s: MakeState, a: Action): MakeState {
  switch (a.type) {
    case "path": {
      if (!PATHS.includes(a.path)) return s;
      const keep = s.windowPath === a.path;
      return { ...s, path: a.path, windowId: keep ? s.windowId : null, windowPath: keep ? s.windowPath : null };
    }
    case "window":
      if (!PATHS.includes(a.path)) return s;
      return { ...s, path: a.path, windowId: a.id, windowPath: a.path };
    case "clearWindow":
      return { ...s, windowId: null, windowPath: null };
    case "style":
      return { ...s, style: a.id };
    case "step":
      return Number.isInteger(a.step) && a.step >= 1 && a.step <= STEPS ? { ...s, step: a.step } : s;
    case "capture": {
      const captures = [...s.captures, a.capture];
      return { ...s, captures, useCap: captures.length - 1 };
    }
    case "use":
      return a.index >= 0 && a.index < s.captures.length ? { ...s, useCap: a.index } : s;
    case "leaveExample":
      return { ...s, path: null, windowId: s.windowPath === "example" ? null : s.windowId, windowPath: s.windowPath === "example" ? null : s.windowPath, step: 1 };
  }
}

/** Why Continue on step 1 is disabled, or null when it is enabled. */
export function continueBlocker(s: MakeState): string | null {
  if (!s.path) return "Choose one of the three ways in first.";
  if (!s.windowId || s.windowPath !== s.path) {
    if (s.path === "connect") return "Connecting is an invite-only preview. Import a file instead, or try an example.";
    if (s.path === "import") return "Import a file and choose one window from it first.";
    return "Choose an example first.";
  }
  return null;
}

export const isExampleWindow = (s: MakeState) => s.windowPath === "example";

// ── S06 draft record (REL-102 #42) ──────────────────────────────────────────
/** The draft's own entry-path vocabulary: the example path is stored as `sample`. */
export type DraftEntryPath = "connect" | "import" | "sample";
export const toDraftPath = (p: Path): DraftEntryPath => (p === "example" ? "sample" : p);
export const fromDraftPath = (p: DraftEntryPath): Path => (p === "sample" ? "example" : p);

/** Structurally the `DraftSnapshot` of client/consumer/make-draft.ts. */
export interface DraftSnapshotShape {
  entry_path: DraftEntryPath;
  is_sample: boolean;
  style_id: string;
  recipe: number[];
  provenance: { source_class?: string; signal_kind?: string; duration_band?: string; coverage_band?: string };
  capture_time: number | null;
  engine_version: string;
  /** LocalDraft schema 2 (#243): the capture in use, so a reload rebuilds it with the same id. */
  capture_id?: string;
}

/**
 * Which optional draft fields the draft store accepts (S06's validateDraft decides; probed at
 * load). `signalKind` is asked per value: the store takes only its closed list (#243), so a kind
 * it would refuse is left out rather than failing the whole save.
 */
export interface DraftFields { captureId: boolean; signalKind: (kind: string) => boolean }
const NO_FIELDS: DraftFields = { captureId: false, signalKind: () => false };

export const DRAFT_PROVENANCE_KEYS = ["source_class", "duration_band", "coverage_band"] as const;

export const sameRecipe = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * What the draft keeps, or null when there is nothing worth keeping yet. `recipe` must already be
 * normalised to 0..1 (the picker's recipe or an example's points); anything else is refused here
 * rather than in the store, so a bad value never reaches IndexedDB.
 *
 * The capture in use is named (`capture_id`, with its own capture time and engine) only when the
 * store accepts it and the capture is the draft's own piece: an own-data capture drawn by
 * `rebuildEngine` from this very recipe and style. A capture taken before the visitor changed the
 * file, window or style is not named, so a restore never rebuilds a capture whose recipe the
 * draft no longer holds.
 */
export function draftSnapshot(
  s: MakeState, recipe: number[], provenance: DraftSnapshotShape["provenance"] & Record<string, unknown>, engineVersion: string,
  fields: DraftFields = NO_FIELDS, rebuildEngine?: string,
): DraftSnapshotShape | null {
  if (!s.path || !s.windowId || s.windowPath !== s.path || !s.style) return null;
  if (!recipe.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1)) return null;
  const cap = s.captures[s.useCap];
  const kind = provenance.signal_kind;
  const keys: readonly string[] = typeof kind === "string" && fields.signalKind(kind) ? [...DRAFT_PROVENANCE_KEYS, "signal_kind"] : DRAFT_PROVENANCE_KEYS;
  const snap: DraftSnapshotShape = {
    entry_path: toDraftPath(s.path),
    is_sample: s.path === "example",
    style_id: s.style,
    recipe: [...recipe],
    // Only the keys the draft accepts: a wider object (e.g. with signal_kind before S06 allows it)
    // would make every save throw draft_unknown_provenance, and saves fail silently by design.
    provenance: Object.fromEntries(keys.filter((k) => typeof provenance[k] === "string" && provenance[k]).map((k) => [k, provenance[k] as string])),
    capture_time: cap ? cap.t_ms : null,
    engine_version: engineVersion,
  };
  if (fields.captureId && rebuildEngine && cap && !cap.is_example && cap.source_class !== "sample" && cap.own
    && cap.engine_version === rebuildEngine && cap.style === s.style && sameRecipe(cap.own.recipe, snap.recipe)) {
    snap.capture_id = cap.capture_id;
    snap.capture_time = cap.t_ms;
    snap.engine_version = rebuildEngine;
  }
  return snap;
}
