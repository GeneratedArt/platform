// Catalogue queries on CONSUMER_DB (REL-401 #36). Reused by quotes
// (REL-402 #57) and masters (REL-307 #53). Supplier fields are read here
// for server use only; `toPublicCatalog` is the single place that shapes
// the public response and it never copies them.

export interface ProductRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  kind: "print";
  tax_code: string;
}

export interface VariantRow {
  id: string;
  product_id: string;
  sku: string;
  name: string;
  paper: string;
  aspect_w: number;
  aspect_h: number;
  master_px_w: number;
  master_px_h: number;
  safe_area_mm: number;
  sheet_w_mm: number | null;
  sheet_h_mm: number | null;
  currency: string;
  unit_amount_minor: number;
  tax_behavior: "inclusive";
  sort: number;
}

export interface VariantRegionRow {
  variant_id: string;
  region: string;
  supplier: string;
  supplier_sku: string;
  size_label: string;
  /** The price in this region; null: the variant's (0050). */
  unit_amount_minor?: number | null;
  available: number;
}

export interface CountryRow {
  country: string;
  region: string;
  postal_code_pattern: string | null;
  region_required: number;
}

export interface RateRow {
  id: string;
  /** null: every size that has no rate of its own (0050). */
  variant_id?: string | null;
  country: string;
  method: string;
  amount_minor: number;
  currency: string;
  tracked: number;
  delivery_days_min: number | null;
  delivery_days_max: number | null;
}

export interface CatalogData {
  products: ProductRow[];
  variants: VariantRow[];
  regions: VariantRegionRow[];
  countries: CountryRow[];
  rates: RateRow[];
  /** Sizes that have rates of their own, switched off ones included. */
  own_rates?: string[];
}

/** What is for sale (catalogue, quotes): with REQUIRE_SAMPLE_APPROVAL=1, only supplier products whose sample the owner approved (#83, 0053). */
export const loadSaleCatalog = (env: { CONSUMER_DB?: D1Database; REQUIRE_SAMPLE_APPROVAL?: string }) =>
  loadCatalog(env.CONSUMER_DB!, env.REQUIRE_SAMPLE_APPROVAL === "1");

// Only active rows of an active product are ever read. Orders already placed
// read it without the sample rule: a paid print is still made.
export async function loadCatalog(db: D1Database, approvedOnly = false): Promise<CatalogData> {
  const [p, v, r, c, s, own] = await db.batch([
    db.prepare(
      "SELECT id, slug, name, description, kind, tax_code FROM products WHERE active = 1 ORDER BY slug",
    ),
    db.prepare(
      `SELECT v.id, v.product_id, v.sku, v.name, v.paper, v.aspect_w, v.aspect_h, v.master_px_w, v.master_px_h,
              v.safe_area_mm, v.sheet_w_mm, v.sheet_h_mm, v.currency, v.unit_amount_minor, v.tax_behavior, v.sort
         FROM variants v JOIN products p ON p.id = v.product_id
        WHERE v.active = 1 AND p.active = 1
        ORDER BY v.sort, v.id`,
    ),
    // A region is sellable only if the reviewed file says so AND the latest
    // supplier check (REL-502a #55) has not found the SKU missing or unavailable.
    db.prepare(
      `SELECT vr.variant_id, vr.region, vr.supplier, vr.supplier_sku, vr.size_label, vr.unit_amount_minor,
              CASE WHEN vr.available = 1 AND COALESCE(sc.sku_exists, 1) = 1 AND COALESCE(sc.available, 1) = 1
                    ${approvedOnly ? "AND EXISTS (SELECT 1 FROM sample_approvals a WHERE a.variant_id = vr.variant_id AND a.supplier = vr.supplier AND a.supplier_sku = vr.supplier_sku AND a.approved_at IS NOT NULL)" : ""}
                   THEN 1 ELSE 0 END AS available
         FROM variant_regions vr
         LEFT JOIN supplier_sku_checks sc
           ON sc.supplier = vr.supplier AND sc.sku = vr.supplier_sku AND sc.region = vr.region
        ORDER BY vr.variant_id, vr.region`,
    ),
    db.prepare(
      "SELECT country, region, postal_code_pattern, region_required FROM shippable_countries WHERE active = 1 ORDER BY country",
    ),
    db.prepare(
      `SELECT id, variant_id, country, method, amount_minor, currency, tracked, delivery_days_min, delivery_days_max
         FROM shipping_rates WHERE active = 1 AND tracked = 1 ORDER BY country, amount_minor, method`,
    ),
    db.prepare("SELECT DISTINCT variant_id FROM shipping_rates WHERE variant_id IS NOT NULL"),
  ]);
  return {
    products: (p.results ?? []) as unknown as ProductRow[],
    variants: (v.results ?? []) as unknown as VariantRow[],
    regions: (r.results ?? []) as unknown as VariantRegionRow[],
    countries: (c.results ?? []) as unknown as CountryRow[],
    rates: (s.results ?? []) as unknown as RateRow[],
    own_rates: ((own.results ?? []) as unknown as { variant_id: string }[]).map((x) => x.variant_id),
  };
}

export interface PublicVariant {
  id: string;
  sku: string;
  name: string;
  paper: string;
  size_label: string | null;
  aspect: string;
  // varies_by_country: only without ?country=, when a region has its own price.
  price: { amount_minor: number; currency: string; tax_included: true; varies_by_country?: true };
  available: boolean;
  unavailable_reason?: "not_shippable" | "region_unavailable";
  // Print geometry for the maker's safe-area overlay: the master the
  // supplier receives and the inset (mm) from the trimmed edge that must
  // hold no essential mark. Inset px = round(safe_area_mm * master_px.w / sheet_mm.w).
  print: { master_px: { w: number; h: number }; safe_area_mm: number };
  // The printed sheet and the same inset, in mm. Both null until the reviewed
  // catalogue file has set the sheet size (migration 0048).
  sheet_mm: { w: number; h: number } | null;
  safe_inset_mm: number | null;
}

export interface PublicCatalog {
  version: string;
  currency: string;
  products: {
    id: string;
    slug: string;
    name: string;
    description: string | null;
    variants: PublicVariant[];
  }[];
  shippable_countries: string[];
  destination: null | {
    country: string;
    shippable: boolean;
    shipping: null | {
      method: string;
      amount_minor: number;
      tracked: true;
      delivery_days: { min: number | null; max: number | null };
    };
  };
}

export function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

// The cheapest active tracked rate for a size and country in the given
// currency. A size with rates of its own never falls back to the general ones,
// also when its own are switched off: the parcel would go out at a wrong price.
export function rateFor(data: CatalogData, variantId: string, country: string, currency: string): RateRow | null {
  const own = data.own_rates?.includes(variantId) || data.rates.some((r) => r.variant_id === variantId);
  return data.rates.find((r) => (r.variant_id ?? null) === (own ? variantId : null) && r.country === country && r.currency === currency && r.tracked === 1) ?? null;
}

export function regionFor(data: CatalogData, variantId: string, country: string): VariantRegionRow | null {
  const c = data.countries.find((x) => x.country === country);
  if (!c) return null;
  return data.regions.find((r) => r.variant_id === variantId && r.region === c.region) ?? null;
}

/** What the print costs in a region. */
export const priceIn = (v: VariantRow, r: VariantRegionRow | null) => r?.unit_amount_minor ?? v.unit_amount_minor;

// Pure: shapes the public response. `country` is a validated alpha-2 code or null.
export function toPublicCatalog(data: CatalogData, country: string | null, version: string): PublicCatalog {
  const currency = data.variants[0]?.currency ?? "";
  const shippable = country ? data.countries.some((c) => c.country === country) : false;
  const products = data.products
    .map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      variants: data.variants
        .filter((v) => v.product_id === p.id)
        .map((v): PublicVariant => {
          const g = gcd(v.aspect_w, v.aspect_h);
          const sheet = v.sheet_w_mm && v.sheet_h_mm ? { w: v.sheet_w_mm, h: v.sheet_h_mm } : null;
          const base = {
            id: v.id,
            sku: v.sku,
            name: v.name,
            paper: v.paper,
            aspect: `${v.aspect_w / g}:${v.aspect_h / g}`,
            price: { amount_minor: v.unit_amount_minor, currency: v.currency, tax_included: true as const },
            print: { master_px: { w: v.master_px_w, h: v.master_px_h }, safe_area_mm: v.safe_area_mm },
            sheet_mm: sheet,
            safe_inset_mm: sheet ? v.safe_area_mm : null,
          };
          if (country) {
            if (!shippable) return { ...base, size_label: null, available: false, unavailable_reason: "not_shippable" };
            const r = regionFor(data, v.id, country);
            if (!r || r.available !== 1) {
              return { ...base, size_label: r?.size_label ?? null, available: false, unavailable_reason: "region_unavailable" };
            }
            return { ...base, price: { ...base.price, amount_minor: priceIn(v, r) }, size_label: r.size_label, available: true };
          }
          // No destination yet: sellable if any active country's region carries it.
          const any = data.countries.some((c) =>
            data.regions.some((r) => r.variant_id === v.id && r.region === c.region && r.available === 1),
          );
          const varies = data.regions.some((r) => r.variant_id === v.id && r.available === 1 && priceIn(v, r) !== v.unit_amount_minor);
          return any
            ? { ...base, ...(varies ? { price: { ...base.price, varies_by_country: true as const } } : {}), size_label: null, available: true }
            : { ...base, size_label: null, available: false, unavailable_reason: "region_unavailable" };
        }),
    }))
    .filter((p) => p.variants.length > 0);

  let destination: PublicCatalog["destination"] = null;
  if (country) {
    // of the first size; the quote prices the one that was chosen
    const rate = shippable && data.variants[0] ? rateFor(data, data.variants[0].id, country, currency) : null;
    destination = {
      country,
      shippable,
      shipping: rate
        ? {
            method: rate.method,
            amount_minor: rate.amount_minor,
            tracked: true,
            delivery_days: { min: rate.delivery_days_min, max: rate.delivery_days_max },
          }
        : null,
    };
  }

  return {
    version,
    currency,
    products,
    shippable_countries: data.countries.map((c) => c.country),
    destination,
  };
}
