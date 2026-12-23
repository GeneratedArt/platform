// REL-401 (#36): catalogue schema, GET /v1/catalog, and the apply script.
// Runs on the node:sqlite D1 shim from REL-101's test helpers.

import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { D1Shim, applyMigrations, consumerMigrationsDir, apiDir } from "./helpers/d1.mjs";
import { loadWorker, loadModule, caller } from "./helpers/app.mjs";
import { makeEnv } from "./helpers/env.mjs";
import { validateCatalog, checkCompleteness, buildSql, diffCatalog } from "../scripts/catalog_apply.mjs";
import { ledgerDb, applyPending } from "./helpers/migrationLedger.mjs";
import { catalogSqlBefore0048 } from "./fixtures/commerce/builders.mjs";

const SEED = JSON.parse(readFileSync(join(apiDir, "catalog", "catalog.staging.json"), "utf8"));
delete SEED._comment;

function seeded(data = SEED) {
  const db = applyMigrations(new D1Shim());
  db.raw.exec(buildSql(data, 1_800_000_000).join("\n"));
  return db;
}

function keysDeep(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysDeep(x, out); }
  return out;
}

test("migration: up then every down leaves no table", () => {
  const db = applyMigrations(new D1Shim());
  const downs = readdirSync(join(consumerMigrationsDir, "down")).filter((f) => f.endsWith(".down.sql")).sort().reverse();
  for (const f of downs) db.raw.exec(readFileSync(join(consumerMigrationsDir, "down", f), "utf8"));
  assert.deepEqual(db.q("SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%'"), []);
});

test("migration constraints: duplicate sku, untracked rate, exclusive tax all fail", () => {
  const db = seeded();
  const v = SEED.variants[0];
  assert.throws(() =>
    db.raw.prepare(`INSERT INTO variants (id, product_id, sku, name, paper, aspect_w, aspect_h, master_px_w, master_px_h, safe_area_mm, currency, unit_amount_minor, tax_behavior, active, updated_at)
      VALUES ('v2', ?, ?, 'x', 'p', 3, 4, 1, 1, 5, 'EUR', 100, 'inclusive', 1, 0)`).run(v.product_id, v.sku), /UNIQUE/);
  assert.throws(() =>
    db.raw.prepare(`INSERT INTO variants (id, product_id, sku, name, paper, aspect_w, aspect_h, master_px_w, master_px_h, safe_area_mm, currency, unit_amount_minor, tax_behavior, active, updated_at)
      VALUES ('v3', ?, 'NEW', 'x', 'p', 3, 4, 1, 1, 5, 'EUR', 100, 'exclusive', 1, 0)`).run(v.product_id), /CHECK/);
  assert.throws(() =>
    db.raw.prepare(`INSERT INTO shipping_rates (id, country, method, amount_minor, currency, tracked, active) VALUES ('r', 'DE', 'budget', 1, 'EUR', 0, 1)`).run(), /CHECK/);
  assert.throws(() =>
    db.raw.prepare(`INSERT INTO variants (id, product_id, sku, name, paper, aspect_w, aspect_h, master_px_w, master_px_h, safe_area_mm, currency, unit_amount_minor, tax_behavior, active, updated_at)
      VALUES ('v4', ?, 'Z', 'x', 'p', 3, 4, 1, 1, 5, 'EUR', 0, 'inclusive', 1, 0)`).run(v.product_id), /CHECK/);
});

const worker = await loadWorker();

test("GET /v1/catalog: one product, one variant, no supplier or cost field", async () => {
  const call = caller(worker, makeEnv({ CONSUMER_DB: seeded() }));
  const r = await call("GET", "/v1/catalog", { origin: null });
  assert.equal(r.status, 200);
  assert.equal(r.json.products.length, 1);
  assert.equal(r.json.products[0].variants.length, 1);
  const v = r.json.products[0].variants[0];
  assert.deepEqual(v.price, { amount_minor: SEED.variants[0].unit_amount_minor, currency: "EUR", tax_included: true });
  assert.equal(v.aspect, "3:4");
  assert.deepEqual(v.print, {
    master_px: { w: SEED.variants[0].master_px_w, h: SEED.variants[0].master_px_h },
    safe_area_mm: SEED.variants[0].safe_area_mm,
  });
  assert.equal(v.available, true);
  assert.equal(r.json.destination, null);
  assert.equal(r.json.currency, "EUR");
  assert.match(r.headers.get("cache-control"), /public, max-age=60/);
  assert.ok(r.headers.get("etag"));
  const keys = keysDeep(r.json);
  for (const k of keys) assert.ok(!/supplier|cost/i.test(k), `leaked key ${k}`);
  assert.ok(!r.text.includes("SYN-GICLEE"), "supplier sku leaked");
  assert.ok(!r.text.includes("txcd_"), "tax code leaked");
  assert.equal(r.setCookies.length, 0);
});

test("GET /v1/catalog?country=: size label per region, invalid and unshippable countries", async () => {
  const call = caller(worker, makeEnv({ CONSUMER_DB: seeded() }));
  const us = await call("GET", "/v1/catalog?country=US", { origin: null });
  assert.equal(us.json.products[0].variants[0].size_label, "12 × 16 in");
  assert.deepEqual(us.json.destination.shipping, { method: "tracked", amount_minor: 444, tracked: true, delivery_days: { min: 5, max: 10 } });
  const de = await call("GET", "/v1/catalog?country=de", { origin: null });
  assert.equal(de.json.products[0].variants[0].size_label, "30 × 40 cm");
  assert.equal(de.json.destination.country, "DE");
  const zz = await call("GET", "/v1/catalog?country=ZZ", { origin: null });
  assert.equal(zz.status, 400);
  assert.equal(zz.json.error, "invalid_country");
  const bad = await call("GET", "/v1/catalog?country=DEU", { origin: null });
  assert.equal(bad.status, 400);
  const jp = await call("GET", "/v1/catalog?country=JP", { origin: null });
  assert.equal(jp.status, 200);
  assert.equal(jp.json.destination.shippable, false);
  assert.equal(jp.json.destination.shipping, null);
  assert.equal(jp.json.products[0].variants[0].available, false);
  assert.equal(jp.json.products[0].variants[0].unavailable_reason, "not_shippable");
});

test("GET /v1/catalog: region switched off reports the variant unavailable for that country", async () => {
  const data = structuredClone(SEED);
  data.variant_regions.find((r) => r.region === "US").available = 0;
  const call = caller(worker, makeEnv({ CONSUMER_DB: seeded(data) }));
  const us = await call("GET", "/v1/catalog?country=US", { origin: null });
  assert.equal(us.json.products[0].variants[0].available, false);
  assert.equal(us.json.products[0].variants[0].unavailable_reason, "region_unavailable");
  const de = await call("GET", "/v1/catalog?country=DE", { origin: null });
  assert.equal(de.json.products[0].variants[0].available, true);
});

test("GET /v1/catalog: 503 with every variant inactive or no binding; no fallback price", async () => {
  const data = structuredClone(SEED);
  data.variants[0].active = 0;
  let call = caller(worker, makeEnv({ CONSUMER_DB: seeded(data) }));
  let r = await call("GET", "/v1/catalog", { origin: null });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "catalog_unconfigured");
  assert.ok(!("price" in r.json) && !("products" in r.json));
  call = caller(worker, makeEnv({ CONSUMER_DB: undefined }));
  r = await call("GET", "/v1/catalog", { origin: null });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "catalog_unconfigured");
});

test("GET /v1/catalog: ETag revalidates; a price change changes version and ETag", async () => {
  const db = seeded();
  const call = caller(worker, makeEnv({ CONSUMER_DB: db }));
  const a = await call("GET", "/v1/catalog", { origin: null });
  const again = await call("GET", "/v1/catalog", { origin: null, headers: { "If-None-Match": a.headers.get("etag") } });
  assert.equal(again.status, 304);
  db.raw.exec("UPDATE variants SET unit_amount_minor = 4321");
  const b = await call("GET", "/v1/catalog", { origin: null });
  assert.notEqual(b.headers.get("etag"), a.headers.get("etag"));
  assert.notEqual(b.json.version, a.json.version);
  assert.equal(b.json.products[0].variants[0].price.amount_minor, 4321);
});

test("GET /v1/catalog: `proofs` follows PROOFS_ENABLED; the ETag changes with it, the catalogue version does not", async () => {
  const db = seeded();
  const get = (env, headers) => caller(worker, makeEnv({ CONSUMER_DB: db, ...env }))("GET", "/v1/catalog", { origin: null, headers });
  const off = await get({}), on = await get({ PROOFS_ENABLED: "1" });
  assert.deepEqual([off.json.proofs, on.json.proofs], [false, true]);
  assert.equal((await get({ PROOFS_ENABLED: "0" })).json.proofs, false);
  assert.notEqual(on.headers.get("etag"), off.headers.get("etag"));
  assert.equal(on.json.version, off.json.version);
  assert.equal((await get({ PROOFS_ENABLED: "1" }, { "If-None-Match": off.headers.get("etag") })).status, 200, "a cached closed answer is not confirmed once proofs open");
  assert.equal((await get({ PROOFS_ENABLED: "1" }, { "If-None-Match": on.headers.get("etag") })).status, 304);
});

// checkRateLimit (src/lib/rateLimit.ts) keys a fixed window on
// floor(now / window). A burst that crosses a window boundary is split across
// two buckets, so these tests pin Date.now (#245). Production semantics are
// unchanged; the boundary test below records them.
function pinClock(startMs) {
  let t = startMs;
  mock.method(Date, "now", () => t);
  return { advance: (ms) => (t += ms) };
}
const W60 = 60_000;
const midWindow = (realMs, w) => Math.floor(realMs / w) * w + w / 2;

test("GET /v1/catalog is rate limited per IP (120 per 60 s window)", async () => {
  const clock = pinClock(midWindow(Date.now(), W60));
  try {
    const call = caller(worker, makeEnv({ CONSUMER_DB: seeded() }));
    let last;
    for (let i = 0; i < 121; i++) {
      last = await call("GET", "/v1/catalog", { origin: null, ip: "198.51.100.7" });
      if (i < 120) assert.equal(last.status, 200, `call ${i + 1}`);
      clock.advance(1);
    }
    assert.equal(last.status, 429);
    assert.equal(last.json.error, "rate_limited");
    // Another IP has its own bucket.
    assert.equal((await call("GET", "/v1/catalog", { origin: null, ip: "198.51.100.8" })).status, 200);
  } finally {
    mock.restoreAll();
  }
});

test("catalogue rate limit at a window boundary: a fixed window, so the next window starts a new bucket (#245)", async () => {
  const boundary = (Math.floor(Date.now() / W60) + 1) * W60;
  const clock = pinClock(boundary - 60);
  try {
    const call = caller(worker, makeEnv({ CONSUMER_DB: seeded() }));
    const ip = "198.51.100.9";
    // 60 calls land before the boundary, the rest after it.
    const statuses = [];
    for (let i = 0; i < 121; i++) {
      statuses.push((await call("GET", "/v1/catalog", { origin: null, ip })).status);
      clock.advance(1);
    }
    assert.deepEqual([...new Set(statuses)], [200], "a burst split by the boundary is never refused");
    // Within the new window the limit still holds: 120 allowed in it in total.
    let last;
    for (let i = 0; i < 60; i++) {
      last = await call("GET", "/v1/catalog", { origin: null, ip });
      clock.advance(1);
    }
    assert.equal(last.status, 429);
  } finally {
    mock.restoreAll();
  }
});

test("catalog_apply: the staging seed passes --check rules", () => {
  assert.deepEqual(validateCatalog(SEED), []);
  assert.deepEqual(checkCompleteness(SEED), []);
});

test("catalog_apply: an active country with no shipping rate fails the check", () => {
  const data = structuredClone(SEED);
  data.shipping_rates = data.shipping_rates.filter((r) => r.country !== "FR");
  assert.deepEqual(checkCompleteness(data), ["active country FR has no active tracked shipping rate in the catalogue currency"]);
  const noRegion = structuredClone(SEED);
  noRegion.variant_regions = noRegion.variant_regions.filter((r) => r.region !== "US");
  assert.ok(checkCompleteness(noRegion).some((e) => e.includes("US")));
  const untracked = structuredClone(SEED);
  untracked.shipping_rates[0].tracked = 0;
  assert.ok(validateCatalog(untracked).some((e) => e.includes("tracked")));
  const extra = structuredClone(SEED);
  extra.variants[0].cost_minor = 1;
  assert.ok(validateCatalog(extra).some((e) => e.includes("unknown field cost_minor")));
});

test("catalog_apply: statements are idempotent and rows left out are switched off, not deleted", () => {
  const db = seeded();
  db.raw.exec(buildSql(SEED, 1_800_000_001).join("\n"));
  assert.equal(db.count("variants"), 1);
  assert.equal(db.count("shipping_rates"), SEED.shipping_rates.length);
  const smaller = structuredClone(SEED);
  smaller.shippable_countries = smaller.shippable_countries.filter((c) => c.country !== "GB");
  smaller.shipping_rates = smaller.shipping_rates.filter((r) => r.country !== "GB");
  smaller.variant_regions = smaller.variant_regions.filter((r) => r.region !== "UK");
  db.raw.exec(buildSql(smaller).join("\n"));
  assert.deepEqual(db.q("SELECT active FROM shippable_countries WHERE country = 'GB'"), [{ active: 0 }]);
  assert.deepEqual(db.q("SELECT active FROM shipping_rates WHERE country = 'GB'"), [{ active: 0 }]);
  assert.deepEqual(db.q("SELECT available FROM variant_regions WHERE region = 'UK'"), [{ available: 0 }]);
  assert.deepEqual(db.q("SELECT available FROM variant_regions WHERE region = 'US'"), [{ available: 1 }]);
});

test("catalog_apply: diff names added, changed and switched-off rows", () => {
  const next = structuredClone(SEED);
  next.variants[0].unit_amount_minor = 999;
  next.shippable_countries = next.shippable_countries.filter((c) => c.country !== "GB");
  next.shipping_rates.push({ id: "rate_at", country: "AT", method: "tracked", amount_minor: 1, currency: "EUR", tracked: 1, delivery_days_min: 1, delivery_days_max: 2, active: 1 });
  const lines = diffCatalog(SEED, next);
  assert.ok(lines.includes("~ variants var_giclee_30x40 unit_amount_minor: 1234 -> 999"));
  assert.ok(lines.includes("- shippable_countries GB (active -> 0)"));
  assert.ok(lines.includes("+ shipping_rates rate_at"));
  assert.deepEqual(diffCatalog(SEED, SEED), []);
});

test("sheet size (#36): the catalogue carries sheet_mm and safe_inset_mm; the proof page's own function places the line; unset stays null", async () => {
  const db = seeded();
  const call = caller(worker, makeEnv({ CONSUMER_DB: db }));
  const variant = async () => (await call("GET", "/v1/catalog?country=DE", { origin: null })).json.products[0].variants[0];
  const v = await variant();
  assert.deepEqual([v.sheet_mm, v.safe_inset_mm], [{ w: 300, h: 400 }, 5]);
  const { catalogInsetPct } = await loadModule("client/proof/model.ts", "proof-model");
  const inset = catalogInsetPct(v);
  assert.ok(Math.abs(inset.x - 5 / 3) < 1e-9 && Math.abs(inset.y - 1.25) < 1e-9, JSON.stringify(inset));
  // Migrated, but the reviewed file is not applied yet: null, no guess.
  db.raw.exec("UPDATE variants SET sheet_w_mm = NULL, sheet_h_mm = NULL");
  const w = await variant();
  assert.deepEqual([w.sheet_mm, w.safe_inset_mm, catalogInsetPct(w)], [null, null, null]);
  assert.throws(() => db.raw.exec("UPDATE variants SET sheet_w_mm = 0"), /CHECK/);
});

test("catalog_apply (#36): a variant without a sheet size, with another shape than its master, or with no room inside the inset is refused", () => {
  const errs = (patch) => validateCatalog({ ...SEED, variants: [{ ...SEED.variants[0], ...patch }] }).join("\n");
  assert.equal(errs({}), "");
  const { sheet_w_mm, ...rest } = SEED.variants[0];
  assert.match(validateCatalog({ ...SEED, variants: [rest] }).join("\n"), /missing sheet_w_mm/);
  assert.match(errs({ sheet_w_mm: null }), /positive integers/);
  assert.match(errs({ sheet_h_mm: 400.5 }), /positive integers/);
  assert.match(errs({ sheet_w_mm: 400, sheet_h_mm: 300 }), /different proportions/);
  assert.match(errs({ safe_area_mm: 150 }), /no room/);
});

test("0048 on existing rows: every variant kept, both columns empty; down restores the schema", () => {
  const db = ledgerDb({ upTo: "0047_zzz" });
  db.raw.exec(catalogSqlBefore0048(1_800_000_000));
  const ddl = () => db.q("SELECT sql FROM sqlite_master WHERE name = 'variants'")[0].sql;
  const rows = db.q("SELECT * FROM variants");
  const before = ddl();
  assert.deepEqual(applyPending(db, { upTo: "0048_zzz" }), ["0048_variant_sheet_size.sql"]);
  assert.deepEqual(db.q("SELECT * FROM variants"), rows.map((r) => ({ ...r, sheet_w_mm: null, sheet_h_mm: null })));
  db.raw.exec(readFileSync(join(consumerMigrationsDir, "down", "0048_variant_sheet_size.down.sql"), "utf8"));
  assert.equal(ddl(), before);
  assert.deepEqual(db.q("SELECT * FROM variants"), rows);
});
