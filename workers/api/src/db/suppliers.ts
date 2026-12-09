// supplier_sku_checks queries (REL-502a #55).

export interface SkuCheckRow {
  supplier: string;
  api_version: string;
  sku: string;
  region: string;
  sku_exists: number;
  available: number;
  detail_code: string | null;
  checked_at: number;
}

export function upsertSkuCheck(db: D1Database, r: SkuCheckRow): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO supplier_sku_checks (supplier, api_version, sku, region, sku_exists, available, detail_code, checked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(supplier, sku, region) DO UPDATE SET
         api_version = excluded.api_version, sku_exists = excluded.sku_exists, available = excluded.available,
         detail_code = excluded.detail_code, checked_at = excluded.checked_at`,
    )
    .bind(r.supplier, r.api_version, r.sku, r.region, r.sku_exists, r.available, r.detail_code, r.checked_at);
}

// Region rows for one supplier, each with one active country to check against.
export async function regionsToCheck(
  db: D1Database,
  supplier: string,
): Promise<{ sku: string; region: string; country: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT vr.supplier_sku AS sku, vr.region AS region, MIN(sc.country) AS country
         FROM variant_regions vr
         JOIN variants v ON v.id = vr.variant_id AND v.active = 1
         JOIN shippable_countries sc ON sc.region = vr.region AND sc.active = 1
        WHERE vr.supplier = ?
        GROUP BY vr.supplier_sku, vr.region
        ORDER BY vr.supplier_sku, vr.region`,
    )
    .bind(supplier)
    .all<{ sku: string; region: string; country: string }>();
  return results ?? [];
}

export async function staleChecks(db: D1Database, supplier: string, olderThan: number): Promise<SkuCheckRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM supplier_sku_checks WHERE supplier = ? AND checked_at < ? ORDER BY sku, region")
    .bind(supplier, olderThan)
    .all<SkuCheckRow>();
  return results ?? [];
}
