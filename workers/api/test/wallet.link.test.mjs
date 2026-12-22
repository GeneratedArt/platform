// REL-108 (#91): link a wallet to a consumer member account, as an
// association only. Locally generated test keys (viem), no wallet
// extension, no chain. Real router, in-memory D1 for both databases.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { SiweMessage } from "siwe";
import { loadWorker, caller, ORIGIN } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedMember, seedSession, captureLogs, now } from "./helpers/env.mjs";
import { R2Mem } from "./helpers/r2mem.mjs";

const worker = await loadWorker();
const STATEMENT = "Link this wallet to your GeneratedArt account";
const ON = { WALLET_LINK_ENABLED: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40) };
const key = () => privateKeyToAccount("0x" + randomBytes(32).toString("hex"));
const count = (db, sql, ...b) => db.raw.prepare(sql).get(...b).n;

function member(env) {
  const acct = seedMember(env.CONSUMER_DB, `w${randomBytes(4).toString("hex")}@example.com`);
  return { acct, ...seedSession(env.CONSUMER_DB, acct) };
}
async function signed(wallet, nonce, over = {}) {
  const m = new SiweMessage({
    domain: "generatedart.com", address: wallet.address, statement: STATEMENT, uri: ORIGIN, version: "1", chainId: 1, nonce,
    issuedAt: new Date().toISOString(), ...over,
  });
  const message = m.prepareMessage();
  return { message, signature: await wallet.signMessage({ message }) };
}
async function link(call, m, wallet, over) {
  const n = await call("POST", "/v1/account/wallet/nonce", { cookie: m.cookie });
  assert.equal(n.status, 200, n.text);
  const body = await signed(wallet, n.json.nonce, over);
  return { res: await call("POST", "/v1/account/wallet/link", { cookie: m.cookie, body }), body, nonce: n.json.nonce };
}

test("flag unset: all three routes 404; guests 403 member_required; no session 401", async () => {
  const env = makeEnv({});
  const call = caller(worker, env);
  const m = member(env);
  for (const [method, path] of [["POST", "/v1/account/wallet/nonce"], ["POST", "/v1/account/wallet/link"], ["DELETE", "/v1/account/wallet"]]) {
    assert.equal((await call(method, path, { cookie: m.cookie, body: method === "POST" ? {} : undefined })).status, 404, path);
  }
  const on = makeEnv(ON);
  const c2 = caller(worker, on);
  const g = seedSession(on.CONSUMER_DB, seedAccount(on.CONSUMER_DB, "guest"));
  assert.equal((await c2("POST", "/v1/account/wallet/nonce", { cookie: g.cookie })).json.error, "member_required");
  assert.equal((await c2("POST", "/v1/account/wallet/nonce")).status, 401);
  assert.equal((await c2("POST", "/v1/account/wallet/nonce", { cookie: member(on).cookie, origin: "https://evil.example" })).status, 403);
});

test("link with a test key: 200 masked address; /v1/session shows it masked; the full address is stored lower-case and never logged", async () => {
  const env = makeEnv(ON);
  const call = caller(worker, env);
  const m = member(env);
  const w = key();
  const { result: out, lines } = await captureLogs(() => link(call, m, w));
  const { res } = out;
  assert.equal(res.status, 200, res.text);
  const addr = w.address.toLowerCase();
  assert.equal(res.json.address_masked, `${addr.slice(0, 6)}…${addr.slice(-4)}`);
  assert.equal(env.CONSUMER_DB.raw.prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'wallet'").get(m.acct).subject, addr);
  const s = await call("GET", "/v1/session", { cookie: m.cookie, origin: null });
  assert.equal(s.json.wallet.address_masked, res.json.address_masked);
  assert.ok(!s.text.toLowerCase().includes(addr), "the session read carries the masked form only");
  const logged = lines.join("\n").toLowerCase();
  assert.ok(!logged.includes(addr.slice(2)), "no address in any log line");
  assert.ok(lines.some((l) => l.includes('"wallet_link"') && l.includes('"linked"')));
});

test("nonce: bound to the session that asked, single use, expires after five minutes", async () => {
  const env = makeEnv(ON);
  const call = caller(worker, env);
  const a = member(env), b = member(env);
  const w = key();
  const n = await call("POST", "/v1/account/wallet/nonce", { cookie: a.cookie });
  const body = await signed(w, n.json.nonce);
  const other = await call("POST", "/v1/account/wallet/link", { cookie: b.cookie, body });
  assert.equal(other.status, 400);
  assert.equal(other.json.error, "nonce_expired", "session B cannot use A's nonce");
  // B's attempt consumed nothing of A's: A could still use it, once.
  assert.equal((await call("POST", "/v1/account/wallet/link", { cookie: a.cookie, body })).status, 200);
  assert.equal((await call("POST", "/v1/account/wallet/link", { cookie: a.cookie, body })).json.error, "nonce_expired", "replay refused");

  const n2 = await call("POST", "/v1/account/wallet/nonce", { cookie: b.cookie });
  env.CONSUMER_DB.raw.prepare("UPDATE auth_challenges SET expires_at = ? WHERE kind = 'wallet_link'").run(now() - 1);
  const late = await call("POST", "/v1/account/wallet/link", { cookie: b.cookie, body: await signed(key(), n2.json.nonce) });
  assert.equal(late.json.error, "nonce_expired");
});

test("binding: another statement, domain, URI authority or chain is invalid_message; a signature from another key is bad_signature", async () => {
  const env = makeEnv(ON);
  const call = caller(worker, env);
  const m = member(env);
  for (const over of [
    { statement: "Sign in to GeneratedArt" },
    { domain: "evil.example", uri: "https://evil.example" },
    { uri: "https://www.generatedart.com" },
    { chainId: 8453 },
  ]) {
    const { res } = await link(call, m, key(), over);
    assert.equal(res.status, 400, JSON.stringify(over));
    assert.equal(res.json.error, "invalid_message", JSON.stringify(over));
  }
  const w = key(), impostor = key();
  const n = await call("POST", "/v1/account/wallet/nonce", { cookie: m.cookie });
  const msg = new SiweMessage({ domain: "generatedart.com", address: w.address, statement: STATEMENT, uri: ORIGIN, version: "1", chainId: 1, nonce: n.json.nonce, issuedAt: new Date().toISOString() }).prepareMessage();
  const bad = await call("POST", "/v1/account/wallet/link", { cookie: m.cookie, body: { message: msg, signature: await impostor.signMessage({ message: msg }) } });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error, "bad_signature");
  assert.equal(count(env.CONSUMER_DB, "SELECT COUNT(*) n FROM identities WHERE type = 'wallet'"), 0);
  assert.equal((await call("POST", "/v1/account/wallet/link", { cookie: m.cookie, body: { message: "not siwe", signature: "0x" + "00".repeat(65) } })).json.error, "invalid_message");
  assert.equal((await call("POST", "/v1/account/wallet/link", { cookie: m.cookie, body: { message: msg, signature: "0x" + "00".repeat(65), extra: 1 } })).status, 400, "unknown field");
});

test("one wallet per account; an address held by another account is 409 wallet_linked_elsewhere and nothing changes (no merge)", async () => {
  const env = makeEnv(ON);
  const call = caller(worker, env);
  const a = member(env), b = member(env);
  const w = key();
  assert.equal((await link(call, a, w)).res.status, 200);
  const snapshot = () => env.CONSUMER_DB.raw.prepare("SELECT id, account_id, type, subject FROM identities ORDER BY id").all().map((r) => ({ ...r }));
  const before = snapshot();
  const elsewhere = (await link(call, b, w)).res;
  assert.equal(elsewhere.status, 409);
  assert.equal(elsewhere.json.error, "wallet_linked_elsewhere");
  assert.equal((await link(call, a, key())).res.json.error, "wallet_already_linked", "a second wallet on the same account");
  assert.equal((await link(call, a, w)).res.json.error, "wallet_already_linked", "the same wallet again");
  assert.deepEqual(snapshot(), before);
});

test("isolation: after linking, the consumer cookie gets 401 on maker routes; no maker users row, token grant or maker cookie", async () => {
  const env = makeEnv(ON);
  const call = caller(worker, env);
  const m = member(env);
  const w = key();
  const users = () => count(env.DB, "SELECT COUNT(*) n FROM users");
  const ledger = () => count(env.DB, "SELECT COUNT(*) n FROM token_ledger");
  const u0 = users(), l0 = ledger();
  const { res } = await link(call, m, w);
  assert.equal(res.status, 200);
  assert.ok(!res.setCookies?.some?.((c) => !c.startsWith("__Host-ga_c")), "no maker session cookie");
  assert.equal(users(), u0);
  assert.equal(ledger(), l0);
  assert.equal(count(env.DB, "SELECT COUNT(*) n FROM users WHERE lower(address) = ?", w.address.toLowerCase()), 0);
  assert.equal(count(env.DB, "SELECT COUNT(*) n FROM token_ledger WHERE idempotency_key LIKE 'signup:%'"), 0);
  assert.equal((await call("GET", "/v1/projects/mine", { cookie: m.cookie, origin: null })).status, 401);
  assert.equal((await call("POST", "/v1/projects", { cookie: m.cookie, body: { name: "x" } })).status, 401);
});

test("remove: needs a code verified in the last 10 minutes; 204 then 404; account deletion removes it", async () => {
  const env = makeEnv({ ...ON, ACCOUNT_DELETE_ENABLED: "1", EXPORT_ENABLED: "1", CONSUMER_BUCKET: new R2Mem() });
  const call = caller(worker, env);
  const m = member(env);
  const w = key();
  await link(call, m, w);
  assert.equal((await call("DELETE", "/v1/account/wallet", { cookie: m.cookie })).json.error, "reauth_required");
  env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), m.acct);
  assert.equal((await call("DELETE", "/v1/account/wallet", { cookie: m.cookie })).status, 204);
  assert.equal((await call("DELETE", "/v1/account/wallet", { cookie: m.cookie })).status, 404);
  assert.equal((await call("GET", "/v1/session", { cookie: m.cookie, origin: null })).json.wallet, null);

  // Linked again, then the account is deleted: the wallet identity goes with it.
  const again = await link(call, m, w);
  assert.equal(again.res.status, 200);
  const r = await call("DELETE", "/v1/account", { cookie: m.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } });
  assert.equal(r.status, 202, r.text);
  assert.equal(count(env.CONSUMER_DB, "SELECT COUNT(*) n FROM identities WHERE type = 'wallet' AND subject = ?", w.address.toLowerCase()), 0);
  assert.equal(count(env.CONSUMER_DB, "SELECT COUNT(*) n FROM auth_challenges WHERE kind = 'wallet_link' AND session_id_hash = ?", m.hash), 0);
});

test("export: a linked wallet is listed under identities with its full address (the member's own data)", async () => {
  const { loadModule } = await import("./helpers/app.mjs");
  const X = await loadModule("src/account/export.ts", "export-wallet");
  const env = makeEnv({ ...ON, EXPORT_ENABLED: "1", PIECE_KEY_V1: randomBytes(32).toString("base64"), CONSUMER_BUCKET: new R2Mem() });
  const call = caller(worker, env);
  const m = member(env);
  const w = key();
  assert.equal((await link(call, m, w)).res.status, 200);
  env.CONSUMER_DB.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), m.acct);
  const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(r.status, 202, r.text);
  await X.runExportJobs(env);
  const man = await call("GET", `/v1/account/exports/${r.json.id}/manifest`, { cookie: m.cookie, origin: null });
  assert.equal(man.status, 200, man.text);
  const wallet = man.json.identities.find((i) => i.type === "wallet");
  assert.equal(wallet?.value, w.address.toLowerCase());
});

test("association only, and unlink is safe: linking issues no session and changes no sign-in; a refused or failed unlink keeps the wallet; a removed wallet leaves the member signed in", async () => {
  const env = makeEnv({ ...ON, CONSUMER_BUCKET: new R2Mem() });
  const call = caller(worker, env);
  const m = member(env);
  const w = key();
  const db = env.CONSUMER_DB;
  const sessions = () => db.q("SELECT id_hash, account_id, revoked_at FROM sessions ORDER BY id_hash");
  const identities = () => db.q("SELECT type FROM identities WHERE account_id = ? ORDER BY type", m.acct).map((r) => r.type);
  const s0 = sessions();
  const { res } = await link(call, m, w);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(sessions(), s0, "no session created, none revoked");
  assert.ok(!(res.setCookies ?? []).length, "no cookie set by linking");
  assert.deepEqual(identities(), ["email", "wallet"]);
  // The consumer sign-in routes are email and passkey only (src/index.ts);
  // the maker's /v1/auth/siwe/* stays separate (see the isolation test).
  assert.equal(count(db, "SELECT COUNT(*) n FROM identities WHERE type = 'wallet' AND account_id <> ?", m.acct), 0);
  const linked = (await call("GET", "/v1/session", { cookie: m.cookie, origin: null })).json.wallet;
  assert.ok(linked?.address_masked);

  // Refused (no recent code): the wallet stays.
  assert.equal((await call("DELETE", "/v1/account/wallet", { cookie: m.cookie })).status, 403);
  assert.deepEqual((await call("GET", "/v1/session", { cookie: m.cookie, origin: null })).json.wallet, linked);

  // Failed (the delete statement errors): 500, the wallet stays, nothing logged about it.
  db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), m.acct);
  const realPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    if (sql.startsWith("DELETE FROM identities")) throw new Error("D1_ERROR: synthetic");
    return realPrepare(sql);
  };
  const { result: failed, lines } = await captureLogs(() => call("DELETE", "/v1/account/wallet", { cookie: m.cookie }));
  db.prepare = realPrepare;
  assert.equal(failed.status, 500);
  assert.deepEqual(identities(), ["email", "wallet"]);
  assert.deepEqual((await call("GET", "/v1/session", { cookie: m.cookie, origin: null })).json.wallet, linked);
  assert.ok(!lines.join("\n").toLowerCase().includes(w.address.toLowerCase().slice(2)), "the address is never logged");
  assert.ok(!lines.some((l) => l.includes('"outcome":"removed"')));

  // Removed: 204, and the same cookie is still a signed-in member.
  assert.equal((await call("DELETE", "/v1/account/wallet", { cookie: m.cookie })).status, 204);
  const after = await call("GET", "/v1/session", { cookie: m.cookie, origin: null });
  assert.equal(after.status, 200);
  assert.equal(after.json.wallet, null);
  assert.equal(after.json.kind ?? after.json.account?.kind, "member", after.text);
  assert.deepEqual(identities(), ["email"]);
  assert.deepEqual(sessions(), s0, "unlinking revokes no session");
});
