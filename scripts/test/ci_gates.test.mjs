// REL-003 (GeneratedArt/platform#24): the CI gates fail for the right reasons.
// Each case builds a throwaway tree in a temp dir; nothing touches the repo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { crawl, parseAllow, extractLinks, isInternal } from "../link_crawl.mjs";
import { checkFixtures } from "../check_fixtures.mjs";
import { checkMigrations, writeChecksums } from "../check_migrations.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

// ---- link crawl -----------------------------------------------------------
function site() {
  const d = tmp("ga-site-");
  write(d, "index.html", `<a href="/about/">a</a><a href="/blog">b</a><img src="/img/x.png"><a href="https://x.example/">e</a><a href="mailto:a@b">m</a><a href="#top">t</a><script>var u="/nope/"</script>`);
  write(d, "about/index.html", `<a href="../">up</a><a href="team.html">t</a>`);
  write(d, "about/team.html", "ok");
  write(d, "blog.html", "ok");
  write(d, "img/x.png", "png");
  write(d, "404.html", "nf");
  return d;
}

test("link crawl: a clean site passes; script strings and externals are ignored", () => {
  const r = crawl(site());
  assert.deepEqual(r.broken, []);
  assert.equal(r.checked, 5);
});

test("link crawl: a link to /no-such-page/ fails", () => {
  const d = site();
  write(d, "about/index.html", `<a href="/no-such-page/">x</a>`);
  const r = crawl(d);
  assert.deepEqual(r.broken, [{ page: "/about/index.html", link: "/no-such-page/" }]);
  const cli = spawnSync(process.execPath, [join(repo, "scripts", "link_crawl.mjs"), d, "--allow", join(d, "none.txt")], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /BROKEN {2}\/about\/index.html -> \/no-such-page\//);
});

test("link crawl: allow-list entries must cite REL-601 (#95) and go stale when fixed", () => {
  assert.equal(parseAllow("/x/  # REL-601 (#95) orphan route").errors.length, 0);
  assert.equal(parseAllow("/x/  # someday").errors.length, 1);
  const d = site();
  write(d, "about/index.html", `<a href="/gone/">x</a>`);
  const { entries } = parseAllow("/gone/  # REL-601 (#95) known orphan\n/fixed/  # REL-601 (#95) was broken");
  const r = crawl(d, entries);
  assert.deepEqual(r.broken, []);
  assert.deepEqual(r.unusedAllow, ["/fixed/"]);
});

test("link crawl: the committed allow-list is well formed", () => {
  const { errors } = parseAllow(readFileSync(join(repo, "scripts", "link_crawl.allow.txt"), "utf8"));
  assert.deepEqual(errors, []);
});

test("link crawl helpers", () => {
  assert.deepEqual(extractLinks(`<img srcset="/a.png 1x, /b.png 2x"><a href='/c/'>`), ["/c/", "/a.png", "/b.png"]);
  for (const u of ["//cdn.example/x", "https://a", "mailto:x", "data:x", "#f", "/{{ site.x }}/"]) assert.equal(isInternal(u), false, u);
  assert.equal(isInternal("/make/"), true);
});

// ---- fixture guard --------------------------------------------------------
function gitRepo() {
  const d = tmp("ga-fx-");
  execFileSync("git", ["init", "-q"], { cwd: d });
  return d;
}
const add = (d) => execFileSync("git", ["add", "-A"], { cwd: d });
const sha = (t) => createHash("sha256").update(t).digest("hex");

test("fixture guard: generator sources pass; an unlisted data file fails", () => {
  const d = gitRepo();
  write(d, "workers/api/test/fixtures/signals/generate.mjs", "export {}");
  add(d);
  assert.deepEqual(checkFixtures(d).problems, []);
  write(d, "workers/api/test/fixtures/signals/hr.json", "[]");
  add(d);
  assert.match(checkFixtures(d).problems[0], /not listed in .*MANIFEST\.json/);
});

test("fixture guard: manifest sha mismatch fails; matching synthetic row passes", () => {
  const d = gitRepo();
  write(d, "t/fixtures/hr.json", "[1,2,3]");
  write(d, "t/fixtures/MANIFEST.json", JSON.stringify([{ file: "hr.json", generator: "gen.mjs", seed: 1, sha256: sha("[9]"), synthetic: true }]));
  add(d);
  assert.match(checkFixtures(d).problems.join(), /does not match manifest/);
  write(d, "t/fixtures/MANIFEST.json", JSON.stringify([{ file: "hr.json", generator: "gen.mjs", seed: 1, sha256: sha("[1,2,3]"), synthetic: true }]));
  add(d);
  assert.deepEqual(checkFixtures(d).problems, []);
});

test("fixture guard: regenerating from the seed must reproduce the committed file", () => {
  const d = gitRepo();
  write(d, "t/fixtures/gen.mjs", `process.stdout.write(JSON.stringify({seed: Number(process.argv[2])}))`);
  write(d, "t/fixtures/a.json", JSON.stringify({ seed: 7 }));
  write(d, "t/fixtures/MANIFEST.json", JSON.stringify([{ file: "a.json", generator: "gen.mjs", seed: 7, sha256: sha(JSON.stringify({ seed: 7 })), synthetic: true, regenerate: "t/fixtures/gen.mjs", args: ["7"] }]));
  add(d);
  assert.deepEqual(checkFixtures(d).problems, []);
  write(d, "t/fixtures/MANIFEST.json", JSON.stringify([{ file: "a.json", generator: "gen.mjs", seed: 7, sha256: sha(JSON.stringify({ seed: 7 })), synthetic: true, regenerate: "t/fixtures/gen.mjs", args: ["8"] }]));
  add(d);
  assert.match(checkFixtures(d).problems.join(), /does not reproduce/);
});

test("fixture guard: export.xml and .fit are refused even with a manifest", () => {
  const d = gitRepo();
  write(d, "x/fixtures/export.xml", "<HealthData/>");
  write(d, "x/fixtures/ride.fit", "bin");
  add(d);
  const p = checkFixtures(d).problems;
  assert.equal(p.length, 2);
  assert.ok(p.every((x) => /looks like a real export/.test(x)));
});

test("fixture guard: the repository itself is clean", () => {
  assert.deepEqual(checkFixtures(repo).problems, []);
});

// ---- migration gate -------------------------------------------------------
function migTree() {
  const d = tmp("ga-mig-");
  cpSync(join(repo, "workers/api/migrations"), join(d, "workers/api/migrations"), { recursive: true });
  cpSync(join(repo, "workers/api/migrations-consumer"), join(d, "workers/api/migrations-consumer"), { recursive: true });
  cpSync(join(repo, "workers/api/migrations.sha256"), join(d, "workers/api/migrations.sha256"));
  return d;
}

test("migration gate: the repository passes", () => {
  assert.deepEqual(checkMigrations(repo).problems, []);
});

test("migration gate: editing a frozen migration fails", () => {
  const d = migTree();
  const f = join(d, "workers/api/migrations/0005_project_mint_state.sql");
  writeFileSync(f, readFileSync(f, "utf8") + "\n-- edit\n");
  assert.match(checkMigrations(d).problems.join(), /0005_project_mint_state\.sql: edited/);
});

test("migration gate: a consumer migration without its down file fails", () => {
  const d = migTree();
  write(d, "workers/api/migrations-consumer/0099_x.sql", "CREATE TABLE x (id INTEGER);");
  assert.match(checkMigrations(d).problems.join(), /0099_x\.sql: lacks down\/0099_x\.down\.sql/);
  write(d, "workers/api/migrations-consumer/down/0099_x.down.sql", "DROP TABLE x;");
  assert.deepEqual(checkMigrations(d).problems, []);
});

test("migration gate: a new maker migration needs a down file and a checksum", () => {
  const d = migTree();
  write(d, "workers/api/migrations/0022_new.sql", "CREATE TABLE n (id INTEGER);");
  const p = checkMigrations(d).problems.join();
  assert.match(p, /0022_new\.sql: new migration lacks down/);
  assert.match(p, /0022_new\.sql: not in migrations\.sha256/);
  write(d, "workers/api/migrations/down/0022_new.down.sql", "DROP TABLE n;");
  writeChecksums(d);
  assert.deepEqual(checkMigrations(d).problems, []);
});

test("migration gate: duplicate consumer numbers fail", () => {
  const d = migTree();
  write(d, "workers/api/migrations-consumer/0001_other.sql", "SELECT 1;");
  write(d, "workers/api/migrations-consumer/down/0001_other.down.sql", "SELECT 1;");
  assert.match(checkMigrations(d).problems.join(), /number 0001 used twice/);
});
