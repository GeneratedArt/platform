// REL-302 (#44) consent events: texts, give, gate, list, receipt,
// withdraw, append-only, principal survives account deletion, receipt
// mail once per given event.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, loadModule, caller, consumerCookieFrom } from "./helpers/app.mjs";
import { makeEnv, seedAccount, seedSession, now } from "./helpers/env.mjs";

const worker = await loadWorker();
const { gateApp } = await loadModule("test/helpers/gate-app.ts", "gate-app");
const receipt = await loadModule("src/consent/receipt.ts", "receipt");

const cEnv = (o = {}) =>
  makeEnv({ TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48), ...o });

// REL-510a-style sentinels; none may appear in a receipt or a mail.
const SENTINELS = ["61.8732", "1700000123", "Pixel Watch 9 SENTINEL", "0x5EED", "GA-EXAMPLE-K-0001", "visitor@example.com", "203.0.113.5"];

async function texts(call) {
  const r = await call("GET", "/v1/consents/texts?locale=en", { origin: null });
  assert.equal(r.status, 200);
  return r.json;
}
async function give(call, cookie, purpose, t, over = {}) {
  const text = t.texts.find((x) => x.purpose === purpose);
  return call("POST", "/v1/consents", {
    cookie,
    body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en", ...over },
  });
}
function guest(env) {
  const acct = seedAccount(env.CONSUMER_DB);
  return { acct, ...seedSession(env.CONSUMER_DB, acct) };
}

test("texts: three purposes, each with a 64-hex text_hash, recipients, storage, retention, withdraw; draft flagged", async () => {
  const t = await texts(caller(worker, cEnv()));
  assert.deepEqual(t.texts.map((x) => x.purpose), ["make_artwork", "keep_recipe", "print_and_send_to_printer"]);
  assert.equal(t.draft, true);
  for (const x of t.texts) {
    assert.match(x.text_hash, /^[0-9a-f]{64}$/);
    for (const k of ["title", "body", "storage", "retention", "withdraw"]) assert.ok(x[k].length > 0, k);
    assert.ok(x.recipients.length > 0);
  }
  assert.match(t.age_statement.text_hash, /^[0-9a-f]{64}$/);
  assert.equal((await caller(worker, cEnv())("GET", "/v1/consents/texts?locale=xx")).json.error, "unknown_locale");
});

test("gate: only make_artwork → POST /v1/pieces is 403 consent_required keep_recipe; after keep_recipe it passes", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const gate = caller({ fetch: (req, e, ctx) => gateApp().fetch(req, e, ctx) }, env);
  const g = guest(env);
  const t = await texts(call);
  let r = await gate("POST", "/v1/pieces", { cookie: g.cookie, body: {} });
  assert.deepEqual([r.status, r.json.error, r.json.purpose], [403, "consent_required", "make_artwork"]);
  assert.equal((await give(call, g.cookie, "make_artwork", t)).status, 201);
  r = await gate("POST", "/v1/pieces", { cookie: g.cookie, body: {} });
  assert.deepEqual([r.status, r.json.purpose], [403, "keep_recipe"]);
  const k = await give(call, g.cookie, "keep_recipe", t);
  assert.equal(k.status, 201);
  assert.equal((await gate("POST", "/v1/pieces", { cookie: g.cookie, body: {} })).status, 201);
  assert.equal((await gate("POST", "/v1/quotes", { cookie: g.cookie, body: {} })).json.purpose, "print_and_send_to_printer");
  // Withdraw keep_recipe → gate closes again.
  const w = await call("POST", `/v1/consents/${k.json.consent.id}/withdraw`, { cookie: g.cookie });
  assert.equal(w.status, 200);
  assert.equal((await gate("POST", "/v1/pieces", { cookie: g.cookie, body: {} })).json.purpose, "keep_recipe");
});

test("give: same text again → 200, nothing written; response carries the receipt", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const g = guest(env);
  const t = await texts(call);
  const a = await give(call, g.cookie, "keep_recipe", t);
  assert.equal(a.status, 201);
  assert.equal(a.json.consent.state, "given");
  assert.equal(a.json.receipt.receipt_id, a.json.consent.id);
  const b = await give(call, g.cookie, "keep_recipe", t);
  assert.equal(b.status, 200);
  assert.equal(b.json.consent.id, a.json.consent.id);
  assert.equal(env.CONSUMER_DB.count("consent_events"), 1);
});

test("give: stale hash 409, old version 409, age false/missing 422, extra key 400, unknown purpose 400 — nothing written", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const g = guest(env);
  const t = await texts(call);
  const cases = [
    [{ text_hash: "0".repeat(64) }, 409, "stale_consent_text"],
    [{ policy_version: "2025-01" }, 409, "stale_consent_text"],
    [{ age_18: false }, 422, "age_declaration_required"],
    [{ age_18: undefined }, 422, "age_declaration_required"],
    [{ age_18: "true" }, 422, "age_declaration_required"],
    [{ mean_hr: 61.8732 }, 400, "unknown_field"],
    [{ purpose: "sell_data" }, 400, "unknown_purpose"],
  ];
  for (const [over, status, error] of cases) {
    const r = await give(call, g.cookie, "keep_recipe", t, over);
    assert.deepEqual([r.status, r.json.error], [status, error], JSON.stringify(over));
  }
  assert.equal(env.CONSUMER_DB.count("consent_events"), 0);
  assert.equal((await give(call, null, "keep_recipe", t)).status, 401);
  assert.equal((await give(call, g.cookie, "keep_recipe", t, {}, { origin: "x" })).status, 201);
});

test("withdraw: one request, no body; list shows withdrawn; repeat → 200 and no event; other account → 404", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const g = guest(env);
  const other = guest(env);
  const t = await texts(call);
  const given = await give(call, g.cookie, "make_artwork", t);
  env.CONSUMER_DB.raw.prepare("INSERT INTO drafts VALUES (?, '3b241101-e2bb-4255-8caf-4136c566a962', 'import', 'flow', 2, 1, 1, ?)").run(g.acct, now() + 999);
  const id = given.json.consent.id;
  assert.equal((await call("POST", `/v1/consents/${id}/withdraw`, { cookie: other.cookie })).status, 404);
  assert.equal((await call("POST", `/v1/consents/${id}/withdraw`, { cookie: g.cookie, origin: "https://evil.example" })).status, 403);
  const w = await call("POST", `/v1/consents/${id}/withdraw`, { cookie: g.cookie });
  assert.equal(w.status, 200);
  assert.equal(w.json.consent.state, "withdrawn");
  assert.ok(w.json.effects.includes("server_draft_deleted"));
  assert.ok(w.json.effects.includes("clear_local_draft"));
  assert.equal(env.CONSUMER_DB.count("drafts"), 0);
  const list = await call("GET", "/v1/consents", { cookie: g.cookie });
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.deepEqual(list.json.consents.map((x) => [x.id, x.state]), [[id, "withdrawn"]]);
  const again = await call("POST", `/v1/consents/${id}/withdraw`, { cookie: g.cookie });
  assert.equal(again.status, 200);
  assert.deepEqual(again.json.effects, []);
  assert.equal(env.CONSUMER_DB.count("consent_events"), 2);
  // Giving again after withdrawal starts a new given event.
  assert.equal((await give(call, g.cookie, "make_artwork", t)).status, 201);
  const list2 = await call("GET", "/v1/consents", { cookie: g.cookie });
  assert.equal(list2.json.consents[0].state, "given");
});

test("receipt: owner-only; JSON keys ⊆ allow-list; text download; no sentinel, email, IP, kept or preview number", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const g = guest(env);
  const other = guest(env);
  const t = await texts(call);
  const id = (await give(call, g.cookie, "print_and_send_to_printer", t)).json.consent.id;
  assert.equal((await call("GET", `/v1/consents/${id}/receipt`, { cookie: other.cookie })).status, 404);
  assert.equal((await call("GET", `/v1/consents/not-an-id/receipt`, { cookie: g.cookie })).status, 404);
  const r = await call("GET", `/v1/consents/${id}/receipt`, { cookie: g.cookie });
  assert.equal(r.status, 200);
  for (const k of Object.keys(r.json.receipt)) assert.ok(receipt.RECEIPT_KEYS.includes(k), `unexpected key ${k}`);
  assert.deepEqual(Object.keys(r.json.receipt).sort(), [...receipt.RECEIPT_KEYS].sort());
  assert.ok(r.json.receipt.recipients.some((x) => x.role === "print partner"));
  const txt = await call("GET", `/v1/consents/${id}/receipt?format=text`, { cookie: g.cookie });
  assert.match(txt.headers.get("content-type"), /^text\/plain/);
  assert.equal(txt.headers.get("content-disposition"), 'attachment; filename="consent-receipt.txt"');
  assert.match(txt.text, new RegExp(id));
  for (const body of [r.text, txt.text]) for (const s of SENTINELS) assert.ok(!body.includes(s), `sentinel ${s}`);
});

test("append-only: UPDATE and DELETE on consent_events abort; deleting the account keeps every event", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const g = guest(env);
  const t = await texts(call);
  await give(call, g.cookie, "make_artwork", t);
  await give(call, g.cookie, "keep_recipe", t);
  const db = env.CONSUMER_DB;
  assert.throws(() => db.raw.prepare("UPDATE consent_events SET purpose = 'keep_recipe'").run(), /append-only/);
  assert.throws(() => db.raw.prepare("DELETE FROM consent_events").run(), /append-only/);
  db.raw.prepare("DELETE FROM accounts WHERE id = ?").run(g.acct);
  assert.equal(db.count("consent_events"), 2);
  db.raw.prepare("UPDATE consent_principals SET account_id = NULL WHERE account_id = ?").run(g.acct);
  assert.equal(db.q("SELECT account_id FROM consent_principals")[0].account_id, null);
  assert.throws(() => db.raw.prepare("INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at) SELECT 'x', principal_id, purpose, 'given', policy_version, text_hash, locale, 0, recipients_json, retention_json, 1 FROM consent_events LIMIT 1").run(), /CHECK/);
});

test("receipt mail: a guest's consents are mailed once each after email verify; later sign-in adds none", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const gs = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } });
  const cookie = `__Host-ga_c=${consumerCookieFrom(gs.setCookies)}`;
  const t = await texts(call);
  await give(call, cookie, "make_artwork", t);
  await give(call, cookie, "keep_recipe", t);
  assert.equal(env.CONSUMER_DB.q("SELECT COUNT(*) n FROM mail_mock_outbox WHERE template = 'consent_receipt'")[0].n, 0, "no address yet");
  const s = await call("POST", "/v1/auth/email/start", { body: { email: "receipt@example.com" }, cookie });
  const box = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`);
  const code = /\b(\d{6})\b/.exec(box.json.messages[0].text)[1];
  const v = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code }, cookie });
  assert.equal(v.status, 200);
  const receipts = await call("GET", "/v1/internal/mail-mock?template=consent_receipt");
  assert.equal(receipts.json.messages.length, 2);
  for (const m of receipts.json.messages) {
    for (const s2 of SENTINELS.filter((x) => x !== "visitor@example.com")) assert.ok(!m.text.includes(s2) && !m.html.includes(s2));
    assert.ok(!m.subject.includes(v.json.account.id));
  }
  // Member gives a third consent → mailed at once; sign in again → nothing new.
  const member = `__Host-ga_c=${consumerCookieFrom(v.setCookies)}`;
  await give(call, member, "print_and_send_to_printer", t);
  assert.equal((await call("GET", "/v1/internal/mail-mock?template=consent_receipt")).json.messages.length, 3);
  await call("POST", "/v1/session/logout", { cookie: member });
  const s2 = await call("POST", "/v1/auth/email/start", { body: { email: "receipt@example.com", turnstile_token: "mock-pass" }, ip: "198.51.100.3" });
  const box2 = await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s2.json.challenge_id}`);
  const code2 = /\b(\d{6})\b/.exec(box2.json.messages[0].text)[1];
  assert.equal((await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s2.json.challenge_id, code: code2 } })).status, 200);
  assert.equal((await call("GET", "/v1/internal/mail-mock?template=consent_receipt")).json.messages.length, 3);
});

test("merge: a guest's consents follow it into the existing member account", async () => {
  const env = cEnv();
  const call = caller(worker, env);
  const t = await texts(call);
  // Member M with its own principal and a keep_recipe consent.
  const ms = await call("POST", "/v1/auth/email/start", { body: { email: "m@example.com", turnstile_token: "mock-pass" } });
  const mcode = /\b(\d{6})\b/.exec((await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${ms.json.challenge_id}`)).json.messages[0].text)[1];
  const mv = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: ms.json.challenge_id, code: mcode } });
  const mCookie = `__Host-ga_c=${consumerCookieFrom(mv.setCookies)}`;
  await give(call, mCookie, "keep_recipe", t);
  // Guest G gives make_artwork, then signs in as M.
  const gs = await call("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" }, ip: "198.51.100.9" });
  const gCookie = `__Host-ga_c=${consumerCookieFrom(gs.setCookies)}`;
  await give(call, gCookie, "make_artwork", t);
  const s = await call("POST", "/v1/auth/email/start", { body: { email: "m@example.com" }, cookie: gCookie, ip: "198.51.100.9" });
  const code = /\b(\d{6})\b/.exec((await call("GET", `/v1/internal/mail-mock?idempotency_key=code:${s.json.challenge_id}`)).json.messages[0].text)[1];
  const v = await call("POST", "/v1/auth/email/verify", { body: { challenge_id: s.json.challenge_id, code }, cookie: gCookie });
  assert.equal(v.json.merged, true);
  const after = `__Host-ga_c=${consumerCookieFrom(v.setCookies)}`;
  const gate = caller({ fetch: (req, e, ctx) => gateApp().fetch(req, e, ctx) }, env);
  assert.equal((await gate("POST", "/v1/pieces", { cookie: after, body: {} })).status, 201, "both consents now apply to M");
});
