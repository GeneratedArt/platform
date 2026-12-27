// REL-606 (#97) part 2: admin by user id behind Cloudflare Access, the audit
// log, curator grants, handle retirement, and errors that keep provider text
// out of responses. Synthetic data only; no network.
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv, JWT_SECRET } from "./helpers/env.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { apiDir } from "./helpers/d1.mjs";

const worker = await loadWorker();
const jwt = await loadModule("src/auth/jwt.ts", "jwt");
const frozen = await loadModule("src/db/frozen.ts", "frozen");
const failure = await loadModule("src/projects/githubFailure.ts", "githubFailure");
const { parseAdminIds } = await loadModule("src/auth/admin.ts", "admin");
const { safeFetchMedia, checkUrl } = await loadModule("src/lib/safeFetch.ts", "safeFetch");

let restore;
before(() => (restore = installAccessFetch()));
after(() => restore());

let n = 0;
async function maker(env, handle) {
  const address = `0xf${String(++n).padStart(39, "0")}`;
  const { id } = env.DB.raw.prepare("INSERT INTO users (address, handle, created_at, updated_at) VALUES (?, ?, 1, 1) RETURNING id").get(address, handle);
  const { token } = await jwt.issueSession(JWT_SECRET, id, address);
  return { id, cookie: `ga_session=${token}` };
}
const access = () => asOperator("ops@example.test");

async function setup() {
  const env = makeEnv({ GITHUB_MOCK: "1", ...ACCESS_ENV });
  const admin = await maker(env, "admin-one");
  env.ADMIN_USER_IDS = ` ${admin.id} `;
  return { env, admin, call: caller(worker, env) };
}

test("admin follows the user id: a rename keeps access, and taking the old handle gives none", async () => {
  const { env, admin, call } = await setup();
  const other = await maker(env, "someone");
  assert.equal((await call("GET", "/v1/internal/stats", { cookie: admin.cookie, headers: access() })).status, 200);
  assert.equal((await call("PATCH", "/v1/me", { cookie: admin.cookie, body: { handle: "renamed" } })).status, 200);
  assert.equal((await call("GET", "/v1/internal/stats", { cookie: admin.cookie, headers: access() })).status, 200);
  // Even holding the handle itself, another account is not an admin.
  env.DB.raw.prepare("UPDATE users SET handle = 'admin-one' WHERE id = ?").run(other.id);
  const r = await call("GET", "/v1/internal/stats", { cookie: other.cookie, headers: access() });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "not_admin");
});

test("every internal admin route needs an Access assertion as well as the id, and is closed when unconfigured", async () => {
  const { env, admin, call } = await setup();
  const routes = [["GET", "/v1/internal/stats"], ["GET", "/v1/internal/_throw"], ["GET", "/v1/internal/audit"], ["POST", `/v1/internal/users/${admin.id}/curator`], ["POST", "/v1/internal/models/a-model/visibility"]];
  for (const [m, p] of routes) {
    const body = m === "POST" ? { is_curator: true, visibility: "public", reason: "long enough reason" } : undefined;
    for (const headers of [{}, asOperator("ops@example.test", { wrongKey: true }), asOperator("ops@example.test", { aud: "another-app" })]) {
      const r = await call(m, p, { cookie: admin.cookie, headers, body });
      assert.equal(r.status, 403, p);
      assert.equal(r.json.error, "access_required", p);
    }
    for (const unset of [{ ADMIN_USER_IDS: "" }, { CF_ACCESS_AUD: "" }, { CF_ACCESS_TEAM_DOMAIN: undefined }]) {
      const r = await caller(worker, { ...env, ...unset })(m, p, { cookie: admin.cookie, headers: access(), body });
      assert.equal(r.json.error, "admin_unconfigured", p);
    }
    assert.equal((await call(m, p, { headers: access(), body })).status, 401, p);
  }
  assert.equal(env.DB.q("SELECT COUNT(*) AS n FROM admin_audit")[0].n, 0);
});

test("ADMIN_USER_IDS accepts whole positive ids only", () => {
  assert.deepEqual(parseAdminIds("1, 22,x,0,-3,4.5,1e3,007, 9 "), [1, 22, 9]);
  assert.deepEqual(parseAdminIds(undefined), []);
});

test("curator: a reason is required; a grant flips the flag and writes one audit row", async () => {
  const { env, admin, call } = await setup();
  const target = await maker(env, "curator-to-be");
  const post = (body, id = target.id) => call("POST", `/v1/internal/users/${id}/curator`, { cookie: admin.cookie, headers: access(), body });
  const flag = () => env.DB.q("SELECT is_curator AS f FROM users WHERE handle = 'curator-to-be'")[0].f;
  const rows = () => env.DB.q("SELECT * FROM admin_audit ORDER BY id");

  for (const body of [{ is_curator: true }, { is_curator: true, reason: "short" }, { is_curator: true, reason: "x".repeat(501) }]) {
    const r = await post(body);
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "reason_required");
  }
  assert.equal((await post({ is_curator: 1, reason: "a valid reason" })).status, 400);
  assert.equal((await post({ is_curator: true, reason: "a valid reason" }, 999999)).status, 404);
  assert.equal(flag(), 0);
  assert.equal(rows().length, 0);

  const ok = await post({ is_curator: true, reason: "verified gallery steward" });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json, { user_id: target.id, is_curator: true });
  assert.equal(flag(), 1);
  const [row] = rows();
  assert.equal(rows().length, 1);
  assert.equal(row.actor_user_id, admin.id);
  assert.equal(row.target_id, String(target.id));
  assert.deepEqual([JSON.parse(row.before_json), JSON.parse(row.after_json)], [{ is_curator: 0 }, { is_curator: 1 }]);

  await post({ is_curator: false, reason: "stepped down today" });
  assert.equal(flag(), 0);
  const p1 = await call("GET", "/v1/internal/audit?limit=1", { cookie: admin.cookie, headers: access() });
  assert.equal(p1.json.rows[0].reason, "stepped down today");
  const p2 = await call("GET", `/v1/internal/audit?limit=1&cursor=${p1.json.next_cursor}`, { cookie: admin.cookie, headers: access() });
  assert.equal(p2.json.rows[0].reason, "verified gallery steward");
  assert.equal(p2.json.next_cursor, null);
  for (const q of ["limit=0", "limit=x", "cursor=-1", "cursor=1%20OR%201"]) {
    assert.equal((await call("GET", `/v1/internal/audit?${q}`, { cookie: admin.cookie, headers: access() })).status, 400, q);
  }
});

const MODEL = { title: "Synthetic model", kind: "code", provider: "anthropic" };
const listed = async (call) => (await call("GET", "/v1/models")).json.models.map((m) => m.slug);

test("models: a maker keeps one private or shares it by link, and cannot make it public, not even an admin's own session", async () => {
  const { env, admin, call } = await setup();
  const { cookie } = await maker(env, "model-maker");
  for (const who of [cookie, admin.cookie]) {
    const r = await call("POST", "/v1/models", { cookie: who, body: { ...MODEL, visibility: "public" } });
    assert.deepEqual([r.status, r.json.error], [403, "public_needs_review"]);
  }
  assert.equal(env.DB.q("SELECT COUNT(*) AS n FROM render_models")[0].n, 0, "nothing was made");

  const made = await call("POST", "/v1/models", { cookie, body: MODEL });
  assert.deepEqual([made.status, made.json.model.visibility], [201, "private"]);
  const path = `/v1/models/${made.json.model.slug}`;
  const patch = (visibility, more = {}) => call("PATCH", path, { cookie, body: { visibility, ...more } });
  const now = () => env.DB.q("SELECT title, visibility AS v FROM render_models")[0];
  for (const from of ["unlisted", "private", "unlisted"]) {
    assert.equal((await patch(from)).status, 200);
    assert.equal(now().v, from);
    const r = await patch("public", { title: "Other title" });
    assert.deepEqual([r.status, r.json.error], [403, "public_needs_review"]);
    assert.deepEqual({ ...now() }, { title: MODEL.title, v: from }, "nothing of a refused change is kept");
  }
  assert.deepEqual(await listed(call), []);

  // Public already, after a review: other fields can change, and the maker can take it out of the list.
  env.DB.raw.exec("UPDATE render_models SET visibility = 'public'");
  assert.equal((await patch("public", { title: "New title" })).status, 200);
  assert.deepEqual({ ...now() }, { title: "New title", v: "public" });
  assert.equal((await patch("unlisted")).status, 200);
  assert.equal((await patch("public")).status, 403, "and back only through a review");
});

test("models: an admin lists a model its maker shares by link, with a reason and one audit row; a private one stays private", async () => {
  const { env, admin, call } = await setup();
  const { cookie } = await maker(env, "model-maker");
  const slug = (await call("POST", "/v1/models", { cookie, body: MODEL })).json.model.slug;
  const set = (visibility, x = {}) => call("POST", `/v1/internal/models/${x.slug ?? slug}/visibility`, { cookie: x.cookie ?? admin.cookie, headers: x.headers ?? access(), body: { visibility, reason: x.reason ?? "reviewed: work, name and rights" } });
  const rows = () => env.DB.q("SELECT * FROM admin_audit ORDER BY id");

  for (const v of ["public", "unlisted"]) assert.deepEqual([(await set(v)).status, (await set(v)).json.error], [409, "model_private"], "only its maker opens a private model");
  await call("PATCH", `/v1/models/${slug}`, { cookie, body: { visibility: "unlisted" } });
  assert.deepEqual([(await set("public", { headers: {} })).json.error, (await set("public", { cookie })).json.error], ["access_required", "not_admin"]);
  assert.equal((await set("listed")).json.error, "invalid_visibility");
  assert.equal((await set("public", { reason: "short" })).json.error, "reason_required");
  assert.equal((await set("public", { slug: "no-such-model" })).status, 404);
  assert.equal(rows().length, 0);

  const ok = await set("public");
  assert.deepEqual([ok.status, ok.json], [200, { slug, visibility: "public" }]);
  assert.deepEqual(await listed(call), [slug]);
  assert.equal((await set("unlisted", { reason: "taken out at the maker's request" })).status, 200);
  assert.deepEqual(await listed(call), []);
  assert.deepEqual(rows().map((r) => [r.actor_user_id, r.action, r.target_kind, r.target_id, r.before_json, r.after_json]), [
    [admin.id, "model_visibility_set", "model", "1", '{"visibility":"unlisted"}', '{"visibility":"public"}'],
    [admin.id, "model_visibility_set", "model", "1", '{"visibility":"public"}', '{"visibility":"unlisted"}'],
  ]);
});

test("models: the studio takes a public model out while its maker saves it: it stays out, and the other field is saved", async () => {
  const { env, admin, call } = await setup();
  const { cookie } = await maker(env, "model-maker");
  const slug = (await call("POST", "/v1/models", { cookie, body: { ...MODEL, visibility: "unlisted" } })).json.model.slug;
  const set = (visibility) => call("POST", `/v1/internal/models/${slug}/visibility`, { cookie: admin.cookie, headers: access(), body: { visibility, reason: "reviewed: work, name and rights" } });
  assert.equal((await set("public")).status, 200);
  // Between the maker's read of the row and the write.
  const prepare = env.DB.prepare.bind(env.DB);
  let armed = true;
  env.DB.prepare = (sql) => {
    const s = prepare(sql);
    if (!armed || !/^\s*UPDATE render_models SET /.test(sql)) return s;
    armed = false;
    const bind = s.bind.bind(s);
    s.bind = (...a) => {
      const b = bind(...a), first = b.first.bind(b);
      b.first = async (...x) => { assert.equal((await set("unlisted")).status, 200); return first(...x); };
      return b;
    };
    return s;
  };
  const r = await call("PATCH", `/v1/models/${slug}`, { cookie, body: { title: "New title", visibility: "public" } });
  env.DB.prepare = prepare;
  assert.equal(armed, false, "the studio's change came in between");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual({ ...env.DB.q("SELECT title, visibility AS v FROM render_models")[0] }, { title: "New title", v: "unlisted" });
  assert.deepEqual(await listed(call), []);
});

test("admin_audit refuses UPDATE and DELETE; 0022 goes up, down and up again", async () => {
  const { env, admin, call } = await setup();
  await call("POST", `/v1/internal/users/${admin.id}/curator`, { cookie: admin.cookie, headers: access(), body: { is_curator: true, reason: "append-only check" } });
  assert.throws(() => env.DB.raw.exec("UPDATE admin_audit SET reason = 'changed'"), /append-only/);
  assert.throws(() => env.DB.raw.exec("DELETE FROM admin_audit"), /append-only/);

  const name = "0022_admin_audit_retired_handles";
  const up = readFileSync(join(apiDir, "migrations", `${name}.sql`), "utf8");
  const down = readFileSync(join(apiDir, "migrations", "down", `${name}.down.sql`), "utf8");
  const db = new DatabaseSync(":memory:");
  const schema = () => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY)");
  const start = schema();
  db.exec(up);
  const first = schema();
  db.exec(down);
  assert.deepEqual(schema(), start);
  db.exec(up);
  assert.deepEqual(schema(), first);
});

test("a vacated handle is held for 90 days, except for the person who gave it up", async () => {
  const { env, call } = await setup();
  const a = await maker(env, "first-name");
  const b = await maker(env, "other-name");
  const rename = (who, handle) => call("PATCH", "/v1/me", { cookie: who.cookie, body: { handle } });
  assert.equal((await rename(a, "second-name")).status, 200);
  const refused = await rename(b, "first-name");
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error, "handle_retired");

  assert.equal((await rename(a, "first-name")).status, 200, "the previous owner can go back");
  assert.deepEqual(env.DB.q("SELECT handle FROM retired_handles").map((r) => r.handle), ["second-name"]);

  assert.equal((await rename(a, "third-name")).status, 200);
  env.DB.raw.exec("UPDATE retired_handles SET retired_at = retired_at - 90 * 86400 - 1");
  assert.equal((await rename(b, "first-name")).status, 200, "free after 90 days");
  assert.equal(env.DB.q("SELECT COUNT(*) AS n FROM retired_handles WHERE handle = 'first-name'")[0].n, 0);
});

test("provider text stays out of responses", async () => {
  const SECRET = "org-internal token scope missing; run wrangler secret put";
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  try {
    for (const [status, want] of [[401, 502], [403, 502], [422, 502], [500, 502], [404, 404], [409, 409], [503, 503]]) {
      const got = failure.githubFailure({ get: () => "req-1", json: (b, s) => ({ b, s }) }, "event", { status, message: `github_put_file_failed:${status}`, detail: SECRET });
      assert.deepEqual(got, { b: { error: "github_put_file_failed" }, s: want });
    }
  } finally {
    console.error = orig;
  }
  assert.ok(logged.length === 7 && logged.every((l) => l.includes("org-internal token scope missing")), "the log keeps it");

  const row = (pin_errors) => frozen.publicFrozen({ id: 1, pin_errors, cid: "c", cid_w3s: null, cid_pinata: null }).pin_errors;
  assert.deepEqual(row(JSON.stringify({ w3s: `Error: w3s_401:${SECRET}` })), { w3s: "failed" });
  assert.deepEqual(row(SECRET), { pinning: "failed" });
  assert.equal(row(null), null);
});

test("retry-pin is limited like freeze", async () => {
  const { call, admin } = await setup();
  let last;
  for (let i = 0; i < 11; i++) last = await call("POST", "/v1/projects/424242/frozen/1/retry-pin", { cookie: admin.cookie });
  assert.equal(last.status, 429);
});

test("URL import: names that spell out an address are blocked, and a broken redirect is reported", async () => {
  for (const h of ["127.0.0.1.nip.io", "10-0-0-1.sslip.io", "app.localtest.me", "lvh.me"]) {
    assert.deepEqual(checkUrl(`https://${h}/x.png`), { ok: false, status: "blocked_host" }, h);
  }
  assert.equal(checkUrl("https://notnip.io/x.png").ok, true);
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: "https://[" } });
  try {
    assert.deepEqual(await safeFetchMedia("https://media.example/x.png", { caps: { "image/png": 10 } }), { ok: false, status: "invalid_url" });
  } finally {
    globalThis.fetch = orig;
  }
});

test("grant_curator.sh needs an actor and a safe reason, and its SQL writes the audit row", async () => {
  const { env, admin } = await setup();
  await maker(env, "script-target");
  // A stub npx records the SQL instead of calling wrangler.
  const dir = mkdtempSync(join(tmpdir(), "ga-npx-"));
  writeFileSync(join(dir, "npx"), `#!/usr/bin/env bash\nprintf '%s\\n' "\${@: -1}" >> "${dir}/sql"\n`);
  chmodSync(join(dir, "npx"), 0o755);
  const run = (...args) => spawnSync("bash", [join(apiDir, "scripts", "grant_curator.sh"), "script-target", ...args], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  assert.equal(run().status, 1);
  assert.equal(run("--actor", "1 OR 1", "--reason", "a valid reason").status, 1);
  assert.equal(run("--actor", "1", "--reason", "it's '); DROP TABLE users; --").status, 1);
  const ok = run("--actor", String(admin.id), "--reason", "Verified steward, see #97");
  assert.equal(ok.status, 0, ok.stderr);
  env.DB.raw.exec(readFileSync(join(dir, "sql"), "utf8").split("\n")[0]);
  assert.equal(env.DB.q("SELECT is_curator AS f FROM users WHERE handle = 'script-target'")[0].f, 1);
  assert.equal(env.DB.q("SELECT reason FROM admin_audit")[0].reason, "Verified steward, see #97");
});
