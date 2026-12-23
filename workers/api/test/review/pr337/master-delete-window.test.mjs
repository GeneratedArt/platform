// Review of #337: the race of master-delete-race.test.mjs without holding deletePiece() still. Every D1 and R2 call only takes a plausible time;
// the owner's delete starts at different moments. Counts which starts leave objects with no row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { loadModule } from "../../helpers/app.mjs";
import { makeEnv, seedMember } from "../../helpers/env.mjs";
import { apiDir } from "../../helpers/d1.mjs";
import { R2Shim } from "../../helpers/r2.mjs";
const M = await loadModule("src/masters/mock.ts", "rv2-mock");
const S = await loadModule("src/masters/service.ts", "rv2-service");
const D = await loadModule("src/consumer/pieces/delete.ts", "rv2-delete");
const VARIANTS = readFileSync(join(apiDir, "test/fixtures/masters/variants.sql"), "utf8");
const NOW = Math.floor(Date.now() / 1000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// ms per call: D1 25; R2 list/delete/get 50; put of the preview 60, of the master 400
const D1 = 25;
async function run(offset) {
  const e = makeEnv({ CONSUMER_BUCKET: new R2Shim(), MASTER_RENDER_MOCK: "1" });
  e.CONSUMER_DB.raw.exec(VARIANTS);
  const acct = seedMember(e.CONSUMER_DB, `z${offset}@example.com`), id = randomUUID();
  e.CONSUMER_DB.raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
    VALUES (?, ?, 'kept', 0, 'flow', '1.0.0', 1, ?, ?, ?, ?)`).run(id, acct, randomUUID(), NOW, NOW, NOW);
  await S.requestMaster(e, acct, id, { variant_id: "var_test_small" }, NOW);
  const b = e.CONSUMER_BUCKET, db = e.CONSUMER_DB;
  for (const [k, ms] of [["list", 50], ["delete", 50], ["get", 50]]) { const f = b[k].bind(b); b[k] = async (...a) => { await wait(ms / 2); const r = await f(...a); await wait(ms / 2); return r; }; }
  { const f = b.put.bind(b); b.put = async (key, ...a) => { const ms = /preview/.test(key) ? 60 : /masters/.test(key) ? 400 : 50; await wait(ms / 2); const r = await f(key, ...a); await wait(ms / 2); return r; }; }
  { const f = db.batch.bind(db); db.batch = async (...a) => { await wait(D1 / 2); const r = await f(...a); await wait(D1 / 2); return r; }; }
  { const f = db.prepare.bind(db); const wrap = (s) => new Proxy(s, { get(t, p) { const v = t[p]; if (typeof v !== "function") return v; if (p === "bind") return (...a) => wrap(v.apply(t, a)); if (["run", "first", "all"].includes(p)) return async (...a) => { await wait(D1 / 2); const r = await v.apply(t, a); await wait(D1 / 2); return r; }; return v.bind(t); } }); db.prepare = (q) => /^DELETE FROM piece/.test(q) ? f(q) : wrap(f(q)); }
  let del;
  const renderer = { version: "t", async render(job) { const out = { master: await M.mockMasterPng(job), preview: await M.mockPreviewPng(job) }; del = wait(offset).then(() => D.deletePiece(e, id)); return out; } };
  await S.processQueue(e, renderer, () => NOW, 1);
  await del;
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM pieces").get().n, 0);
  return b.keys("masters/").map((k) => (/preview/.test(k) ? "preview" : "master"));
}
test("#337: the owner's delete never leaves an artwork file, whenever it starts", async () => {
  const bad = [];
  const starts = Array.from({ length: 80 }, (_, i) => i * 10);
  await Promise.all(starts.map(async (o) => { const left = await run(o); if (left.length) bad.push([o, ...left]); }));
  bad.sort((a, b) => a[0] - b[0]);
  console.log("delete start (ms after the drawing ended) -> left behind:", JSON.stringify(bad));
  assert.deepEqual(bad, []);
});
