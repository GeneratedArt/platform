// Review of #337: PROOFS_ENABLED=0 (the rollback named in #53) against the new cron renderer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { loadModule } from "../../helpers/app.mjs";
import { makeEnv, seedMember } from "../../helpers/env.mjs";
import { apiDir } from "../../helpers/d1.mjs";
import { R2Shim } from "../../helpers/r2.mjs";
const S = await loadModule("src/masters/service.ts", "rv-service-k");
const VARIANTS = readFileSync(join(apiDir, "test/fixtures/masters/variants.sql"), "utf8");
const NOW = 1_900_000_000;

test("#337: PROOFS_ENABLED=0 stops new renders and the dispatcher", async () => {
  const e = makeEnv({ CONSUMER_BUCKET: new R2Shim(), PIECE_KEY_V1: randomBytes(32).toString("base64"), SITE_ORIGIN: "https://site.test", BROWSER: {}, PROOFS_ENABLED: "0" });
  e.CONSUMER_DB.raw.exec(VARIANTS);
  const acct = seedMember(e.CONSUMER_DB, "rv@example.com"), id = randomUUID();
  e.CONSUMER_DB.raw.prepare(`INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at)
    VALUES (?, ?, 'kept', 0, 'flow', '1.0.0', 1, ?, ?, ?, ?)`).run(id, acct, randomUUID(), NOW, NOW, NOW);
  let ran = 0;
  await S.requestMaster(e, acct, id, { variant_id: "var_test_small" }, NOW).catch(() => null);
  await S.runMasterQueue(e, () => NOW, { version: "t", async render() { ran++; throw new Error("x"); } });
  assert.equal(ran, 0, "the paid renderer ran with proofs closed");
});
