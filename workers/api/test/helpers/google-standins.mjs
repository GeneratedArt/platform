// Synthetic Google stand-ins for browser tests (REL-204 #71 fixtures): the token and revoke
// endpoints for the Worker, and the authorise page and the v4 API for the browser. No real
// Google host is contacted; every answer comes from test/fixtures/google-health.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { apiDir } from "./d1.mjs";
import { ORIGIN } from "./app.mjs";

const FX = join(apiDir, "test/fixtures/google-health");
export const fx = (f) => readFileSync(join(FX, f), "utf8");
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
  "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
  "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
];
/** The fixtures describe late March 2027; pin the page clock there so nothing reads as stale. */
export const FIXTURE_NOW = new Date("2027-03-28T12:00:00Z");
export const GOOGLE_CONFIG = { GOOGLE_HEALTH_CLIENT_ID: "synthetic-client.apps.example", GOOGLE_HEALTH_CLIENT_SECRET: "synthetic-secret" };

export function googleStandIns({ connectApp, googleHealth, grantedScopes = GOOGLE_SCOPES }) {
  const calls = { token: [], revoke: [], api: [], authorize: [] };
  const TOKEN = "ya29.synthetic-" + randomBytes(6).toString("hex");
  const serverFetch = async (url, init = {}) => {
    const u = String(url);
    if (u === "https://oauth2.googleapis.com/token") {
      calls.token.push(String(init.body));
      return Response.json({ access_token: TOKEN, expires_in: 3599, token_type: "Bearer", scope: grantedScopes.join(" ") });
    }
    if (u === "https://oauth2.googleapis.com/revoke") { calls.revoke.push(String(init.body)); return new Response(null, { status: 200 }); }
    return new Response("unexpected", { status: 599 });
  };
  const app = connectApp({ providers: () => [googleHealth], fetch: serverFetch });
  const cors = { "access-control-allow-origin": ORIGIN, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS", vary: "origin" };
  const extra = async (route, url, req) => {
    if (url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth") {
      calls.authorize.push(url.search);
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.searchParams.set("code", "synthetic-code-" + randomBytes(4).toString("hex"));
      back.searchParams.set("state", url.searchParams.get("state"));
      await route.fulfill({ status: 200, headers: { "content-type": "text/html" }, body: `<!doctype html><title>Synthetic Google consent</title><a id="allow" href="${back.href.replace(/&/g, "&amp;")}">Allow</a>` });
      return true;
    }
    if (url.origin === "https://health.googleapis.com") {
      if (req.method() === "OPTIONS") { await route.fulfill({ status: 204, headers: cors }); return true; }
      calls.api.push({ m: req.method(), p: url.pathname, auth: req.headers().authorization ?? null });
      const body = req.postData() ? JSON.parse(req.postData()) : null;
      let f = null;
      if (url.pathname.endsWith("/sleep/dataPoints")) f = "sleep-list.json";
      else if (url.pathname.endsWith("/exercise/dataPoints")) f = "exercise-list.json";
      else if (url.pathname.endsWith("/heart-rate/dataPoints:rollUp")) f = body?.pageToken ? "hr-rollup-night1-page2.json" : "hr-rollup-night1-page1.json";
      await route.fulfill(f ? { status: 200, headers: { ...cors, "content-type": "application/json" }, body: fx(f) } : { status: 404, headers: cors, body: "{}" });
      return true;
    }
    return false;
  };
  return { calls, TOKEN, handler: { fetch: (r, e, c) => app.fetch(r, e, c) }, extra };
}
