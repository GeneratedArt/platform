// The Worker as it was on main before the cart (#352), for the tests about an
// order written by the old Worker after migration 0051. Pinned to one commit,
// so the result does not change when main moves.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { apiDir } from "../../helpers/d1.mjs";

export const OLD_MAIN = "cdfdd3a63cc583d93894194c13834112e46e0f6f";

/** Unpacks workers/api at OLD_MAIN into a temporary folder and returns its path. */
export function unpackOldWorker() {
  const dir = mkdtempSync(join(tmpdir(), "ga-old-worker-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: apiDir, encoding: "utf8" }).trim();
  let tar;
  try {
    tar = execFileSync("git", ["archive", OLD_MAIN, "workers/api"], { cwd: root, maxBuffer: 1 << 28 });
  } catch {
    throw new Error(`Commit ${OLD_MAIN} is missing here. Run: git fetch origin ${OLD_MAIN}`);
  }
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  const old = join(dir, "workers/api");
  if (!existsSync(join(old, "node_modules"))) symlinkSync(join(apiDir, "node_modules"), join(old, "node_modules"));
  return old;
}
