// One order for the workbench leak crawls (#76, #82): sentinels sit in every row
// and object behind it, so a careless join, SELECT * or object read shows them.
// Used by admin.leak.test.mjs (API responses) and e2e/admin.leak.e2e.mjs
// (rendered pages). Synthetic data only.
import assert from "node:assert/strict";
import { captureLogs, seedMember } from "../helpers/env.mjs";
import { ACCESS_ENV } from "../helpers/access.mjs";
import { grantRoleSql } from "../../scripts/grant_role.mjs";
import { paidOrder, ADDRESSES } from "../fixtures/commerce/builders.mjs";
import { SAMPLE_VALUE, WINDOW_START, DEVICE_LABEL, PROVIDER_LABEL, RECIPE_FRAGMENT, RESERVED, sentinelSeries, sentinelRecipe } from "./sentinels.mjs";
import { scan } from "./scan.mjs";

export const ENV = { ...ACCESS_ENV, ALERT_MOCK: "1", ANALYTICS_MOCK: "1" };
const PREVIEW_NUMBER = "GA-SENTINEL-PREVIEW-0001";
export const REF = "SR-0123456789";
export const PHOTO = "synthetic support photo bytes";
export const NAME = "Kundin Sentinel-Name-6Q";
const quiet = (fn) => captureLogs(fn).then((r) => r.result);

// Everything the order was made from carries the sentinels, in the place a
// careless join, SELECT * or object read would pick them up.
function plant(t) {
  const run = (sql, ...a) => assert.equal(Number(t.db.raw.prepare(sql).run(...a).changes), 1, sql);
  const { pieceId } = t.proof;
  const now = Math.floor(Date.now() / 1000);
  const inputs = JSON.stringify({ series: sentinelSeries(), recipe: sentinelRecipe(), preview_number: PREVIEW_NUMBER });
  run("UPDATE piece_inputs SET kept_number = ? WHERE piece_id = ?", RESERVED.kept_number, pieceId);
  run("UPDATE pieces SET preview_key = ?, preview_sha256 = ? WHERE id = ?", `previews/${pieceId}.png`, "5e".repeat(32), pieceId);
  run("INSERT INTO drafts (account_id, draft_id, entry_path, style_id, step, created_at, updated_at, expires_at) VALUES (?, ?, 'import', ?, 3, ?, ?, ?)", t.account, PREVIEW_NUMBER, inputs, WINDOW_START, now, now + 3600);
  // The order detail loads the whole snapshot row; it is immutable, so the
  // guards are lifted for the plant only.
  t.db.raw.exec("DROP TRIGGER order_snapshots_immutable; DROP TRIGGER order_snapshots_sealed;");
  run("UPDATE order_snapshots SET crop_json = ? WHERE order_id = ?", inputs, t.orderId);
  t.bucket.put(`recipes/${pieceId}.bin`, inputs);
  t.bucket.put(`previews/${pieceId}.png`, PREVIEW_NUMBER);
  // Self-check: every sentinel is really there, and the scanner sees it.
  const rows = ["piece_inputs", "pieces", "drafts", "order_snapshots"].map((n) => JSON.stringify(t.db.q(`SELECT * FROM ${n}`)));
  const stored = [...rows, new TextDecoder().decode(t.bucket.objects.get(`recipes/${pieceId}.bin`).bytes)].join("\n");
  assert.deepEqual([...new Set(sentinelHits("planted", stored))].sort(), ["device_label", "kept_number", "preview_number", "provider_label", "recipe_fragment", "sample_value", "window_start"]);
}
export function sentinelHits(name, text) {
  const hits = scan([{ name, kind: "http_out", content: text }]).map((f) => f.sentinel);
  for (const [k, v] of [["kept_number", RESERVED.kept_number], ["preview_number", PREVIEW_NUMBER]]) if (text.toLowerCase().includes(v.toLowerCase())) hits.push(k);
  return hits;
}

export async function setup() {
  const t = await quiet(() => paidOrder({ env: ENV, ship: { ...ADDRESSES.DE, name: NAME, line1: RESERVED.postal_line } }));
  for (const [email, role] of [["admin@example.test", "admin"], ["support@example.test", "support"]]) {
    seedMember(t.db, email);
    t.db.raw.exec(grantRoleSql({ email, role, reason: "leak crawl operator" }));
  }
  // An open issue and a refund put the order in more than one queue.
  t.db.raw.prepare("INSERT INTO order_issues (id, order_id, source, type, description, state, idempotency_key, created_at) VALUES ('iss_leak_1', ?, 'ops', 'other', 'operator note for the crawl', 'open', 'leak-issue-1', ?)").run(t.orderId, Math.floor(Date.now() / 1000));
  // A support request with a photo, and an open ledger mismatch, so that
  // every GET route has a row about this order to return.
  const now = Math.floor(Date.now() / 1000);
  t.photoKey = "support/sph_leak.jpg";
  t.db.raw.prepare("INSERT INTO support_requests (id, ref, account_id, order_id, category, description, contact_email, policy_flag, state, idempotency_key, created_at) VALUES ('srq_leak', ?, ?, ?, 'damaged', 'the corner is bent', ?, 'within_window', 'received', 'leak-support-1', ?)").run(REF, t.account, t.orderId, t.email, now);
  t.db.raw.prepare("INSERT INTO support_photos (id, request_id, seq, order_id, uploader_session_hash, r2_key, content_type, bytes, sha256, created_at) VALUES ('sph_leak', 'srq_leak', 1, ?, 'h', ?, 'image/jpeg', ?, 'x', ?)").run(t.orderId, t.photoKey, PHOTO.length, now);
  await t.bucket.put(t.photoKey, PHOTO);
  t.db.raw.prepare("INSERT INTO ledger_mismatches (id, dedupe_key, run_id, kind, severity, provider, order_id, job_id, provider_ref, expected_json, actual_json, first_seen_at, last_seen_at, state) VALUES (?, 'leak-lm-1', 'lr_leak', 'amount_mismatch', 'critical', 'payment', ?, ?, 'pi_leak', '{\"amount_minor\":1}', '{\"amount_minor\":2}', ?, ?, 'open')").run(`lm_${"a".repeat(24)}`, t.orderId, t.jobId, now, now);
  plant(t);
  return t;
}

export function artwork(t) {
  const o = t.db.q("SELECT piece_id, proof_id FROM orders WHERE id = ?", t.orderId)[0];
  const s = t.db.q("SELECT * FROM order_snapshots WHERE order_id = ?", t.orderId)[0];
  const p = t.db.q("SELECT piece_id, master_id, master_key, master_sha256 FROM proofs WHERE id = ?", o.proof_id)[0];
  const ids = [o.piece_id, o.proof_id, s.proof_id, s.master_id, s.master_key, s.ordered_master_key, s.master_sha256, p.piece_id, p.master_id, p.master_key, p.master_sha256];
  assert.ok(o.piece_id && o.proof_id && s.master_sha256 && p.master_key, "the order references a piece, proof and master");
  return [
    ...ids,
    String(SAMPLE_VALUE), String(WINDOW_START), DEVICE_LABEL, PROVIDER_LABEL, JSON.stringify(RECIPE_FRAGMENT), RECIPE_FRAGMENT.join(","), RESERVED.kept_number, PREVIEW_NUMBER, `recipes/${o.piece_id}`, `previews/${o.piece_id}`, t.photoKey,
  ].filter(Boolean);
}
export const personal = (t) => [NAME, RESERVED.postal_line, t.email];
