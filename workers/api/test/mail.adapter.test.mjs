// REL-110 (#33) mail adapter: idempotency, suppression, retry and
// fallback, recipient guard, prod guards, webhook, mock outbox route,
// and logs that never carry the address, subject, body or code.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";

const worker = await loadWorker();
const mail = await loadModule("src/mail/index.ts", "mail");
const events = await loadModule("src/mail/events.ts", "mail-events");
import { readFileSync } from "node:fs";
const prodcheck = await import("../scripts/check_prod_config.mjs");

const HMAC_KEY = "k".repeat(40);
const mailEnv = (o = {}) =>
  makeEnv({ MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: HMAC_KEY, MAIL_WEBHOOK_SECRET: "w".repeat(40), ...o });
const code = (n = "482910") => ({ code: n, expires_minutes: 10 });

// A scripted transport for retry / fallback tests.
function scripted(name, outcomes) {
  const calls = [];
  return {
    calls,
    t: {
      name,
      async send(_env, m) {
        calls.push(m.to);
        const o = outcomes.shift() ?? "ok";
        if (o === "ok") return { providerMessageId: `${name}_${calls.length}` };
        const { MailTransportError } = await loadModule("src/mail/transports/types.ts", "mt");
        throw new MailTransportError(o === "perm" ? "invalid_recipient" : "provider_5xx", o === "perm");
      },
    },
  };
}

test("mock: sends, stores only the HMAC in mail_messages, body in the mock outbox", async () => {
  const env = mailEnv();
  const r = await mail.sendMail(env, { template: "sign_in_code", to: " Visitor@Example.com ", params: code(), idempotencyKey: "code:c1" });
  assert.equal(r.status, "sent");
  const row = env.CONSUMER_DB.q("SELECT * FROM mail_messages")[0];
  assert.equal(row.status, "sent");
  assert.equal(row.transport, "mock");
  assert.equal(row.attempts, 1);
  assert.match(row.to_hmac, /^[0-9a-f]{64}$/);
  const dump = JSON.stringify(env.CONSUMER_DB.q("SELECT * FROM mail_messages"));
  assert.ok(!dump.includes("visitor") && !dump.includes("482910"));
  const box = env.CONSUMER_DB.q("SELECT * FROM mail_mock_outbox");
  assert.equal(box.length, 1);
  assert.equal(box[0].to_address, "visitor@example.com");
  assert.match(box[0].text, /482910/);
});

test("idempotency: a repeated key returns replayed and sends nothing", async () => {
  const env = mailEnv();
  const a = await mail.sendMail(env, { template: "sign_in_code", to: "a@example.com", params: code(), idempotencyKey: "code:x" });
  const b = await mail.sendMail(env, { template: "sign_in_code", to: "a@example.com", params: code("111111"), idempotencyKey: "code:x" });
  assert.equal(b.status, "replayed");
  assert.equal(b.messageId, a.messageId);
  assert.equal(env.CONSUMER_DB.count("mail_mock_outbox"), 1);
});

test("suppression: a suppressed address returns suppressed and is not sent", async () => {
  const env = mailEnv();
  const h = await mail.addressHmac(env, "gone@example.com");
  env.CONSUMER_DB.raw.prepare("INSERT INTO mail_suppressions VALUES (?, 'bounce', 1)").run(h);
  const r = await mail.sendMail(env, { template: "sign_in_code", to: "GONE@example.com", params: code(), idempotencyKey: "code:s" });
  assert.equal(r.status, "suppressed");
  assert.equal(env.CONSUMER_DB.count("mail_mock_outbox"), 0);
  assert.equal(env.CONSUMER_DB.q("SELECT status FROM mail_messages")[0].status, "suppressed");
});

test("retry and fallback: transient primary is retried once, then the fallback sends", async () => {
  const env = mailEnv({ MAIL_TRANSPORT: "cloudflare", MAIL_FALLBACK_TRANSPORT: "http", MAIL_FROM: "GA <no-reply@mail.example.com>" });
  const p = scripted("cloudflare", ["transient", "transient"]);
  const f = scripted("http", ["ok"]);
  const r = await mail.sendMail(env, { template: "sign_in_code", to: "a@example.com", params: code(), idempotencyKey: "k1" }, { transports: { cloudflare: p.t, http: f.t } });
  assert.equal(r.status, "sent");
  assert.equal(p.calls.length, 2);
  assert.equal(f.calls.length, 1);
  const row = env.CONSUMER_DB.q("SELECT transport, attempts, provider_message_id FROM mail_messages")[0];
  assert.deepEqual({ ...row }, { transport: "http", attempts: 3, provider_message_id: "http_1" });
});

test("retry: transient then success on the primary does not touch the fallback", async () => {
  const env = mailEnv({ MAIL_TRANSPORT: "cloudflare", MAIL_FALLBACK_TRANSPORT: "http", MAIL_FROM: "x@mail.example.com" });
  const p = scripted("cloudflare", ["transient", "ok"]);
  const f = scripted("http", ["ok"]);
  const r = await mail.sendMail(env, { template: "sign_in_code", to: "a@example.com", params: code(), idempotencyKey: "k2" }, { transports: { cloudflare: p.t, http: f.t } });
  assert.equal(r.status, "sent");
  assert.equal(f.calls.length, 0);
});

test("permanent failure: no retry and no fallback", async () => {
  const env = mailEnv({ MAIL_TRANSPORT: "cloudflare", MAIL_FALLBACK_TRANSPORT: "http", MAIL_FROM: "x@mail.example.com" });
  const p = scripted("cloudflare", ["perm"]);
  const f = scripted("http", ["ok"]);
  const r = await mail.sendMail(env, { template: "sign_in_code", to: "a@example.com", params: code(), idempotencyKey: "k3" }, { transports: { cloudflare: p.t, http: f.t } });
  assert.equal(r.status, "failed");
  assert.equal(p.calls.length, 1);
  assert.equal(f.calls.length, 0);
  assert.equal(env.CONSUMER_DB.q("SELECT last_error_code FROM mail_messages")[0].last_error_code, "invalid_recipient");
});

test("mock synthetic failures: bounce+ is permanent, transient+ fails after retry with no fallback", async () => {
  const env = mailEnv();
  assert.equal((await mail.sendMail(env, { template: "sign_in_code", to: "bounce+1@example.com", params: code(), idempotencyKey: "b" })).status, "failed");
  assert.equal((await mail.sendMail(env, { template: "sign_in_code", to: "transient+1@example.com", params: code(), idempotencyKey: "t" })).status, "failed");
  const rows = env.CONSUMER_DB.q("SELECT idempotency_key, attempts FROM mail_messages ORDER BY idempotency_key");
  assert.deepEqual(rows.map((r) => [r.idempotency_key, r.attempts]), [["b", 1], ["t", 2]]);
});

test("recipient guard: outside production only allow-listed domains are mailed", async () => {
  const env = mailEnv();
  const r = await mail.sendMail(env, { template: "sign_in_code", to: "someone@gmail.com", params: code(), idempotencyKey: "g" });
  assert.equal(r.status, "failed");
  assert.equal(env.CONSUMER_DB.q("SELECT last_error_code FROM mail_messages")[0].last_error_code, "recipient_not_allowed");
  assert.equal(env.CONSUMER_DB.count("mail_mock_outbox"), 0);
  const env2 = mailEnv({ MAIL_ALLOWED_RECIPIENT_DOMAINS: "staff.example.org" });
  assert.equal((await mail.sendMail(env2, { template: "sign_in_code", to: "a@staff.example.org", params: code(), idempotencyKey: "s" })).status, "sent");
  assert.equal((await mail.sendMail(env2, { template: "sign_in_code", to: "a@example.com", params: code(), idempotencyKey: "s2" })).status, "failed");
});

test("misconfiguration throws mail_misconfigured: no transport, mock in production, no HMAC key", async () => {
  const send = (env) => mail.sendMail(env, { template: "sign_in_code", to: "a@example.com", params: code(), idempotencyKey: "m" });
  await assert.rejects(send(mailEnv({ MAIL_TRANSPORT: "" })), { message: "mail_misconfigured", reason: "no_transport" });
  await assert.rejects(send(mailEnv({ SENTRY_ENVIRONMENT: "production" })), { reason: "mock_in_production" });
  await assert.rejects(send(mailEnv({ ENVIRONMENT: "production" })), { reason: "mock_in_production" });
  await assert.rejects(send(mailEnv({ MAIL_TRANSPORT: "cloudflare", ENVIRONMENT: "production", MAIL_FALLBACK_TRANSPORT: "mock", MAIL_FROM: "x@y.example" })), { reason: "mock_in_production" });
  await assert.rejects(send(mailEnv({ MAIL_HMAC_KEY: "short" })), { reason: "hmac_key" });
  const env = mailEnv();
  delete env.CONSUMER_DB;
  await assert.rejects(send(env), { reason: "no_database" });
});

test("address normalisation", () => {
  assert.equal(mail.normaliseAddress("  Visitor@Example.COM "), "visitor@example.com");
  for (const bad of ["", "a", "a@", "@b.com", "a@b@c.com", "a b@c.com", "a@localhost", "x".repeat(250) + "@e.com"]) {
    assert.equal(mail.normaliseAddress(bad), null, bad);
  }
});

test("logs: only template, id, transport, status and error code", async () => {
  const env = mailEnv();
  const { lines } = await captureLogs(async () => {
    await mail.sendMail(env, { template: "sign_in_code", to: "visitor@example.com", params: code("903172"), idempotencyKey: "code:log" });
    await mail.sendMail(env, { template: "sign_in_code", to: "visitor@example.com", params: code("903172"), idempotencyKey: "code:log" });
    await mail.sendMail(env, { template: "sign_in_code", to: "bounce@example.com", params: code("903172"), idempotencyKey: "code:log2" });
  });
  assert.equal(lines.length, 3);
  for (const l of lines) {
    const o = JSON.parse(l);
    assert.deepEqual(Object.keys(o).sort(), ["id", "last_error_code", "level", "msg", "status", "template", "transport", "ts"]);
    assert.ok(!l.includes("visitor") && !l.includes("903172") && !l.includes("bounce@") && !l.includes("sign-in code"));
  }
});

// ---------------------------------------------------------------- webhook

async function postWebhook(call, env, transport, payload, { secret = env.MAIL_WEBHOOK_SECRET, t } = {}) {
  const body = JSON.stringify(payload);
  const sig = await events.signWebhookBody(secret, body, t);
  return call("POST", `/v1/webhooks/mail/${transport}`, { body, origin: null, headers: { "x-ga-mail-signature": sig } });
}

test("webhook: hard bounce suppresses the address; replays and soft bounces change nothing", async () => {
  const env = mailEnv();
  const call = caller(worker, env);
  await mail.sendMail(env, { template: "sign_in_code", to: "visitor@example.com", params: code(), idempotencyKey: "w1" });
  const msg = env.CONSUMER_DB.q("SELECT provider_message_id FROM mail_messages")[0];
  const soft = await postWebhook(call, env, "mock", { events: [{ id: "e0", type: "bounced", bounce: "soft", message_id: msg.provider_message_id }] });
  assert.equal(soft.status, 200);
  assert.equal(env.CONSUMER_DB.count("mail_suppressions"), 0);
  const ev = { events: [{ id: "e1", type: "bounced", bounce: "hard", message_id: msg.provider_message_id }] };
  assert.equal((await postWebhook(call, env, "mock", ev)).status, 200);
  assert.equal((await postWebhook(call, env, "mock", ev)).json.ok, true, "replay is 200");
  assert.equal(env.CONSUMER_DB.count("mail_suppressions"), 1);
  assert.equal(env.CONSUMER_DB.count("mail_events"), 2);
  assert.equal(env.CONSUMER_DB.q("SELECT status FROM mail_messages")[0].status, "bounced");
  const again = await mail.sendMail(env, { template: "sign_in_code", to: "visitor@example.com", params: code(), idempotencyKey: "w2" });
  assert.equal(again.status, "suppressed");
});

test("webhook: complaint suppresses with reason complaint", async () => {
  const env = mailEnv();
  const call = caller(worker, env);
  await mail.sendMail(env, { template: "sign_in_code", to: "c@example.com", params: code(), idempotencyKey: "c1" });
  const id = env.CONSUMER_DB.q("SELECT provider_message_id FROM mail_messages")[0].provider_message_id;
  await postWebhook(call, env, "mock", { events: [{ id: "x", type: "complained", message_id: id }] });
  assert.equal(env.CONSUMER_DB.q("SELECT reason FROM mail_suppressions")[0].reason, "complaint");
});

test("webhook: bad signature 401, stale timestamp 401, unknown transport 404, > 64 KB 413, junk 400", async () => {
  const env = mailEnv();
  const call = caller(worker, env);
  const ev = { events: [{ id: "e", type: "delivered", message_id: "m" }] };
  assert.equal((await postWebhook(call, env, "mock", ev, { secret: "z".repeat(40) })).status, 401);
  assert.equal((await postWebhook(call, env, "mock", ev, { t: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  assert.equal((await call("POST", "/v1/webhooks/mail/mock", { body: ev, origin: null })).status, 401);
  assert.equal((await postWebhook(call, env, "smtp", ev)).status, 404);
  const big = { events: [], pad: "x".repeat(70 * 1024) };
  assert.equal((await postWebhook(call, env, "mock", big)).status, 413);
  assert.equal((await postWebhook(call, env, "mock", { events: [{ id: "e", type: "opened", message_id: "m" }] })).status, 400);
  assert.equal(env.CONSUMER_DB.count("mail_events"), 0);
});

// ---------------------------------------------------------------- mock outbox route

test("GET /v1/internal/mail-mock: reads the outbox with mock on; 404 otherwise", async () => {
  const env = mailEnv();
  await mail.sendMail(env, { template: "sign_in_code", to: "visitor@example.com", params: code("555123"), idempotencyKey: "code:r" });
  const r = await caller(worker, env)("GET", "/v1/internal/mail-mock?idempotency_key=code:r");
  assert.equal(r.status, 200);
  assert.equal(r.json.messages.length, 1);
  assert.match(r.json.messages[0].text, /555123/);
  for (const o of [{ MAIL_TRANSPORT: "cloudflare" }, { SENTRY_ENVIRONMENT: "production" }, { ENVIRONMENT: "production" }]) {
    const r2 = await caller(worker, mailEnv(o))("GET", "/v1/internal/mail-mock?template=sign_in_code");
    assert.equal(r2.status, 404, JSON.stringify(o));
    assert.equal(r2.json.error, "not_found");
  }
});

// ---------------------------------------------------------------- prod config

test("check_prod_config: the runbook's test-only switches fail in production; sandbox and real values pass", () => {
  const errs = (v) => prodcheck.checkProductionVars(prodcheck.parseTableVars(`[env.production.vars]\nMAIL_TRANSPORT = "cloudflare"\n${v}\n`, "env.production.vars"));
  for (const bad of ['TEST_HOOKS = "1"', 'FAULT_INJECT = "submit_kill"', 'LOG_STRICT = "1"', 'PAYMENT_PROVIDER = "fake"', 'PAYMENT_MODE = "fake"', 'SUPPLIER = "mock"', 'SUPPLIER_MODE = "mock"', 'MAKER_ORIGIN_CHECK = "report"']) {
    assert.equal(errs(bad).length, 1, bad);
  }
  for (const ok of ['PAYMENT_PROVIDER = "stripe"', 'SUPPLIER = "prodigi"', 'SUPPLIER_MODE = "sandbox"', 'MAKER_ORIGIN_CHECK = "enforce"']) assert.deepEqual(errs(ok), [], ok);
  // The real file carries none of them (it still fails on MAIL_TRANSPORT
  // until the owner picks a provider, which keeps deploy:prod closed).
  const real = prodcheck.parseTableVars(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8"), "env.production.vars");
  assert.deepEqual(prodcheck.checkProductionVars(real).filter((e) => !e.startsWith("MAIL_TRANSPORT")), []);
});

test("check_prod_config: mock, missing transport and *_MOCK vars fail; a clean table passes", () => {
  const toml = (vars) => `name = "x"\n[env.production]\nname = "x"\n[env.production.vars]\n${vars}\n[env.staging.vars]\nMAIL_TRANSPORT = "mock"\n`;
  const errs = (v) => prodcheck.checkProductionVars(prodcheck.parseTableVars(toml(v), "env.production.vars"));
  assert.deepEqual(errs(`MAIL_TRANSPORT = "cloudflare"\nMAIL_FALLBACK_TRANSPORT = "http"`), []);
  assert.equal(errs(``).length, 1);
  assert.equal(errs(`MAIL_TRANSPORT = "mock"`).length, 1);
  assert.equal(errs(`MAIL_TRANSPORT = "cloudflare" # comment\nTURNSTILE_MOCK = "1"`).length, 1);
  assert.equal(errs(`MAIL_TRANSPORT = 'cloudflare'\nRENDER_MOCK = "1"\nAI_MOCK="1"`).length, 2);
  assert.equal(errs(`MAIL_TRANSPORT = "http"\nMAIL_ALLOWED_RECIPIENT_DOMAINS = "example.com"`).length, 1);
});
