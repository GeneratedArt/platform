// Writes fixtures/recipe.synthetic-0{1,2}.json from the seeded generator.
// SYNTHETIC: no recorded data. Re-running reproduces the files byte for byte.
import { writeFileSync } from "node:fs";
import { syntheticRecipe } from "../../api/test/fixtures/engine/synthetic.mjs";
for (const [id, seed] of [["synthetic-01", 1], ["synthetic-02", 2]]) {
  const r = syntheticRecipe(seed);
  writeFileSync(new URL(`../fixtures/recipe.${id}.json`, import.meta.url), JSON.stringify({ id, synthetic: true, generator: "workers/api/test/fixtures/engine/synthetic.mjs", seed, recipe: r }) + "\n");
}
