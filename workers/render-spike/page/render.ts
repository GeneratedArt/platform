/**
 * REL-005 (#29) spike page. `renderFixed` is engine v1 (workers/api/client/
 * engine/v1, REL-304 #35): device pixel ratio never read, one logical
 * 1200 × 1600 space scaled to the output, fixed 1/30 s timestep. This page
 * adds the two synthetic fixtures so only a fixture id crosses the browser
 * control connection. Reference material; not shipped.
 */
import "../../api/client/engine-ref";
import { FPS } from "../../api/client/engine/v1/index";
import f1 from "../fixtures/recipe.synthetic-01.json";
import f2 from "../fixtures/recipe.synthetic-02.json";

const FIXTURES: Record<string, { recipe: { v: 1; points: number[] } }> = { "synthetic-01": f1 as never, "synthetic-02": f2 as never };

type Ref = { render: (j: unknown) => Promise<{ sha256_pixels: string }> };
const ref = (window as unknown as { __engineRef: Ref & Record<string, unknown> }).__engineRef;
ref.renderFixture = (j: { recipe_id: string; style: string; steps: number; width: number; height: number }) => {
  const fx = FIXTURES[j.recipe_id];
  if (!fx) throw new Error("unknown fixture");
  return ref.render({ recipe: fx.recipe, style: j.style, captureT: Math.round((j.steps * 1000) / FPS), width: j.width, height: j.height });
};
