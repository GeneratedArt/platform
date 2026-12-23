// The library's small preview (#96): made once from the stored preview, owner
// only, no metadata, gone with its piece. Synthetic pictures only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv, seedMember, seedSession } from "./helpers/env.mjs";
import { R2Shim } from "./helpers/r2.mjs";
import { chunk, makePng } from "./fixtures/consumer-png.mjs";
import { seedProof } from "./fixtures/commerce/builders.mjs";

const worker = await loadWorker();
const T = await loadModule("src/consumer/pieces/thumb.ts", "piece-thumb");

/** A complete PNG; row y uses filter y % 5, so every filter is decoded. */
function realPng(width, height, pixel, { alpha = false, filters = true } = {}) {
  const bpp = alpha ? 4 : 3, stride = width * bpp;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) px.set(pixel(x, y), y * stride + x * bpp);
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const f = filters ? y % 5 : 0;
    raw[y * (stride + 1)] = f;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[y * stride + i - bpp] : 0, b = y ? px[(y - 1) * stride + i] : 0, c = y && i >= bpp ? px[(y - 1) * stride + i - bpp] : 0;
      const p = a + b - c, near = [a, b, c].reduce((m, v) => (Math.abs(p - v) < Math.abs(p - m) ? v : m));
      raw[y * (stride + 1) + 1 + i] = (px[y * stride + i] - [0, a, b, (a + b) >> 1, near][f]) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  const z = deflateSync(raw, { level: 1 }), cut = z.length >> 1; // IDAT in two parts
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", z.subarray(0, cut)), chunk("IDAT", z.subarray(cut)), chunk("IEND", Buffer.alloc(0))]);
}
const noise = randomBytes(600 * 800 * 3);
const big = realPng(600, 800, (x, y) => [x < 300 ? 200 : 20, noise[(y * 600 + x) * 3], y < 400 ? 30 : 220]);

function setup(png = big) {
  const env = makeEnv({ CONSUMER_BUCKET: new R2Shim() });
  const call = caller(worker, env);
  const account = seedMember(env.CONSUMER_DB, `s${randomBytes(4).toString("hex")}@example.com`);
  const { cookie } = seedSession(env.CONSUMER_DB, account);
  const id = seedProof(env.CONSUMER_DB, account).pieceId;
  env.CONSUMER_BUCKET.objects.set(`previews/${id}.png`, { bytes: new Uint8Array(png), httpMetadata: {} });
  const get = async (who = cookie, path = `/v1/pieces/${id}/preview?size=small`) => {
    const r = await worker.fetch(new Request(`https://api.example.test${path}`, { headers: who ? { cookie: who } : {} }), env, { waitUntil() {}, passThroughOnException() {} });
    return { status: r.status, type: r.headers.get("content-type"), cache: r.headers.get("cache-control"), bytes: Buffer.from(await r.arrayBuffer()) };
  };
  return { env, bucket: env.CONSUMER_BUCKET, call, account, cookie, id, get, key: `previews/${id}.small.jpg` };
}

test("decoder: every PNG filter, RGB and RGBA over white, gives back the exact pixels", async () => {
  const at = (x, y) => [(x * 37 + y * 11) & 255, (x * y) & 255, (x * 5 + 200 - y) & 255];
  const rgb = await T.decodePng(new Uint8Array(realPng(13, 11, at)));
  assert.deepEqual([rgb.width, rgb.height], [13, 11]);
  for (let y = 0; y < 11; y++) for (let x = 0; x < 13; x++) assert.deepEqual([...rgb.rgb.subarray((y * 13 + x) * 3, (y * 13 + x) * 3 + 3)], at(x, y), `${x},${y}`);
  const a = await T.decodePng(new Uint8Array(realPng(3, 6, (x) => [100, 0, 50, [0, 128, 255][x]], { alpha: true })));
  assert.deepEqual([...a.rgb.subarray(0, 9)], [255, 255, 255, 177, 127, 152, 100, 0, 50]);
});

test("decoder: refuses what it cannot read: cut short, too much data, damaged, 16-bit, palette, interlaced, oversized", async () => {
  const good = realPng(20, 20, () => [1, 2, 3]);
  assert.ok(await T.decodePng(new Uint8Array(good)));
  const edit = (at, v) => { const b = new Uint8Array(good); b[at] = v; return b; };
  for (const [name, bytes] of [
    ["rows missing", new Uint8Array(makePng(300, 400))], ["more rows than declared", edit(23, 10)], ["16-bit", edit(24, 16)],
    ["palette", edit(25, 3)], ["interlaced", edit(28, 1)], ["too wide", edit(18, 8)], ["damaged", edit(41, 0)], ["empty", new Uint8Array(0)],
  ]) assert.equal(await T.decodePng(bytes), null, name);
});

test("the small copy is a 400 px JPEG of the same picture, stored once, with no metadata", async () => {
  const t = setup();
  const r = await t.get();
  assert.deepEqual([r.status, r.type, r.cache], [200, "image/jpeg", "private, no-store"]);
  assert.ok(r.bytes.length < big.length / 4, `${r.bytes.length} of ${big.length} bytes`);
  const j = jpeg.decode(r.bytes);
  assert.deepEqual([j.width, j.height], [400, 533]);
  const mean = (x0, y0) => [0, 2].map((k) => { let s = 0; for (let y = y0; y < y0 + 40; y++) for (let x = x0; x < x0 + 40; x++) s += j.data[(y * 400 + x) * 4 + k]; return s / 1600; });
  for (const [x, y, want] of [[50, 50, [200, 30]], [300, 50, [20, 30]], [50, 450, [200, 220]], [300, 450, [20, 220]]])
    mean(x, y).forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 12, `${x},${y}: ${v} for ${want[k]}`));
  // APP0 (JFIF) is the only application segment, and there is no comment
  const markers = [];
  for (let o = 2; r.bytes[o + 1] !== 0xda; o += 2 + r.bytes.readUInt16BE(o + 2)) markers.push(r.bytes[o + 1]);
  assert.deepEqual(markers.filter((m) => (m >= 0xe0 && m <= 0xef) || m === 0xfe), [0xe0]);

  assert.ok(t.bucket.keys(t.key).length);
  t.bucket.calls.length = 0;
  assert.deepEqual((await t.get()).bytes, r.bytes);
  assert.deepEqual(t.bucket.calls, [["get", t.key]], "the second request only reads the copy");
});

test("the library list links the small copy; the piece page keeps the full preview", async () => {
  const t = setup();
  const list = (await t.call("GET", "/v1/pieces", { cookie: t.cookie })).json.pieces;
  assert.deepEqual(list.map((p) => p.preview_url), [`/v1/pieces/${t.id}/preview?size=small`]);
  const full = await t.get(t.cookie, `/v1/pieces/${t.id}/preview`);
  assert.equal(full.type, "image/png");
  assert.deepEqual(full.bytes, big);
});

test("owner only: another account and no session get what the preview gives them, and nothing is made", async () => {
  const t = setup();
  const other = seedSession(t.env.CONSUMER_DB, seedMember(t.env.CONSUMER_DB, "other@example.com"));
  assert.equal((await t.get(other.cookie)).status, 404);
  assert.equal((await t.get(null)).status, 401);
  assert.deepEqual(t.bucket.keys(t.key), []);
});

test("an already small or unreadable preview is sent as it is and nothing is stored; a missing one is 404", async () => {
  const small = realPng(300, 400, () => [9, 9, 9]);
  const unreadable = Buffer.concat([makePng(300, 400), Buffer.alloc(T.SMALL_ENOUGH)]);
  for (const png of [small, unreadable]) {
    const t = setup(png);
    const r = await t.get();
    assert.deepEqual([r.status, r.type], [200, "image/png"]);
    assert.deepEqual(r.bytes, png);
    assert.deepEqual(t.bucket.keys(t.key), []);
  }
  const t = setup();
  await t.bucket.delete(`previews/${t.id}.png`);
  assert.equal((await t.get()).status, 404);
});

test("storage refuses the copy: the picture is still sent, and the next request stores it", async () => {
  const t = setup();
  t.bucket.failNext("put");
  assert.equal((await t.get()).type, "image/jpeg");
  assert.deepEqual(t.bucket.keys(t.key), []);
  await t.get();
  assert.equal(t.bucket.keys(t.key).length, 1);
});

test("deleting the piece deletes the small copy", async () => {
  const t = setup();
  await t.get();
  assert.equal(t.bucket.keys(t.key).length, 1);
  const r = await t.call("DELETE", `/v1/pieces/${t.id}`, { cookie: t.cookie });
  assert.ok([200, 204].includes(r.status), r.text);
  assert.deepEqual(t.bucket.keys("previews/"), []);
});

test("a piece deleted while its copy is being made leaves no copy behind", async () => {
  const t = setup();
  const put = t.bucket.put.bind(t.bucket);
  let deleted;
  t.bucket.put = async (key, ...rest) => {
    if (key === t.key && !deleted) deleted = await t.call("DELETE", `/v1/pieces/${t.id}`, { cookie: t.cookie });
    return put(key, ...rest);
  };
  const r = await t.get();
  assert.ok([200, 204].includes(deleted.status), deleted.text);
  assert.equal(r.status, 404);
  assert.deepEqual(t.bucket.keys("previews/"), []);
});
