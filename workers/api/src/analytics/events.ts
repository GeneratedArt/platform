// Product event registry (REL-604a, GeneratedArt/platform#41).
//
// Exactly the plan's 14 conversion events. Every property is a closed list of
// strings; nothing here can carry a value, a time, a device or provider name,
// an id, an IP, a user agent, free text or a number. A new event or property
// is a reviewed change to this file (and its snapshot in
// test/analytics.emit.test.mjs).

export interface EventSpec {
  /** Property name -> allowed values, in datapoint blob order. */
  props: Readonly<Record<string, readonly string[]>>;
  /** Whether POST /v1/events may record it (browser-side events). */
  browser: boolean;
}

// checkout_started takes catalogue values. A SKU in workers/api/catalog/*.json
// must be here too, with `_` for `-`: test/checkout.events.test.mjs compares them.
export const CATALOGUE_SKUS: readonly string[] = ["GA_PRINT_GICLEE_30X40"];
export const CATALOGUE_CURRENCIES: readonly string[] = ["EUR", "GBP", "USD"];

export const EVENTS: Readonly<Record<string, EventSpec>> = {
  entry_path_chosen: { browser: true, props: { path: ["connect", "import", "sample"] } },
  provider_auth_result: { browser: false, props: { result: ["granted", "partial", "denied", "error", "expired", "not_invited"] } },
  window_selected: {
    browser: true,
    props: { source_class: ["connect", "import", "sample"], coverage_band: ["full", "most", "partial", "sparse"] },
  },
  render_completed: { browser: true, props: { style: ["flow", "pigment", "diffuse", "light", "geo", "type"] } },
  piece_kept: { browser: false, props: {} },
  account_upgraded: { browser: false, props: { method: ["email_code", "passkey"] } },
  proof_approved: { browser: false, props: {} },
  checkout_started: { browser: false, props: { sku: CATALOGUE_SKUS, currency: CATALOGUE_CURRENCIES } },
  payment_result: { browser: false, props: { result: ["paid", "pending", "declined", "expired", "abandoned", "unfulfillable"] } },
  order_shipped: { browser: false, props: {} },
  order_delivered: { browser: false, props: {} },
  order_issue: { browser: false, props: { type: ["address", "supplier_hold", "damage", "not_received", "other", "refund_failed", "dispute"] } },
  connection_revoked: { browser: false, props: {} },
  piece_deleted: { browser: false, props: {} },
};

export type EventName = keyof typeof EVENTS;
export type Rejection = "unknown_event" | "invalid_props";

/**
 * Datapoint blobs for a valid event, or the reason it is rejected. Every
 * listed property is required, and nothing else is allowed.
 */
export function validate(event: unknown, props: unknown): { ok: true; blobs: string[] } | { ok: false; reason: Rejection } {
  if (typeof event !== "string" || !Object.prototype.hasOwnProperty.call(EVENTS, event)) return { ok: false, reason: "unknown_event" };
  const spec = EVENTS[event];
  const given = props ?? {};
  if (typeof given !== "object" || Array.isArray(given)) return { ok: false, reason: "invalid_props" };
  const entries = Object.entries(given as Record<string, unknown>);
  const names = Object.keys(spec.props);
  if (entries.length !== names.length) return { ok: false, reason: "invalid_props" };
  const blobs = [event];
  for (const name of names) {
    const v = (given as Record<string, unknown>)[name];
    if (typeof v !== "string" || !spec.props[name].includes(v)) return { ok: false, reason: "invalid_props" };
    blobs.push(v);
  }
  return { ok: true, blobs };
}
