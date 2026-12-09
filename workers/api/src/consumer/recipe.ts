/**
 * REL-303 (#45): strict validator for the Keep request (`POST /v1/pieces`,
 * mounted by REL-305 #46). Any key outside the allow-list, at any depth, is
 * 400 `unknown_field`; this is what keeps physical-unit fields (bpm, mean,
 * window_start, timestamps, unit, timezone, device, features, samples …) and
 * the client's preview number off the server. The offending key is not
 * echoed back: it may itself be data.
 */
import { COVERAGE_BANDS, CONNECT_KINDS, DURATION_BANDS } from "../signals/schema";

export const KEEP_SCHEMA_VERSION = 1;
/** REL-304 (#35) engine versions the server can re-render. */
export const ENGINE_VERSIONS = ["1.0.0"] as const;
/** REL-304 (#35) engine v1 painters; examples use the same six. */
export const STYLE_IDS = ["flow", "pigment", "diffuse", "light", "geo", "type"] as const;
/** Closed list. Import of an arbitrary numeric column is `other`. */
export const KEEP_SIGNAL_KINDS = [...CONNECT_KINDS, "other"] as const;
/** Kinds whose recipe comes from percentile scaling and so spans 0..65535. */
export const TIME_SERIES_KINDS = ["heart_rate", "workout_heart_rate", "other"] as const;
export const KEEP_DURATION_BANDS = DURATION_BANDS.map((b) => b.band);
export const KEEP_COVERAGE_BANDS = COVERAGE_BANDS.map((b) => b.band) as string[];
export const MAX_KEEP_BYTES = 3 * 1024 * 1024;
export const MAX_CAPTURE_T_MS = 24 * 60 * 60 * 1000;

export type KeepErrorCode =
  | "unknown_field" | "invalid_recipe" | "unknown_style" | "unsupported_engine" | "unsupported_schema"
  | "invalid_body" | "invalid_preview" | "recipe_not_normalised";

export class KeepError extends Error {
  constructor(public code: KeepErrorCode, public status: 400 | 422) {
    super(code);
    this.name = "KeepError";
  }
}

export interface KeepRequest {
  schema_version: 1;
  engine_version: (typeof ENGINE_VERSIONS)[number];
  style_id: (typeof STYLE_IDS)[number];
  capture_t_ms: number;
  recipe: { points_q16: number[] };
  provenance: { source_class: "import" | "connect"; signal_kind: (typeof KEEP_SIGNAL_KINDS)[number]; duration_band: string; coverage_band: string };
  preview?: { png_base64: string; width: number; height: number };
  draft_id?: string;
}

const TOP = ["schema_version", "engine_version", "style_id", "capture_t_ms", "recipe", "provenance", "preview", "draft_id"];
const RECIPE = ["points_q16"];
const PROVENANCE = ["source_class", "signal_kind", "duration_band", "coverage_band"];
const PREVIEW = ["png_base64", "width", "height"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const includes = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

function only(o: Record<string, unknown>, allowed: string[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new KeepError("unknown_field", 400);
}

/** Validate and narrow. Throws KeepError. Unknown keys are checked before values. */
export function parseKeepRequest(input: unknown): KeepRequest {
  if (!isObj(input)) throw new KeepError("invalid_body", 400);
  only(input, TOP);
  if (input.recipe !== undefined) { if (!isObj(input.recipe)) throw new KeepError("invalid_recipe", 400); only(input.recipe, RECIPE); }
  if (input.provenance !== undefined) { if (!isObj(input.provenance)) throw new KeepError("invalid_body", 400); only(input.provenance, PROVENANCE); }
  if (input.preview !== undefined) { if (!isObj(input.preview)) throw new KeepError("invalid_preview", 400); only(input.preview, PREVIEW); }

  if (input.schema_version !== KEEP_SCHEMA_VERSION) throw new KeepError("unsupported_schema", 400);
  if (!includes(ENGINE_VERSIONS, input.engine_version)) throw new KeepError("unsupported_engine", 400);
  if (!includes(STYLE_IDS, input.style_id)) throw new KeepError("unknown_style", 400);
  const t = input.capture_t_ms;
  if (typeof t !== "number" || !Number.isInteger(t) || t < 0 || t > MAX_CAPTURE_T_MS) throw new KeepError("invalid_body", 400);

  const r = input.recipe as Record<string, unknown> | undefined;
  const pts = r?.points_q16;
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > 600) throw new KeepError("invalid_recipe", 400);
  for (const p of pts) if (typeof p !== "number" || !Number.isInteger(p) || p < 0 || p > 65535) throw new KeepError("invalid_recipe", 400);

  const pv = input.provenance as Record<string, unknown> | undefined;
  if (!pv) throw new KeepError("invalid_body", 400);
  if (pv.source_class !== "import" && pv.source_class !== "connect") throw new KeepError("invalid_body", 400);
  if (!includes(KEEP_SIGNAL_KINDS, pv.signal_kind)) throw new KeepError("invalid_body", 400);
  if (pv.source_class === "connect" && pv.signal_kind === "other") throw new KeepError("invalid_body", 400);
  if (!includes(KEEP_DURATION_BANDS, pv.duration_band)) throw new KeepError("invalid_body", 400);
  if (!includes(KEEP_COVERAGE_BANDS, pv.coverage_band)) throw new KeepError("invalid_body", 400);

  // A recipe made by percentile scaling always spans the full range; a raw
  // series sent by mistake (integers in bpm, say) does not. Interval series
  // (sleep stages) are state levels and are exempt.
  if (includes(TIME_SERIES_KINDS, pv.signal_kind)) {
    let lo = 65535, hi = 0;
    for (const p of pts as number[]) { if (p < lo) lo = p; if (p > hi) hi = p; }
    if (lo !== 0 || hi !== 65535) throw new KeepError("recipe_not_normalised", 422);
  }

  let preview: KeepRequest["preview"];
  if (input.preview !== undefined) {
    const p = input.preview as Record<string, unknown>;
    if (typeof p.png_base64 !== "string" || !Number.isInteger(p.width) || !Number.isInteger(p.height)) throw new KeepError("invalid_preview", 400);
    preview = { png_base64: p.png_base64, width: p.width as number, height: p.height as number };
  }
  if (input.draft_id !== undefined && (typeof input.draft_id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(input.draft_id))) throw new KeepError("invalid_body", 400);

  return {
    schema_version: 1,
    engine_version: input.engine_version,
    style_id: input.style_id,
    capture_t_ms: t,
    recipe: { points_q16: (pts as number[]).slice() },
    provenance: { source_class: pv.source_class, signal_kind: pv.signal_kind, duration_band: pv.duration_band as string, coverage_band: pv.coverage_band as string },
    preview,
    draft_id: input.draft_id as string | undefined,
  };
}
