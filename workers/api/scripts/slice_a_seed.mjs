#!/usr/bin/env node
// Slice A local seed (REL-608a #69, part 3). Synthetic only.
//
// Writes, into OUT_DIR:
//   seed.sql      one member account, a session, a kept piece, a ready draft
//                 master, an approved proof and print consent;
//   master.png    the synthetic master bytes (their sha256 is in seed.sql);
//   (account 0's email is the #82 class P sentinel, so the leak scan can
//   check it appears only in its allowed sinks)
//   seed.json     what the journey needs: the session cookie, ids, the R2 key.
//
// Rows follow the real consumer migrations (0006 consent, 0008 pieces,
// 0009 master_renders, 0010 proofs) now on the assembled tree. This stands in for
// "import -> Keep -> approve proof" for the focused recovery cases
// (commerce.test.mjs); the buyer journey keeps and proofs its own piece.
//
//   node scripts/slice_a_seed.mjs OUT_DIR [N]   (N accounts, default 1)

import { randomUUID } from "node:crypto";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RESERVED } from "../test/leak/sentinels.mjs";

export const MASTER_BYTES = Buffer.from("\x89PNG synthetic Slice A master, not an image", "latin1");
const sha256hex = (b) => createHash("sha256").update(b).digest("hex");
const rid = (p) => `${p}_${randomBytes(8).toString("hex")}`;
const CROP = '{"x":0,"y":0,"scale":1}';
const cropHash = createHash("sha256").update(CROP).digest("hex");
// A second approved placement of the same piece, for the cart (#89).
const CROP2 = '{"x":0.1,"y":0,"scale":1.2}';
const cropHash2 = createHash("sha256").update(CROP2).digest("hex");
// Keep's consent gate accepts only a known policy version (consent/texts.ts).
const POLICY = /CURRENT_POLICY_VERSION = "([^"]+)"/.exec(readFileSync(new URL("../src/consent/texts.ts", import.meta.url), "utf8"))?.[1] ?? "0.1.0-draft";
const q = (v) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

export function seedRows({ variantId, now = Math.floor(Date.now() / 1000), n = 1 }) {
  const sql = [];
  const accounts = [];
  const sha = sha256hex(MASTER_BYTES);
  for (let i = 0; i < n; i++) {
    const account = rid("acct_member");
    const token = randomBytes(32).toString("base64url"); // 43 chars, as newSessionToken()
    const piece = rid("pc");
    const master = rid("mst");
    const proof = rid("pf");
    const [master2, proof2] = [rid("mst"), rid("pf")];
    const principal = rid("cp");
    const draftKey = `masters/draft/${master}.png`;
    sql.push(
      `INSERT INTO accounts (id, kind, created_at, updated_at) VALUES (${q(account)}, 'member', ${now}, ${now});`,
      `INSERT INTO identities (id, account_id, type, subject, verified_at, created_at) VALUES (${q(rid("idn"))}, ${q(account)}, 'email', ${q(i === 0 ? RESERVED.email : `slice-a-${i}-${randomBytes(3).toString("hex")}@example.test`)}, ${now}, ${now});`,
      `INSERT INTO sessions (id_hash, account_id, created_at, last_seen_at, expires_at, revoked_at) VALUES (${q(sha256hex(token))}, ${q(account)}, ${now}, ${now}, ${now + 86400}, NULL);`,
      `INSERT INTO pieces (id, account_id, status, is_sample, style_id, engine_version, schema_version, idempotency_key, created_at, kept_at, updated_at) VALUES (${q(piece)}, ${q(account)}, 'kept', 0, 'flow', 'synthetic-1', 1, ${q(rid("idem"))}, ${now}, ${now}, ${now});`,
      `INSERT INTO master_renders (id, piece_id, account_id, variant_id, crop_json, crop_hash, engine_version, width_px, height_px, format, state, r2_key, sha256, bytes, renderer_version, created_at, finished_at) VALUES (${q(master)}, ${q(piece)}, ${q(account)}, ${q(variantId)}, ${q(CROP)}, ${q(cropHash)}, 'synthetic-1', 3600, 4800, 'png', 'ready', ${q(draftKey)}, ${q(sha)}, ${MASTER_BYTES.length}, 'synthetic-1', ${now}, ${now});`,
      `INSERT INTO proofs (id, piece_id, account_id, variant_id, version, crop_json, crop_hash, engine_version, master_id, master_key, master_sha256, renderer_version, ack_text_version, approved_at, created_at) VALUES (${q(proof)}, ${q(piece)}, ${q(account)}, ${q(variantId)}, 1, ${q(CROP)}, ${q(cropHash)}, 'synthetic-1', ${q(master)}, ${q(draftKey)}, ${q(sha)}, 'synthetic-1', 'synthetic-ack-1', ${now}, ${now});`,
      `INSERT INTO master_renders (id, piece_id, account_id, variant_id, crop_json, crop_hash, engine_version, width_px, height_px, format, state, r2_key, sha256, bytes, renderer_version, created_at, finished_at) VALUES (${q(master2)}, ${q(piece)}, ${q(account)}, ${q(variantId)}, ${q(CROP2)}, ${q(cropHash2)}, 'synthetic-1', 3600, 4800, 'png', 'ready', ${q(draftKey)}, ${q(sha)}, ${MASTER_BYTES.length}, 'synthetic-1', ${now}, ${now});`,
      `INSERT INTO proofs (id, piece_id, account_id, variant_id, version, crop_json, crop_hash, engine_version, master_id, master_key, master_sha256, renderer_version, ack_text_version, approved_at, created_at) VALUES (${q(proof2)}, ${q(piece)}, ${q(account)}, ${q(variantId)}, 2, ${q(CROP2)}, ${q(cropHash2)}, 'synthetic-1', ${q(master2)}, ${q(draftKey)}, ${q(sha)}, 'synthetic-1', 'synthetic-ack-1', ${now}, ${now});`,
      `INSERT INTO consent_principals (id, account_id, created_at) VALUES (${q(principal)}, ${q(account)}, ${now});`,
      `INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at) VALUES (${q(randomUUID())}, ${q(principal)}, 'print_and_send_to_printer', 'given', '0.1.0-draft', ${q(sha256hex("synthetic consent text"))}, 'en', 1, '[]', '{}', ${now});`,
      // Keep (POST /v1/pieces) needs both; the buyer journey keeps a piece of its own.
      ...["make_artwork", "keep_recipe"].map((purpose) =>
        `INSERT INTO consent_events (id, principal_id, purpose, event_type, policy_version, text_hash, locale, age_declared_18, recipients_json, retention_json, created_at) VALUES (${q(randomUUID())}, ${q(principal)}, '${purpose}', 'given', ${q(POLICY)}, ${q(sha256hex("synthetic consent text"))}, 'en', 1, '[]', '{}', ${now});`),
    );
    accounts.push({ account, cookie: `__Host-ga_c=${token}`, pieceId: piece, proofId: proof, proofId2: proof2, masterId: master, draftKey });
  }
  return { sql: sql.join("\n") + "\n", accounts, sha };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, nArg] = process.argv.slice(2);
  if (!out) {
    console.error("usage: slice_a_seed.mjs OUT_DIR [N]");
    process.exit(2);
  }
  const catalog = JSON.parse(readFileSync(new URL("../catalog/catalog.staging.json", import.meta.url), "utf8"));
  const variantId = catalog.variants[0].id;
  mkdirSync(out, { recursive: true });
  const r = seedRows({ variantId, n: Number(nArg || 1) });
  writeFileSync(join(out, "seed.sql"), r.sql);
  writeFileSync(join(out, "master.png"), MASTER_BYTES);
  writeFileSync(join(out, "seed.json"), JSON.stringify({ variantId, sha256: r.sha, accounts: r.accounts }, null, 2));
  console.log(`slice_a_seed: ${r.accounts.length} synthetic account(s) -> ${out}`);
}
