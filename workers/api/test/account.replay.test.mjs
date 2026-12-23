// Deletion replay after a restore (REL-605 #80 over REL-309 #77). The restore
// is real for D1: the database is copied before the deletion and put back
// after it, while R2 keeps everything that happened since. Synthetic data,
// fake payments and supplier, mock mail.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadModule } from "./helpers/app.mjs";
import { captureLogs, seedAccount } from "./helpers/env.mjs";
import { loadCommerceWorker, paidOrder, seedOrder, seedProof, driveTo } from "./fixtures/commerce/builders.mjs";
import { consumerBindings, refusal } from "../scripts/replay_deletion_ledger.mjs";

const W = await loadCommerceWorker();
const { replayDeletionLedger } = await loadModule("src/account/replay.ts", "deletion-replay");
const D = await loadModule("src/account/deletion.ts", "deletion-mod");
let pay;
beforeEach(() => {
  pay = new W.FakePayments();
  W.resetFakePayments(pay);
  W.resetMockSupplier(new W.MockSupplier());
});

const ENV = { MAIL_TRANSPORT: "mock", MAIL_HMAC_KEY: "m".repeat(40), MAIL_ALLOWED_RECIPIENT_DOMAINS: "example.test", ACCOUNT_DELETE_ENABLED: "1", RETENTION_ENABLED: "1", REPRINT_WINDOW_DAYS: "60" };
const now = () => Math.floor(Date.now() / 1000);
const quiet = (fn) => captureLogs(fn).then((r) => r.result);
const n = (t, sql, ...b) => t.db.raw.prepare(sql).get(...b).n;

/** Every table's rows, and a function that puts them back: a D1 restore. */
function bookmark(db) {
  const names = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const triggers = db.raw.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all();
  const saved = new Map(names.map((t) => [t, db.raw.prepare(`SELECT * FROM "${t}"`).all()]));
  return () => {
    db.raw.exec("PRAGMA foreign_keys = OFF");
    for (const t of triggers) db.raw.exec(`DROP TRIGGER "${t.name}"`);
    for (const [t, rows] of saved) {
      db.raw.exec(`DELETE FROM "${t}"`);
      for (const r of rows) {
        const c = Object.keys(r);
        db.raw.prepare(`INSERT INTO "${t}" (${c.map((x) => `"${x}"`).join(",")}) VALUES (${c.map(() => "?").join(",")})`).run(...c.map((x) => r[x]));
      }
    }
    for (const t of triggers) db.raw.exec(t.sql);
    db.raw.exec("PRAGMA foreign_keys = ON");
  };
}
const deleteAccount = async (t) => {
  t.db.raw.prepare("UPDATE sessions SET reauth_at = ? WHERE account_id = ?").run(now(), t.account);
  const r = await quiet(() => t.call("DELETE", "/v1/account", { cookie: t.cookie, body: { confirm: "DELETE", idempotency_key: "k" + randomBytes(10).toString("hex") } }));
  assert.ok(r.status < 300, `${r.status} ${r.text}`);
  return r.json;
};
/** A second member of the same database, with a piece and no order. */
function memberWithPiece(t) {
  const account = seedAccount(t.db);
  const proof = seedProof(t.db, account, { approved: false });
  const pieceId = t.db.raw.prepare("SELECT piece_id p FROM proofs WHERE id = ?").get(proof.proofId).p;
  return { account, pieceId };
}
const runDeletion = async (t, account) => {
  const { row } = await D.openRequest(t.env, account, null);
  // The Worker's own participants, through the daily job that finishes requests.
  assert.equal(row.state, "requested");
  await quiet(() => W.JOBS["0 4 * * *"].consumer_retention(t.env));
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", account), 0, "precondition: deleted");
};

test("an account deleted after the restore point comes back with the restore and is gone after the replay; others stay", async () => {
  const t = await paidOrder({ env: ENV });
  const gone = memberWithPiece(t);
  const stays = memberWithPiece(t);
  const T0 = now();
  const restore = bookmark(t.db);
  await runDeletion(t, gone.account);
  restore();
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", gone.account), 1, "the restore brings the account back: the replay is needed");
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", gone.pieceId), 1);
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger"), 0, "and rewinds the ledger table");
  // Objects an operator put back from elsewhere go too.
  await t.bucket.put(`recipes/${gone.pieceId}.bin`, "x");
  await t.bucket.put(`masters/draft/${gone.pieceId}/a.png`, "x");

  const dry = await quiet(() => replayDeletionLedger(t.env, { after: T0 }));
  assert.equal(dry.dry_run, true);
  assert.equal(dry.found.account, 1);
  assert.equal(dry.found.piece, 1);
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", gone.account), 1, "a dry run deletes nothing");
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger"), 0);

  const r = await quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true }));
  assert.deepEqual([r.accounts_deleted, r.accounts_kept_for_orders, r.orders_to_review, r.remaining], [1, 0, [], []]);
  for (const table of ["pieces", "proofs", "sessions", "identities", "drafts"]) assert.equal(n(t, `SELECT COUNT(*) n FROM ${table} WHERE account_id = ?`, gone.account), 0, table);
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", gone.account), 0);
  assert.deepEqual([...t.bucket.objects.keys()].filter((k) => k.includes(gone.pieceId) && !k.startsWith("ops/deletion-ledger/")), []);
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger WHERE subject_kind = 'account' AND subject_id = ?", gone.account), 1);
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", stays.account), 1, "nobody else is touched");
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", stays.pieceId), 1);

  const again = await quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true }));
  assert.deepEqual([again.found, again.accounts_deleted, again.remaining], [{}, 0, []], "a second replay changes nothing");
});

test("a deleted member with a refunded order: the order is listed, never cancelled or refunded again; the personal data goes", async () => {
  const t = await paidOrder({ env: ENV });
  const T0 = now();
  const restore = bookmark(t.db);
  assert.equal((await deleteAccount(t)).state, "deferred");
  assert.equal(pay.count("createRefund"), 1, "precondition: refunded at the provider");
  const mails = () => n(t, "SELECT COUNT(*) n FROM mail_mock_outbox");
  restore();
  assert.equal(n(t, "SELECT COUNT(*) n FROM refunds"), 0, "the refund row and its key are lost");
  const before = t.db.raw.prepare("SELECT status, version FROM orders WHERE id = ?").get(t.orderId);
  const mailsBefore = mails();

  const { result: r, lines } = await captureLogs(() => replayDeletionLedger(t.env, { after: T0, execute: true }));
  assert.deepEqual(r.orders_to_review, [t.orderId]);
  assert.deepEqual([r.accounts_deleted, r.accounts_kept_for_orders, r.remaining], [0, 1, []]);
  assert.equal(pay.count("createRefund"), 1, "no second refund");
  assert.equal(n(t, "SELECT COUNT(*) n FROM refunds"), 0);
  assert.deepEqual({ ...t.db.raw.prepare("SELECT status, version FROM orders WHERE id = ?").get(t.orderId) }, { ...before }, "the order is untouched");
  assert.equal(mails(), mailsBefore, "no mail");
  assert.equal(t.db.raw.prepare("SELECT deletion_state s FROM accounts WHERE id = ?").get(t.account).s, "pending_orders");
  for (const table of ["pieces", "identities", "order_grants"]) assert.equal(n(t, `SELECT COUNT(*) n FROM ${table} WHERE account_id = ?`, t.account), 0, table);
  assert.equal(n(t, "SELECT COUNT(*) n FROM sessions WHERE account_id = ? AND revoked_at IS NULL", t.account), 0);
  assert.ok(!/@/.test(lines.join("\n") + JSON.stringify(r)), "no address in the output");
});

test("a replay cut short is finished by the daily job without a second refund, a cancellation or mail", async () => {
  const t = await paidOrder({ env: ENV });
  const T0 = now();
  const restore = bookmark(t.db);
  await deleteAccount(t);
  restore();
  const before = { ...t.db.raw.prepare("SELECT status, version FROM orders WHERE id = ?").get(t.orderId) };
  const mails = n(t, "SELECT COUNT(*) n FROM mail_mock_outbox");
  // The draft master the order still needs, and a bucket that fails on delete.
  const del = t.bucket.delete;
  t.bucket.delete = async () => { throw new Error("r2_down"); };
  await assert.rejects(quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true })), /r2_down/);
  t.bucket.delete = del;
  const req = t.db.raw.prepare("SELECT step, state FROM deletion_requests WHERE account_ref = ?").get(t.account);
  assert.deepEqual({ ...req }, { step: 2, state: "failed" }, "stored past the orders step");

  await quiet(() => W.JOBS["0 4 * * *"].consumer_retention(t.env));
  assert.equal(pay.count("createRefund"), 1, "only the refund from before the restore");
  assert.deepEqual({ ...t.db.raw.prepare("SELECT status, version FROM orders WHERE id = ?").get(t.orderId) }, before);
  assert.equal(n(t, "SELECT COUNT(*) n FROM mail_mock_outbox"), mails, "no mail");
  assert.equal(n(t, "SELECT COUNT(*) n FROM identities WHERE account_id = ?", t.account), 0, "and the deletion is done");
});

test("a guest kept for an order has no identity to give them away: the account entry is written when the deletion starts", async () => {
  const t = await paidOrder({ env: ENV });
  const guest = seedAccount(t.db, "guest");
  const { orderId } = await seedOrder(t.db, guest);
  await driveTo(t.db, orderId, "delivered");
  const T0 = now();
  const restore = bookmark(t.db);
  await D.openRequest(t.env, guest, null);
  await quiet(() => W.JOBS["0 4 * * *"].consumer_retention(t.env));
  assert.equal(t.db.raw.prepare("SELECT deletion_state s FROM accounts WHERE id = ?").get(guest).s, "pending_orders");
  restore();
  const r = await quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true }));
  assert.deepEqual([r.accounts_kept_for_orders, r.orders_to_review, r.remaining], [1, [], []]);
  assert.equal(t.db.raw.prepare("SELECT deletion_state s FROM accounts WHERE id = ?").get(guest).s, "pending_orders");
});

test("a piece its owner deleted comes back with the restore and is deleted again; one that only lost its recipe is listed, not deleted", async () => {
  const t = await paidOrder({ env: ENV });
  const [gone, stays, lost] = [0, 1, 2].map(() => {
    const { proofId } = seedProof(t.db, t.account, { approved: false });
    return t.db.raw.prepare("SELECT piece_id p FROM proofs WHERE id = ?").get(proofId).p;
  });
  // The builders store no recipe objects; give every kept piece its own.
  for (const r of t.db.raw.prepare("SELECT recipe_key k FROM piece_inputs").all()) await t.bucket.put(r.k, "x");
  const T0 = now();
  const restore = bookmark(t.db);
  assert.equal((await quiet(() => t.call("DELETE", `/v1/pieces/${gone}`, { cookie: t.cookie }))).status, 204);
  assert.equal(n(t, "SELECT COUNT(*) n FROM deletion_ledger WHERE subject_kind = 'piece' AND subject_id = ?", gone), 1);
  restore();
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", gone), 1, "the restore brings it back");
  await t.bucket.delete(t.db.raw.prepare("SELECT recipe_key k FROM piece_inputs WHERE piece_id = ?").get(lost).k);
  const r = await quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true }));
  assert.deepEqual([r.found, r.pieces_without_recipe, r.accounts_deleted, r.remaining], [{ piece: 1 }, [lost], 0, []]);
  assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", gone), 0, "deleted again");
  for (const id of [stays, lost]) assert.equal(n(t, "SELECT COUNT(*) n FROM pieces WHERE id = ?", id), 1);
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ? AND deletion_state = 'active'", t.account), 1);
});

test("entries before the restore point are left alone; an unreadable entry or an ordered master stops the replay before it deletes", async () => {
  const t = await paidOrder({ env: ENV });
  const a = memberWithPiece(t);
  const T0 = now();
  const put = (day, name, body) => t.bucket.put(`ops/deletion-ledger/${day}/${name}.json`, typeof body === "string" ? body : JSON.stringify(body));
  const day = (s) => new Date(s * 1000).toISOString().slice(0, 10).replaceAll("-", "/");
  await put(day(T0 - 3 * 86400), "old", { subject_kind: "account", subject_id: a.account, deleted_at: T0 - 3 * 86400 });
  await put(day(T0), "same-day", { subject_kind: "account", subject_id: a.account, deleted_at: T0 - 1 });
  assert.equal((await quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true }))).entries, 0);
  assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", a.account), 1);

  await put(day(T0), "account-x", { subject_kind: "account", subject_id: a.account, deleted_at: T0 });
  for (const bad of ["{", { subject_kind: "piece", subject_id: "", deleted_at: T0 }, { subject_kind: "r2_object", subject_id: "masters/ordered/ord_x/a.png", deleted_at: T0 }, { subject_kind: "r2_object", subject_id: "recipes/", deleted_at: T0 }]) {
    await put(day(T0), "bad", bad);
    await assert.rejects(quiet(() => replayDeletionLedger(t.env, { after: T0, execute: true })), /ledger_(entry_unreadable|object_not_allowed)/, JSON.stringify(bad));
    assert.equal(n(t, "SELECT COUNT(*) n FROM accounts WHERE id = ?", a.account), 1, "nothing deleted");
  }
});

test("the script refuses production, a missing or future restore point, and staging placeholders", () => {
  const script = fileURLToPath(new URL("../scripts/replay_deletion_ledger.mjs", import.meta.url));
  for (const env of ["production", "dev", ""]) {
    const r = spawnSync("node", [script, "--env", env, "--after", "2026-12-09T02:00:00Z", "--execute"], { encoding: "utf8" });
    assert.equal(r.status, 2, env);
    assert.match(r.stderr, /staging or local only/);
  }
  const toml = `[[env.staging.d1_databases]]\nbinding = "DB"\ndatabase_id = "maker"\n[[env.staging.d1_databases]]\nbinding = "CONSUMER_DB"\ndatabase_id = "x-1"\n[[env.staging.r2_buckets]]\nbinding = "CONSUMER_BUCKET"\nbucket_name = "b"\n`;
  const bindings = consumerBindings(toml, "staging");
  assert.deepEqual([bindings.db.database_id, bindings.bucket.bucket_name], ["x-1", "b"]);
  const ok = { env: "staging", after: "2026-12-09T02:00:00Z", bindings };
  assert.equal(refusal(ok), null);
  assert.match(refusal({ ...ok, after: "2026-12-09 02:00" }), /--after/, "a time without a zone is refused");
  assert.match(refusal({ ...ok, after: "2999-01-01T00:00:00Z" }), /future/);
  assert.match(refusal({ ...ok, bindings: { ...bindings, db: { database_id: "staging-pending-consumer-d1" } } }), /placeholder/);
  assert.match(refusal({ ...ok, bindings: { db: null, bucket: null } }), /not bound/);
});
