// REL-005 (#29) divergence probe: live-pattern drawing vs a direct render
// with identical input, frame and canvas size, every style. Reports the first
// checkpoint where a pattern's hash leaves the direct render's; asserts
// that the sync pattern (no yield, no page) equals direct, which isolates
// a presentation effect from the engine's own arithmetic.
//   ENGINE_BROWSERS=webkit node --test test/browser/engine.probe.test.mjs
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { BROWSERS, launch, loadPlaywright, openRef } from "./harness.mjs";
import { syntheticRecipe } from "../fixtures/engine/synthetic.mjs";

const R1 = syntheticRecipe(1);
const STYLES = ["flow", "pigment", "diffuse", "light", "geo", "type"];
const CHECK = [1, 2, 3, 5, 10, 30, 60, 120, 240, 360];
const pw = await loadPlaywright();

for (const name of BROWSERS) {
  const { browser, skip } = await launch(pw, name);
  after(() => browser?.close());

  test(`[${name}] probe: first divergent checkpoint per style and drawing pattern (600×800)`, { skip }, async (t) => {
    const { page, close } = await openRef(browser);
    const rows = [];
    for (const style of STYLES) {
      const job = { recipe: R1, style, width: 600, height: 800 };
      const run = (mode, opts) => page.evaluate(([j, c, m, o]) => window.__engineRef.probe(j, c, m, o), [job, CHECK, mode, opts]);
      const direct = await run("direct", {});
      const at = (rs) => { for (const r of rs) { const d = direct.find((x) => x.frame === r.frame); if (d.sha !== r.sha) return r.frame; } return null; };
      const row = { style,
        sync: at(await run("sync", {})),
        yield_detached: at(await run("yield", { attach: false })),
        yield_attached: at(await run("yield", { attach: true })),
        yield_attached_noread: at(await run("yield", { attach: true, readback: false })) };
      rows.push(row);
      t.diagnostic(`probe ${name} ${JSON.stringify(row)}`);
    }
    await close();
    // the engine's own arithmetic: the player's call pattern without yielding matches direct
    assert.deepEqual(rows.filter((r) => r.sync !== null), [], "sync pattern diverges from direct");
  });

  test(`[${name}] fade micro-repro: rgba(250,250,247,0.011) over rgb(40) for 360 paints, detached and attached`, { skip }, async (t) => {
    const { page, close } = await openRef(browser);
    const N = [1, 30, 120, 240, 360];
    for (const attach of [false, true]) {
      const r = await page.evaluate(([n, a]) => window.__engineRef.fadeProbe(40, 0.011, n, { attach: a }), [N, attach]);
      t.diagnostic(`fade ${name} ${attach ? "attached" : "detached"} ${JSON.stringify(r)}`);
    }
    await close();
  });
}
