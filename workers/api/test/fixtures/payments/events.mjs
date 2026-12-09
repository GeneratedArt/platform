// Signed payment-provider event fixtures (REL-410 #61). The handler never
// trusts the body beyond type and object id: every refund and dispute is
// re-fetched from the fake, so these carry ids only.

import { signWebhook } from "../commerce/builders.mjs";

let seq = 0;
export function providerEvent(type, objectId, extra = {}) {
  return JSON.stringify({ id: `evt_f61_${++seq}_${Date.now()}`, type, livemode: false, data: { object: { id: objectId, ...extra } } });
}

export async function deliver(t, type, objectId, extra = {}) {
  const raw = typeof type === "string" && type.startsWith("{") ? type : providerEvent(type, objectId, extra);
  const r = await t.call("POST", "/v1/webhooks/payments", { origin: null, body: raw, headers: { "Stripe-Signature": signWebhook(raw) } });
  if (r.status !== 200) throw new Error(`webhook ${r.status} ${r.text}`);
  return { raw, res: r };
}
