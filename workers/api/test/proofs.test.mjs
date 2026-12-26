// REL-308 (#54) proofs: versioning, immutability (SQL triggers), explicit
// approval bound to the verified master, owner isolation, samples,
// preview from the stored master, rollback switch. Synthetic inputs only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { apiDir } from "./helpers/d1.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { makePng } from "./fixtures/consumer-png.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const worker = await loadWorker();
const S = await loadModule("src/masters/service.ts", "proof-master-service");
const M = await loadModule("src/masters/mock.ts", "proof-master-mock");
const Ex = await loadModule("client/engine/examples.ts", "proof-examples");
const VARIANTS = readFileSync(join(apiDir, "test/fixtures/masters/variants.sql"), "utf8");
const sha = (b) => createHash("sha256").update(b).digest("hex");

function env(o = {}) {
  const e = makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40),
    CONSUMER_KEEP_ENABLED: "1", MASTER_RENDER_MOCK: "1", PROOFS_ENABLED: "1", ...o,
  });
  e.CONSUMER_DB.raw.exec(VARIANTS);
  return e;
}
async function member(e, call) {
  const acct = seedMember(e.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const s = seedSession(e.CONSUMER_DB, acct);
  const t = (await call("GET", "/v1/consents/texts?locale=en", { origin: null })).json;
  for (const purpose of ["make_artwork", "keep_recipe"]) {
    const text = t.texts.find((x) => x.purpose === purpose);
    await call("POST", "/v1/consents", { cookie: s.cookie, body: { purpose, policy_version: t.policy_version, text_hash: text.text_hash, age_18: true, locale: "en" } });
  }
  return { acct, ...s };
}
async function keepPiece(call, cookie, { sample = false } = {}) {
  const r = sample ? Ex.EXAMPLES[0].recipe : syntheticRecipe(1);
  const b = {
    schema_version: 1, engine_version: "1.0.0", style_id: sample ? Ex.EXAMPLES[0].painter : "flow", capture_t_ms: 12000,
    recipe: { points_q16: r.points.map((p) => Math.round(p * 65535)) },
    provenance: { source_class: "import", signal_kind: sample ? "other" : "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
    preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
  };
  const k = await call("POST", "/v1/pieces", { cookie, body: b, headers: { "Idempotency-Key": randomUUID() } });
  assert.equal(k.status, 201, k.text);
  return k.json.piece;
}
const A = { x: 0, y: 0, scale: 1000 }, B = { x: 50, y: 20, scale: 1100 };
const create = (call, cookie, id, crop = A, variant_id = "var_test_small") => call("POST", `/v1/pieces/${id}/proofs`, { cookie, body: { variant_id, crop } });
const approve = (call, cookie, id, pid, body = { acknowledged: true }) => call("POST", `/v1/pieces/${id}/proofs/${pid}/approve`, { cookie, body });
const row = (e, id) => e.CONSUMER_DB.raw.prepare("SELECT * FROM proofs WHERE id = ?").get(id);

test("approve crop A, then crop B: version 2, unapproved; proof 1 unchanged byte for byte; approval binds the verified master", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const c1 = await create(call, a.cookie, piece.id);
  assert.equal(c1.status, 201, c1.text);
  assert.equal(c1.json.proof.version, 1);
  assert.equal(c1.json.proof.state, "rendering");
  const pid1 = c1.json.proof.id;
  const g = await call("GET", `/v1/pieces/${piece.id}/proofs/${pid1}`, { cookie: a.cookie });
  assert.equal(g.json.proof.state, "ready", g.text);
  assert.equal(g.json.proof.variant.size_label, "Test small");
  // no sheet size set on this variant (#36, 0048): no inset rather than a guessed one
  assert.equal(g.json.proof.safe_inset_px, null);
  assert.equal((await approve(call, a.cookie, piece.id, pid1, {})).status, 422);
  const ap = await approve(call, a.cookie, piece.id, pid1);
  assert.equal(ap.status, 200, ap.text);
  assert.equal(ap.json.proof.state, "approved");
  const r1 = row(e, pid1);
  const m = e.CONSUMER_DB.raw.prepare("SELECT * FROM master_renders WHERE id = ?").get(r1.master_id);
  assert.equal(r1.master_sha256, m.sha256);
  assert.equal(r1.master_sha256, sha(e.CONSUMER_BUCKET.objects.get(m.r2_key).bytes));
  assert.equal(r1.master_key, m.r2_key);
  assert.equal(r1.ack_text_version, "proof-ack-draft-1");
  // repeat approve: same approved_at
  const again = await approve(call, a.cookie, piece.id, pid1);
  assert.equal(again.json.proof.approved_at, ap.json.proof.approved_at);
  // same crop again: 200 with the existing proof
  const same = await create(call, a.cookie, piece.id);
  assert.equal(same.status, 200);
  assert.equal(same.json.proof.id, pid1);
  // crop B: new version, unapproved
  const c2 = await create(call, a.cookie, piece.id, B);
  assert.equal(c2.status, 201, c2.text);
  assert.equal(c2.json.proof.version, 2);
  assert.equal(row(e, c2.json.proof.id).approved_at, null);
  assert.deepEqual(row(e, pid1), r1);
  const list = await call("GET", `/v1/pieces/${piece.id}/proofs`, { cookie: a.cookie });
  assert.deepEqual(list.json.proofs.map((p) => [p.version, p.state]), [[2, "ready"], [1, "approved"]]);
  // another variant numbers from 1
  e.CONSUMER_DB.raw.prepare("UPDATE master_renders SET created_at = created_at - 7200").run();
  const v2 = await create(call, a.cookie, piece.id, A, "var_test_small_b");
  assert.equal(v2.json.proof.version, 1);
});

test("SQL triggers: frozen columns never change; an approved row never changes; deletes still cascade", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const p1 = (await create(call, a.cookie, piece.id)).json.proof.id;
  const db = e.CONSUMER_DB.raw;
  assert.throws(() => db.prepare("UPDATE proofs SET crop_json = '{}' WHERE id = ?").run(p1), /proof_frozen_column/);
  assert.throws(() => db.prepare("UPDATE proofs SET master_id = 'x' WHERE id = ?").run(p1), /proof_frozen_column/);
  assert.throws(() => db.prepare("UPDATE proofs SET version = 9 WHERE id = ?").run(p1), /proof_frozen_column/);
  // an unapproved row may still take its approval
  await approve(call, a.cookie, piece.id, p1);
  for (const sql of ["UPDATE proofs SET approved_at = NULL", "UPDATE proofs SET master_sha256 = 'x'", "UPDATE proofs SET ack_text_version = 'v9'"]) {
    assert.throws(() => db.prepare(`${sql} WHERE id = ?`).run(p1), /proof_immutable/, sql);
  }
  assert.equal((await call("DELETE", `/v1/pieces/${piece.id}`, { cookie: a.cookie })).status, 204);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM proofs").get().n, 0);
});

test("approve before ready is proof_not_ready; after a failed render is proof_failed; a retry recovers", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  // queue without rendering: disable the inline mock run by creating through the service first
  const now = Math.floor(Date.now() / 1000);
  await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small", crop: A }, now);
  const c = await create(call, a.cookie, piece.id);
  assert.equal(c.status, 201, c.text);
  const pid = c.json.proof.id;
  assert.equal((await approve(call, a.cookie, piece.id, pid)).json.error, "proof_not_ready");
  const bad = { version: "boom", render: async () => { throw new Error("x"); } };
  for (let i = 0; i < 3; i++) await S.processQueue(e, bad, () => now, 1);
  const g = await call("GET", `/v1/pieces/${piece.id}/proofs/${pid}`, { cookie: a.cookie });
  assert.equal(g.json.proof.state, "failed");
  assert.deepEqual(g.json.proof.failure, { code: "render_error", retryable: true });
  assert.equal((await approve(call, a.cookie, piece.id, pid)).json.error, "proof_failed");
  assert.equal((await call("GET", `/v1/pieces/${piece.id}/proofs/${pid}/preview`, { cookie: a.cookie })).json.error, "not_ready");
  // POST the same crop again: the master retries in place, the proof stays the same row
  const retry = await create(call, a.cookie, piece.id);
  assert.equal(retry.status, 200);
  assert.equal(retry.json.proof.id, pid);
  assert.equal((await approve(call, a.cookie, piece.id, pid)).status, 200);
});

test("owner isolation: all five routes 404 with identical bodies; samples 409 at creation", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call), b = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const pid = (await create(call, a.cookie, piece.id)).json.proof.id;
  const strip = (t) => t.replace(/"request_id":"[^"]*"/, '"request_id":"-"');
  const routes = [
    ["POST", `/v1/pieces/${piece.id}/proofs`, { variant_id: "var_test_small", crop: B }],
    ["GET", `/v1/pieces/${piece.id}/proofs`],
    ["GET", `/v1/pieces/${piece.id}/proofs/${pid}`],
    ["GET", `/v1/pieces/${piece.id}/proofs/${pid}/preview`],
    ["POST", `/v1/pieces/${piece.id}/proofs/${pid}/approve`, { acknowledged: true }],
  ];
  const r0 = randomUUID(), r1 = randomUUID();
  for (const [m, p, body] of routes) {
    const theirs = await call(m, p, { cookie: b.cookie, body });
    const none = await call(m, p.replace(piece.id, r0).replace(pid, r1), { cookie: b.cookie, body });
    assert.equal(theirs.status, 404, `${m} ${p}`);
    assert.equal(strip(theirs.text), strip(none.text));
  }
  assert.equal(row(e, pid).approved_at, null);
  const sample = await keepPiece(call, a.cookie, { sample: true });
  const s = await create(call, a.cookie, sample.id);
  assert.equal(s.status, 409);
  assert.equal(s.json.error, "sample_not_printable");
  assert.equal((await create(call, a.cookie, piece.id, A, "var_retired")).json.error, "variant_unavailable");
  assert.equal((await create(call, a.cookie, piece.id, { x: 1, y: 0, scale: 1000 })).json.error, "invalid_crop");
});

test("preview comes from the stored master's preview: known mock pattern, private no-store, no metadata chunk", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const pid = (await create(call, a.cookie, piece.id)).json.proof.id;
  const r = await call("GET", `/v1/pieces/${piece.id}/proofs/${pid}/preview`, { cookie: a.cookie });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  const p = row(e, pid);
  const m = e.CONSUMER_DB.raw.prepare("SELECT * FROM master_renders WHERE id = ?").get(p.master_id);
  const expected = await M.mockPreviewPng(S.jobOf(m));
  const res = await worker.fetch(new Request(`https://api.generatedart.com/v1/pieces/${piece.id}/proofs/${pid}/preview`, { headers: { Cookie: a.cookie, Origin: "https://generatedart.com" } }), e, call.ctx);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(sha(bytes), sha(expected));
  const text = Buffer.from(bytes).toString("latin1");
  for (const t of ["tEXt", "iTXt", "zTXt", "eXIf", "tIME"]) assert.ok(!text.includes(t), t);
});

test("rollback: PROOFS_ENABLED off closes create and approve with 503; reads keep working", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const pid = (await create(call, a.cookie, piece.id)).json.proof.id;
  e.PROOFS_ENABLED = "0";
  assert.equal((await create(call, a.cookie, piece.id, B)).json.error, "proofs_closed");
  assert.equal((await approve(call, a.cookie, piece.id, pid)).json.error, "proofs_closed");
  assert.equal((await call("GET", `/v1/pieces/${piece.id}/proofs/${pid}`, { cookie: a.cookie })).status, 200);
});

test("REL-604a events: piece_kept once per new piece, proof_approved once per approval, piece_deleted on delete; no id in any line", async () => {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => { lines.push(a.join(" ")); };
  try {
    const e = env({ ANALYTICS_MOCK: "1" }), call = caller(worker, e);
    const a = await member(e, call);
    const piece = await keepPiece(call, a.cookie);
    const pid = (await create(call, a.cookie, piece.id)).json.proof.id;
    await approve(call, a.cookie, piece.id, pid);
    await approve(call, a.cookie, piece.id, pid); // repeat: same approval, no second event
    assert.equal((await call("DELETE", `/v1/pieces/${piece.id}`, { cookie: a.cookie })).status, 204);
    const events = lines.filter((l) => l.includes('"msg":"analytics_event"')).map((l) => JSON.parse(l));
    assert.deepEqual(events.map((x) => x.event), ["piece_kept", "proof_approved", "piece_deleted"]);
    for (const x of events) assert.deepEqual(x.props, []);
    const all = events.map((x) => JSON.stringify(x)).join("\n");
    for (const secret of [piece.id, pid, piece.kept_number, a.acct]) assert.ok(!all.includes(secret));
  } finally {
    console.log = orig;
  }
});

test("safe_inset_px uses the variant's px per mm once variants carry sheet_w_mm: 5 mm on a 360 px, 30 mm sheet is 60 px", async () => {
  const e = env(), call = caller(worker, e);
  e.CONSUMER_DB.raw.exec("UPDATE variants SET sheet_w_mm = 30 WHERE id = 'var_test_small';");
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const pid = (await create(call, a.cookie, piece.id)).json.proof.id;
  const g = await call("GET", `/v1/pieces/${piece.id}/proofs/${pid}`, { cookie: a.cookie });
  assert.equal(g.json.proof.safe_inset_px, 60);
});

test("render_quota names its reason: one render at a time, or the hour's limit; a proof says whether it still waits", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const now = Math.floor(Date.now() / 1000), db = e.CONSUMER_DB.raw;
  await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small", crop: A }, now);
  const pid = (await create(call, a.cookie, piece.id)).json.proof.id;
  const read = async () => (await call("GET", `/v1/pieces/${piece.id}/proofs/${pid}`, { cookie: a.cookie })).json.proof;
  assert.deepEqual([(await read()).state, (await read()).waiting], ["rendering", true]);
  const second = await create(call, a.cookie, piece.id, B);
  assert.deepEqual([second.status, second.json.error, second.json.reason], [429, "render_quota", "render_in_progress"]);
  db.prepare("UPDATE master_renders SET state = 'rendering', started_at = ?").run(now);
  assert.deepEqual([(await read()).state, (await read()).waiting], ["rendering", false]);
  db.prepare("UPDATE master_renders SET state = 'failed', finished_at = ?").run(now);
  const row = db.prepare("SELECT * FROM master_renders").get(), cols = Object.keys(row);
  for (let i = 0; i < 5; i++) db.prepare(`INSERT INTO master_renders (${cols}) VALUES (${cols.map(() => "?")})`).run(...cols.map((c) => (c === "id" ? `m${i}` : c === "crop_hash" ? `h${i}` : row[c])));
  const third = await create(call, a.cookie, piece.id, B);
  assert.deepEqual([third.status, third.json.error, third.json.reason], [429, "render_quota", "hourly_limit"]);
});

test("artwork on a proof: words and the preview's address for the owner, no recipe and no kept number; another account and a visitor get nothing", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call), b = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const pid = (await create(call, a.cookie, piece.id)).json.proof.id, at = `/v1/pieces/${piece.id}/proofs/${pid}`;
  const r = await call("GET", at, { cookie: a.cookie });
  assert.match(r.json.proof.artwork.description, /^Long flowing strokes/);
  assert.equal(r.json.proof.artwork.preview_url, `/v1/pieces/${piece.id}/preview`);
  assert.ok(piece.kept_number && !r.text.includes(piece.kept_number));
  assert.ok(!r.text.includes("points_q16"));
  assert.equal((await call("GET", at, { cookie: b.cookie })).status, 404);
  assert.ok([401, 404].includes((await call("GET", at, {})).status));
});
