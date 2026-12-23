// Daily supplier availability refresh (REL-502a #55), run from the
// "0 4 * * *" branch of `scheduled`. Writes one supplier_sku_checks row per
// SKU and region; GET /v1/catalog reads them. A failed call keeps the last
// recorded row. A check older than 48 h is reported as stale (alert via
// REL-604a #41 once it exists) and does not block sales.

import { regionsToCheck, staleChecks, upsertSkuCheck } from "../db/suppliers";
import type { Env } from "../types";
import { alert } from "../lib/alerts";
import { SupplierError, type SupplierClient } from "./types";
import { commerceLog } from "../lib/commerceLog";

export const STALE_AFTER_S = 48 * 3600;

export interface RefreshSummary {
  checked: number;
  missing: number;
  unavailable: number;
  errors: { sku: string; region: string; code: string }[];
  stale: { sku: string; region: string }[];
}

/** Daily: one warning when some availability check is older than 48 h. */
export async function alertStaleAvailability(env: Env, db: D1Database, now = Math.floor(Date.now() / 1000)): Promise<number> {
  if (!env.SUPPLIER) return 0;
  const n = (await staleChecks(db, env.SUPPLIER.trim(), now - STALE_AFTER_S)).length;
  if (n) await alert(env, { key: "supplier_check_stale", severity: "warn", summary: "supplier_check_stale", fields: { count: n } });
  return n;
}

export async function refreshSupplierAvailability(
  db: D1Database,
  client: SupplierClient,
  now: number = Math.floor(Date.now() / 1000),
): Promise<RefreshSummary> {
  const rows = await regionsToCheck(db, client.name);
  const summary: RefreshSummary = { checked: 0, missing: 0, unavailable: 0, errors: [], stale: [] };
  for (const r of rows) {
    try {
      const product = await client.getProduct(r.sku);
      const avail = product.exists
        ? await client.checkAvailability({ sku: r.sku, country: r.country })
        : { available: false, reason: "sku_missing" };
      await upsertSkuCheck(db, {
        supplier: client.name,
        api_version: client.apiVersion,
        sku: r.sku,
        region: r.region,
        sku_exists: product.exists ? 1 : 0,
        available: avail.available ? 1 : 0,
        detail_code: avail.reason,
        checked_at: now,
      }).run();
      summary.checked++;
      if (!product.exists) summary.missing++;
      else if (!avail.available) summary.unavailable++;
    } catch (e) {
      summary.errors.push({ sku: r.sku, region: r.region, code: e instanceof SupplierError ? e.code : "error" });
    }
  }
  summary.stale = (await staleChecks(db, client.name, now - STALE_AFTER_S)).map((s) => ({ sku: s.sku, region: s.region }));
  commerceLog("supplier_availability", { supplier: client.name, api_version: client.apiVersion, checked: summary.checked, missing: summary.missing, unavailable: summary.unavailable, errors: summary.errors.length, stale: summary.stale.length }, "info");
  return summary;
}
