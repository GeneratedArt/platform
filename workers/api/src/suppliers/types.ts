// Supplier seam (REL-502a #55). One interface, a scriptable mock for CI and
// one real adapter for the supplier chosen under D7. REL-502b (#62) extends
// it with findOrderByReference / createOrder / getOrder / cancelOrder.

export type SupplierErrorCode =
  | "unconfigured"
  | "auth"
  | "not_found"
  | "rate_limited"
  | "unavailable"
  | "bad_response"
  | "timeout"
  | "already_exists"
  | "rejected"
  | "unsupported"; // #79: the supplier has no such call (D7)

export class SupplierError extends Error {
  readonly code: SupplierErrorCode;
  readonly status: number | null;
  /** The supplier's answer to a refused call. Never log it: it can echo the recipient. */
  declare readonly body?: unknown;
  constructor(code: SupplierErrorCode, message?: string, status: number | null = null) {
    super(message ?? code);
    this.name = "SupplierError";
    this.code = code;
    this.status = status;
  }
}

export interface SupplierProduct {
  sku: string;
  exists: boolean;
  print_area_px: { w: number; h: number } | null;
  attributes: Record<string, string[]>;
}

export interface SupplierAvailability {
  available: boolean;
  reason: string | null;
}

// One entry per tracked shipping method; untracked methods never leave the adapter (D7).
export interface SupplierQuote {
  method: string;
  tracked: true;
  items_minor: number;
  shipping_minor: number;
  tax_minor: number | null;
  currency: string;
  delivery_days_min: number | null;
  delivery_days_max: number | null;
}

// Only these fields go to the supplier for a quote: never a name, street,
// email, phone, artwork, piece or order id.
export interface QuoteRequest {
  sku: string;
  copies: number;
  /** Further prints in the same parcel (#89); absent for one. */
  more_items?: { sku: string; copies: number }[];
  destination: { country: string; postal_code?: string; region?: string };
  currency: string;
}

// ── orders (REL-502b #62) ───────────────────────────────────────────────────
// Closed allow-list: built only by src/suppliers/payload.ts. Never an email,
// phone, order number, piece/account id, kept or preview number, metadata.
export interface SupplierOrderPayload {
  reference: string; // = production job id = idempotency key
  sku: string;
  copies: number;
  sizing: "fillPrintArea";
  asset_url: string;
  /** Further prints in the same order (#89); absent for one. */
  more_items?: { sku: string; copies: number; asset_url: string }[];
  callback_url: string;
  shipping_method: string;
  recipient: {
    name: string;
    line1: string;
    line2: string;
    city: string;
    region: string;
    postal_code: string;
    country: string;
  };
}

export type SupplierStage = "none" | "accepted" | "in_production" | "shipped" | "delivered";

export interface SupplierShipment {
  id: string;
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  shipped_at: number | null;
  delivered_at: number | null;
}

export interface SupplierOrder {
  id: string;
  reference: string;
  stage: SupplierStage;
  cancelled: boolean;
  has_issue: boolean;
  failure: { class: "address" | "asset" | "sku" | "other"; code: string } | null;
  shipments: SupplierShipment[];
}

export interface SupplierClient {
  readonly name: string;
  readonly apiVersion: string;
  getProduct(sku: string): Promise<SupplierProduct>;
  checkAvailability(input: { sku: string; country: string }): Promise<SupplierAvailability>;
  quote(input: QuoteRequest): Promise<SupplierQuote[]>;
  findOrdersByReference(reference: string): Promise<SupplierOrder[]>;
  // "already exists" is reported as SupplierError("already_exists"); a
  // validation refusal as SupplierError("rejected") with the failure class
  // in the message (address | asset | sku | other).
  createOrder(payload: SupplierOrderPayload, opts: { idempotencyKey: string }): Promise<SupplierOrder>;
  getOrder(supplierOrderId: string): Promise<SupplierOrder>;
  // REL-406 (#66). `accepted` means the supplier took the request; only a
  // later getOrder showing `cancelled` confirms it. `accepted: false` is a
  // refusal (production started); a timeout or 5xx throws SupplierError.
  cancelOrder(supplierOrderId: string): Promise<SupplierCancelResult>;
  // REL-407b (#79): orders created in [gte, lt). Optional: a supplier with
  // no list-by-date call leaves the reverse check `not_supported` (D7).
  listOrders?(w: { gte: number; lt: number; cursor?: string | null }): Promise<{ items: (SupplierOrder & { created: number })[]; next: string | null }>;
}

export interface SupplierCancelResult {
  accepted: boolean;
  reason?: "in_production" | "shipped" | "not_cancellable";
}
