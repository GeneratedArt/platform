#!/usr/bin/env node
// REL-004a (#25) supplier sandbox probe. Sandbox host only; refuses anything else.
//
// The endpoint paths, auth header and body shapes are NOT hard-coded: the research values
// (`POST /v4.0/quotes`, an `Idempotency-Key` header in v5) are grade B, so the probe reads
// them from a config file written after the first-party reference has been read
// (see docs/release/verification-log.md). An example lives next to this script.
//
// Steps: quote the D6 SKU to a fictitious recipient; create one order twice with the same
// idempotency key / reference; look it up by reference; read it; cancel it.
// Acceptance (SUP-1, SUP-2): the lookup shows exactly one order for the reference.
//
// Env:
//   SUPPLIER_API_KEY       sandbox key — never committed, never printed
//   SUPPLIER_PROBE_CONFIG  path to the config JSON (see probe_supplier_sandbox.example.json)

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSandboxSupplierBase, writeTranscript, todayUtc, ProbeRefused } from "./lib/probe.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// Replaces {{name}} in any string inside a JSON template.
export function fill(template, vars) {
  if (typeof template === "string") return template.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ""));
  if (Array.isArray(template)) return template.map((t) => fill(t, vars));
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, fill(v, vars)]));
  }
  return template;
}

export function loadConfig(path) {
  if (!path) throw new ProbeRefused("SUPPLIER_PROBE_CONFIG is required");
  const cfg = JSON.parse(readFileSync(path, "utf8"));
  if (!cfg.reference_read_on) {
    throw new ProbeRefused("config.reference_read_on is empty: read the first-party API reference first");
  }
  assertSandboxSupplierBase(cfg.base_url);
  for (const k of ["quote", "create", "lookup", "get", "cancel"]) {
    if (!cfg.steps?.[k]?.path) throw new ProbeRefused(`config.steps.${k}.path missing`);
  }
  return cfg;
}

async function call(cfg, key, step, vars) {
  const s = fill(cfg.steps[step], vars);
  const headers = { [cfg.auth_header]: key, "content-type": "application/json", ...(s.headers ?? {}) };
  const res = await fetch(cfg.base_url + s.path, {
    method: s.method ?? "GET",
    headers,
    body: s.body ? JSON.stringify(s.body) : undefined,
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 2000); }
  return { step, request: { method: s.method ?? "GET", path: s.path, headers: s.headers, body: s.body }, response: { status: res.status, body } };
}

async function main() {
  const key = process.env.SUPPLIER_API_KEY;
  if (!key) throw new ProbeRefused("SUPPLIER_API_KEY missing");
  const cfg = loadConfig(process.env.SUPPLIER_PROBE_CONFIG);
  const vars = {
    reference: `probe-${Date.now()}`,
    idempotency_key: `probe-${Date.now()}-k`,
    sku: cfg.sku,
    country: cfg.country,
    image_url: cfg.image_url, // a generated gradient at print size, hosted by the operator
    order_id: "",
  };
  const steps = [];
  steps.push(await call(cfg, key, "quote", vars));
  const first = await call(cfg, key, "create", vars);
  steps.push({ ...first, step: "create_1" });
  const second = await call(cfg, key, "create", vars);
  steps.push({ ...second, step: "create_2_same_key" });
  const lookup = await call(cfg, key, "lookup", vars);
  steps.push(lookup);
  const ids = (cfg.lookup_ids_path ?? "").split(".").filter(Boolean).reduce((v, k) => v?.[k], lookup.response.body);
  vars.order_id = Array.isArray(ids) ? ids[0]?.id ?? "" : "";
  if (vars.order_id) {
    steps.push(await call(cfg, key, "get", vars));
    steps.push(await call(cfg, key, "cancel", vars));
  }
  const result = {
    orders_found_by_reference: Array.isArray(ids) ? ids.length : null,
    exactly_one_order: Array.isArray(ids) && ids.length === 1,
  };
  const out = resolve(ROOT, `docs/release/transcripts/supplier-${todayUtc()}.json`);
  writeTranscript(out, { probe: "supplier", issue: 25, api_version: cfg.api_version, run_on: todayUtc(), result }, steps, [key]);
  console.log(`probe_supplier_sandbox: wrote ${out}`, result);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`probe_supplier_sandbox: ${e.name}: ${e.message}`);
    process.exit(e instanceof ProbeRefused ? 2 : 1);
  });
}
