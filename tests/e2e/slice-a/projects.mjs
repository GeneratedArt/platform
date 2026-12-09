// Slice A acceptance projects (REL-608a, GeneratedArt/platform#69): Chromium
// and WebKit, each at 1440x900, 390x844 with touch and 320x568 with touch.
// An engine whose browser is not installed is reported as skipped with the
// reason, never silently dropped: CI installs both.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { PROD_HOST } from "../lib/harness.mjs";

const require = createRequire(import.meta.url);
const pw = require("playwright");

export const SIZES = [
  { id: "1440", viewport: { width: 1440, height: 900 }, hasTouch: false },
  { id: "390", viewport: { width: 390, height: 844 }, hasTouch: true },
  { id: "320", viewport: { width: 320, height: 568 }, hasTouch: true },
];
export const ENGINES = ["chromium", "webkit"];

export const PROJECTS = ENGINES.flatMap((engine) => SIZES.map((s) => ({ name: `${engine}-${s.id}`, engine, ...s })));

/** null when the engine can run here, else the reason it cannot. */
export function engineUnavailable(engine) {
  const only = process.env.SLICE_A_ENGINES;
  if (only && !only.split(",").includes(engine)) return `SLICE_A_ENGINES=${only}`;
  try {
    const path = pw[engine].executablePath();
    return existsSync(path) ? null : `${engine} not installed (npx playwright install --with-deps ${engine})`;
  } catch (e) {
    return `${engine} unavailable: ${e.message.split("\n")[0]}`;
  }
}

export async function launchEngine(engine) {
  if (engine === "chromium") return pw.chromium.launch({ args: [`--host-resolver-rules=MAP ${PROD_HOST} 127.0.0.1`] });
  return pw[engine].launch();
}
