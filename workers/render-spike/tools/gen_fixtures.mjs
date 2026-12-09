// Writes fixtures/recipe.synthetic-0{1,2}.json from the seeded generator.
// SYNTHETIC: no recorded data. Re-running reproduces the files byte for byte.
// `node tools/gen_fixtures.mjs <file>` prints that fixture to stdout so the
// fixture guard can regenerate it.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { syntheticRecipe } from "../../api/test/fixtures/engine/synthetic.mjs";

const SPECS = [
  ["recipe.synthetic-01.json", "synthetic-01", 1],
  ["recipe.synthetic-02.json", "synthetic-02", 2],
];
const GENERATOR = "workers/render-spike/tools/gen_fixtures.mjs";

function fixtureText(id, seed) {
  const recipe = syntheticRecipe(seed);
  return JSON.stringify({
    id,
    synthetic: true,
    generator: "workers/api/test/fixtures/engine/synthetic.mjs",
    seed,
    recipe,
  }) + "\n";
}

function writeAll() {
  const manifest = [];
  for (const [file, id, seed] of SPECS) {
    const text = fixtureText(id, seed);
    writeFileSync(new URL(`../fixtures/${file}`, import.meta.url), text);
    manifest.push({
      file,
      generator: GENERATOR,
      seed,
      sha256: createHash("sha256").update(text).digest("hex"),
      synthetic: true,
      regenerate: GENERATOR,
      args: [file],
    });
  }
  writeFileSync(new URL("../fixtures/MANIFEST.json", import.meta.url), JSON.stringify(manifest, null, 2) + "\n");
}

const arg = process.argv[2];
if (!arg) {
  writeAll();
} else {
  const spec = SPECS.find(([file]) => file === arg);
  if (!spec) {
    console.error(`usage: gen_fixtures.mjs | ${SPECS.map(([file]) => file).join(" | ")}`);
    process.exit(2);
  }
  process.stdout.write(fixtureText(spec[1], spec[2]));
}
