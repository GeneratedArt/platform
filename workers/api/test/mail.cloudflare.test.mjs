// REL-110 (#33): Cloudflare Email Sending, the primary provider. Error codes
// and event shapes follow Cloudflare's reference as read on 2026-12-23.
// Synthetic addresses only; nothing here reaches the real service.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, loadModule } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";

const worker = await loadWorker();
const mail = await loadModule("src/mail/index.ts", "mail");
const cf = await loadModule("src/mail/transports/cloudflare.ts", "mail-cf");

const FROM = "GeneratedArt <no-reply@mail.example.com>";
const makeMailEnv = (o = {}) => makeEnv({ MAIL_TRANSPORT: "cloudflare", MAIL_FROM: FROM, MAIL_HMAC_KEY: "k".repeat(40), ...o });
const send = (env, to, key) => mail.sendMail(env, { template: "sign_in_code", to, params: { code: "482910", expires_minutes: 10 }, idempotencyKey: key });
const row = (env) => env.CONSUMER_DB.q("SELECT status, attempts, transport, last_error_code FROM mail_messages")[0];

function binding(fail) {
  const sent = [];
  return { sent, async send(m) { sent.push(m); if (fail) throw fail; return { messageId: `<m${sent.length}@mail.example.com>` }; } };
}
const coded = (code, message = "refused someone@example.com") => Object.assign(new Error(message), { code });

// ------------------------------------------------------------------ sending

test("send: a display name goes as an object, a bare address as a string", async () => {
  assert.deepEqual(cf.mailbox(FROM), { email: "no-reply@mail.example.com", name: "GeneratedArt" });
  assert.deepEqual(cf.mailbox('"Generated Art" <a@mail.example.com>'), { email: "a@mail.example.com", name: "Generated Art" });
  assert.equal(cf.mailbox("a@mail.example.com"), "a@mail.example.com");
  assert.equal(cf.mailbox("<a@mail.example.com>"), "a@mail.example.com");
  const EMAIL = binding();
  const env = makeMailEnv({ EMAIL, MAIL_REPLY_TO: "help@example.com" });
  assert.equal((await send(env, "visitor@example.com", "s1")).status, "sent");
  assert.deepEqual(EMAIL.sent[0].from, { email: "no-reply@mail.example.com", name: "GeneratedArt" });
  assert.equal(EMAIL.sent[0].replyTo, "help@example.com");
  assert.equal(EMAIL.sent[0].to, "visitor@example.com");
  const bare = binding();
  await send(makeMailEnv({ EMAIL: bare }), "visitor@example.com", "s2");
  assert.ok(!("replyTo" in bare.sent[0]), "no empty reply-to");
});

test("send: a refused message is final; a setup, plan or quota error is tried again; the error text is never kept", async () => {
  for (const [code, attempts] of [["E_VALIDATION_ERROR", 1], ["E_RECIPIENT_SUPPRESSED", 1], ["E_DAILY_LIMIT_EXCEEDED", 2], ["E_RECIPIENT_PLAN_RESTRICTED", 2], ["E_SENDER_DOMAIN_NOT_AVAILABLE", 2]]) {
    const env = makeMailEnv({ EMAIL: binding(coded(code)) });
    const { lines } = await captureLogs(() => send(env, "someone@example.com", code));
    assert.deepEqual({ ...row(env) }, { status: "failed", attempts, transport: "cloudflare", last_error_code: code.toLowerCase() });
    assert.ok(!lines.join("").includes("someone@"));
  }
  // The word "address" in a quota message used to read as a bad recipient.
  for (const err of [new Error("invalid address someone@example.com"), coded("someone@example.com")]) {
    const env = makeMailEnv({ EMAIL: binding(err) });
    await send(env, "someone@example.com", "u");
    assert.deepEqual([row(env).attempts, row(env).last_error_code], [2, "provider_error"]);
  }
});

// ------------------------------------------------------------------- events

let n = 0;
const event = (kind, payload = {}) => ({
  type: `cf.email.sending.message.${kind}`,
  source: { type: "email.sending", zoneId: "0".repeat(32), domain: "mail.example.com" },
  payload: {
    eventId: `ev-${++n}`, messageId: "0101018f7d0c4d9a-msg", sender: "no-reply@mail.example.com", recipient: "gone@example.com",
    subject: "Your sign-in code", terminal: true, delivery: { status: kind, smtpResponse: "550 5.1.1 gone@example.com unknown" },
    ...(kind === "bounced" ? { bounce: { type: "hard", classification: "permanent_failure", reason: "550 5.1.1 User unknown" } } : {}),
    ...(kind === "complained" ? { complaint: { type: "abuse" } } : {}),
    ...payload,
  },
  metadata: { accountId: "0".repeat(32), eventSubscriptionId: "1".repeat(32), eventSchemaVersion: 1, eventTimestamp: "2026-06-01T02:48:57.132Z" },
});
async function deliver(env, ...bodies) {
  const out = bodies.map(() => null);
  const messages = bodies.map((body, i) => ({ id: String(i), body, attempts: 1, timestamp: new Date(0), ack: () => { out[i] ??= "ack"; }, retry: () => { out[i] ??= "retry"; } }));
  const { lines } = await captureLogs(() => worker.queue({ queue: "mail-events", messages }, env, { waitUntil() {} }));
  return { out, logs: lines.join("\n") };
}

test("a hard bounce stops the next mail to that address, even when the message id is not ours", async () => {
  const EMAIL = binding();
  const env = makeMailEnv({ EMAIL });
  await send(env, "gone@example.com", "b1");
  const { out, logs } = await deliver(env, event("bounced", { recipient: "Gone@Example.com" }));
  assert.deepEqual(out, ["ack"]);
  assert.equal(env.CONSUMER_DB.q("SELECT reason FROM mail_suppressions")[0].reason, "bounce");
  assert.equal((await send(env, "gone@example.com", "b2")).status, "suppressed");
  assert.equal(EMAIL.sent.length, 1);
  assert.equal((await send(env, "other@example.com", "b3")).status, "sent", "nobody else is affected");
  assert.equal(logs, "");
});

test("a complaint suppresses, and marks our message when its id does match", async () => {
  const env = makeMailEnv({ EMAIL: binding() });
  await send(env, "gone@example.com", "c1");
  await deliver(env, event("complained", { messageId: "<m1@mail.example.com>" }));
  assert.equal(env.CONSUMER_DB.q("SELECT reason FROM mail_suppressions")[0].reason, "complaint");
  assert.equal(row(env).status, "complained");
});

test("soft bounces and the other four events suppress nobody", async () => {
  const env = makeMailEnv({ EMAIL: binding() });
  const { out } = await deliver(env, event("bounced", { bounce: { type: "soft" } }), ...["delivered", "deferred", "failed", "rejected"].map((k) => event(k)));
  assert.deepEqual(out, ["ack", "ack", "ack", "ack", "ack"]);
  assert.equal(env.CONSUMER_DB.count("mail_suppressions"), 0);
});

test("an event delivered twice counts once: a person released from the list is not put back", async () => {
  const env = makeMailEnv({ EMAIL: binding() });
  const ev = event("bounced");
  await deliver(env, ev);
  env.CONSUMER_DB.raw.prepare("DELETE FROM mail_suppressions").run();
  assert.deepEqual((await deliver(env, ev)).out, ["ack"]);
  assert.equal(env.CONSUMER_DB.count("mail_suppressions"), 0);
  assert.equal(env.CONSUMER_DB.count("mail_events"), 1);
});

test("a failure half-way leaves nothing behind, is retried alone, and then applies", async () => {
  const env = makeMailEnv({ EMAIL: binding() });
  env.CONSUMER_DB.raw.exec("CREATE TRIGGER refuse BEFORE INSERT ON mail_suppressions WHEN NEW.reason = 'bounce' BEGIN SELECT RAISE(ABORT, 'down'); END");
  const bounce = event("bounced");
  const first = await deliver(env, bounce, event("complained", { recipient: "other@example.com" }));
  assert.deepEqual(first.out, ["retry", "ack"]);
  assert.match(first.logs, /event_failed/);
  assert.equal(env.CONSUMER_DB.count("mail_events"), 1, "the failed event is not recorded as done");
  env.CONSUMER_DB.raw.exec("DROP TRIGGER refuse");
  assert.deepEqual((await deliver(env, bounce)).out, ["ack"]);
  assert.equal(env.CONSUMER_DB.count("mail_suppressions"), 2);
});

test("unreadable events are dropped with an error line; missing setup is retried; no log names a person", async () => {
  const env = makeMailEnv({ EMAIL: binding() });
  const bad = [null, "x", { type: "cf.r2.bucket.created" }, event("bounced", { recipient: "nobody" }), event("bounced", { bounce: undefined }), event("complained", { eventId: "" })];
  const r = await deliver(env, ...bad);
  assert.deepEqual(r.out, bad.map(() => "ack"));
  assert.equal(r.logs.match(/event_unreadable/g).length, bad.length);
  assert.equal(env.CONSUMER_DB.count("mail_suppressions"), 0);
  const noKey = await deliver(makeMailEnv({ MAIL_HMAC_KEY: "short" }), event("bounced"));
  const noDb = makeMailEnv();
  delete noDb.CONSUMER_DB;
  const without = await deliver(noDb, event("bounced"));
  assert.deepEqual([noKey.out, without.out], [["retry"], ["retry"]]);
  for (const l of [r.logs, noKey.logs, without.logs]) assert.ok(!/gone@|no-reply@|sign-in code|550/.test(l), l);
});
