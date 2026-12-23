// REL-305 (#46) kept pieces: owner isolation, encrypted recipe storage,
// delete with fault injection, idempotency, consent, samples, preview
// cleaning, fail-closed configuration, merge and withdrawal hooks.
// Every input is synthetic; sentinels follow REL-510a (#40).
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { loadWorker, loadModule, caller, ORIGIN } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedAccount, seedSession, captureLogs } from "./helpers/env.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { makePng, chunk } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const worker = await loadWorker();
const crypto_ = await loadModule("src/consumer/pieces/crypto.ts", "piece-crypto");
const number_ = await loadModule("src/consumer/number.ts", "piece-number");
const guard = await loadModule("src/consumer/pieces/guard.ts", "piece-guard");
const Ex = await loadModule("client/engine/examples.ts", "examples");

const KEY = randomBytes(32).toString("base64");
const SALT = "s".repeat(40);
const SENTINEL_DEVICE = "Pixel Watch 9 SENTINEL";
const q16 = (r) => r.points.map((p) => Math.round(p * 65535));

function pEnv(o = {}) {
  return makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: KEY, SIGNAL_SALT: SALT, CONSUMER_KEEP_ENABLED: "1", ...o,
  });
}
async function giveAll(call, cookie) {
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const text = t.texts.find((x) => x.purpose === purpose);
    const r = await call("POST", "/v1/consents", { cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
    assert.ok(r.status === 201 || r.status === 200, `consent ${purpose}: ${r.status}`);
  }
}
async function member(env, call, { consent = true } = {}) {
  const acct = seedMember(env.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const s = seedSession(env.CONSUMER_DB, acct);
  if (consent) await giveAll(call, s.cookie);
  return { acct, ...s };
}
function body(o = {}, seed = 1) {
  return {
    schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000,
    recipe: { points_q16: q16(syntheticRecipe(seed)) },
    provenance: { source_class: "import", signal_kind: "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
    preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
    ...o,
  };
}
const keep = (call, cookie, b = body(), key = randomUUID()) => call("POST", "/v1/pieces", { cookie, body: b, headers: { "Idempotency-Key": key } });
const rows = (env, table) => env.CONSUMER_DB.raw.prepare(`SELECT * FROM ${table}`).all();

test("owner isolation: B gets the same 404 as a random id for get, preview and delete; list excludes; no cookie is 401", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call), b = await member(env, call);
  const k = await keep(call, a.cookie);
  assert.equal(k.status, 201, k.text);
  const id = k.json.piece.id;
  assert.match(k.json.piece.kept_number, /^[0-9a-f]{64}$/);
  assert.equal(k.headers.get("cache-control"), "no-store");
  const random = randomUUID();
  for (const [m, p] of [["GET", `/v1/pieces/${id}`], ["GET", `/v1/pieces/${id}/preview`], ["DELETE", `/v1/pieces/${id}`]]) {
    const theirs = await call(m, p, { cookie: b.cookie });
    const none = await call(m, p.replace(id, random), { cookie: b.cookie });
    assert.equal(theirs.status, 404);
    // byte-identical apart from the per-request id the access middleware adds
    const strip = (t) => t.replace(/"request_id":"[^"]*"/, '"request_id":"-"');
    assert.equal(strip(theirs.text), strip(none.text));
  }
  assert.deepEqual((await call("GET", "/v1/pieces", { cookie: b.cookie })).json.pieces, []);
  const mine = (await call("GET", "/v1/pieces", { cookie: a.cookie })).json.pieces;
  assert.deepEqual(mine.map((p) => p.id), [id]);
  assert.equal(mine[0].kept_number, undefined);
  assert.equal((await call("GET", `/v1/pieces/${id}`, { cookie: null })).status, 401);
  assert.equal((await call("GET", "/v1/pieces", {})).status, 401);
  const got = await call("GET", `/v1/pieces/${id}`, { cookie: a.cookie });
  assert.equal(got.status, 200);
  assert.deepEqual(got.json.piece.recipe.points_q16, body().recipe.points_q16);
  assert.equal(got.json.piece.capture_t_ms, 12000);
  assert.equal(got.json.piece.kept_number, k.json.piece.kept_number);
});

test("storage: the recipe object is ciphertext bound to its piece id; no points in D1; no window/zone/device column", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  const b = body();
  const k = await keep(call, a.cookie, b);
  const id = k.json.piece.id;
  const obj = env.CONSUMER_BUCKET.objects.get(`recipes/${id}.bin`).bytes;
  const asText = Buffer.from(obj).toString("latin1");
  assert.ok(!asText.includes(JSON.stringify(b.recipe.points_q16).slice(1, 40)));
  const seq = Buffer.alloc(20); b.recipe.points_q16.slice(0, 10).forEach((p, i) => seq.writeUInt16BE(p, i * 2));
  assert.ok(!Buffer.from(obj).includes(seq));
  const plain = await crypto_.decryptRecipe({ 1: KEY }, id, obj);
  assert.deepEqual(plain.points_q16, b.recipe.points_q16);
  assert.equal(plain.style_id, "flow");
  await assert.rejects(crypto_.decryptRecipe({ 1: KEY }, randomUUID(), obj), (e) => e.code === "decrypt_failed");
  const dump = JSON.stringify([rows(env, "pieces"), rows(env, "piece_inputs")]);
  assert.ok(!dump.includes(String(b.recipe.points_q16.slice(0, 5))));
  for (const t of ["pieces", "piece_inputs"]) {
    const cols = env.CONSUMER_DB.raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    assert.deepEqual(cols.filter((c) => /window|start|end|zone|device/.test(c)), [], t);
  }
  const keys = env.CONSUMER_BUCKET.keys();
  assert.deepEqual(keys, [`previews/${id}.png`, `recipes/${id}.bin`]);
});

test("REL-303 (#45): the number stored at Keep equals the HMAC recomputed from the decrypted recipe", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  const id = (await keep(call, a.cookie)).json.piece.id;
  const [row] = rows(env, "piece_inputs");
  const plain = await crypto_.decryptRecipe({ 1: KEY }, id, env.CONSUMER_BUCKET.objects.get(`recipes/${id}.bin`).bytes);
  const again = await number_.deriveKeptNumber(SALT, plain);
  assert.deepEqual([row.kept_number, row.number_version, row.salt_version], [again.kept_number, again.number_version, again.salt_version]);
  assert.equal(row.point_count, plain.points_q16.length);
  const other = plain.points_q16.slice();
  other[5] ^= 1;
  assert.notEqual((await number_.deriveKeptNumber(SALT, { ...plain, points_q16: other })).kept_number, row.kept_number, "one changed point no longer matches");
});

test("REL-303 (#45): the kept number is only in the owner's own piece bodies: no log, analytics, header, list, preview, consent, R2 key or metadata, KV or mail", async () => {
  const points = [];
  const env = pEnv({ ANALYTICS: { writeDataPoint: (p) => points.push(p) } }), call = caller(worker, env);
  const out = {}; // surface -> text
  const add = (name, v) => { out[name] = (out[name] ?? "") + (typeof v === "string" ? v : JSON.stringify(v)); };
  let number, permitted;
  const { lines } = await captureLogs(async () => {
    const a = await member(env, call), b = await member(env, call);
    const head = (r) => add("response headers", [...r.headers]);
    const k = await keep(call, a.cookie);
    const id = k.json.piece.id;
    number = k.json.piece.kept_number;
    const got = await call("GET", `/v1/pieces/${id}`, { cookie: a.cookie });
    permitted = k.text + got.text;
    head(k); head(got);
    for (const [name, m, p, who] of [
      ["piece list", "GET", "/v1/pieces", a], ["preview bytes", "GET", `/v1/pieces/${id}/preview`, a], ["consents", "GET", "/v1/consents", a],
      ["session", "GET", "/v1/session", a], ["another account", "GET", `/v1/pieces/${id}`, b],
    ]) {
      const r = await call(m, p, { cookie: who.cookie });
      assert.equal(r.status, name === "another account" ? 404 : 200, name);
      head(r); add(name, r.text);
    }
    for (const [key, o] of env.CONSUMER_BUCKET.objects) { add("R2 keys", key); add("R2 metadata", { ...o, bytes: undefined }); add("R2 objects", Buffer.from(o.bytes).toString("latin1")); }
    for (const kv of ["RATE_LIMIT", "SESSIONS"]) add("KV", [...(env[kv].map ?? env[kv].store ?? env[kv].m ?? [])]);
    const tables = env.CONSUMER_DB.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name);
    for (const t of tables) if (t !== "piece_inputs") add("other D1 tables", rows(env, t));
    const del = await call("DELETE", `/v1/pieces/${id}`, { cookie: a.cookie });
    head(del);
  });
  add("logs", lines.join("\n"));
  add("analytics", points);
  assert.match(number, /^[0-9a-f]{64}$/);
  const parts = Array.from({ length: 57 }, (_, i) => number.slice(i, i + 8));
  const hit = (text) => { const t = text.toLowerCase(); return parts.some((p) => t.includes(p)); };
  assert.ok(hit(permitted), "the search finds the number where it is allowed");
  assert.ok(lines.length > 0 && points.length > 0 && out.KV.length > 10, "there was output to search");
  assert.deepEqual(Object.entries(out).filter(([, t]) => hit(t)).map(([n]) => n), []);
});

test("delete: 204, rows and objects gone, then 404; an injected R2 failure leaves `deleting` (reads 404) and a repeat completes", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  const id = (await keep(call, a.cookie)).json.piece.id;
  await env.CONSUMER_BUCKET.put(`masters/draft/${id}/v1.png`, new Uint8Array([1]));
  assert.equal((await call("DELETE", `/v1/pieces/${id}`, { cookie: a.cookie })).status, 204);
  assert.deepEqual(rows(env, "pieces"), []);
  assert.deepEqual(rows(env, "piece_inputs"), []);
  assert.deepEqual(env.CONSUMER_BUCKET.keys().filter((k) => !k.startsWith("ops/deletion-ledger/")), []);
  assert.equal((await call("GET", `/v1/pieces/${id}`, { cookie: a.cookie })).status, 404);
  assert.equal((await call("DELETE", `/v1/pieces/${id}`, { cookie: a.cookie })).status, 404);

  const id2 = (await keep(call, a.cookie)).json.piece.id;
  env.CONSUMER_BUCKET.failNext("delete");
  await assert.rejects(call("DELETE", `/v1/pieces/${id2}`, { cookie: a.cookie }).then((r) => { if (r.status >= 500) throw new Error(String(r.status)); return r; }));
  assert.equal(rows(env, "pieces")[0].status, "deleting");
  assert.equal((await call("GET", `/v1/pieces/${id2}`, { cookie: a.cookie })).status, 404);
  assert.equal((await call("GET", "/v1/pieces", { cookie: a.cookie })).json.pieces.length, 0);
  assert.equal((await call("DELETE", `/v1/pieces/${id2}`, { cookie: a.cookie })).status, 204);
  assert.deepEqual(rows(env, "pieces"), []);
  assert.deepEqual(env.CONSUMER_BUCKET.keys().filter((k) => !k.startsWith("ops/deletion-ledger/")), []);
});

test("key rotation: with PIECE_KEY_V2 set new pieces use it and old ones still open; without V1 the old ones answer 503 and are not lost", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  const old = (await keep(call, a.cookie, body({}, 1))).json.piece.id;
  env.PIECE_KEY_V2 = randomBytes(32).toString("base64");
  const fresh = (await keep(call, a.cookie, body({}, 2))).json.piece.id;
  const version = (id) => env.CONSUMER_DB.raw.prepare("SELECT key_version v FROM piece_inputs WHERE piece_id = ?").get(id).v;
  for (const [id, v, seed] of [[old, 1, 1], [fresh, 2, 2]]) {
    assert.equal(env.CONSUMER_BUCKET.objects.get(`recipes/${id}.bin`).bytes[1], v, "the object names its key");
    assert.equal(version(id), v);
    const r = await call("GET", `/v1/pieces/${id}`, { cookie: a.cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.piece.recipe.points_q16, body({}, seed).recipe.points_q16);
  }
  const v1 = env.PIECE_KEY_V1;
  delete env.PIECE_KEY_V1;
  assert.equal((await call("GET", `/v1/pieces/${old}`, { cookie: a.cookie })).status, 503);
  assert.equal((await call("GET", `/v1/pieces/${fresh}`, { cookie: a.cookie })).status, 200);
  env.PIECE_KEY_V1 = v1;
  assert.equal((await call("GET", `/v1/pieces/${old}`, { cookie: a.cookie })).status, 200);
  env.PIECE_KEY_V2 = "not a key";
  assert.equal((await keep(call, a.cookie, body({}, 3))).status, 503, "a malformed new key stops Keep; it does not fall back");
});

test("idempotency: two concurrent POSTs with one key → one row, one recipe object, same id; aborted after insert then retried → one kept piece", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  const key = randomUUID();
  const [r1, r2] = await Promise.all([keep(call, a.cookie, body(), key), keep(call, a.cookie, body(), key)]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 201]);
  assert.equal(r1.json.piece.id, r2.json.piece.id);
  assert.equal(rows(env, "pieces").length, 1);
  assert.equal(env.CONSUMER_BUCKET.keys("recipes/").length, 1);
  // same key, different recipe → conflict
  assert.equal((await keep(call, a.cookie, body({}, 2), key)).json.error, "idempotency_conflict");

  const key2 = randomUUID();
  env.CONSUMER_BUCKET.failNext("put");
  const aborted = await keep(call, a.cookie, body({}, 3), key2).catch((e) => ({ status: 500, e }));
  assert.ok(aborted.status >= 500);
  assert.equal(rows(env, "pieces").filter((p) => p.status === "saving").length, 1);
  const retried = await keep(call, a.cookie, body({}, 3), key2);
  assert.equal(retried.status, 200);
  assert.equal(retried.json.piece.status, "kept");
  assert.equal(rows(env, "pieces").filter((p) => p.status === "saving").length, 0);
  assert.equal(rows(env, "pieces").length, 2);
  assert.equal((await keep(call, a.cookie, body(), "not-a-uuid")).json.error, "idempotency_key_required");
});

test("consent: without keep_recipe the POST is 403 consent_required and writes nothing", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call, { consent: false });
  const r = await keep(call, a.cookie);
  assert.deepEqual([r.status, r.json.error], [403, "consent_required"]);
  assert.deepEqual(rows(env, "pieces"), []);
  assert.deepEqual(env.CONSUMER_BUCKET.keys(), []);
  // guest: requireMember refuses before anything is written
  const g = seedAccount(env.CONSUMER_DB);
  const gs = seedSession(env.CONSUMER_DB, g);
  assert.equal((await keep(call, gs.cookie)).status, 403);
});

test("samples: a shipped example sent as import is stored is_sample=1, orderable false; is_sample in the body is unknown_field; guard refuses", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  const ex = Ex.EXAMPLES[0];
  const b = body({ style_id: ex.painter, recipe: { points_q16: q16(ex.recipe) } });
  b.provenance.signal_kind = "other";
  const k = await keep(call, a.cookie, b);
  assert.equal(k.status, 201, k.text);
  assert.deepEqual([k.json.piece.is_sample, k.json.piece.orderable, k.json.piece.provenance.source_class], [true, false, "sample"]);
  assert.equal(rows(env, "pieces")[0].is_sample, 1);
  assert.equal((await keep(call, a.cookie, { ...b, is_sample: false })).json.error, "unknown_field");
  await assert.rejects(guard.assertOrderable(env.CONSUMER_DB, k.json.piece.id, a.acct), (e) => e.code === "sample_not_orderable" && e.status === 422);
  const own = await keep(call, a.cookie);
  await guard.assertOrderable(env.CONSUMER_DB, own.json.piece.id, a.acct);
  await assert.rejects(guard.assertOrderable(env.CONSUMER_DB, own.json.piece.id, "someone-else"), (e) => e.code === "not_found");
});

test("preview: tEXt and eXIf chunks are dropped; a JPEG and a 6000 px PNG are invalid_preview", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  const dirty = makePng(300, 400, { extra: [chunk("tEXt", Buffer.from("Source\0" + SENTINEL_DEVICE, "latin1")), chunk("eXIf", Buffer.from("MM\0*" + SENTINEL_DEVICE, "latin1")), chunk("tIME", Buffer.alloc(7, 1))] });
  const k = await keep(call, a.cookie, body({ preview: { png_base64: dirty.toString("base64"), width: 300, height: 400 } }));
  assert.equal(k.status, 201, k.text);
  const stored = Buffer.from(env.CONSUMER_BUCKET.objects.get(`previews/${k.json.piece.id}.png`).bytes);
  assert.ok(!stored.includes(Buffer.from(SENTINEL_DEVICE)));
  for (const t of ["tEXt", "eXIf", "tIME"]) assert.ok(!stored.includes(Buffer.from(t)), t);
  const res = await worker.fetch(new Request(`https://api.generatedart.com/v1/pieces/${k.json.piece.id}/preview`, { headers: { cookie: a.cookie } }), env, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(stored));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, ...new Array(40).fill(0)]);
  assert.equal((await keep(call, a.cookie, body({ preview: { png_base64: jpeg.toString("base64"), width: 300, height: 400 } }))).json.error, "invalid_preview");
  assert.equal((await keep(call, a.cookie, body({ preview: { png_base64: makePng(6000, 8000).toString("base64"), width: 6000, height: 8000 } }))).json.error, "invalid_preview");
  assert.equal((await keep(call, a.cookie, body({ preview: undefined }))).json.error, "invalid_preview");
});

test("fail closed: no PIECE_KEY_V1 or no bucket → 503 storage_unconfigured; no salt → 503 derivation_unconfigured; flag off → 503 keep_unavailable; nothing written", async () => {
  for (const [o, code] of [[{ PIECE_KEY_V1: undefined }, "storage_unconfigured"], [{ PIECE_KEY_V1: "short" }, "storage_unconfigured"], [{ CONSUMER_BUCKET: undefined }, "storage_unconfigured"], [{ SIGNAL_SALT: undefined }, "derivation_unconfigured"], [{ CONSUMER_KEEP_ENABLED: "0" }, "keep_unavailable"]]) {
    const env = pEnv(o), call = caller(worker, env);
    const a = await member(env, call);
    const r = await keep(call, a.cookie);
    assert.deepEqual([r.status, r.json.error], [503, code]);
    assert.deepEqual(rows(env, "pieces"), [], code);
    if (env.CONSUMER_BUCKET) assert.deepEqual(env.CONSUMER_BUCKET.keys(), [], code);
  }
});

test("forbidden fields and unnormalised recipes never reach storage", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  for (const extra of [{ bpm: 61 }, { window_start: 1700000123 }, { device: SENTINEL_DEVICE }, { preview_number: "0x5EED" }]) {
    assert.deepEqual([(await keep(call, a.cookie, body(extra))).json.error], ["unknown_field"]);
  }
  const raw = body(); raw.recipe.points_q16 = Array.from({ length: 300 }, (_, i) => 48 + (i % 124));
  assert.equal((await keep(call, a.cookie, raw)).status, 422);
  assert.deepEqual(rows(env, "pieces"), []);
});

test("withdrawing keep_recipe deletes the account's pieces and reports the count", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  await keep(call, a.cookie); await keep(call, a.cookie, body({}, 2));
  const list = (await call("GET", "/v1/consents", { cookie: a.cookie })).json;
  const kr = (list.consents ?? list.events ?? list).find((x) => x.purpose === "keep_recipe" && x.state === "given");
  const w = await call("POST", `/v1/consents/${kr.id}/withdraw`, { cookie: a.cookie });
  assert.equal(w.status, 200, w.text);
  assert.ok(JSON.stringify(w.json).includes("pieces_deleted:2"), w.text);
  assert.deepEqual(rows(env, "pieces"), []);
  assert.deepEqual(env.CONSUMER_BUCKET.keys().filter((k) => !k.startsWith("ops/deletion-ledger/")), []);
});

test("merge rule: pieces is registered to repoint guest rows to the member", async () => {
  const merge = await loadModule("src/consumer/pieces/handlers.ts", "pieces-handlers");
  void merge;
  const m = await loadModule("src/consumer/merge.ts", "merge-only");
  // a fresh bundle of merge.ts has only its own rules; the worker bundle registers pieces at import
  assert.ok(Array.isArray(m.MERGE_RULES));
  const all = await loadModule("test/helpers/merge-rules.ts", "merge-rules");
  assert.ok(all.rules().some((r) => r.table === "pieces" && r.mode === "repoint"));
});

test("body size: a Keep body over the 1 MiB maker limit and under REL-305's 3 MB is accepted; over 3 MB is 413", async () => {
  const env = pEnv(), call = caller(worker, env);
  const a = await member(env, call);
  // a real 600×800 engine capture can be well over 750 kB of PNG, i.e. over 1 MiB once base64 in JSON
  const big = (n) => makePng(600, 800, { extra: [chunk("prVt", randomBytes(n))] }).toString("base64");
  const mid = body({ preview: { png_base64: big(1_200_000), width: 600, height: 800 } });
  assert.ok(JSON.stringify(mid).length > 1024 * 1024 && JSON.stringify(mid).length < 3 * 1024 * 1024);
  const k = await keep(call, a.cookie, mid);
  assert.equal(k.status, 201, `${k.status} ${k.text.slice(0, 120)}`);
  const over = body({ preview: { png_base64: big(2_400_000), width: 600, height: 800 } });
  assert.ok(JSON.stringify(over).length > 3 * 1024 * 1024);
  const r = await keep(call, a.cookie, over);
  assert.equal(r.status, 413);
  assert.equal(rows(env, "pieces").length, 1);
});
