/**
 * Example recipes (REL-304 #35). SYNTHETIC: generated from fixed seeds with
 * the same generators client/art/moments.ts uses for the six moments, then
 * turned into RecipeV1 through `recipeFromValues` — the path a visitor's own
 * series takes. Examples and own data use the same six painters.
 *
 * `/make/?style=<moment>` deep links map to the example with that id
 * (labelling is REL-106 #48).
 */
import { prng } from "./v1/prng";
import { recipeFromValues, type RecipeV1 } from "./v1/recipe";
import type { StyleId } from "./v1/painters";

export interface ExampleRecipe { id: string; label: string; painter: StyleId; recipe: RecipeV1; synthetic: true }

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function marathon(): number[] { const r = prng(4219), out: number[] = []; for (let i = 0; i <= 42; i++) { let pace = 4.55 + 0.05 * Math.sin(i * 0.7) + (r() - 0.5) * 0.12; if (i >= 30) pace += 0.42 * Math.min(1, (i - 30) / 4) + (r() - 0.5) * 0.25; if (i >= 40) pace -= 0.15; out.push(pace); } return out; }
function sleepless(): number[] { const r = prng(9035), out: number[] = []; let awake = 1; for (let i = 0; i < 480; i++) { if (r() < 0.05) awake = awake ? 0 : 1; if (i < 40 || (i > 200 && i < 235)) awake = 1; out.push(awake ? 0.6 + r() * 0.4 : 0.05 + r() * 0.25); } return out; }
function wedding(): number[] { const r = prng(614), out: number[] = []; for (let i = 0; i < 60; i++) { const d = Math.abs(i - 34); out.push(72 + (d < 3 ? 40 - d * 7 : 0) + (i < 34 && 34 - i < 10 ? (10 - (34 - i)) * 1.6 : 0) + (i > 34 ? 6 * Math.exp(-(i - 34) / 8) : 0) + (r() - 0.5) * 3); } return out; }
function himalaya(): number[] { const plan = [2800, 3440, 3440, 3860, 4410, 4410, 4910, 5360, 5100, 5600, 6189, 4400], out: number[] = []; for (let d = 0; d < 12; d++) for (let k = 0; k < 24; k++) { const a0 = plan[d], a1 = plan[Math.min(11, d + 1)]; out.push(k < 8 ? a0 : lerp(a0, a1, clamp((k - 8) / 8, 0, 1))); } return out; }
function dive(): number[] { const out: number[] = []; for (let i = 0; i <= 156; i++) out.push(i < 70 ? 50 * (i / 70) : i < 78 ? 50 : 50 * (1 - (i - 78) / 78)); return out; }
function stage(): number[] { const r = prng(1234), out: number[] = []; for (let i = 0; i < 14; i++) { const len = 8 + Math.floor(r() * 6), amp = 0.45 + 0.5 * (i / 13) * (0.6 + 0.4 * r()); for (let k = 0; k < len; k++) out.push(amp * Math.sin((k / len) * Math.PI)); for (let k = 0; k < 2; k++) out.push(0); } return out; }

function ex(id: string, label: string, painter: StyleId, values: number[]): ExampleRecipe {
  const recipe = recipeFromValues(values);
  if (!recipe) throw new Error("example " + id + " has no recipe");
  return { id, label, painter, recipe, synthetic: true };
}

export const EXAMPLES: readonly ExampleRecipe[] = Object.freeze([
  ex("marathon", "Example · the race", "flow", marathon()),
  ex("sleepless", "Example · the night", "geo", sleepless()),
  ex("wedding", "Example · the hour", "diffuse", wedding()),
  ex("himalaya", "Example · the climb", "pigment", himalaya()),
  ex("dive", "Example · the dive", "light", dive()),
  ex("stage", "Example · the song", "type", stage()),
]);

export function exampleById(id: string): ExampleRecipe | undefined {
  return EXAMPLES.find((e) => e.id === id);
}
