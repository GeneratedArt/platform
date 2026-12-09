#!/usr/bin/env node
// REL-104 (#88) leak check, REL-510a (#40) style: runs the full passkey
// flow against a running local Worker (email code → register → sign out →
// sign in → replay → list), then scans the Worker log for every challenge,
// the credential id and the public key. Synthetic account; local only.
//
//   BASE=http://127.0.0.1:8787 ORIGIN=http://localhost:5000 \
//     node scripts/passkey_leak_check.mjs <wrangler-dev.log>
//
// The Worker needs: PASSKEYS_ENABLED=1, WEBAUTHN_RP_ID=localhost,
// WEBAUTHN_ORIGINS=<ORIGIN>, MAIL_TRANSPORT=mock, MAIL_HMAC_KEY,
// EMAIL_CODE_KEY, TURNSTILE_MOCK=1 (scripts/passkey_dev_vars.sh adds them).
import { readFileSync } from "node:fs";
import { newAuthenticator } from "../test/helpers/webauthn.mjs";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const ORIGIN = process.env.ORIGIN || "http://localhost:5000";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) {
  console.error("passkey_leak_check: BASE must be local");
  process.exit(2);
}
const logPath = process.argv[2];
if (!logPath) {
  console.error("usage: passkey_leak_check.mjs <wrangler-dev.log>");
  process.exit(2);
}
const rpId = new URL(ORIGIN).hostname;

async function call(method, path, { cookie, body } = {}) {
  const headers = { Origin: ORIGIN };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, cookies: res.headers.getSetCookie() };
}
const cookieOf = (r, name) => r.cookies.map((c) => new RegExp(`^${name}=([^;]+)`).exec(c)?.[1]).find(Boolean) ?? null;
function expect(cond, what) {
  if (!cond) {
    console.error(`passkey_leak_check: flow failed at ${what}`);
    process.exit(1);
  }
}

const email = `leak-passkey-${Date.now()}@example.com`;
const secrets = [];
const start = await call("POST", "/v1/auth/email/start", { body: { email, turnstile_token: "mock-pass" } });
expect(start.status === 202, `email start (${start.status})`);
const mail = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${start.json.challenge_id}`);
const code = /\b(\d{6})\b/.exec(mail.json?.messages?.[0]?.text ?? "")?.[1];
expect(code, "mock mail code");
const v = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: start.json.challenge_id, code } });
expect(v.status === 200, `email verify (${v.status})`);
const member = `__Host-ga_c=${cookieOf(v, "__Host-ga_c")}`;

const auth = await newAuthenticator({ rpId, origin: ORIGIN });
secrets.push(["credential id", auth.id], ["public key x", auth.publicKey.x], ["public key y", auth.publicKey.y]);
const ro = await call("POST", "/v1/auth/passkey/register/options", { cookie: member });
expect(ro.status === 200, `register options (${ro.status})`);
secrets.push(["register challenge", ro.json.challenge]);
const rv = await call("POST", "/v1/auth/passkey/register/verify", { cookie: member, body: { response: await auth.create(ro.json), label: "leak check" } });
expect(rv.status === 201, `register verify (${rv.status})`);
await call("POST", "/v1/session/logout", { cookie: member });

const lo = await call("POST", "/v1/auth/passkey/login/options");
expect(lo.status === 200, `login options (${lo.status})`);
secrets.push(["login challenge", lo.json.challenge]);
const pk = `__Host-ga_pk=${cookieOf(lo, "__Host-ga_pk")}`;
const body = { response: await auth.get(lo.json) };
const lv = await call("POST", "/v1/auth/passkey/login/verify", { cookie: pk, body });
expect(lv.status === 200, `login verify (${lv.status})`);
const replay = await call("POST", "/v1/auth/passkey/login/verify", { cookie: pk, body });
expect(replay.status === 401, `replay refused (${replay.status})`);
const list = await call("GET", "/v1/auth/passkeys", { cookie: `__Host-ga_c=${cookieOf(lv, "__Host-ga_c")}` });
expect(list.status === 200, `list (${list.status})`);

await new Promise((r) => setTimeout(r, 1500)); // let the log flush
const log = readFileSync(logPath, "utf8");
const hits = secrets.filter(([, s]) => s && log.includes(s));
for (const [name] of hits) console.error(`LEAK  ${name} appears in the Worker log`);
console.log(`passkey_leak_check: flow ok; ${secrets.length} secrets checked; ${hits.length} found in the log`);
process.exit(hits.length ? 1 : 0);
