// REL-302 (#44) consent events, the parts consumer.consent does not pin:
// what is stored equals what was shown, the age declaration, one purpose's
// withdrawal leaving the others, history order, and the export's consent
// section (defined fields, this account only, in the order they happened).
// Real router (export-worker), mock mail, in-memory R2. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, now } from "./helpers/env.mjs";
import { R2Mem } from "./helpers/r2mem.mjs";

const mod = await loadModule("test/helpers/export-worker.ts", "export-worker-consent");
const worker = mod.default;
mod.registerFixtures();

const envFor = () =>
  makeEnv({
    EXPORT_ENABLED: "1", TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    PIECE_KEY_V1: randomBytes(32).toString("base64"), CONSUMER_BUCKET: new R2Mem(),
  });

let ipN = 0;
async function member(call, email) {
  const s = await call("POST", "/v1/auth/email/start", { body: { email, turnstile_token: "mock-pass" }, ip: `10.9.${++ipN}.1` });
  const m = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
  const code = /\b(\d{6})\b/.exec(m.json.messages[0].text)[1];
  const v = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code } });
  assert.equal(v.status, 200, v.text);
  return { accountId: v.json.account.id, cookie: `__Host-ga_c=${consumerCookieFrom(v.setCookies)}` };
}
async function texts(call) {
  const r = await call("GET", "/v1/consents/texts?locale=en", { origin: null });
  assert.equal(r.status, 200);
  return r.json;
}
const give = (call, cookie, purpose, t) => {
  const text = t.texts.find((x) => x.purpose === purpose);
  return call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
};
async function exportOf(call, m) {
  const r = await call("POST", "/v1/account/exports", { cookie: m.cookie });
  assert.equal(r.status, 202, r.text);
  const man = await call("GET", `/v1/account/exports/${r.json.id}/manifest`, { cookie: m.cookie });
  assert.equal(man.status, 200, man.text);
  return man.json;
}

test("stored equals shown: policy version and text hash from /texts, the 18+ declaration, one event per purpose", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await member(call, "shown@example.com");
  const t = await texts(call);
  for (const p of ["make_artwork", "keep_recipe"]) assert.equal((await give(call, m.cookie, p, t)).status, 201);
  const rows = env.CONSUMER_DB.q("SELECT purpose, event_type, policy_version, text_hash, locale, age_declared_18 FROM consent_events ORDER BY rowid");
  assert.deepEqual(rows.map((r) => ({ ...r })), ["make_artwork", "keep_recipe"].map((p) => ({
    purpose: p, event_type: "given", policy_version: t.policy_version, text_hash: t.texts.find((x) => x.purpose === p).text_hash, locale: "en", age_declared_18: 1,
  })));
});

test("withdrawing one purpose leaves the others given; the gate and the list follow", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const m = await member(call, "partial@example.com");
  const t = await texts(call);
  const art = await give(call, m.cookie, "make_artwork", t);
  const keep = await give(call, m.cookie, "keep_recipe", t);
  const print = await give(call, m.cookie, "print_and_send_to_printer", t);
  assert.equal((await call("POST", `/v1/consents/${keep.json.consent.id}/withdraw`, { cookie: m.cookie })).status, 200);
  const list = await call("GET", "/v1/consents", { cookie: m.cookie });
  const state = Object.fromEntries(list.json.consents.map((c) => [c.purpose, c.state]));
  assert.deepEqual(state, { make_artwork: "given", keep_recipe: "withdrawn", print_and_send_to_printer: "given" });
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM consent_events WHERE supersedes_id IN (?, ?)", art.json.consent.id, print.json.consent.id)[0].n, 0, "no event touches the others");
});

test("export: the consent section holds this account's events only, with the defined fields, in the order they happened (same-second ties included)", async () => {
  const env = envFor();
  const call = caller(worker, env);
  const a = await member(call, "history-a@example.com");
  const b = await member(call, "history-b@example.com");
  const t = await texts(call);
  assert.equal((await give(call, b.cookie, "make_artwork", t)).status, 201);
  // A gives, withdraws and gives again within one second. Ids are random, so
  // only insertion order says which came first: make the ids sort backwards.
  const pid = env.CONSUMER_DB.q("SELECT id FROM consent_principals WHERE account_id = ?", a.accountId)[0]?.id
    ?? (env.CONSUMER_DB.raw.prepare("INSERT INTO consent_principals (id, account_id, created_at) VALUES (?, ?, ?)").run(`prn_${randomBytes(5).toString("hex")}`, a.accountId, now()), env.CONSUMER_DB.q("SELECT id FROM consent_principals WHERE account_id = ?", a.accountId)[0].id);
  const at = now();
  const text = t.texts.find((x) => x.purpose === "keep_recipe");
  const ins = env.CONSUMER_DB.raw.prepare(
    "INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, supersedes_id, created_at) VALUES (?, ?, 'keep_recipe', ?, ?, ?, 'en', 1, '[]', '{}', ?, ?)",
  );
  ins.run("cev_zz_given", pid, "given", t.policy_version, text.text_hash, null, at);
  ins.run("cev_aa_withdrawn", pid, "withdrawn", t.policy_version, text.text_hash, "cev_zz_given", at);
  ins.run("cev_mm_given_again", pid, "given", t.policy_version, text.text_hash, null, at);

  const man = await exportOf(call, a);
  assert.deepEqual(man.consents.map((c) => c.event_type), ["given", "withdrawn", "given"], "history in the order it happened");
  for (const c of man.consents) assert.deepEqual(Object.keys(c).sort(), ["created_at", "event_type", "locale", "policy_version", "purpose", "text_hash"]);
  assert.ok(!JSON.stringify(man).includes("make_artwork"), "B's consent is not in A's export");
  assert.ok(!JSON.stringify(man.consents).includes(pid) && !JSON.stringify(man.consents).includes("cev_"), "no internal ids");
});
