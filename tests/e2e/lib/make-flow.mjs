// /make/ step 1 flows for e2e tests (REL-106 #48): three ways in, nothing chosen on load.
// Import goes through S04's import panel and window picker; "Make the artwork" lands on step 2.

/** Import a file (Playwright setInputFiles payload or path) and continue from the picker. */
export async function importOwn(page, file, { timeout = 15000 } = {}) {
  if ((await page.getAttribute('button[data-path="import"]', "aria-pressed")) !== "true") await page.click('button[data-path="import"]');
  await page.setInputFiles("#gk-import-file", file);
  const go = page.locator("[data-picker-host] button", { hasText: "Make the artwork" });
  await go.waitFor({ timeout });
  const radios = page.locator('[data-picker-host] input[type="radio"]:not([disabled])');
  if (!(await radios.first().isChecked())) await radios.first().check();
  await go.click();
  await page.waitForSelector('[data-step="2"]:not([hidden])', { timeout });
}

/** Choose the example path and one example window; stays on step 1. */
export async function chooseExample(page, id = "marathon") {
  await page.click('button[data-path="example"]');
  await page.click(`[data-win="${id}"]`);
}

/** A generated CSV: a slow wave, one reading a minute. Synthetic, no real signal. */
export function syntheticCsv(n = 300) {
  const rows = ["time,value"];
  for (let i = 0; i < n; i++) rows.push(`${new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()},${(50 + 10 * Math.sin(i / 20) + ((i * 7919) % 13) / 4).toFixed(2)}`);
  return rows.join("\n");
}

// ── Mounted-page entry point for /make/ (S03 shell, shared with S04 and S02) ──────────────
// Opens the real built /make/ page (not a harness) with the API answered by synthetic data
// following S04's connect contract (docs/contracts/connect-make.md) and S06's consumer
// contract (docs/contracts/consumer-identity-consent.md). Override any route per test.

/** A synthetic provider entry: invite-only Google Health, nothing connected. */
export const SYNTHETIC_PROVIDER = {
  key: "google_health",
  configured: true,
  access: "invite_only",
  invited: false,
  scopes: [{ key: "heart_rate", label: "Heart rate (synthetic)" }, { key: "sleep", label: "Sleep (synthetic)" }],
  connection: { state: "none" },
};

const SYNTHETIC_TERMS = { recipients: [{ role: "operator", name: "Synthetic operator" }], storage: "synthetic storage.", retention: "synthetic retention.", withdraw: "synthetic withdrawal." };
/** A synthetic receipt in the GET /v1/consents/:id/receipt shape (S08's consent-receipt view). */
const SYNTHETIC_RECEIPT = {
  receipt_id: "r-synthetic", purpose: { key: "make_artwork", text: "Make artwork from my data (synthetic)" },
  recipients: [{ role: "operator", name: "Synthetic operator" }], storage_location: "synthetic storage", retention: "synthetic retention",
  withdrawal: { method: "synthetic withdrawal" }, notice: { policy_version: "synthetic-1", text_hash: "h-make" },
  age_declaration: { declared_18_or_older: true }, event: { state: "given", given_at: "2026-01-01T00:00:00Z" },
};
/** Synthetic consent texts in the GET /v1/consents/texts shape (not real wording). */
export const SYNTHETIC_CONSENT_TEXTS = {
  policy_version: "synthetic-1",
  age_statement: { text: "I am 18 or older.", text_hash: "h-age" },
  texts: [
    { purpose: "make_artwork", title: "Make artwork from my data (synthetic)", body: "Synthetic consent text.", ...SYNTHETIC_TERMS, text_hash: "h-make" },
    { purpose: "keep_recipe", title: "Keep the recipe of this piece (synthetic)", body: "Synthetic consent text.", ...SYNTHETIC_TERMS, text_hash: "h-keep" },
  ],
};

/** Only the consent answers, make_artwork given: for tests that otherwise use the bare mock (REL-302 gate). */
export const CONSENTED = {
  "GET /v1/consents/texts": { status: 200, json: SYNTHETIC_CONSENT_TEXTS },
  "GET /v1/consents": { status: 200, json: { consents: [{ id: "c-synthetic", purpose: "make_artwork", state: "given", policy_version: SYNTHETIC_CONSENT_TEXTS.policy_version }] } },
};

/**
 * Routes for mockApi(): guest session on demand, make_artwork consent given (so Connect opens
 * on its invite screen), draft writes accepted, events accepted. `member: true` signs in.
 */
export function makeRoutes({ member = false, guest = false, consentGiven = true, provider = SYNTHETIC_PROVIDER, ...extra } = {}) {
  const session = { account: { id: member ? "acct-member-synthetic" : "acct-guest-synthetic", kind: member ? "member" : "guest" }, session: { expires_at: 4102444800 }, has_email: member };
  return {
    // guest: a guest session already exists (as if Turnstile had passed); the default is none, as on the live site today.
    "GET /v1/session": member || guest ? { status: 200, json: session } : { status: 401, json: { error: "unauthenticated" } },
    "POST /v1/session/guest": { status: 201, json: session },
    "GET /v1/connect": { status: 200, json: { providers: provider ? [provider] : [] } },
    // Synthetic consent texts (S08's panel and Keep read them); make_artwork given under that policy.
    "GET /v1/consents/texts": { status: 200, json: SYNTHETIC_CONSENT_TEXTS },
    "GET /v1/consents": { status: 200, json: { consents: consentGiven ? [{ id: "c-synthetic", purpose: "make_artwork", state: "given", policy_version: SYNTHETIC_CONSENT_TEXTS.policy_version }] : [] } },
    "POST /v1/consents": { status: 201, json: { consent: { id: "c-new", purpose: "make_artwork", state: "given", created_at: 0 } } },
    "GET /v1/consents/c-new/receipt": { status: 200, json: { receipt: SYNTHETIC_RECEIPT } },
    "PUT /v1/drafts/current": { status: 200, json: { ok: true } },
    "DELETE /v1/drafts/current": { status: 204, json: {} },
    "POST /v1/events": { status: 202, json: {} },
    ...extra,
  };
}

/** Open the real /make/ page. `site` is serveSite()'s server; returns openPage()'s handles and the live routes. */
export async function openMake(browser, site, { routes = {}, query = "", viewport = { width: 1280, height: 900 }, host, ...opts } = {}) {
  const { openPage, mockApi, settle, PROD_HOST } = await import("./harness.mjs");
  // host: "localhost" for engines launched without a resolver rule for the production-like name (WebKit).
  const siteOrigin = `http://${host ?? PROD_HOST}:${site.port}`;
  // The routes object is returned: a test may change an answer mid-flow (mockApi looks it up per request).
  const live = makeRoutes(routes);
  const o = await openPage(browser, { siteOrigin, api: mockApi(live), viewport, ...opts });
  // The harness serves plain http on a non-localhost name, which is not a secure context, so
  // crypto.randomUUID (used by S06's draft ids) is missing. Production is HTTPS, where it exists.
  // Supply it from getRandomValues, which is available everywhere, so the page runs as it does live.
  await o.context.addInitScript(() => {
    if (typeof crypto.randomUUID === "function") return;
    crypto.randomUUID = () => {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
      const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
  });
  await o.page.goto(`${siteOrigin}/make/${query}`);
  await settle(o.page, 200);
  return { ...o, siteOrigin, routes: live };
}

// ── Synthetic mock provider for the connect path (S04's mockAdapter contract) ───────────────
/**
 * The mock provider's base as the token answer names it: the API's own mock path, the one
 * host the consumer CSP's connect-src allows besides the real providers. mockApi answers it.
 */
export const MOCK_PROVIDER_BASE = "https://api.generatedart.com/v1/connect/mock/provider";
const MOCK_PROVIDER_PATH = new URL(MOCK_PROVIDER_BASE).pathname;
export const MOCK_PROVIDER = { key: "mock", configured: true, access: "open", invited: true, scopes: [{ key: "heart_rate", label: "Heart rate (synthetic)" }, { key: "sleep", label: "Sleep (synthetic)" }], connection: { state: "none" } };

/**
 * One synthetic night ending `endAgoS` seconds ago: `hours` long, a reading every `stepS`
 * seconds, optional gaps [{at, len}] in seconds from the start, an optional UTC offset change.
 */
export function syntheticNight({ id, hours = 6, stepS = 60, endAgoS = 6 * 3600, gaps = [], offsetChangeAt = null, nowS = Math.floor(Date.now() / 1000), count = null }) {
  const end = nowS - endAgoS, start = end - Math.round(hours * 3600);
  const samples = [];
  for (let t = start; t <= end; t += stepS) {
    if (gaps.some((g) => t - start >= g.at && t - start < g.at + g.len)) continue;
    samples.push({ t, v: Math.round((52 + 9 * Math.sin((t - start) / 1500) + ((t / stepS) % 7) / 3) * 100) / 100 });
    if (count !== null && samples.length >= count) break;
  }
  const window = { id, kind: "sleep", start, end, utc_offset_s: 0, zone: "Etc/UTC", ...(offsetChangeAt !== null ? { offset_changes: [{ t: start + offsetChangeAt, utc_offset_s: 3600 }] } : {}) };
  return { window, samples };
}

/** Routes for a ?connect=granted return with the mock provider listing `nights`. */
export function connectRoutes(nights, extra = {}) {
  const r = {
    "POST /v1/connect/mock/token": { status: 200, json: { access_token: "tok-synthetic", api_base: MOCK_PROVIDER_BASE, scopes_granted: ["heart_rate", "sleep", "activity"] } },
    [`GET ${MOCK_PROVIDER_PATH}/windows`]: { status: 200, json: { windows: nights.map((n) => n.window) } },
  };
  for (const n of nights) r[`GET ${MOCK_PROVIDER_PATH}/windows/${n.window.id}`] = { status: 200, json: n };
  return makeRoutes({ guest: true, provider: MOCK_PROVIDER, ...r, ...extra });
}
