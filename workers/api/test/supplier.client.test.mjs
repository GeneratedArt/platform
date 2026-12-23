// REL-502a (#55): supplier seam. One contract suite runs against the mock in
// CI and against the supplier sandbox when SUPPLIER_SANDBOX_KEY and
// SUPPLIER_SANDBOX_BASE are present (staging job only).

import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { apiDir, D1Shim, applyMigrations } from "./helpers/d1.mjs";
import { loadWorker, caller } from "./helpers/app.mjs";
import { makeEnv, captureLogs } from "./helpers/env.mjs";
import { buildSql } from "../scripts/catalog_apply.mjs";

const tmp = mkdtempSync(join(tmpdir(), "ga-suppliers-"));
const entry = join(tmp, "entry.ts");
const src = (p) => JSON.stringify(join(apiDir, "src", p));
writeFileSync(
  entry,
  `export * from ${src("suppliers/index")};
export * from ${src("suppliers/types")};
export * from ${src("suppliers/mock")};
export * from ${src("suppliers/prodigi")};
export * from ${src("suppliers/http")};
export * from ${src("suppliers/availability")};
export { mockAlerts } from ${src("lib/alerts")};
`,
);
await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", target: "node20", outfile: join(tmp, "s.mjs"), logLevel: "silent" });
const S = await import(pathToFileURL(join(tmp, "s.mjs")).href);

const SEED = JSON.parse(readFileSync(join(apiDir, "catalog", "catalog.staging.json"), "utf8"));
delete SEED._comment;
const D6 = { EU: ["SYN-GICLEE-30X40-EU", "DE"], UK: ["SYN-GICLEE-30X40-UK", "GB"], US: ["SYN-GICLEE-12X16-US", "US"] };
const QUOTE_KEYS = ["sku", "copies", "destination", "currency"];
const DEST_KEYS = new Set(["country", "postal_code", "region"]);

// ── contract suite ────────────────────────────────────────────────────────
async function contract(client, regions) {
  for (const [, [sku, country]] of Object.entries(regions)) {
    const p = await client.getProduct(sku);
    assert.equal(p.exists, true, `${sku} exists`);
    const a = await client.checkAvailability({ sku, country });
    assert.equal(typeof a.available, "boolean");
    const qs = await client.quote({ sku, copies: 1, destination: { country }, currency: "EUR" });
    assert.ok(qs.length >= 1, `${sku}: at least one tracked method`);
    for (const q of qs) {
      assert.equal(q.tracked, true);
      assert.ok(Number.isInteger(q.items_minor) && Number.isInteger(q.shipping_minor));
      assert.match(q.currency, /^[A-Z]{3}$/);
    }
  }
}

test("contract suite passes against the mock", async () => {
  await contract(new S.MockSupplier(), D6);
});

test("contract suite against the supplier sandbox", { skip: !(process.env.SUPPLIER_SANDBOX_KEY && process.env.SUPPLIER_SANDBOX_BASE) && "no sandbox key in this job" }, async () => {
  const client = S.createProdigiClient(
    { base: process.env.SUPPLIER_SANDBOX_BASE, key: process.env.SUPPLIER_SANDBOX_KEY, version: S.PRODIGI_API_VERSION },
    { fetch },
  );
  await contract(client, JSON.parse(process.env.SUPPLIER_SANDBOX_SKUS ?? JSON.stringify(D6)));
});

test("mock quote: tracked methods only; an untracked-only answer is an empty list", async () => {
  const m = new S.MockSupplier();
  const qs = await m.quote({ sku: D6.EU[0], copies: 1, destination: { country: "DE" }, currency: "EUR" });
  assert.deepEqual(qs.map((q) => q.method), ["Standard", "Express"]);
  m.skus[D6.EU[0]].quotes = [{ method: "Budget", tracked: false, items_minor: 1, shipping_minor: 1, days: [1, 2] }];
  assert.deepEqual(await m.quote({ sku: D6.EU[0], copies: 1, destination: { country: "DE" }, currency: "EUR" }), []);
  assert.equal(m.count("quote"), 2);
});

test("getSupplierClient fails closed and refuses the mock in production", () => {
  const code = (fn) => { try { fn(); return null; } catch (e) { return `${e.code}:${e.message}`; } };
  assert.match(code(() => S.getSupplierClient({})), /^unconfigured/);
  assert.match(code(() => S.getSupplierClient({ SUPPLIER: "prodigi", SUPPLIER_API_BASE: "https://x" })), /^unconfigured/);
  assert.match(code(() => S.getSupplierClient({ SUPPLIER: "nope" })), /^unconfigured/);
  assert.match(code(() => S.getSupplierClient({ SUPPLIER: "mock", ENVIRONMENT: "production" })), /mock refused/);
  assert.match(code(() => S.getSupplierClient({ SUPPLIER: "mock", SENTRY_ENVIRONMENT: "production" })), /mock refused/);
  assert.match(
    code(() => S.getSupplierClient({ SUPPLIER: "prodigi", SUPPLIER_API_BASE: "https://a", SUPPLIER_API_KEY: "k", SUPPLIER_API_VERSION: "v4.0", ENVIRONMENT: "production" })),
    /not verified/,
  );
  assert.equal(S.getSupplierClient({ SUPPLIER: "mock", ENVIRONMENT: "staging" }).name, "mock");
  assert.equal(
    S.getSupplierClient({ SUPPLIER: "prodigi", SUPPLIER_API_BASE: "https://api.sandbox.example", SUPPLIER_API_KEY: "k", SUPPLIER_API_VERSION: "v4.0", ENVIRONMENT: "staging" }, { fetch: async () => new Response("{}") }).name,
    "prodigi",
  );
});

// ── adapter HTTP policy with a stubbed fetch ──────────────────────────────
const KEY = "sandbox-key-SENTINEL-77";
function stub(responses) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (r === "hang") {
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  };
  return { f, calls };
}
const QUOTE_BODY = {
  quotes: [
    { shipmentMethod: "Budget", costSummary: { items: { amount: "10.00", currency: "EUR" }, shipping: { amount: "1.00", currency: "EUR" } } },
    { shipmentMethod: "Standard", costSummary: { items: { amount: "10.00", currency: "EUR" }, shipping: { amount: "3.50", currency: "EUR" }, totalTax: { amount: "2.10", currency: "EUR" } } },
  ],
};
const client = (f, log = () => {}) => S.createProdigiClient({ base: "https://api.sandbox.example/", key: KEY, version: "v4.0" }, { fetch: f, log });

test("adapter sends the auth header and versioned path; maps tracked quotes to minor units", async () => {
  const { f, calls } = stub([{ status: 200, body: QUOTE_BODY }]);
  const qs = await client(f).quote({ sku: "SKU-1", copies: 1, destination: { country: "DE", postal_code: "10115" }, currency: "EUR" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.sandbox.example/v4.0/quotes");
  assert.equal(calls[0].init.headers["X-API-Key"], KEY);
  const sent = JSON.parse(calls[0].init.body);
  assert.deepEqual(Object.keys(sent).sort(), ["currencyCode", "destinationCountryCode", "items"]);
  assert.ok(!JSON.stringify(sent).includes("10115"), "postal code is not sent unless required");
  assert.deepEqual(qs, [{ method: "Standard", tracked: true, items_minor: 1000, shipping_minor: 350, tax_minor: 210, currency: "EUR", delivery_days_min: null, delivery_days_max: null }]);
});

test("adapter: 5xx then 200 makes two calls; 4xx makes one and raises a typed error", async () => {
  let s = stub([{ status: 502 }, { status: 200, body: QUOTE_BODY }]);
  await client(s.f).quote({ sku: "S", copies: 1, destination: { country: "DE" }, currency: "EUR" });
  assert.equal(s.calls.length, 2);
  s = stub([{ status: 400 }, { status: 200 }]);
  await assert.rejects(client(s.f).quote({ sku: "S", copies: 1, destination: { country: "DE" }, currency: "EUR" }), (e) => e.name === "SupplierError" && e.code === "bad_response");
  assert.equal(s.calls.length, 1);
  s = stub([{ status: 401 }]);
  await assert.rejects(client(s.f).getProduct("S"), (e) => e.code === "auth");
  s = stub([{ status: 404 }]);
  assert.deepEqual(await client(s.f).getProduct("S"), { sku: "S", exists: false, print_area_px: null, attributes: {} });
  s = stub([{ status: 429 }, { status: 200 }]);
  await assert.rejects(client(s.f).getProduct("S"), (e) => e.code === "rate_limited");
  assert.equal(s.calls.length, 1, "no retry on 429");
  s = stub([new TypeError("network"), { status: 503 }]);
  await assert.rejects(client(s.f).getProduct("S"), (e) => e.code === "unavailable");
  assert.equal(s.calls.length, 2);
});

const PAYLOAD = { reference: "job_1", sku: "S", copies: 1, sizing: "fillPrintArea", asset_url: "https://a.example/x", callback_url: "https://a.example/y", shipping_method: "Standard", recipient: { name: "SENTINEL-NAME", line1: "1 Example Street", line2: "", city: "Example City", region: "", postal_code: "10115", country: "DE" } };

test("adapter: a create is sent once, whatever fails; the next one starts with a lookup", async () => {
  for (const answer of [{ status: 503 }, new TypeError("network")]) {
    const s = stub([answer, { status: 200, body: {} }]);
    await assert.rejects(client(s.f).createOrder(PAYLOAD, { idempotencyKey: "job_1" }), (e) => e.code === "unavailable");
    assert.equal(s.calls.length, 1);
  }
});

test("adapter: a refused create names what was wrong, from the supplier's answer, and the error never carries it on", async () => {
  const cases = { address: { "recipient.address.postalOrZipCode": ["SENTINEL-NAME is not valid"] }, asset: { "items[0].assets[0].url": ["not reachable"] }, sku: { "items[0].sku": ["unknown"] }, other: { callbackUrl: ["invalid"] } };
  for (const [cls, data] of Object.entries(cases)) {
    const s = stub([{ status: 400, body: { statusText: "ValidationFailed", data } }]);
    const { lines } = await captureLogs(() =>
      assert.rejects(client(s.f).createOrder(PAYLOAD, { idempotencyKey: "job_1" }), (e) => {
        assert.deepEqual([e.code, e.message], ["rejected", cls]);
        assert.ok(!JSON.stringify(e).includes("SENTINEL"));
        return true;
      }),
    );
    assert.ok(!lines.join("").includes("SENTINEL"));
  }
});

test("adapter: a hung request aborts at 8 s (and is retried once)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = stub(["hang", "hang"]);
  const p = client(s.f).getProduct("S");
  const done = assert.rejects(p, (e) => e.code === "timeout");
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(7999);
  assert.equal(s.calls.length, 1);
  t.mock.timers.tick(1);
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(8000);
  await done;
  assert.equal(s.calls.length, 2);
});

test("adapter logs carry neither the key nor a postal code", async () => {
  const lines = [];
  const s = stub([{ status: 500 }, { status: 200, body: QUOTE_BODY }]);
  const { lines: consoleLines } = await captureLogs(() =>
    client(s.f, (l) => lines.push(JSON.stringify(l))).quote({ sku: "S", copies: 1, destination: { country: "DE", postal_code: "SENTINEL-PC-1" }, currency: "EUR" }),
  );
  const all = [...lines, ...consoleLines].join("\n");
  assert.ok(lines.length >= 2);
  assert.ok(!all.includes(KEY) && !all.includes("SENTINEL-PC-1"));
  assert.match(lines[0], /"supplier":"prodigi".*"apiVersion":"v4.0".*"op":"quote"/);
});

test("minor units follow the currency and reject sub-unit amounts", () => {
  assert.equal(S.minorUnits("12.34", "EUR"), 1234);
  assert.equal(S.minorUnits("12.3", "EUR"), 1230);
  assert.equal(S.minorUnits("1200", "JPY"), 1200);
  assert.equal(S.minorUnits(7, "EUR"), 700);
  assert.throws(() => S.minorUnits("1.234", "EUR"));
  assert.throws(() => S.minorUnits("-1", "EUR"));
});

test("outbound quote requests carry only SKU, copies, destination country/postal/region and currency", async () => {
  const m = new S.MockSupplier();
  await m.quote({ sku: D6.US[0], copies: 1, destination: { country: "US", region: "NY", postal_code: "10001" }, currency: "EUR" });
  for (const c of m.calls.filter((c) => c.op === "quote")) {
    assert.deepEqual(Object.keys(c.input).sort(), [...QUOTE_KEYS].sort());
    for (const k of Object.keys(c.input.destination)) assert.ok(DEST_KEYS.has(k), k);
  }
});

// ── availability refresh and the catalogue ────────────────────────────────
function seededDb() {
  const db = applyMigrations(new D1Shim());
  db.raw.exec(buildSql(SEED).join("\n"));
  db.raw.exec("UPDATE variant_regions SET supplier = 'mock'");
  return db;
}

test("daily refresh writes checks; a missing SKU makes the catalogue report the region unavailable", async () => {
  const db = seededDb();
  const m = new S.MockSupplier();
  m.skus[D6.US[0]].exists = false;
  const { result } = await captureLogs(() => S.refreshSupplierAvailability(db, m, 2_000_000_000));
  assert.deepEqual({ checked: result.checked, missing: result.missing, errors: result.errors.length }, { checked: 3, missing: 1, errors: 0 });
  assert.deepEqual(db.q("SELECT sku, sku_exists, available FROM supplier_sku_checks WHERE region = 'US'"), [{ sku: D6.US[0], sku_exists: 0, available: 0 }]);
  const worker = await loadWorker();
  const call = caller(worker, makeEnv({ CONSUMER_DB: db }));
  const us = await call("GET", "/v1/catalog?country=US", { origin: null });
  assert.equal(us.json.products[0].variants[0].available, false);
  assert.equal(us.json.products[0].variants[0].unavailable_reason, "region_unavailable");
  const de = await call("GET", "/v1/catalog?country=DE", { origin: null });
  assert.equal(de.json.products[0].variants[0].available, true);
});

test("a failed check keeps the last row and a 48 h old row is reported stale", async () => {
  const db = seededDb();
  const m = new S.MockSupplier();
  await captureLogs(() => S.refreshSupplierAvailability(db, m, 1_000_000));
  m.script.getProduct = () => { throw new S.SupplierError("unavailable"); };
  const { result } = await captureLogs(() => S.refreshSupplierAvailability(db, m, 1_000_000 + 49 * 3600));
  assert.deepEqual(result.errors.map((e) => e.code), ["unavailable", "unavailable", "unavailable"]);
  assert.equal(result.stale.length, 3);
  assert.equal(db.count("supplier_sku_checks"), 3);
  assert.deepEqual(db.q("SELECT DISTINCT checked_at, sku_exists FROM supplier_sku_checks"), [{ checked_at: 1_000_000, sku_exists: 1 }]);
  const env = { SUPPLIER: "mock", ALERT_MOCK: "1", RATE_LIMIT: makeEnv().RATE_LIMIT };
  assert.equal(await S.alertStaleAvailability(env, db, 1_000_000 + 3600), 0);
  await S.alertStaleAvailability(env, db, 1_000_000 + 49 * 3600);
  assert.deepEqual(S.mockAlerts.map((a) => [a.summary, a.severity, a.fields.count]), [["supplier_check_stale", "warn", 3]]);
});

// ── version record ────────────────────────────────────────────────────────
test("API version is equal in the adapter, the record and wrangler.toml; production never sets SUPPLIER=mock", () => {
  const doc = readFileSync(join(apiDir, "..", "..", "docs", "release", "supplier-api-version.md"), "utf8");
  assert.equal(/^api_version: (\S+)$/m.exec(doc)?.[1], S.PRODIGI_API_VERSION);
  assert.match(doc, /Idempotency or lookup-by-reference \| \S/);
  const toml = readFileSync(join(apiDir, "wrangler.toml"), "utf8");
  for (const m of toml.matchAll(/^\s*SUPPLIER_API_VERSION\s*=\s*"([^"]*)"/gm)) assert.equal(m[1], S.PRODIGI_API_VERSION);
  const prodVars = /\[env\.production\.vars\]([\s\S]*?)(?=^\[)/m.exec(toml)?.[1] ?? "";
  assert.ok(!/^\s*SUPPLIER\s*=\s*"mock"/m.test(prodVars), "SUPPLIER=mock in env.production");
});

test("the daily cron branch runs the refresh with SUPPLIER=mock", async () => {
  const worker = await loadWorker();
  const db = seededDb();
  const env = makeEnv({ CONSUMER_DB: db, SUPPLIER: "mock", ENVIRONMENT: "staging" });
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };
  await captureLogs(async () => {
    await worker.scheduled({ cron: "0 4 * * *", scheduledTime: Date.now() }, env, ctx);
    await Promise.all(pending);
  });
  assert.equal(db.count("supplier_sku_checks"), 3);
  const none = seededDb();
  await captureLogs(async () => {
    await worker.scheduled({ cron: "0 4 * * *", scheduledTime: Date.now() }, makeEnv({ CONSUMER_DB: none }), ctx);
    await Promise.all(pending);
  });
  assert.equal(none.count("supplier_sku_checks"), 0, "no SUPPLIER configured: nothing checked");
});
