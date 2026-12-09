// Run evidence for Slice A (REL-608a #69). Each spec run appends one line to
// e2e/artifacts/slice-a/evidence.jsonl (uploaded by CI, not committed) saying
// which project ran, against what (mock clients or real sandboxes), and the
// outcome. Off-site request logs are written in the capture format of
// workers/api/test/leak/scan.mjs so REL-510b (#82) can scan them.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execSync } from "node:child_process";

export const ARTIFACTS = resolve(new URL("../../", import.meta.url).pathname, "e2e", "artifacts", "slice-a");

function commit() {
  try {
    return process.env.GITHUB_SHA || execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "unknown";
  }
}

/**
 * mode: "mock" (API answered by the harness or local fakes) or "sandbox"
 * (real payment and supplier sandboxes in staging). Never "production".
 */
export function record({ spec, project, mode, status, ms, notes = [] }) {
  if (!["mock", "sandbox"].includes(mode)) throw new Error(`evidence mode must be mock or sandbox, got ${mode}`);
  mkdirSync(ARTIFACTS, { recursive: true });
  const line = { at: new Date().toISOString(), commit: commit(), run: process.env.GITHUB_RUN_ID || "local", spec, project, mode, status, ms, notes };
  appendFileSync(join(ARTIFACTS, "evidence.jsonl"), JSON.stringify(line) + "\n");
  return line;
}

export function writeCapture(name, requests) {
  const dir = join(ARTIFACTS, "captures");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.http_out.jsonl`), requests.map((r) => JSON.stringify(r)).join("\n") + (requests.length ? "\n" : ""));
}
