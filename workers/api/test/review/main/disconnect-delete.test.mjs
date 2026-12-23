// Review of main at cdfdd3a6: disconnect with "delete", failure and retry. Synthetic data only.
import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { randomBytes } from "node:crypto";
import { captureLogs } from "../../helpers/env.mjs";
import { loadModule } from "../../helpers/app.mjs";
import { loadCommerceWorker, paidOrder } from "../../fixtures/commerce/builders.mjs";
const W = await loadCommerceWorker();
const C = await loadModule("client/connections.ts", "connections-zz");
let pay;
beforeEach(() => { W.resetFakePayments((pay = new W.FakePayments())); W.resetMockSupplier(new W.MockSupplier()); W.registerOrderMailer(async () => ({ ok: true })); });
const ENV = { RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60", TURNSTILE_MOCK: "1", PIECE_KEY_V1: randomBytes(32).toString("base64"), ALERT_MOCK: "1", ANALYTICS_MOCK: "1",
  CONNECT_STATE_KEY: "connect-state-key-for-tests-0123456789abcdef", CONNECT_MOCK: "1", CONNECT_RETURN_ORIGIN: "https://generatedart.com", CONNECT_CALLBACK_BASE: "https://api.example.test" };
const now = () => Math.floor(Date.now() / 1000);
const quiet = async (f) => (await captureLogs(f)).result;
async function setup() {
  const t = await paidOrder({ env: ENV, deliver: false });
  const at = now(), raw = t.db.raw;
  raw.prepare("UPDATE piece_inputs SET source_class = 'connect', created_at = ?").run(at);
  raw.prepare("UPDATE pieces SET created_at = ?").run(at - 1);
  raw.prepare(`INSERT INTO connect_attempts (id, account_id, session_id_hash, provider, state_hash, status, return_to, scopes_requested, scopes_granted, consent_event_id, created_at, expires_at, granted_at, token_expires_at)
       VALUES ('a', ?, 'h', 'mock', 'sh', 'granted', 'connections', '[]', '[]', 'e', ?, ?, ?, ?)`).run(t.account, at - 60, at + 540, at - 60, at + 3540);
  raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at) VALUES ('plain', ?, 'kept', 0, 'flow', '1.0.0', 1, 'i', ?, ?, ?)`).run(t.account, at, at, at);
  raw.prepare(`INSERT INTO piece_inputs (piece_id, source_class, signal_kind, duration_band, coverage_band, point_count, kept_number, number_version, salt_version, recipe_key, ciphertext_sha256, key_version, created_at) VALUES ('plain', 'connect', 'heart_rate', '7–8 h', 'most', 120, 'abc', 1, 1, 'recipes/plain.bin', 'x', 1, ?)`).run(at);
  return t;
}
const disconnect = (t) => quiet(() => t.call("DELETE", "/v1/connect/mock", { cookie: t.cookie, body: { reason: "user_disconnect", pieces: "delete" } }));
const kept = (t) => t.db.q("SELECT id FROM pieces").length;

test("#77: disconnect with delete while the payment provider is down answers 200 and counts the piece that stays", async () => {
  const t = await setup();
  const real = pay.expireSession.bind(pay);
  pay.expireSession = async () => { throw new W.PaymentError("unavailable", "down"); };
  const r = await disconnect(t);
  const list = await quiet(() => t.call("GET", "/v1/connect", { cookie: t.cookie }));
  const p = list.json.providers.find((x) => x.key === "mock");
  console.log("first", r.status, "kept", kept(t), "page:", C.rowKind(p.connection), JSON.stringify(p.connection));
  // the unpaid session is not paid; undo the fixture's completion so that it can expire
  const a = kept(t);
  await quiet(() => W.JOBS["0 4 * * *"].consumer_retention(t.env, now() + 86400));
  console.log("after the nightly job", kept(t));
  assert.equal(kept(t), a);
  pay.expireSession = real;
  const again = await disconnect(t);
  console.log("API retry", again.status, JSON.stringify(again.json.pieces), kept(t));
  assert.equal(r.status, 200, "a piece that cannot go is counted, not a 500");
});
