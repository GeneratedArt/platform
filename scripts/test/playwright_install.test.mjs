// #24: the shared browser installer gives every attempt a time limit, so one
// crawling apt mirror cannot use up the job, and fails by name at the end.
// sudo, dpkg and playwright are stand-ins; nothing is installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const script = join(root, ".github/scripts/playwright-install.sh");
const AZURE = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n";
const ARCHIVE = "https://archive.ubuntu.com/ubuntu/\tpriority:2\n";

function run(playwright, { mirrors = AZURE + ARCHIVE, args = ["chromium", "webkit"] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pw-install-"));
  const exe = (path, body) => { writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`); chmodSync(path, 0o755); };
  try {
    mkdirSync(join(dir, "bin")); mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    exe(join(dir, "bin/sudo"), 'exec "$@"');
    exe(join(dir, "bin/dpkg"), 'echo "dpkg $*" >> "$LOG"');
    exe(join(dir, "node_modules/.bin/playwright"), `echo "$*" >> "$LOG"; n=$(grep -c "^$1 " "$LOG")\n${playwright}`);
    writeFileSync(join(dir, "mirrors"), mirrors); writeFileSync(join(dir, "log"), "");
    const r = spawnSync("bash", [script, ...args], {
      cwd: dir, encoding: "utf8", timeout: 30_000,
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, LOG: join(dir, "log"),
        PW_DEPS_TIMEOUT: "1", PW_BROWSER_TIMEOUT: "1", PW_RETRY_PAUSE: "0", PW_APT_MIRRORS: join(dir, "mirrors") },
    });
    return { status: r.status, out: r.stdout + r.stderr, log: readFileSync(join(dir, "log"), "utf8").trim().split("\n"), mirrors: readFileSync(join(dir, "mirrors"), "utf8") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a healthy runner: one attempt each, packages first, mirrors untouched", () => {
  const r = run("exit 0");
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.log, ["install-deps chromium webkit", "install chromium webkit"]);
  assert.equal(r.mirrors, AZURE + ARCHIVE);
});

test("a crawling mirror is cut off, and the retry runs without it", () => {
  const r = run('if [ "$1" = install-deps ] && [ "$n" = 1 ]; then sleep 20; fi; exit 0');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /attempt 1 of 3 failed \(stopped after 1s\)/);
  assert.deepEqual(r.log, ["install-deps chromium webkit", "dpkg --configure -a", "install-deps chromium webkit", "install chromium webkit"]);
  assert.equal(r.mirrors, ARCHIVE);
});

test("the only mirror is never removed", () => {
  const r = run('[ "$1" = install-deps ] && [ "$n" = 1 ] && exit 100; exit 0', { mirrors: AZURE });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.mirrors, AZURE);
});

test("packages that never install fail by name, and no browser is fetched", () => {
  const r = run('[ "$1" = install-deps ] && exit 100; exit 0');
  assert.equal(r.status, 1);
  assert.match(r.out, /::error::system packages for chromium webkit could not be installed in 3 attempts/);
  assert.equal(r.log.filter((l) => l.startsWith("install-deps")).length, 3);
  assert.ok(!r.log.some((l) => l.startsWith("install ")));
});

test("a browser that never downloads fails by name", () => {
  const r = run('[ "$1" = install ] && exit 1; exit 0');
  assert.equal(r.status, 1);
  assert.match(r.out, /::error::chromium webkit could not be downloaded in 3 attempts/);
});

test("no browser named is an error", () => assert.equal(run("exit 0", { args: [] }).status, 2));

test("no workflow installs browsers with an unbounded --with-deps", () => {
  for (const dir of [".github/workflows", ".github/scripts"]) {
    for (const f of readdirSync(join(root, dir))) {
      const lines = readFileSync(join(root, dir, f), "utf8").split("\n").filter((l) => !l.trim().startsWith("#"));
      assert.ok(!lines.some((l) => /playwright install\b/.test(l)), `${dir}/${f}: use .github/scripts/playwright-install.sh`);
    }
  }
});
