// Route prefixes served to consumers (REL-101 #32 onward). The access log
// writes only the network prefix of the client IP on these routes
// (REL-510a #40 rule: consumer access lines truncate IP). Add new consumer
// prefixes here.
export const CONSUMER_ROUTE_PREFIXES = [
  "/v1/session",
  "/v1/drafts",
  "/v1/auth/email",
  "/v1/auth/passkey",
  "/v1/auth/passkeys",
  "/v1/consents",
  "/v1/pieces",
  "/v1/account",
  "/v1/webhooks/mail",
  "/v1/orders/lookup",
];

export function isConsumerRoute(path: string): boolean {
  return CONSUMER_ROUTE_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}
