import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

export const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** Run the given axe rules in the page and return "target — message" lines. */
export async function axeViolations(page, rules) {
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: axeSource });
  return page.evaluate((values) => window.axe.run({ exclude: [["canvas"]] }, { runOnly: { type: "rule", values } })
    .then((r) => r.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" ")} — ${n.any.concat(n.all).map((a) => a.message).join("; ")}`))), rules);
}
