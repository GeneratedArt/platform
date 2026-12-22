// Test-only app: the real /v1/connect routes with an injected provider list, clock and
// fetch, so tests can count token-endpoint calls and move time (REL-203 #70).
import { Hono } from "hono";
import { connectRoutes, type ConnectOptions } from "../../src/connect/handlers";
export { mockProvider } from "../../src/connect/providers/mock";

export function connectApp(opts: ConnectOptions) {
  const app = new Hono<any>();
  app.route("/v1/connect", connectRoutes(opts));
  return app;
}
export { registerOrderHold } from "../../src/connect/disconnect";
