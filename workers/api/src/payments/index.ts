// getPaymentClient (REL-403 #59): fails closed, same convention as the
// supplier seam. The fake is opt-in and refused in production; the real
// adapter is refused in production until its mapping is verified.

import type { Env } from "../types";
import { isProduction } from "../suppliers";
import { FakePayments } from "./fake";
import { createStripeClient, MAPPING_VERIFIED } from "./stripe";
import { PaymentError, type PaymentClient } from "./types";

let sharedFake: FakePayments | null = null;
export function fakePayments(): FakePayments {
  return (sharedFake ??= new FakePayments());
}
export function resetFakePayments(f: FakePayments | null = null): void {
  sharedFake = f;
}

export function getPaymentClient(env: Env, deps: { fetch?: typeof fetch } = {}): PaymentClient {
  const which = (env.PAYMENT_PROVIDER ?? "").trim();
  if (!which) throw new PaymentError("unconfigured", "payment_unconfigured");
  if (which === "fake") {
    if (isProduction(env)) throw new PaymentError("unconfigured", "payment_unconfigured: fake refused in production");
    return fakePayments();
  }
  if (which === "stripe") {
    const key = env.STRIPE_SECRET_KEY, version = env.STRIPE_API_VERSION, pmc = env.PAYMENT_METHOD_CONFIG_ID;
    if (!key || !version || !pmc) throw new PaymentError("unconfigured", "payment_unconfigured");
    if (isProduction(env) && !MAPPING_VERIFIED) throw new PaymentError("unconfigured", "payment_unconfigured: mapping not verified (REL-004a)");
    if (isProduction(env) && !key.startsWith("sk_live_") && !key.startsWith("rk_live_")) throw new PaymentError("unconfigured", "payment_unconfigured: test key in production");
    return createStripeClient({ key, apiVersion: version, paymentMethodConfigId: pmc }, { fetch: deps.fetch ?? fetch });
  }
  throw new PaymentError("unconfigured", "payment_unconfigured");
}
