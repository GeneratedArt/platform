// Review of #337: the real deletePiece() running while a render writes its objects. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { loadModule } from "../../helpers/app.mjs";
import { makeEnv, seedMember } from "../../helpers/env.mjs";
import { apiDir } from "../../helpers/d1.mjs";
import { R2Shim } from "../../helpers/r2.mjs";

const M = await loadModule("src/masters/mock.ts", "rv-mock");
const S = await loadModule("src/masters/service.ts", "rv-service");
const D = await loadModule("src/consumer/pieces/delete.ts", "rv-delete");
const VARIANTS = readFileSync(join(apiDir, "test/fixtures/masters/variants.sql"), "utf8");
const NOW = Math.floor(Date.now() / 1000);

test("#337: deletePiece() whose object sweep ends just before the render writes leaves no artwork behind", async () => {
  const e = makeEnv({ CONSUMER_BUCKET: new R2Shim(), MASTER_RENDER_MOCK: "1" });
  e.CONSUMER_DB.raw.exec(VARIANTS);
  const acct = seedMember(e.CONSUMER_DB, "rv@example.com"), id = randomUUID();
  e.CONSUMER_DB.raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
    VALUES (?, ?, 'kept', 0, 'flow', '1.0.0', 1, ?, ?, ?, ?)`).run(id, acct, randomUUID(), NOW, NOW, NOW);
  await S.requestMaster(e, acct, id, { variant_id: "var_test_small" }, NOW);

  // The delete lists masters/draft/{id}/ (empty: nothing is written yet), then waits before its last D1 batch
  // until the render that was in flight has finished.
  let listed, release;
  const isListed = new Promise((r) => { listed = r; }), renderDone = new Promise((r) => { release = r; });
  const list = e.CONSUMER_BUCKET.list.bind(e.CONSUMER_BUCKET);
  e.CONSUMER_BUCKET.list = async (o) => { const r = await list(o); listed(); await renderDone; return r; };

  let deletion;
  const renderer = { version: "t", async render(job) {
    deletion = D.deletePiece(e, id); // the owner deletes the piece while the browser is drawing
    await isListed;
    return { master: await M.mockMasterPng(job), preview: await M.mockPreviewPng(job) };
  } };
  const done = await S.processQueue(e, renderer, () => NOW, 1);
  release();
  await deletion;
  assert.equal(e.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM pieces").get().n, 0);
  assert.equal(e.CONSUMER_DB.raw.prepare("SELECT COUNT(*) n FROM master_renders").get().n, 0);
  assert.deepEqual(e.CONSUMER_BUCKET.keys("masters/"), [], `render ended as ${done[0]?.state}`);
});

test("#337: a render claimed after the piece was marked deleting does not draw it", async () => {
  const e = makeEnv({ CONSUMER_BUCKET: new R2Shim(), MASTER_RENDER_MOCK: "1" });
  e.CONSUMER_DB.raw.exec(VARIANTS);
  const acct = seedMember(e.CONSUMER_DB, "rv2@example.com"), id = randomUUID();
  e.CONSUMER_DB.raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
    VALUES (?, ?, 'kept', 0, 'flow', '1.0.0', 1, ?, ?, ?, ?)`).run(id, acct, randomUUID(), NOW, NOW, NOW);
  await S.requestMaster(e, acct, id, { variant_id: "var_test_small" }, NOW);
  e.CONSUMER_BUCKET.failNext("delete", 1); // the delete stops after step 1
  await assert.rejects(D.deletePiece(e, id));
  let drew = 0;
  await S.runMasterQueue(e, () => NOW, { version: "t", async render(job) { drew++; return { master: await M.mockMasterPng(job), preview: await M.mockPreviewPng(job) }; } });
  assert.equal(drew, 0);
});
