// REL-307 (#53): the Browser Run renderer and the queue that runs it, with a fake browser.
// The real drawing is in test/browser/masters.render.test.mjs. Every input is synthetic.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { loadModule } from "./helpers/app.mjs";
import { makeEnv, seedMember } from "./helpers/env.mjs";
import { apiDir } from "./helpers/d1.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { syntheticRecipe } from "./fixtures/engine/synthetic.mjs";

const M = await loadModule("src/masters/mock.ts", "master-mock-r");
const S = await loadModule("src/masters/service.ts", "master-service-r");
const C = await loadModule("src/consumer/pieces/crypto.ts", "piece-crypto-r");
const VARIANTS = readFileSync(join(apiDir, "test/fixtures/masters/variants.sql"), "utf8");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const NOW = 1_900_000_000;

async function setup(o = {}) {
  const e = makeEnv({ CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SITE_ORIGIN: "https://site.test", BROWSER: {}, ...o });
  e.CONSUMER_DB.raw.exec(VARIANTS);
  const acct = seedMember(e.CONSUMER_DB, `m${randomBytes(4).toString("hex")}@example.com`);
  const id = randomUUID(), points = syntheticRecipe(1).points.map((p) => Math.round(p * 65535));
  e.CONSUMER_DB.raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
    VALUES (?, ?, 'kept', 0, 'flow', '1.0.0', 1, ?, ?, ?, ?)`).run(id, acct, randomUUID(), NOW, NOW, NOW);
  const { recipeKey } = await loadModule("src/db/consumer/pieces.ts", "pieces-db-r");
  await e.CONSUMER_BUCKET.put(recipeKey(id), await C.encryptRecipe(e.PIECE_KEY_V1, 1, id, { schema_version: 1, engine_version: "1.0.0", style_id: "flow", capture_t_ms: 12000, points_q16: points }));
  return { e, acct, id, points, recipe: recipeKey(id) };
}

/** A browser that answers like the engine page. `on` changes one step. */
function fakeBrowser(on = {}) {
  const log = { urls: [], exprs: [], closed: 0, launched: 0 };
  const launch = async () => {
    log.launched++;
    let files;
    return {
      version: async () => "Chrome/TEST",
      close: async () => { log.closed++; },
      newPage: async () => ({
        goto: async (u) => { log.urls.push(u); return { status: () => on.status ?? 200 }; },
        waitForSelector: async () => null,
        evaluate: async (x) => {
          log.exprs.push(x);
          if (x.includes("renderMaster(")) {
            if (on.render) await on.render();
            const j = JSON.parse(x.slice(x.indexOf("(") + 1, -1));
            const job = { piece_id: "p", variant_id: "v", crop_hash: "c", engine_version: "1.0.0", width_px: j.width, height_px: j.height };
            files = { master: await M.mockMasterPng(job), preview: await M.mockPreviewPng(job) };
            const f = (b) => ({ bytes: b.length, sha256: sha(b) });
            return { engine_version: on.engine ?? "1.0.0", master: f(files.master), preview: f(files.preview) };
          }
          const [which, at, n] = JSON.parse(`[${x.slice(x.indexOf("(") + 1, -1)}]`);
          const part = Buffer.from(files[which].subarray(at, at + n));
          if (on.damage) part[part.length - 1] ^= 1;
          return part.toString("base64");
        },
      }),
    };
  };
  return { launch, log };
}
const row = (e) => e.CONSUMER_DB.raw.prepare("SELECT * FROM master_renders").get();
const request = (s, variant = "var_test_small") => S.requestMaster(s.e, s.acct, s.id, { variant_id: variant }, NOW);

test("no renderer without the browser binding, the site origin, the bucket or the piece key; the mock is never used in production", async () => {
  const full = { BROWSER: {}, SITE_ORIGIN: "https://site.test", CONSUMER_BUCKET: {}, PIECE_KEY_V1: "k" };
  assert.equal(S.rendererFor(full).version, "browser-run");
  for (const k of Object.keys(full)) assert.equal(S.rendererFor({ ...full, [k]: undefined }), null, k);
  assert.equal(S.rendererFor({ MASTER_RENDER_MOCK: "1", ENVIRONMENT: "production" }), null);
  const s = await setup({ BROWSER: undefined });
  await assert.rejects(request(s), (x) => x.code === "renderer_unconfigured" && x.status === 503);
});

test("cron runs a queued render to a ready, verified master; the recipe is in no URL and the browser is closed", async () => {
  const s = await setup(), f = fakeBrowser();
  await request(s);
  await S.runMasterQueue(s.e, () => NOW + 5, S.browserRenderer(s.e, f.launch));
  const r = row(s.e);
  assert.equal(r.state, "ready", r.error_code);
  assert.equal(r.renderer_version, "Chrome/TEST; engine 1.0.0");
  assert.equal(r.sha256, sha(s.e.CONSUMER_BUCKET.objects.get(r.r2_key).bytes));
  assert.deepEqual(f.log.urls, ["https://site.test/engine/ref/"]);
  assert.ok(f.log.exprs[0].includes(JSON.stringify(s.points)), "the recipe went over the browser connection");
  assert.equal(f.log.closed, 1);
});

test("an outage is tried three times, then fails; the browser is closed every time", async () => {
  for (const on of [{ status: 503 }, { damage: true }, { engine: "2.0.0" }, { render: async () => { throw new Error("crash"); } }]) {
    const s = await setup(), f = fakeBrowser(on), r = S.browserRenderer(s.e, f.launch);
    await request(s);
    await S.runMasterQueue(s.e, () => NOW, r);
    assert.deepEqual([row(s.e).state, f.log.launched], ["queued", 1], "one attempt per tick");
    for (let k = 0; k < 3; k++) await S.runMasterQueue(s.e, () => NOW, r);
    assert.deepEqual([row(s.e).state, row(s.e).error_code, row(s.e).attempts], ["failed", "render_error", 3], JSON.stringify(on));
    assert.equal(f.log.closed, 3);
    assert.deepEqual(s.e.CONSUMER_BUCKET.keys("masters/"), []);
  }
});

test("a render that hangs is stopped at the deadline and its browser is closed", async () => {
  const s = await setup(), f = fakeBrowser({ render: () => new Promise(() => {}) });
  await request(s);
  await S.processQueue(s.e, S.browserRenderer(s.e, f.launch, 20), () => NOW, 1);
  assert.equal(row(s.e).state, "queued");
  assert.equal(f.log.closed, 1);
});

test("refused at once, without opening a browser: a sheet that is not 3:4, and a missing recipe", async () => {
  const a = await setup(), f = fakeBrowser();
  await request(a, "var_test_small_b");
  await S.runMasterQueue(a.e, () => NOW, S.browserRenderer(a.e, f.launch));
  assert.deepEqual([row(a.e).state, row(a.e).error_code, row(a.e).attempts], ["failed", "aspect_unsupported", 1]);
  const b = await setup();
  await request(b);
  await b.e.CONSUMER_BUCKET.delete(b.recipe);
  await S.runMasterQueue(b.e, () => NOW, S.browserRenderer(b.e, f.launch));
  assert.deepEqual([row(b.e).state, row(b.e).error_code], ["failed", "recipe_missing"]);
  assert.equal(f.log.launched, 0);
});

test("a piece deleted during its render leaves no master object, whenever the delete lands", async () => {
  const del = (s) => s.e.CONSUMER_DB.raw.prepare("DELETE FROM pieces WHERE id = ?").run(s.id);
  const s = await setup(), f = fakeBrowser({ render: async () => del(s) });
  await request(s);
  assert.deepEqual(await S.processQueue(s.e, S.browserRenderer(s.e, f.launch), () => NOW, 1), []);
  assert.deepEqual(s.e.CONSUMER_BUCKET.keys("masters/"), []);
  for (const suffix of [/\d*[0-9a-f]\.png$/, /\.preview\.png$/]) {
    const t = await setup(), put = t.e.CONSUMER_BUCKET.put.bind(t.e.CONSUMER_BUCKET);
    await request(t);
    t.e.CONSUMER_BUCKET.put = async (k, ...a) => { const r = await put(k, ...a); if (k.startsWith("masters/") && suffix.test(k)) del(t); return r; };
    assert.deepEqual(await S.processQueue(t.e, S.browserRenderer(t.e, fakeBrowser().launch), () => NOW, 1), []);
    assert.deepEqual(t.e.CONSUMER_BUCKET.keys("masters/"), [], String(suffix));
  }
});

test("queued_ahead counts running renders and older queued ones", async () => {
  const s = await setup();
  const { master } = await request(s);
  assert.equal(await S.queuedAhead(s.e.CONSUMER_DB, master), 0);
  s.e.CONSUMER_DB.raw.prepare(`INSERT INTO master_renders (id, piece_id, account_id, variant_id, crop_json, crop_hash, engine_version, width_px, height_px, format, state, created_at)
    VALUES ('older', ?, 'x', 'v', '{}', 'h1', '1.0.0', 1, 1, 'png', 'queued', ?), ('running', ?, 'x', 'v', '{}', 'h2', '1.0.0', 1, 1, 'png', 'rendering', ?), ('newer', ?, 'x', 'v', '{}', 'h3', '1.0.0', 1, 1, 'png', 'queued', ?)`)
    .run(s.id, NOW - 9, s.id, NOW, s.id, NOW + 9);
  assert.equal(await S.queuedAhead(s.e.CONSUMER_DB, master), 2);
});
