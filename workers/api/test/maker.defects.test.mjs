// REL-610 (#99): maker defects. The real Worker router with an in-memory D1,
// an in-memory R2, and a stubbed JSON-RPC endpoint. Synthetic data only:
// addresses, hashes and image bytes are generated here.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv, JWT_SECRET, now } from "./helpers/env.mjs";
import { apiDir } from "./helpers/d1.mjs";

const worker = await loadWorker();
const jwt = await loadModule("src/auth/jwt.ts", "jwt");

const RPC = "https://rpc.synthetic.test/";
const TREASURY = "0x00000000000000000000000000000000000000aa";
const CHAIN = 84532;
const ALICE = "0x000000000000000000000000000000000000a11c";
const BOB = "0x0000000000000000000000000000000000000b0b";
const PACK_WEI = 1000000000000000n;

// ---------------------------------------------------------------- shims

class R2Shim {
  constructor() { this.m = new Map(); }
  async put(key, bytes, opts = {}) { this.m.set(key, { bytes: new Uint8Array(bytes), httpMetadata: opts.httpMetadata || {} }); }
  async get(key) {
    const o = this.m.get(key);
    return o ? { body: new Blob([o.bytes]).stream(), httpMetadata: o.httpMetadata } : null;
  }
}

/** JSON-RPC stub: txs[hash] = { from, to, value, status }. */
const txs = {};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.startsWith(RPC)) return realFetch(input, init);
  const body = JSON.parse(init.body);
  const one = (q) => {
    const t = txs[q.params[0]];
    if (!t) return { jsonrpc: "2.0", id: q.id, result: null };
    const base = { blockHash: "0x" + "b".repeat(64), blockNumber: "0x10", transactionIndex: "0x0", hash: q.params[0], from: t.from, to: t.to };
    if (q.method === "eth_getTransactionByHash") {
      return { jsonrpc: "2.0", id: q.id, result: { ...base, value: "0x" + t.value.toString(16), nonce: "0x1", gas: "0x5208", gasPrice: "0x1", input: "0x", type: "0x0", v: "0x1b", r: "0x1", s: "0x1", chainId: "0x" + CHAIN.toString(16) } };
    }
    if (q.method === "eth_getTransactionReceipt") {
      return { jsonrpc: "2.0", id: q.id, result: { ...base, status: t.status === "success" ? "0x1" : "0x0", cumulativeGasUsed: "0x5208", gasUsed: "0x5208", effectiveGasPrice: "0x1", contractAddress: null, logs: [], logsBloom: "0x" + "0".repeat(512), type: "0x0" } };
    }
    return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "not stubbed" } };
  };
  const out = Array.isArray(body) ? body.map(one) : one(body);
  return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
};
after(() => { globalThis.fetch = realFetch; });

function env() {
  const e = makeEnv({ TOKEN_TREASURY_ADDRESS: TREASURY, GA_CHAIN_ID: String(CHAIN), GA_RPC_URL: RPC, CAPTURES: new R2Shim() });
  for (const [addr, handle] of [[ALICE, "synthetic-alice"], [BOB, "synthetic-bob"]]) {
    e.DB.raw.prepare("INSERT INTO users (address, handle, created_at, updated_at) VALUES (?, ?, ?, ?)").run(addr, handle, now(), now());
  }
  return e;
}
async function cookieFor(e, address) {
  const u = e.DB.q("SELECT id FROM users WHERE address = ?", address)[0];
  const { token } = await jwt.issueSession(JWT_SECRET, u.id, address);
  return { cookie: `ga_session=${token}`, uid: u.id };
}
let n = 0;
const hash = () => "0x" + (++n).toString(16).padStart(64, "c");
const confirm = (call, cookie, tx_hash) => call("POST", "/v1/tokens/purchase/confirm", { cookie, body: { pack_id: 1, tx_hash } });
const credits = (e, h) => e.DB.q("SELECT COUNT(*) AS n FROM token_ledger WHERE idempotency_key = ?", `purchase:${CHAIN}:${h}`)[0].n;

// ---------------------------------------------------------------- tokens

test("a credit that fails after the claim is completed by a retry, exactly once", async () => {
  const e = env();
  const call = caller(worker, e);
  const { cookie, uid } = await cookieFor(e, ALICE);
  const h = hash();
  txs[h] = { from: ALICE, to: TREASURY, value: PACK_WEI, status: "success" };

  // Fault: the ledger batch throws once, after the claim row is written.
  const batch = e.DB.batch.bind(e.DB);
  let fail = true;
  e.DB.batch = async (stmts) => { if (fail) { fail = false; throw new Error("injected: D1 unavailable"); } return batch(stmts); };

  const first = await confirm(call, cookie, h);
  assert.equal(first.status, 500);
  assert.equal(e.DB.count("token_purchases"), 1, "the claim was written");
  assert.equal(credits(e, h), 0, "the credit was not");

  const retry = await confirm(call, cookie, h);
  assert.equal(retry.status, 200);
  assert.equal(retry.json.replayed, false);
  assert.equal(credits(e, h), 1);
  const balance = retry.json.balance;

  const third = await confirm(call, cookie, h);
  assert.equal(third.status, 200);
  assert.equal(third.json.replayed, true);
  assert.equal(third.json.balance, balance, "balance unchanged");
  assert.equal(credits(e, h), 1);
  assert.equal(e.DB.q("SELECT user_id FROM token_purchases")[0].user_id, uid);
});

test("a reverted receipt is 409 tx_reverted", async () => {
  const e = env();
  const call = caller(worker, e);
  const { cookie } = await cookieFor(e, ALICE);
  const h = hash();
  txs[h] = { from: ALICE, to: TREASURY, value: PACK_WEI, status: "reverted" };
  const r = await confirm(call, cookie, h);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "tx_reverted");
  assert.equal(e.DB.count("token_purchases"), 0);
});

test("a transaction from another address is 403 sender_mismatch and claims nothing", async () => {
  const e = env();
  const call = caller(worker, e);
  const { cookie } = await cookieFor(e, BOB);
  const h = hash();
  txs[h] = { from: ALICE, to: TREASURY, value: PACK_WEI, status: "success" };
  const r = await confirm(call, cookie, h);
  assert.equal(r.status, 403);
  assert.equal(r.json.error, "sender_mismatch");
  assert.equal(e.DB.count("token_purchases"), 0);
});

test("a hash already claimed by another user is 409 already_claimed with no credit", async () => {
  const e = env();
  const call = caller(worker, e);
  const alice = await cookieFor(e, ALICE);
  const bob = await cookieFor(e, BOB);
  const h = hash();
  txs[h] = { from: ALICE, to: TREASURY, value: PACK_WEI, status: "success" };
  assert.equal((await confirm(call, alice.cookie, h)).status, 200);
  // Bob's own wallet sent nothing; simulate a claim race by attributing the
  // same tx to Bob's address for his request only.
  txs[h].from = BOB;
  const r = await confirm(call, bob.cookie, h);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "already_claimed");
  assert.equal(credits(e, h), 1);
  assert.equal(e.DB.q("SELECT COUNT(*) AS n FROM token_ledger WHERE user_id = ? AND kind = 'purchase'", bob.uid)[0].n, 0);
});

test("unconfigured treasury still answers 503", async () => {
  const e = env();
  delete e.TOKEN_TREASURY_ADDRESS;
  const call = caller(worker, e);
  const { cookie } = await cookieFor(e, ALICE);
  const r = await confirm(call, cookie, hash());
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "purchase_unconfigured");
});

// ---------------------------------------------------------------- renders

let jobN = 0;
function seedJob(e, uid, { status = "succeeded", kind = "image", key } = {}) {
  // The fixture needs no model row: foreign keys are off for this insert only.
  e.DB.raw.exec("PRAGMA foreign_keys = OFF");
  try {
    return Number(e.DB.raw.prepare(
      "INSERT INTO render_jobs (user_id, model_version_id, seed, status, price_tokens, output_kind, output_key, idempotency_key, created_at) VALUES (?, 1, '1', ?, 1, ?, ?, ?, ?)",
    ).run(uid, status, kind, key ?? null, `synthetic-${++jobN}`, now()).lastInsertRowid);
  } finally { e.DB.raw.exec("PRAGMA foreign_keys = ON"); }
}

test("GET /v1/jobs/:id/output returns the image to its owner, 404 to anyone else, 409 while running", async () => {
  const e = env();
  const call = caller(worker, e);
  const alice = await cookieFor(e, ALICE);
  const bob = await cookieFor(e, BOB);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const key = `renders/${alice.uid}/1-1.png`;
  await e.CAPTURES.put(key, png, { httpMetadata: { contentType: "image/png" } });
  const id = seedJob(e, alice.uid, { key });

  const mine = await call("GET", `/v1/jobs/${id}/output`, { cookie: alice.cookie });
  assert.equal(mine.status, 200);
  assert.equal(mine.headers.get("content-type"), "image/png");
  assert.equal(mine.headers.get("cache-control"), "private, max-age=3600");
  assert.equal(mine.text.length > 0, true);

  assert.equal((await call("GET", `/v1/jobs/${id}/output`, { cookie: bob.cookie })).status, 404);
  assert.equal((await call("GET", `/v1/jobs/${id}/output`, {})).status, 401);
  const running = seedJob(e, alice.uid, { status: "running", key: null });
  assert.equal((await call("GET", `/v1/jobs/${running}/output`, { cookie: alice.cookie })).json.error, "job_not_finished");
  const code = seedJob(e, alice.uid, { kind: "code", key: null });
  assert.equal((await call("GET", `/v1/jobs/${code}/output`, { cookie: alice.cookie })).status, 404);
  // The public capture reader still refuses the renders/ prefix.
  assert.equal((await call("GET", `/v1/captures/${key}`, {})).status, 400);
});

test("the models client asks the owner-checked route, not /v1/captures/renders/", () => {
  const src = readFileSync(join(apiDir, "client/models.ts"), "utf8");
  assert.match(src, /\/v1\/jobs\/\$\{[^}]+\}\/output/);
  assert.doesNotMatch(src, /\/v1\/captures\/\$\{job\.output_key\}/);
});

// ---------------------------------------------------------------- OG

test("the default OG image exists in the site as a 1200×630 PNG and the handler points to it", async () => {
  const og = await loadModule("src/og/handlers.ts", "og");
  const file = join(apiDir, "..", "..", og.SITE_DEFAULT_OG);
  const b = readFileSync(file);
  assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(b.readUInt32BE(16), 1200);
  assert.equal(b.readUInt32BE(20), 630);
});
