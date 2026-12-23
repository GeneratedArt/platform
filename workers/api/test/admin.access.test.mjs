// REL-509 (#76): operator identity through Cloudflare Access, D1 roles,
// the append-only audit log and role grant/revoke. Test Access signer.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, beforeEach, after } from "node:test";
import { captureLogs, seedMember } from "./helpers/env.mjs";
import { makeEnv } from "./helpers/env.mjs";
import { caller } from "./helpers/app.mjs";
import { commerceDb, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";
import { ACCESS_ENV, asOperator, installAccessFetch } from "./helpers/access.mjs";
import { grantRoleSql } from "../scripts/grant_role.mjs";
import { insideWindow } from "./helpers/clock.mjs";

const W = await loadCommerceWorker();
const restore = installAccessFetch();
after(restore);
beforeEach(() => W.resetAccessKeyCache());

function setup(over = {}) {
  const db = commerceDb();
  const env = makeEnv({ CONSUMER_DB: db, ...ACCESS_ENV, ...over });
  const call = caller(W.default, env);
  return { db, env, call };
}
// Bootstrap a role the way an operator would: the grant script's SQL.
function bootstrap(db, email, role) {
  db.raw.exec(grantRoleSql({ email, role, reason: "bootstrap for the test suite" }));
}
let keyN = 0;
const key = () => `adm-${++keyN}-0123456789abcdef`;
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

test("no operator → one identical 404: no token, bad signature, wrong audience, expired, alg none, no identity, no role, workbench off", async () => {
  const t = setup();
  seedMember(t.db, "member@example.test");
  const admin = seedMember(t.db, "admin@example.test");
  bootstrap(t.db, "admin@example.test", "admin");
  const off = setup({ ADMIN_WORKBENCH_ENABLED: undefined });
  seedMember(off.db, "admin@example.test");
  bootstrap(off.db, "admin@example.test", "admin");
  const cases = [
    [t, {}],
    [t, asOperator("admin@example.test", { wrongKey: true })],
    [t, asOperator("admin@example.test", { aud: "someone-else" })],
    [t, asOperator("admin@example.test", { exp: Math.floor(Date.now() / 1000) - 3600 })],
    [t, asOperator("admin@example.test", { iss: "https://evil.cloudflareaccess.com" })],
    [t, asOperator("admin@example.test", { alg: "none" })],
    [t, asOperator("nobody@example.test")],
    [t, asOperator("member@example.test")],
    [off, asOperator("admin@example.test")],
  ];
  const bodies = new Set();
  for (const [s, headers] of cases) {
    const r = await quiet(() => s.call("GET", "/v1/admin/me", { headers, origin: null }));
    assert.equal(r.status, 404);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const { request_id: _r, ...rest } = r.json;
    bodies.add(JSON.stringify(rest));
  }
  assert.deepEqual([...bodies], [JSON.stringify({ error: "not_found" })]);
  // The admin itself gets in.
  const ok = await t.call("GET", "/v1/admin/me", { headers: asOperator("admin@example.test"), origin: null });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.account_id, admin);
  assert.deepEqual(ok.json.roles, ["admin"]);
  assert.ok(ok.json.allowed_actions.includes("refund"));
});

test("grant script: one role row whose grant_audit_id is an audit row; unknown email and a repeat write nothing", () => {
  const t = setup();
  const acct = seedMember(t.db, "ops@example.test");
  bootstrap(t.db, "ops@example.test", "support");
  const roles = t.db.q("SELECT * FROM roles");
  assert.equal(roles.length, 1);
  assert.equal(roles[0].account_id, acct);
  assert.equal(roles[0].granted_by, "bootstrap");
  const aud = t.db.q("SELECT * FROM audit_log WHERE id = ?", roles[0].grant_audit_id);
  assert.equal(aud.length, 1);
  assert.equal(aud[0].actor_role, "bootstrap");
  assert.ok(!JSON.stringify(aud).includes("ops@example.test"), "no email in the audit row");
  bootstrap(t.db, "ops@example.test", "support");
  bootstrap(t.db, "ghost@example.test", "admin");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM roles")[0].n, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM audit_log")[0].n, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM roles r WHERE NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.id = r.grant_audit_id)")[0].n, 0);
  assert.throws(() => grantRoleSql({ email: "x'; DROP TABLE roles; --@e.co", role: "admin", reason: "a valid reason here" }));
  assert.throws(() => grantRoleSql({ email: "a@b.co", role: "admin", reason: "it's quoted" }));
});

test("GET /v1/admin/orders: no token, an email without identity and a member without a role get raw 404 bodies identical but for the request_id", async () => {
  const t = setup();
  seedMember(t.db, "member@example.test");
  seedMember(t.db, "admin@example.test");
  bootstrap(t.db, "admin@example.test", "admin");
  const get = (headers) => quiet(() => t.call("GET", "/v1/admin/orders", { headers, origin: null }));
  const raw = [];
  for (const headers of [{}, asOperator("nobody@example.test"), asOperator("member@example.test")]) {
    const r = await get(headers);
    assert.equal(r.status, 404);
    // The app puts a fresh request_id in every 404 body; only its value is
    // masked, every other byte is compared.
    const text = r.text.replace(/"request_id":"[0-9a-f-]{36}"/, '"request_id":"-"');
    raw.push([text, r.text.length, r.headers.get("content-type"), r.headers.get("content-length"), r.headers.get("cache-control")]);
  }
  assert.equal(raw[0][0], '{"error":"not_found","request_id":"-"}');
  assert.deepEqual(raw[1], raw[0]);
  assert.deepEqual(raw[2], raw[0]);
  assert.equal((await get(asOperator("admin@example.test"))).status, 200, "the same route answers an operator");
});

test("scripts/grant_role.sh --dry-run: its printed SQL leaves a role whose grant_audit_id is an existing audit row; no role lacks one", async () => {
  const t = setup();
  const acct = seedMember(t.db, "ops@example.test");
  const script = fileURLToPath(new URL("../scripts/grant_role.sh", import.meta.url));
  const sh = (...args) => execFileSync("bash", [script, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const args = ["--email", "ops@example.test", "--role", "support", "--reason", "first operator for the test", "--dry-run"];
  assert.throws(() => sh(...args), /--env staging\|production is required/);
  t.db.raw.exec(sh("--env", "staging", ...args));
  const orphans = () => t.db.q("SELECT id FROM roles r WHERE NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.id = r.grant_audit_id AND a.target_kind = 'role' AND a.target_id = r.id)");
  const roles = t.db.q("SELECT * FROM roles");
  assert.equal(roles.length, 1);
  assert.equal(roles[0].account_id, acct);
  const [a] = t.db.q("SELECT * FROM audit_log WHERE id = ?", roles[0].grant_audit_id);
  assert.deepEqual([a.action, a.target_id, a.outcome, a.reason], ["role_grant", roles[0].id, "applied", "first operator for the test"]);
  assert.deepEqual(orphans(), []);
  assert.throws(() => t.db.raw.prepare("INSERT INTO roles (id, account_id, role, granted_by, granted_at) VALUES ('rol_x', ?, 'admin', 'bootstrap', 1)").run(acct), /NOT NULL/);
  // The granted role works, and one granted through the API is audited too.
  t.db.raw.exec(sh("--env", "staging", ...args.with(3, "admin")));
  seedMember(t.db, "helper@example.test");
  const g = await quiet(() => t.call("POST", "/v1/admin/roles", { headers: asOperator("ops@example.test"), body: { email: "helper@example.test", role: "support", op: "grant", reason: "covers weekend support", idempotency_key: key() } }));
  assert.equal(g.status, 200, g.text);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM roles")[0].n, 3);
  assert.deepEqual(orphans(), []);
});

test("audit_log is append-only: UPDATE and DELETE abort", () => {
  const t = setup();
  seedMember(t.db, "ops@example.test");
  bootstrap(t.db, "ops@example.test", "admin");
  assert.throws(() => t.db.raw.prepare("UPDATE audit_log SET reason = 'x'").run(), /append_only/);
  assert.throws(() => t.db.raw.prepare("DELETE FROM audit_log").run(), /append_only/);
});

test("roles: admin grants support; support is refused (403 + denied row); revoke applies on the next request; last admin 409; replay; validation", async () => {
  const t = setup();
  seedMember(t.db, "admin@example.test");
  seedMember(t.db, "helper@example.test");
  bootstrap(t.db, "admin@example.test", "admin");
  const A = asOperator("admin@example.test");
  const S = () => asOperator("helper@example.test");
  const post = (headers, body) => quiet(() => t.call("POST", "/v1/admin/roles", { headers, body }));

  const k = key();
  const g = await post(A, { email: "helper@example.test", role: "support", op: "grant", reason: "covers weekend support", idempotency_key: k });
  assert.equal(g.status, 200, g.text);
  assert.equal(g.json.state, "active");
  const replay = await post(A, { email: "helper@example.test", role: "support", op: "grant", reason: "covers weekend support", idempotency_key: k });
  assert.equal(replay.json.audit_id, g.json.audit_id);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM roles WHERE revoked_at IS NULL")[0].n, 2);

  const me = await t.call("GET", "/v1/admin/me", { headers: S(), origin: null });
  assert.equal(me.status, 200);
  assert.deepEqual(me.json.roles, ["support"]);
  assert.ok(!me.json.allowed_actions.includes("refund"));
  assert.ok(me.json.allowed_actions.includes("resend_mail"));

  const forbidden = await post(S(), { email: "helper@example.test", role: "admin", op: "grant", reason: "promote myself please", idempotency_key: key() });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.error, "role_forbidden");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM audit_log WHERE outcome = 'denied'")[0].n, 1);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM roles WHERE role = 'admin'")[0].n, 1);

  assert.equal((await post(A, { email: "helper@example.test", role: "support", op: "revoke", reason: "short", idempotency_key: key() })).json.error, "reason_required");
  assert.equal((await post(A, { email: "ghost@example.test", role: "support", op: "grant", reason: "nobody by that email", idempotency_key: key() })).json.error, "unknown_identity");
  const bad = await post(A, { email: "helper@example.test", role: "owner", op: "grant", reason: "not a real role here", idempotency_key: key() });
  assert.equal(bad.status, 422);

  const rv = await post(A, { email: "helper@example.test", role: "support", op: "revoke", reason: "weekend cover ended", idempotency_key: key() });
  assert.equal(rv.status, 200, rv.text);
  assert.equal(rv.json.state, "revoked");
  const after = await quiet(() => t.call("GET", "/v1/admin/me", { headers: S(), origin: null }));
  assert.equal(after.status, 404);

  const last = await post(A, { email: "admin@example.test", role: "admin", op: "revoke", reason: "trying to lock us out", idempotency_key: key() });
  assert.equal(last.status, 409);
  assert.equal(last.json.error, "last_admin");
  assert.equal(t.db.q("SELECT COUNT(*) n FROM roles WHERE role = 'admin' AND revoked_at IS NULL")[0].n, 1);
  // Every applied change has exactly one audit row; nothing carries an email.
  const audit = t.db.q("SELECT * FROM audit_log");
  assert.ok(!JSON.stringify(audit).includes("@example.test"));
  for (const r of t.db.q("SELECT * FROM roles")) assert.ok(audit.some((a) => a.id === r.grant_audit_id));

  // Origin check on the mutating route.
  const x = await quiet(() => t.call("POST", "/v1/admin/roles", { headers: A, origin: "https://evil.example", body: { email: "helper@example.test", role: "support", op: "grant", reason: "cross-site attempt", idempotency_key: key() } }));
  assert.equal(x.status, 403);
});

const accessLine = (lines, route) => lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((l) => l?.msg === "access" && l.route === route);

test("access lines name the operator by account id, also when the role is refused; never for anyone else", async () => {
  const t = setup();
  const support = seedMember(t.db, "support@example.test");
  bootstrap(t.db, "support@example.test", "support");
  seedMember(t.db, "member@example.test");
  const line = async (path, route, headers) => {
    const { result, lines } = await captureLogs(() => t.call("GET", path, { headers, origin: null }));
    assert.ok(!lines.join("\n").includes("example.test"), "no email in the log");
    return [result.status, accessLine(lines, route)];
  };
  const S = asOperator("support@example.test");
  const id = t.db.q("SELECT account_id FROM roles")[0].account_id;
  let [status, l] = await line("/v1/admin/me", "/v1/admin/me", S);
  assert.deepEqual([status, l.operator_id, l.user_id], [200, id, null]);
  [status, l] = await line("/v1/admin/audit", "/v1/admin/audit", S);
  assert.deepEqual([status, l.operator_id], [403, id]);
  for (const h of [{}, asOperator("member@example.test")]) {
    [status, l] = await line("/v1/admin/me", "/v1/admin/me", h);
    assert.deepEqual([status, "operator_id" in l], [404, false]);
  }
  assert.ok(support);
});

test("an operator is limited per minute over all workbench routes; another operator is not affected", () => insideWindow(async () => {
  const t = setup();
  for (const [e, r] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, e);
    bootstrap(t.db, e, r);
  }
  const get = (email, path) => quiet(() => t.call("GET", path, { headers: asOperator(email), origin: null }));
  const paths = ["/v1/admin/me", "/v1/admin/orders", "/v1/admin/audit"];
  for (let i = 0; i < 120; i++) assert.equal((await get("admin@example.test", paths[i % 3])).status, 200, `call ${i + 1}`);
  const over = await get("admin@example.test", "/v1/admin/orders");
  assert.deepEqual([over.status, over.json.error, over.headers.get("cache-control")], [429, "rate_limited", "no-store"]);
  assert.ok(Number(over.headers.get("retry-after")) > 0);
  assert.equal((await get("support@example.test", "/v1/admin/me")).status, 200);
}));
