// Adapter for the provisional D7 supplier (REL-502a #55).
//
// MAPPING STATUS: UNVERIFIED (grade B). Every path, header and field name
// below comes from search excerpts of the supplier's v4 documentation; the
// first-party reference has not been read (claims SUP-1, SUP-4, SUP-7,
// docs/release/claims-register.json). getSupplierClient() refuses this
// adapter in production while MAPPING_VERIFIED is false; staging may point it
// at the sandbox so the contract suite can confirm or correct the mapping.

import { supplierFetch, type HttpDeps } from "./http";
import {
  SupplierError,
  type QuoteRequest,
  type SupplierAvailability,
  type SupplierClient,
  type SupplierProduct,
  type SupplierQuote,
  type SupplierOrder,
  type SupplierShipment,
  type SupplierStage,
} from "./types";

export const PRODIGI_API_VERSION = "v4.0";
export const MAPPING_VERIFIED = false;

// Shipping methods the research reports as tracked (grade B). Anything else,
// including "Budget", is treated as untracked and dropped (D7).
export const TRACKED_METHODS = new Set(["Standard", "Express", "Overnight"]);

export function minorUnits(amount: unknown, currency: string): number {
  if (typeof amount !== "string" && typeof amount !== "number") throw new SupplierError("bad_response", "amount missing");
  const s = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new SupplierError("bad_response", "amount not a decimal");
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const [whole, frac = ""] = s.split(".");
  if (frac.length > digits && /[1-9]/.test(frac.slice(digits))) throw new SupplierError("bad_response", "amount finer than the currency");
  return Number(whole) * 10 ** digits + Number((frac + "0".repeat(digits)).slice(0, digits) || "0");
}

type Json = Record<string, any>;

export function mapProduct(sku: string, body: Json): SupplierProduct {
  const p = body?.product;
  if (!p || typeof p !== "object") throw new SupplierError("bad_response", "product missing");
  const dims = p.printAreas?.default ?? null;
  const attributes: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(p.attributes ?? {})) if (Array.isArray(v)) attributes[k] = v.map(String);
  return {
    sku,
    exists: true,
    print_area_px: dims && Number.isInteger(dims.horizontalResolution) && Number.isInteger(dims.verticalResolution)
      ? { w: dims.horizontalResolution, h: dims.verticalResolution }
      : null,
    attributes,
  };
}

export function mapAvailability(body: Json, country: string): SupplierAvailability {
  const variants: Json[] = Array.isArray(body?.product?.variants) ? body.product.variants : [];
  const ships = variants.some((v) => Array.isArray(v.shipsTo) && v.shipsTo.includes(country));
  return ships ? { available: true, reason: null } : { available: false, reason: "not_shipped_to_country" };
}

export function mapQuotes(body: Json, currency: string): SupplierQuote[] {
  const quotes: Json[] = Array.isArray(body?.quotes) ? body.quotes : [];
  const out: SupplierQuote[] = [];
  for (const q of quotes) {
    const method = String(q.shipmentMethod ?? "");
    if (!TRACKED_METHODS.has(method)) continue;
    const cs = q.costSummary ?? {};
    const cur = String(cs.items?.currency ?? cs.shipping?.currency ?? "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) throw new SupplierError("bad_response", "quote currency missing");
    out.push({
      method,
      tracked: true,
      items_minor: minorUnits(cs.items?.amount, cur),
      shipping_minor: minorUnits(cs.shipping?.amount, cur),
      tax_minor: cs.totalTax?.amount != null ? minorUnits(cs.totalTax.amount, cur) : null,
      currency: cur,
      delivery_days_min: null,
      delivery_days_max: null,
    });
  }
  void currency;
  return out;
}

// Order status mapping (REL-502b #62). UNVERIFIED: field names come from
// the public reference as summarised in the claims register (SUP rows,
// grade B); MAPPING_VERIFIED stays false until REL-004a reads them in the
// sandbox, and production refuses this adapter until then.
export function mapOrder(o: Json): SupplierOrder {
  if (!o || typeof o.id !== "string") throw new SupplierError("bad_response", "order id missing");
  const st = o.status ?? {};
  const d = st.details ?? {};
  const shipments: SupplierShipment[] = (Array.isArray(o.shipments) ? o.shipments : []).map((x: Json) => ({
    id: String(x.id),
    carrier: x.carrier?.name ?? null,
    tracking_number: x.tracking?.number ?? null,
    tracking_url: x.tracking?.url ?? null,
    shipped_at: x.dispatchDate ? Math.floor(Date.parse(x.dispatchDate) / 1000) : null,
    delivered_at: null,
  }));
  const stage: SupplierStage =
    st.stage === "Complete" ? (shipments.length ? "shipped" : "in_production")
    : d.shipping === "Complete" || shipments.length ? "shipped"
    : d.inProduction === "InProgress" || d.inProduction === "Complete" ? "in_production"
    : "accepted";
  const issues: Json[] = Array.isArray(st.issues) ? st.issues : [];
  return {
    id: o.id,
    reference: String(o.merchantReference ?? ""),
    stage,
    cancelled: st.stage === "Cancelled",
    has_issue: issues.length > 0,
    failure: null,
    shipments,
  };
}

function failureClass(body: Json): "address" | "asset" | "sku" | "other" {
  // The callback URL is ours, not the print file's.
  const text = JSON.stringify(body ?? {}).toLowerCase().replaceAll("callbackurl", "");
  if (text.includes("recipient") || text.includes("address")) return "address";
  if (text.includes("asset") || text.includes("url")) return "asset";
  if (text.includes("sku")) return "sku";
  return "other";
}

export function createProdigiClient(cfg: { base: string; key: string; version: string }, deps: HttpDeps): SupplierClient {
  const meta = (op: string) => ({ supplier: "prodigi", apiVersion: cfg.version, op });
  const url = (path: string) => `${cfg.base.replace(/\/$/, "")}/${cfg.version}${path}`;
  const headers = { "X-API-Key": cfg.key, Accept: "application/json" };
  const getRaw = async (sku: string) => {
    try {
      return (await supplierFetch(deps, meta("get_product"), url(`/products/${encodeURIComponent(sku)}`), { method: "GET", headers })) as Json;
    } catch (e) {
      if (e instanceof SupplierError && e.code === "not_found") return null;
      throw e;
    }
  };
  return {
    name: "prodigi",
    apiVersion: cfg.version,
    async getProduct(sku) {
      const body = await getRaw(sku);
      return body ? mapProduct(sku, body) : { sku, exists: false, print_area_px: null, attributes: {} };
    },
    async checkAvailability({ sku, country }) {
      const body = await getRaw(sku);
      return body ? mapAvailability(body, country) : { available: false, reason: "sku_missing" };
    },
    async quote(input: QuoteRequest) {
      const body = {
        destinationCountryCode: input.destination.country,
        currencyCode: input.currency,
        items: [input, ...(input.more_items ?? [])].map((i) => ({ sku: i.sku, copies: i.copies, attributes: {}, assets: [{ printArea: "default" }] })),
      };
      const res = (await supplierFetch(deps, meta("quote"), url("/quotes"), {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })) as Json;
      return mapQuotes(res, input.currency);
    },
    async findOrdersByReference(reference) {
      const res = (await supplierFetch(deps, meta("find_orders"), url(`/orders?merchantReference=${encodeURIComponent(reference)}`), { method: "GET", headers })) as Json;
      const list: Json[] = Array.isArray(res?.orders) ? res.orders : [];
      return list.map(mapOrder).filter((o) => o.reference === reference);
    },
    async createOrder(p, opts) {
      const body = {
        merchantReference: p.reference,
        idempotencyKey: opts.idempotencyKey,
        shippingMethod: p.shipping_method,
        callbackUrl: p.callback_url,
        recipient: {
          name: p.recipient.name,
          address: {
            line1: p.recipient.line1,
            line2: p.recipient.line2 || undefined,
            postalOrZipCode: p.recipient.postal_code,
            countryCode: p.recipient.country,
            townOrCity: p.recipient.city,
            stateOrCounty: p.recipient.region || undefined,
          },
        },
        items: [p, ...(p.more_items ?? [])].map((i) => ({ sku: i.sku, copies: i.copies, sizing: p.sizing, assets: [{ printArea: "default", url: i.asset_url }] })),
      };
      try {
        const res = (await supplierFetch(deps, meta("create_order"), url("/orders"), {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          // Never sent twice from here: after a lost answer the caller looks
          // the order up by reference before it creates again (#62).
        }, { attempts: 1 })) as Json;
        if (String(res?.outcome ?? "").toLowerCase().includes("alreadyexists")) throw new SupplierError("already_exists");
        return mapOrder(res?.order);
      } catch (e) {
        if (e instanceof SupplierError && e.status === 409) throw new SupplierError("already_exists", "already_exists", 409);
        if (e instanceof SupplierError && e.status !== null && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403 && e.status !== 404 && e.status !== 429) {
          throw new SupplierError("rejected", failureClass((e.body ?? {}) as Json), e.status);
        }
        throw e;
      }
    },
    async getOrder(id) {
      const res = (await supplierFetch(deps, meta("get_order"), url(`/orders/${encodeURIComponent(id)}`), { method: "GET", headers })) as Json;
      return mapOrder(res?.order);
    },
    // REL-406 (#66): POST /orders/{id}/actions/cancel (grade B, re-read with
    // the sandbox in #25). Outcome "Cancelled" accepts; FailedToCancel or
    // ActionNotAvailable (or a 400) refuses; anything else throws.
    async cancelOrder(id) {
      try {
        const res = (await supplierFetch(deps, meta("cancel_order"), url(`/orders/${encodeURIComponent(id)}/actions/cancel`), {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: "{}",
        })) as Json;
        const outcome = String(res?.outcome ?? "").toLowerCase();
        if (outcome === "cancelled" || outcome === "ok") return { accepted: true };
        return { accepted: false, reason: "not_cancellable" };
      } catch (e) {
        if (e instanceof SupplierError && e.status === 400) return { accepted: false, reason: "not_cancellable" };
        throw e;
      }
    },
  };
}
