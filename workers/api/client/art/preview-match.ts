/**
 * REL-306 (#52): re-render a kept recipe at the stored preview's size with
 * the REL-304 engine and compare it with the stored preview using the
 * REL-005 (#29) measure: box-downscale both to compare_w × compare_h and
 * count pixels whose largest channel difference exceeds `channel`.
 */
import { ENGINE_VERSION, context2d, render, isStyleId, type RecipeV1 } from "../engine/v1/index";
import { boxDownscale, diffMetrics, type Rgba } from "../engine/compare";
import T from "../engine/thresholds.json";

export type MatchResult = { status: "ok" | "mismatch"; diff_ratio: number } | { status: "unsupported"; diff_ratio: null };

export function supportsEngine(v: string): boolean { return v === ENGINE_VERSION; }

function rgbaOf(src: CanvasImageSource, w: number, h: number): Rgba {
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const c = cv.getContext("2d", { willReadFrequently: true })!;
  c.drawImage(src, 0, 0, w, h);
  return { width: w, height: h, data: c.getImageData(0, 0, w, h).data };
}

export function recipeFromQ16(points_q16: number[]): RecipeV1 {
  return { v: 1, points: points_q16.map((q) => q / 65535) };
}

/** Compares at the stored preview's natural size; returns the result and the re-rendered canvas. */
export function matchPreview(
  stored: { source: CanvasImageSource; width: number; height: number },
  piece: { engine_version: string; style_id: string; capture_t_ms: number; recipe: { points_q16: number[] } },
): { result: MatchResult; canvas: HTMLCanvasElement | null } {
  if (!supportsEngine(piece.engine_version) || !isStyleId(piece.style_id)) return { result: { status: "unsupported", diff_ratio: null }, canvas: null };
  const w = stored.width, h = stored.height;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  render(context2d(cv)!, { recipe: recipeFromQ16(piece.recipe.points_q16), style: piece.style_id, captureT: piece.capture_t_ms }, { width: w, height: h });
  const a = boxDownscale(rgbaOf(stored.source, w, h), T.compare_w, T.compare_h);
  const b = boxDownscale(rgbaOf(cv, w, h), T.compare_w, T.compare_h);
  const m = diffMetrics(a, b, T.channel);
  return { result: { status: m.diff_ratio <= T.same_max ? "ok" : "mismatch", diff_ratio: m.diff_ratio }, canvas: cv };
}
