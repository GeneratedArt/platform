#!/usr/bin/env node
// REL-509 (#76): bootstrap grant of an operator role. One SQL file, run by
// `wrangler d1 execute --file` as one batch: the audit row and the role row
// are written together, and neither is written when the email has no
// verified identity or the role is already active.
//
//   node scripts/grant_role.mjs --env staging --email ops@example.test --role admin --reason "first admin for staging"
//   add --remote to run against the remote database; --dry-run prints the SQL.
// There is no default environment: --env is required (unlike
// grant_curator.sh, which once resolved the placeholder database).

import { randomBytes } from "node:crypto";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const EMAIL_RE = /^[a-z0-9._+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$/;
const REASON_RE = /^[A-Za-z0-9 .,:;()#/_-]{10,500}$/;

export function grantRoleSql({ email, role, reason, now = Math.floor(Date.now() / 1000), auditId = "aud_" + randomBytes(16).toString("hex"), roleId = "rol_" + randomBytes(12).toString("hex") }) {
  const e = String(email).trim().toLowerCase();
  if (!EMAIL_RE.test(e)) throw new Error("invalid email");
  if (role !== "admin" && role !== "support") throw new Error("role must be admin or support");
  if (!REASON_RE.test(reason)) throw new Error("reason: 10-500 chars of letters, digits, spaces and .,:;()#/_-");
  if (!/^aud_[0-9a-f]{32}$/.test(auditId) || !/^rol_[0-9a-f]{24}$/.test(roleId) || !Number.isInteger(now)) throw new Error("bad ids");
  const ident = `SELECT account_id FROM identities WHERE type = 'email' AND subject = '${e}' AND verified_at IS NOT NULL`;
  const notActive = `NOT EXISTS (SELECT 1 FROM roles WHERE role = '${role}' AND revoked_at IS NULL AND account_id = (${ident}))`;
  return [
    `INSERT INTO audit_log (id, at, actor_account_id, actor_role, action, target_kind, target_id, reason, before_json, after_json, outcome)
  SELECT '${auditId}', ${now}, NULL, 'bootstrap', 'role_grant', 'role', '${roleId}', '${reason}', '{"role":"${role}","state":"none"}', '{"role":"${role}","state":"active","role_id":"${roleId}"}', 'applied'
   WHERE EXISTS (${ident}) AND ${notActive};`,
    `INSERT INTO roles (id, account_id, role, granted_by, granted_at, grant_audit_id)
  SELECT '${roleId}', account_id, '${role}', 'bootstrap', ${now}, '${auditId}' FROM identities
   WHERE type = 'email' AND subject = '${e}' AND verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM audit_log WHERE id = '${auditId}');`,
  ].join("\n");
}

function main(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--remote" || k === "--dry-run") a[k.slice(2)] = true;
    else if (["--env", "--email", "--role", "--reason"].includes(k)) a[k.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${k}`);
  }
  if (!a.env || !["staging", "production"].includes(a.env)) throw new Error("--env staging|production is required");
  const sql = grantRoleSql({ email: a.email, role: a.role, reason: a.reason });
  if (a["dry-run"]) return console.log(sql);
  const dir = mkdtempSync(join(tmpdir(), "grant-role-"));
  const file = join(dir, "grant.sql");
  writeFileSync(file, sql + "\n");
  const cwd = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = ["wrangler", "d1", "execute", "CONSUMER_DB", "--env", a.env, a.remote ? "--remote" : "--local", "--file", file];
  const r = spawnSync("npx", args, { cwd, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
  // Show the result without the email.
  spawnSync("npx", ["wrangler", "d1", "execute", "CONSUMER_DB", "--env", a.env, a.remote ? "--remote" : "--local", "--command", "SELECT id, role, granted_by, granted_at, grant_audit_id FROM roles WHERE revoked_at IS NULL ORDER BY granted_at DESC LIMIT 5"], { cwd, stdio: "inherit" });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
}
