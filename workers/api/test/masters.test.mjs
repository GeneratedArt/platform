// REL-307 (#53) print masters: streaming verifier, deterministic mock
// renderer, request/claim/run/reap lifecycle, quotas, owner isolation,
// sample refusal, delete cascade and the copy to masters/ordered/.
// Every input is synthetic.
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
const V = await loadModule("src/masters/verify.ts", "master-verify");
const M = await loadModule("src/masters/mock.ts", "master-mock");
const P = await loadModule("src/masters/png.ts", "master-png");
const S = await loadModule("src/masters/service.ts", "master-service");

const VARIANTS = readFileSync(join(apiDir, "test/fixtures/masters/variants.sql"), "utf8");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const streamOf = (bytes, size = bytes.length) => new ReadableStream({
  start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.subarray(i, i + size)); c.close(); },
});
const job = (o = {}) => ({
  id: "00000000-0000-4000-8000-000000000001", piece_id: "00000000-0000-4000-8000-0000000000aa", variant_id: "var_test_small",
  crop: { x: 0, y: 0, scale: 1000 }, crop_hash: "c".repeat(64), engine_version: "1.0.0", width_px: 360, height_px: 480, ...o,
});
const want = { width: 360, height: 480 };

function env(o = {}) {
  const e = makeEnv({
    TURNSTILE_MOCK: "1", MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), EMAIL_CODE_KEY: "e".repeat(48),
    CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SIGNAL_SALT: "s".repeat(40),
    CONSUMER_KEEP_ENABLED: "1", MASTER_RENDER_MOCK: "1", ...o,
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
async function keepPiece(call, cookie, { seed = 1, sample = false } = {}) {
  const Ex = await loadModule("client/engine/examples.ts", "examples");
  const points = sample ? Ex.EXAMPLES[0].recipe : syntheticRecipe(seed);
  const b = {
    schema_version: 1, engine_version: "1.0.0", style_id: sample ? Ex.EXAMPLES[0].painter : "flow", capture_t_ms: 12000,
    recipe: { points_q16: points.points.map((p) => Math.round(p * 65535)) },
    // a shipped example is recognised server-side whatever the client claims
    provenance: { source_class: "import", signal_kind: sample ? "other" : "heart_rate", duration_band: "7–8 h", coverage_band: "most" },
    preview: { png_base64: makePng(300, 400).toString("base64"), width: 300, height: 400 },
  };
  const r = await call("POST", "/v1/pieces", { cookie, body: b, headers: { "Idempotency-Key": randomUUID() } });
  assert.ok(r.status === 201 || r.status === 200, r.text);
  return r.json.piece;
}
const reqMaster = (call, cookie, id, body = { variant_id: "var_test_small" }) => call("POST", `/v1/pieces/${id}/masters`, { cookie, body });

// ---------------------------------------------------------------- verifier

test("verifier accepts the mock master, in one read or in 1-byte reads, with the file's SHA-256", async () => {
  const png = await M.mockMasterPng(job());
  for (const size of [png.length, 4096, 1]) {
    const r = await V.verifyMasterStream(streamOf(png, size), want);
    assert.equal(r.ok, true, `${size}: ${r.code}`);
    assert.equal(r.sha256, sha(png));
    assert.equal(r.bytes, png.length);
  }
});

test("verifier mismatch fixtures: each defect fails with its own code", async () => {
  const good = await M.mockMasterPng(job());
  const cases = [
    ["wrong_size", good, { width: 361, height: 480 }],
    ["no_srgb", await M.mockMasterPng(job(), { omitSrgb: true }), want],
    ["forbidden_chunk", await M.mockMasterPng(job(), { extra: P.chunk("tEXt", new TextEncoder().encode("Author\0SENTINEL")) }), want],
    ["forbidden_chunk", await M.mockMasterPng(job(), { extra: P.chunk("eXIf", new Uint8Array(8)) }), want],
    ["trailing_bytes", P.concat([good, new Uint8Array([0])]), want],
    ["truncated", good.subarray(0, good.length - 6), want],
    ["not_png", new TextEncoder().encode("GIF89a...."), want],
    ["no_ihdr", P.concat([P.PNG_SIG, P.SRGB_CHUNK()]), want],
  ];
  for (const [code, bytes, w] of cases) {
    const r = await V.verifyMasterStream(streamOf(bytes, 777), w);
    assert.equal(r.ok, false, code);
    assert.equal(r.code, code);
  }
  // 16-bit depth and palette colour type
  const ih = (depth, ct) => { const d = new Uint8Array(13); new DataView(d.buffer).setUint32(0, 360); new DataView(d.buffer).setUint32(4, 480); d[8] = depth; d[9] = ct; return P.chunk("IHDR", d); };
  const tail = good.subarray(8 + 25);
  assert.equal((await V.verifyMasterStream(streamOf(P.concat([P.PNG_SIG, ih(16, 2), tail])), want)).code, "wrong_depth");
  assert.equal((await V.verifyMasterStream(streamOf(P.concat([P.PNG_SIG, ih(8, 3), tail])), want)).code, "wrong_colour_type");
});

test("reproducibility: full-size 3600×4800 mock master verifies and repeats byte for byte; inputs change the hash", async () => {
  const full = job({ variant_id: "var_giclee_30x40", width_px: 3600, height_px: 4800 });
  const a = await M.mockMasterPng(full), b = await M.mockMasterPng(full);
  assert.equal(sha(a), sha(b));
  const r = await V.verifyMasterStream(streamOf(a, 1 << 16), { width: 3600, height: 4800 });
  assert.equal(r.ok, true, r.code);
  const other = await M.mockMasterPng({ ...full, crop_hash: "d".repeat(64) });
  assert.notEqual(sha(other), sha(a));
  const prev = await M.mockPreviewPng(full);
  const pv = await V.verifyMasterStream(streamOf(prev), { width: 900, height: 1200 });
  assert.equal(pv.ok, true, pv.code);
});

test("crop validation: identity default, bounds, integers, no extra keys; hash is order-independent", async () => {
  assert.deepEqual(S.validateCrop(undefined), { x: 0, y: 0, scale: 1000 });
  assert.deepEqual(S.validateCrop({ scale: 2000, x: 1000, y: 500 }), { x: 1000, y: 500, scale: 2000 });
  for (const bad of [{ x: 0, y: 0, scale: 999 }, { x: 1, y: 0, scale: 1000 }, { x: 0, y: 0, scale: 1500.5 }, { x: 0, y: 0, scale: 1000, z: 1 }, [], "x", { x: -1, y: 0, scale: 1200 }, { x: 0, y: 0, scale: 5000 }]) {
    assert.throws(() => S.validateCrop(bad), (e) => e.code === "invalid_crop", JSON.stringify(bad));
  }
  assert.equal(await S.cropHash({ x: 1, y: 2, scale: 1500 }), await S.cropHash({ scale: 1500, y: 2, x: 1 }));
});

// ---------------------------------------------------------------- routes

test("request → ready: one verified stored master with SHA-256, preview served, file never served", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const r = await reqMaster(call, a.cookie, piece.id);
  assert.equal(r.status, 202, r.text);
  const mid = r.json.master.id;
  const g = await call("GET", `/v1/pieces/${piece.id}/masters/${mid}`, { cookie: a.cookie });
  assert.equal(g.json.master.state, "ready", g.text);
  assert.equal(g.json.master.width_px, 360);
  const key = `masters/draft/${piece.id}/${mid}.png`;
  assert.equal(g.json.master.sha256, sha(e.CONSUMER_BUCKET.objects.get(key).bytes));
  const pv = await call("GET", g.json.master.preview_url, { cookie: a.cookie });
  assert.equal(pv.status, 200);
  assert.equal(pv.headers.get("content-type"), "image/png");
  // same piece, variant, crop, engine → same master, no new render
  const again = await reqMaster(call, a.cookie, piece.id);
  assert.equal(again.status, 200);
  assert.equal(again.json.master.id, mid);
  assert.equal(e.CONSUMER_BUCKET.keys("masters/draft/").length, 2);
  // a different crop is a different master
  const crop = await reqMaster(call, a.cookie, piece.id, { variant_id: "var_test_small", crop: { x: 100, y: 0, scale: 1200 } });
  assert.equal(crop.status, 202);
  assert.notEqual(crop.json.master.id, mid);
});

test("refusals: samples 422, other owner 404, unknown/retired variant 400, bad crop 400, no renderer 503, no catalogue 503", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call), b = await member(e, call);
  const own = await keepPiece(call, a.cookie);
  const sample = await keepPiece(call, a.cookie, { sample: true });
  assert.equal((await reqMaster(call, a.cookie, sample.id)).status, 422);
  const theirs = await reqMaster(call, b.cookie, own.id);
  const none = await reqMaster(call, b.cookie, randomUUID());
  assert.equal(theirs.status, 404);
  assert.equal(theirs.json.error, none.json.error);
  assert.equal((await reqMaster(call, a.cookie, own.id, { variant_id: "var_nope" })).status, 400);
  assert.equal((await reqMaster(call, a.cookie, own.id, { variant_id: "var_retired" })).status, 400);
  assert.equal((await reqMaster(call, a.cookie, own.id, { variant_id: "var_test_small", crop: { x: 5, y: 0, scale: 1000 } })).json.error, "invalid_crop");
  const ok = await reqMaster(call, a.cookie, own.id);
  const leaked = await call("GET", `/v1/pieces/${own.id}/masters/${ok.json.master.id}`, { cookie: b.cookie });
  assert.equal(leaked.status, 404);
  assert.equal((await call("GET", `/v1/pieces/${own.id}/masters/${ok.json.master.id}/preview`, { cookie: b.cookie })).status, 404);

  const prod = env({ ENVIRONMENT: "production" }), pc = caller(worker, prod);
  const pm = await member(prod, pc);
  const pp = await keepPiece(pc, pm.cookie);
  assert.equal((await reqMaster(pc, pm.cookie, pp.id)).json.error, "renderer_unconfigured");

  const noCat = env(); noCat.CONSUMER_DB.raw.exec("DROP TABLE variants");
  const nc = caller(worker, noCat), nm = await member(noCat, nc);
  const np = await keepPiece(nc, nm.cookie);
  const r = await reqMaster(nc, nm.cookie, np.id);
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "catalogue_unavailable");
});

test("quotas: one in flight per account, six per hour; concurrency cap is counted in D1", async () => {
  const e = env({ MASTER_RENDER_MOCK: "1" }), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const now = Math.floor(Date.now() / 1000);
  // queue directly through the service so nothing renders yet
  const one = await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small" }, now);
  assert.equal(one.master.state, "queued");
  await assert.rejects(S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small_b" }, now), (x) => x.code === "render_in_progress");
  e.CONSUMER_DB.raw.prepare("UPDATE master_renders SET state = 'failed'").run();
  for (let i = 1; i < 6; i++) {
    await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small", crop: { x: i, y: 0, scale: 1100 } }, now);
    e.CONSUMER_DB.raw.prepare("UPDATE master_renders SET state = 'failed'").run();
  }
  await assert.rejects(S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small_b" }, now), (x) => x.code === "rate_limited");
  assert.ok(await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small_b" }, now + 3601));

  // concurrency: with max=1 a second claim waits
  e.CONSUMER_DB.raw.prepare("UPDATE master_renders SET state = 'queued'").run();
  const c1 = await S.claimNext(e.CONSUMER_DB, now, 1);
  assert.equal(c1.state, "rendering");
  assert.equal(c1.attempts, 1);
  assert.equal(await S.claimNext(e.CONSUMER_DB, now, 1), null);
  assert.ok(await S.claimNext(e.CONSUMER_DB, now, 2));
});

test("a renderer whose output fails verification leaves no object and a failed row; a throwing renderer retries then fails", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const now = Math.floor(Date.now() / 1000);
  const bad = { version: "bad-1", render: async (j) => ({ master: await M.mockMasterPng(j, { extra: P.chunk("tEXt", new TextEncoder().encode("k\0v")) }), preview: new Uint8Array(1) }) };
  await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small" }, now);
  const [r] = await S.processQueue(e, bad, () => now);
  assert.equal(r.state, "failed");
  assert.equal(r.error_code, "verify_forbidden_chunk");
  assert.deepEqual(e.CONSUMER_BUCKET.keys("masters/"), []);
  // retry in place with a good renderer: same id, ready
  const retry = await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small" }, now);
  assert.equal(retry.master.id, r.id);
  const [ok] = await S.processQueue(e, M.mockRenderer, () => now);
  assert.equal(ok.state, "ready");

  const boom = { version: "boom", render: async () => { throw new Error("browser crashed"); } };
  await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small_b" }, now);
  const states = [];
  for (let i = 0; i < 3; i++) states.push((await S.processQueue(e, boom, () => now, 1))[0].state);
  assert.deepEqual(states, ["queued", "queued", "failed"]);
});

test("#53: a failed render of a new crop leaves the earlier ready master readable, unchanged, and still the one that crop returns", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const first = await reqMaster(call, a.cookie, piece.id);
  const mid = first.json.master.id;
  const ready = (await call("GET", `/v1/pieces/${piece.id}/masters/${mid}`, { cookie: a.cookie })).json.master;
  assert.equal(ready.state, "ready");
  const key = `masters/draft/${piece.id}/${mid}.png`;
  const bytes = e.CONSUMER_BUCKET.objects.get(key).bytes;
  // a new crop whose render fails verification, then a renderer that throws for another variant
  const now = Math.floor(Date.now() / 1000);
  const bad = { version: "bad-1", render: async (j) => ({ master: await M.mockMasterPng(j, { extra: P.chunk("tEXt", new TextEncoder().encode("k\0v")) }), preview: new Uint8Array(1) }) };
  await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small", crop: { x: 100, y: 0, scale: 1200 } }, now + 4000);
  const [f] = await S.processQueue(e, bad, () => now + 4000);
  assert.equal(f.state, "failed");
  assert.notEqual(f.id, mid);
  // the earlier master: same row, same bytes, same hash, preview still served
  const after = (await call("GET", `/v1/pieces/${piece.id}/masters/${mid}`, { cookie: a.cookie })).json.master;
  assert.equal(after.state, "ready");
  assert.equal(after.sha256, ready.sha256);
  assert.equal(sha(e.CONSUMER_BUCKET.objects.get(key).bytes), sha(bytes));
  assert.equal((await call("GET", after.preview_url, { cookie: a.cookie })).status, 200);
  // asking for the earlier crop again returns that master, with no new render
  const again = await reqMaster(call, a.cookie, piece.id);
  assert.equal(again.status, 200);
  assert.equal(again.json.master.id, mid);
});

test("reaper: stuck renders requeue, then fail after three attempts", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const t0 = 1_900_000_000;
  const { master } = await S.requestMaster(e, a.acct, piece.id, { variant_id: "var_test_small" }, t0);
  for (let i = 1; i <= 3; i++) {
    const c = await S.claimNext(e.CONSUMER_DB, t0 + i * 1000);
    assert.equal(c.attempts, i);
    assert.equal(await S.reapStuck(e.CONSUMER_DB, t0 + i * 1000 + 60), 0, "not yet stuck");
    assert.equal(await S.reapStuck(e.CONSUMER_DB, t0 + i * 1000 + 901), 1);
  }
  const row = await S.getMasterRow(e.CONSUMER_DB, master.id);
  assert.equal(row.state, "failed");
  assert.equal(row.error_code, "timeout");
});

test("copy to masters/ordered/ copies stored bytes with matching hash and refuses a tampered object", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const r = await reqMaster(call, a.cookie, piece.id);
  const mid = r.json.master.id;
  const m = await S.getMasterRow(e.CONSUMER_DB, mid);
  const out = await S.copyMasterToOrdered(e, mid, "ord_test_1");
  assert.equal(out.key, `masters/ordered/ord_test_1/${mid}.png`);
  assert.equal(out.sha256, m.sha256);
  assert.equal(sha(e.CONSUMER_BUCKET.objects.get(out.key).bytes), m.sha256);
  await assert.rejects(S.copyMasterToOrdered(e, mid, "../x"), (x) => x.code === "invalid_order");
  e.CONSUMER_BUCKET.objects.get(m.r2_key).bytes[100] ^= 1;
  await assert.rejects(S.copyMasterToOrdered(e, mid, "ord_test_2"), (x) => x.code === "master_hash_mismatch");
});

test("deleting the piece removes master rows and draft objects but not ordered copies", async () => {
  const e = env(), call = caller(worker, e);
  const a = await member(e, call);
  const piece = await keepPiece(call, a.cookie);
  const r = await reqMaster(call, a.cookie, piece.id);
  await S.copyMasterToOrdered(e, r.json.master.id, "ord_keep");
  assert.equal((await call("DELETE", `/v1/pieces/${piece.id}`, { cookie: a.cookie })).status, 204);
  assert.equal(e.CONSUMER_DB.raw.prepare("SELECT COUNT(*) AS n FROM master_renders").get().n, 0);
  assert.deepEqual(e.CONSUMER_BUCKET.keys("masters/draft/"), []);
  assert.equal(e.CONSUMER_BUCKET.keys("masters/ordered/").length, 1);
});

test("REL-307 (#53) CI row: MASTER_RENDER_MOCK under env.production fails the production config check (predeploy:prod); staging may set it", async () => {
  const prodcheck = await import("../scripts/check_prod_config.mjs");
  const toml = (prod, staging = "") => `name = "x"\n[env.production]\nname = "x"\n[env.production.vars]\nMAIL_TRANSPORT = "cloudflare"\n${prod}\n[env.staging.vars]\n${staging}\n`;
  const errs = (t) => prodcheck.checkProductionVars(prodcheck.parseTableVars(t, "env.production.vars"));
  assert.deepEqual(errs(toml("")), []);
  assert.deepEqual(errs(toml(`MASTER_RENDER_MOCK = "1"`)), ["MASTER_RENDER_MOCK must not be set in production"]);
  assert.deepEqual(errs(toml("", `MASTER_RENDER_MOCK = "1"`)), []);
  // The real wrangler.toml passes.
  const { readFileSync } = await import("node:fs");
  const real = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.equal(prodcheck.parseTableVars(real, "env.production.vars").MASTER_RENDER_MOCK, undefined);
});
