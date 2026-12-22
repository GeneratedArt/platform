import { CONSUMER_API_PREFIXES } from "../lib/surface";

// Routes served to consumers (REL-101 #32 onward). On these the logs carry
// only the network prefix of the client IP, no user id, and no error text
// (REL-510a #40). The list is the consumer API surface plus the routes below,
// which need the log rule but not that surface's response headers. Add a new
// consumer prefix to src/lib/surface.ts.
export const CONSUMER_ROUTE_PREFIXES = [
  ...CONSUMER_API_PREFIXES,
  "/v1/auth/passkey",
  "/v1/auth/passkeys",
  "/v1/webhooks/mail",
];

export function isConsumerRoute(path: string): boolean {
  return CONSUMER_ROUTE_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}
