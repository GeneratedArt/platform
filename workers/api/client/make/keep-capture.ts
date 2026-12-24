/**
 * The image Keep sends for a visitor's own capture (REL-306 #52; #35 row
 * "/make/ renders through the engine"). S05 owns this module; the /make/
 * shell (S03) calls it when a capture is taken.
 *
 * Versioned capture: `engine_version` names the renderer, and
 * (recipe, style, t_ms, engine_version) fully determines the PNG. The shell
 * can therefore rebuild the same capture after a reload or the sign-in round
 * trip from what LocalDraft v2 already holds (recipe, style_id,
 * capture_time, engine_version) plus its capture_id (#243 §2). The key and
 * the image both come back unchanged, so Keep replays rather than keeping twice.
 *
 * Only engine v1 is kept by the server (src/consumer/recipe.ts
 * ENGINE_VERSIONS). The style previews on /make/ stay as they are; this is
 * only the image that is kept.
 */
import { ENGINE_VERSION, advance, context2d, createScene, frameIndex, isStyleId, quantise, render } from "../engine/v1/index";
import { breathe, inSlices } from "./slices";

/** Draw size of a kept capture: 3:4, within the preview limit (side ≤ 1600 px, ≤ 2 MB). */
export const KEEP_CAPTURE_SIZE = { width: 600, height: 800 } as const;

export interface KeepCaptureImage { engine_version: string; style: string; t_ms: number; src: string }

/** The recipe as the server keeps it and the master renders it: each point on the 16-bit grid. */
export function canonicalRecipe(points: number[]): { v: 1; points: number[] } {
  return { v: 1, points: points.map(quantise) };
}

/** null when the style is not an engine style or the recipe is too short; nothing is drawn then. */
export function renderKeepCapture(p: { recipe: number[]; style: string; tMs: number }, doc: Document = document): KeepCaptureImage | null {
  if (!isStyleId(p.style) || !Array.isArray(p.recipe) || p.recipe.length < 2) return null;
  const t_ms = Math.max(0, Math.round(p.tMs));
  const cv = doc.createElement("canvas");
  cv.width = KEEP_CAPTURE_SIZE.width; cv.height = KEEP_CAPTURE_SIZE.height;
  const c = context2d(cv);
  if (!c) return null;
  // Canonical recipe: the 16-bit points the server stores and the master decodes (points_q16 / 65535).
  render(c, { recipe: canonicalRecipe(p.recipe), style: p.style, captureT: t_ms }, KEEP_CAPTURE_SIZE);
  return { engine_version: ENGINE_VERSION, style: p.style, t_ms, src: cv.toDataURL("image/png") };
}

/** The same image as renderKeepCapture, drawn in short tasks so the page keeps answering (#96). */
export async function renderKeepCaptureInSlices(p: { recipe: number[]; style: string; tMs: number }): Promise<KeepCaptureImage | null> {
  if (!isStyleId(p.style) || !Array.isArray(p.recipe) || p.recipe.length < 2) return null;
  const t_ms = Math.max(0, Math.round(p.tMs)), cv = document.createElement("canvas");
  cv.width = KEEP_CAPTURE_SIZE.width; cv.height = KEEP_CAPTURE_SIZE.height;
  const c = context2d(cv);
  if (!c) return null;
  const scene = createScene({ recipe: canonicalRecipe(p.recipe), style: p.style, captureT: t_ms });
  await inSlices(0, frameIndex(t_ms), (to) => { advance(c, scene, to, KEEP_CAPTURE_SIZE); c.getImageData(0, 0, 1, 1); });
  await breathe(); // encoding is a task of its own
  const src = cv.toDataURL("image/png");
  await breathe();
  return { engine_version: ENGINE_VERSION, style: p.style, t_ms, src };
}
