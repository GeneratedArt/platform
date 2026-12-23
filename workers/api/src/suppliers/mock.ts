// Scriptable mock supplier (REL-502a #55). Opt-in only: SUPPLIER=mock is
// refused in production. Records every call so tests can assert counts and
// payloads; a script can override any operation to return a value or throw.
// REL-502b (#62) and REL-608a (#69) extend it with orders and a timeline.

import {
  SupplierError,
  type SupplierOrder,
  type SupplierOrderPayload,
  type SupplierStage,
  type QuoteRequest,
  type SupplierAvailability,
  type SupplierClient,
  type SupplierProduct,
  type SupplierQuote,
  type SupplierCancelResult,
} from "./types";

export interface MockSku {
  exists: boolean;
  countries: string[];
  print_area_px?: { w: number; h: number };
  // Per method, in the request currency.
  quotes?: { method: string; tracked: boolean; items_minor: number; shipping_minor: number; days: [number, number] }[];
}

export type MockOp = "getProduct" | "checkAvailability" | "quote" | "findOrdersByReference" | "createOrder" | "getOrder" | "cancelOrder" | "listOrders";
export type MockScript = Partial<Record<MockOp, (input: any) => unknown | Promise<unknown>>>;

export interface MockCall {
  op: MockOp;
  input: unknown;
}

// Synthetic SKUs matching catalog/catalog.staging.json.
export const DEFAULT_MOCK_SKUS: Record<string, MockSku> = {
  "SYN-GICLEE-30X40-EU": { exists: true, countries: ["DE", "FR", "NL", "CH", "AT", "BE"], print_area_px: { w: 3600, h: 4800 } },
  "SYN-GICLEE-30X40-UK": { exists: true, countries: ["GB"], print_area_px: { w: 3600, h: 4800 } },
  "SYN-GICLEE-12X16-US": { exists: true, countries: ["US"], print_area_px: { w: 3600, h: 4800 } },
};

const DEFAULT_QUOTES = [
  { method: "Budget", tracked: false, items_minor: 500, shipping_minor: 100, days: [7, 21] as [number, number] },
  { method: "Standard", tracked: true, items_minor: 500, shipping_minor: 300, days: [3, 7] as [number, number] },
  { method: "Express", tracked: true, items_minor: 500, shipping_minor: 900, days: [1, 3] as [number, number] },
];

export class MockSupplier implements SupplierClient {
  readonly name = "mock";
  readonly apiVersion = "mock-1";
  readonly calls: MockCall[] = [];
  skus: Record<string, MockSku>;
  script: MockScript;

  // Orders by id. `dedupe: false` (the default) means the mock does NOT
  // dedupe creates by idempotency key: exactly-once must come from our
  // lookup-by-reference, not from the supplier (#62).
  readonly orders = new Map<string, SupplierOrder & { payload: SupplierOrderPayload }>();
  dedupe: boolean;
  private orderN = 0;
  // #79: creation times; `listing: false` models a supplier without a
  // list-by-date call (the reverse check is then not_supported).
  readonly created = new Map<string, number>();
  listing = true;

  constructor(opts: { skus?: Record<string, MockSku>; script?: MockScript; dedupe?: boolean } = {}) {
    this.skus = structuredClone(opts.skus ?? DEFAULT_MOCK_SKUS);
    this.script = opts.script ?? {};
    this.dedupe = opts.dedupe ?? false;
  }

  listOrders(w: { gte: number; lt: number; cursor?: string | null }): Promise<{ items: (SupplierOrder & { created: number })[]; next: string | null }> {
    return this.run("listOrders", w, () => {
      if (!this.listing) throw new SupplierError("unsupported", "listOrders not supported");
      const items = [...this.orders.values()]
        .map(({ payload: _p, ...o }) => ({ ...structuredClone(o), created: this.created.get(o.id) ?? 0 }))
        .filter((o) => o.created >= w.gte && o.created < w.lt);
      return { items, next: null };
    });
  }
  // An order placed at the supplier outside our flow (manual dashboard order).
  injectOrder(reference: string, stage: SupplierOrder["stage"] = "accepted"): string {
    const id = `mock_ext_${++this.orderN}`;
    this.orders.set(id, { id, reference, stage, cancelled: false, has_issue: false, failure: null, shipments: [], payload: {} as SupplierOrderPayload });
    this.created.set(id, Math.floor(Date.now() / 1000));
    return id;
  }

  count(op?: MockOp): number {
    return op ? this.calls.filter((c) => c.op === op).length : this.calls.length;
  }

  private async run<T>(op: MockOp, input: unknown, fallback: () => T): Promise<T> {
    this.calls.push({ op, input: structuredClone(input) });
    const s = this.script[op];
    if (s) return (await s(input)) as T;
    return fallback();
  }

  getProduct(sku: string): Promise<SupplierProduct> {
    return this.run("getProduct", { sku }, () => {
      const s = this.skus[sku];
      return s?.exists
        ? { sku, exists: true, print_area_px: s.print_area_px ?? null, attributes: {} }
        : { sku, exists: false, print_area_px: null, attributes: {} };
    });
  }

  checkAvailability(input: { sku: string; country: string }): Promise<SupplierAvailability> {
    return this.run("checkAvailability", input, () => {
      const s = this.skus[input.sku];
      if (!s?.exists) return { available: false, reason: "sku_missing" };
      return s.countries.includes(input.country) ? { available: true, reason: null } : { available: false, reason: "not_shipped_to_country" };
    });
  }

  quote(input: QuoteRequest): Promise<SupplierQuote[]> {
    return this.run("quote", input, () => {
      const parcel = [input, ...(input.more_items ?? [])].map((i) => ({ copies: i.copies, s: this.skus[i.sku] }));
      if (parcel.some((i) => !i.s?.exists)) throw new SupplierError("not_found", "sku missing");
      if (parcel.some((i) => !i.s.countries.includes(input.destination.country))) return [];
      const items = (method: string) => parcel.reduce((n, i) => n + i.copies * ((i.s.quotes ?? DEFAULT_QUOTES).find((q) => q.method === method)?.items_minor ?? 0), 0);
      return (parcel[0].s.quotes ?? DEFAULT_QUOTES)
        .filter((q) => q.tracked)
        .map((q) => ({
          method: q.method,
          tracked: true as const,
          items_minor: items(q.method),
          shipping_minor: q.shipping_minor,
          tax_minor: null,
          currency: input.currency,
          delivery_days_min: q.days[0],
          delivery_days_max: q.days[1],
        }));
    });
  }

  findOrdersByReference(reference: string): Promise<SupplierOrder[]> {
    return this.run("findOrdersByReference", { reference }, () =>
      [...this.orders.values()].filter((o) => o.reference === reference).map((o) => this.view(o)),
    );
  }

  createOrder(payload: SupplierOrderPayload, opts: { idempotencyKey: string }): Promise<SupplierOrder> {
    return this.run("createOrder", { payload, opts }, () => {
      if (this.dedupe && [...this.orders.values()].some((o) => o.reference === payload.reference)) {
        throw new SupplierError("already_exists", "reference exists", 409);
      }
      const skus = [payload, ...(payload.more_items ?? [])].map((i) => this.skus[i.sku]);
      if (skus.some((s) => !s?.exists)) throw new SupplierError("rejected", "sku", 400);
      if (skus.some((s) => !s.countries.includes(payload.recipient.country))) throw new SupplierError("rejected", "address", 400);
      const o = {
        id: `so_mock_${++this.orderN}`,
        reference: payload.reference,
        stage: "accepted" as SupplierStage,
        cancelled: false,
        has_issue: false,
        failure: null,
        shipments: [],
        payload: structuredClone(payload),
      };
      this.orders.set(o.id, o);
      this.created.set(o.id, Math.floor(Date.now() / 1000));
      return this.view(o);
    });
  }

  getOrder(id: string): Promise<SupplierOrder> {
    return this.run("getOrder", { id }, () => {
      const o = this.orders.get(id);
      if (!o) throw new SupplierError("not_found", "no order", 404);
      return this.view(o);
    });
  }

  private view(o: SupplierOrder & { payload?: unknown }): SupplierOrder {
    const { payload: _p, ...rest } = o as SupplierOrder & { payload?: unknown };
    return structuredClone(rest);
  }

  // ── test controls ──
  // Accepts while the order is only `accepted` (and marks it cancelled, as a
  // later getOrder would show); refuses once production started. Script
  // `cancelOrder` to refuse, time out or accept without cancelling.
  cancelOrder(id: string): Promise<SupplierCancelResult> {
    return this.run("cancelOrder", { id }, () => {
      const o = this.orders.get(id);
      if (!o) throw new SupplierError("not_found", "no such order", 404);
      if (o.cancelled) return { accepted: true };
      if (o.stage !== "accepted") return { accepted: false, reason: o.stage === "in_production" ? "in_production" : "shipped" };
      o.cancelled = true;
      return { accepted: true };
    });
  }
  advance(id: string, stage: SupplierStage, shipment?: Partial<SupplierOrder["shipments"][number]>): void {
    const o = this.orders.get(id)!;
    o.stage = stage;
    if (shipment) {
      const sh = { id: shipment.id ?? `shp_${o.shipments.length + 1}`, carrier: "SynthPost", tracking_number: "SYN000000001", tracking_url: "https://track.example.test/SYN000000001", shipped_at: Math.floor(Date.now() / 1000), delivered_at: null, ...shipment };
      const i = o.shipments.findIndex((x) => x.id === sh.id);
      if (i >= 0) o.shipments[i] = sh;
      else o.shipments.push(sh);
    }
  }
  flag(id: string, patch: Partial<Pick<SupplierOrder, "cancelled" | "has_issue" | "failure">>): void {
    Object.assign(this.orders.get(id)!, patch);
  }
}
