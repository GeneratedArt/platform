#!/usr/bin/env node
// REL-203 (#70): smoke for the one-shot connection against a running Worker with
// CONNECT_MOCK=1 (wrangler dev). Guest session → make_artwork consent → start → mock
// provider (granted) → callback → token → second token refused → windows → revoke.
//
// Usage: BASE=http://127.0.0.1:8788 ORIGIN=http://localhost:4000 node scripts/smoke_connect.mjs
// or:    bash scripts/connect_dev_smoke.sh   (starts wrangler dev with a temporary config)
const BASE = process.env.BASE || "http://127.0.0.1:8788";
const ORIGIN = process.env.ORIGIN || "http://localhost:4000";
const jar = new Map();
let fails = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  :: " + detail}`); if (!ok) fails++; };

async function req(method, path, { body, headers = {}, absolute = false } = {}) {
  const h = new Headers(headers);
  if (method !== "GET") h.set("Origin", ORIGIN);
  if (jar.size) h.set("Cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
  if (body !== undefined) h.set("Content-Type", "application/json");
  const res = await fetch(absolute ? path : BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  for (const sc of res.headers.getSetCookie?.() ?? []) {
    const nv = sc.split(";")[0];
    const i = nv.indexOf("=");
    if (/Max-Age=0(;|$)/i.test(sc)) jar.delete(nv.slice(0, i)); else jar.set(nv.slice(0, i), nv.slice(i + 1));
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

const g = await req("POST", "/v1/session/guest", { body: { turnstile_token: "mock-pass" } });
check("guest session", g.status === 201 || g.status === 200, `${g.status} ${g.text.slice(0, 120)}`);
const texts = (await req("GET", "/v1/consents/texts?locale=en")).json;
const mk = texts.texts.find((t) => t.purpose === "make_artwork");
const cons = await req("POST", "/v1/consents", { body: { purpose: "make_artwork", policy_version: texts.policy_version, text_hash: mk.text_hash, age_18: true, locale: "en" } });
check("make_artwork consent", cons.status === 201, `${cons.status} ${cons.text.slice(0, 120)}`);

const s = await req("GET", "/v1/connect/mock/start?return=make");
const loc = s.headers.get("location") ?? "";
const auth = loc ? new URL(loc) : null;
check("start → 302", s.status === 302, `${s.status} ${s.text.slice(0, 120)}`);
check("authorise URL has state, code_challenge, S256", !!auth && !!auth.searchParams.get("state") && !!auth.searchParams.get("code_challenge") && auth.searchParams.get("code_challenge_method") === "S256", loc);
check("no access_type=offline", !!auth && auth.searchParams.get("access_type") !== "offline", loc);
auth.searchParams.set("scenario", "granted");
const back = await req("GET", auth.toString(), { absolute: true });
const cb = await req("GET", back.headers.get("location"), { absolute: true });
check("callback → 303 /make/?connect=returned", cb.status === 303 && cb.headers.get("location") === `${ORIGIN}/make/?connect=returned`, `${cb.status} ${cb.headers.get("location")}`);
const tok = await req("POST", "/v1/connect/mock/token", { body: {} });
check("token → 200 no-store with a token", tok.status === 200 && tok.headers.get("cache-control") === "no-store" && typeof tok.json?.access_token === "string", `${tok.status} ${tok.text.slice(0, 120)}`);
const again = await req("POST", "/v1/connect/mock/token", { body: {} });
check("second token → 409 connect_already_used", again.status === 409 && again.json?.error === "connect_already_used", `${again.status} ${again.text}`);
const bearer = { authorization: `Bearer ${tok.json?.access_token}` };
const ws = await req("GET", "/v1/connect/mock/provider/windows", { headers: bearer });
check("mock windows with the one-shot token", ws.status === 200 && ws.json?.windows?.length > 0, `${ws.status}`);
await req("POST", "/v1/connect/mock/provider/revoke", { body: { token: tok.json?.access_token } });
const gone = await req("GET", "/v1/connect/mock/provider/windows", { headers: bearer });
check("after revoke → 401", gone.status === 401, `${gone.status}`);
console.log(fails ? `\n${fails} failed` : "\nall passed");
process.exit(fails ? 1 : 0);
