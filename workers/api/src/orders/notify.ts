// Shipped mail (REL-503 #63). The mail adapter is REL-110 (#33, PR #112),
// not on this branch: `sendMail` is injected. Without one the step reports
// `deferred` and leaves shipped_notified_at unset, so a later run sends it.
// Template text: order number, carrier, tracking link and status link only;
// no artwork, style, kept number or signal wording.

export interface ShippedMail {
  template: "order_shipped";
  idempotencyKey: string; // shipped:{order_id}:{shipment_id}
  to: string;
  params: { order_number: string; carrier: string | null; tracking_url: string | null; status_url: string };
}

export type SendMail = (m: ShippedMail, env?: import("../types").Env) => Promise<{ ok: boolean }>;

export function renderOrderShipped(p: ShippedMail["params"]): { subject: string; text: string } {
  const lines = [
    `Your print for order ${p.order_number} is on its way.`,
    p.carrier ? `Carrier: ${p.carrier}` : null,
    p.tracking_url ? `Track it: ${p.tracking_url}` : null,
    `Order status: ${p.status_url}`,
  ].filter(Boolean);
  return { subject: `Order ${p.order_number} has shipped`, text: lines.join("\n") };
}
