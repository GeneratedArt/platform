// Test-only app: the real consumer guards plus requireConsent on a stub
// route, standing in for POST /v1/pieces until REL-305 (#46) lands.
import { Hono } from "hono";
import { requireAllowedOrigin, requireConsumer } from "../../src/consumer/middleware";
import { requireConsent } from "../../src/consent/gate";

export function gateApp() {
  const app = new Hono<any>();
  app.post("/v1/pieces", requireAllowedOrigin, requireConsumer, requireConsent("make_artwork", "keep_recipe"), (c) => c.json({ ok: true }, 201));
  app.post("/v1/quotes", requireAllowedOrigin, requireConsumer, requireConsent("print_and_send_to_printer"), (c) => c.json({ ok: true }, 201));
  return app;
}
