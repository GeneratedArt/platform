// Shared helpers for the /make/ Keep e2e files (make-keep, make-keep-journeys). Synthetic data only.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { syntheticCsv } from "./make-flow.mjs";

export const CSV = (n = 300) => ({ name: "synthetic.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(n)) });
/** The same synthetic readings under a heart-rate column header. */
export const HR_CSV = (n = 300) => ({ name: "synthetic-hr.csv", mimeType: "text/csv", buffer: Buffer.from(syntheticCsv(n).replace(/^time,value/, "time,heart_rate_bpm")) });
export const draftId = (page) => new URL(page.url()).searchParams.get("d");
/** The local draft record; settles (null) on any IndexedDB error so a test fails rather than hangs. */
export const storedDraft = (page, id) => page.evaluate((id) => new Promise((res) => {
  if (!id) return res(null);
  const r = indexedDB.open("ga-make");
  r.onerror = () => res(null);
  r.onsuccess = () => {
    try {
      const g = r.result.transaction("draft").objectStore("draft").get(id);
      g.onsuccess = () => res(g.result ?? null);
      g.onerror = () => res(null);
    } catch { res(null); }
  };
}), id);
/**
 * Waits until the local draft in the address is stored at `step` (and passes `ok`, if given).
 * The step's history entry is made before its save lands (#42), so `#step-N` alone does not mean saved.
 */
export async function savedAt(page, step, ok = () => true) {
  let d = null;
  for (let i = 0; i < 100; i++) {
    d = await storedDraft(page, draftId(page));
    if (d?.step === step && ok(d)) return d;
    await page.waitForTimeout(50);
  }
  throw new Error(`the draft was not saved at step ${step} within 5 s (stored step: ${d?.step ?? "none"})`);
}
export const posts = (log, path) => log.filter((r) => r.method === "POST" && r.path === path);

/**
 * The Worker's own Keep validator (workers/api/src/consumer/recipe.ts), bundled here with the
 * Worker's esbuild so a body the page sends is checked against what the server accepts.
 */
export async function serverKeepParser() {
  const api = new URL("../../../workers/api/", import.meta.url);
  const esbuild = createRequire(new URL("package.json", api))("esbuild");
  const out = await esbuild.build({ entryPoints: [fileURLToPath(new URL("src/consumer/recipe.ts", api))], bundle: true, format: "esm", platform: "neutral", write: false, logLevel: "silent" });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
  return mod.parseKeepRequest;
}
let parseKeepRequest;
/** Loads the Worker parser once (call in before()). */
export async function loadKeepParser() { parseKeepRequest ??= await serverKeepParser(); }
/** The body is one the server accepts; returns it parsed. */
export const accepted = (raw) => { const body = JSON.parse(raw); parseKeepRequest(body); return body; };
export const BOTH = ["make_artwork", "keep_recipe"];
export const MEMBER = { status: 200, json: { account: { id: "acct-member-synthetic", kind: "member" }, session: { expires_at: 4102444800 }, has_email: true } };

export const TEXTS = {
  policy_version: "synthetic-1",
  age_statement: { text: "I am 18 or older.", text_hash: "h-age" },
  texts: [
    { purpose: "make_artwork", title: "Make artwork from my data (synthetic)", body: "Synthetic consent text.", text_hash: "h-make" },
    { purpose: "keep_recipe", title: "Keep the recipe of this piece (synthetic)", body: "Synthetic consent text.", text_hash: "h-keep" },
  ],
};
export const PIECE = { status: 201, json: { piece: { id: "pc-synthetic-1", is_sample: false } } };
/** Routes for Keep: `given` purposes already recorded; POST /v1/pieces answers `pieces`. A member unless told otherwise: a guest is asked for an address and a code first. */
export const keepRoutes = ({ given = ["make_artwork"], pieces = PIECE, member = true } = {}) => ({
  ...(member ? { member: true, "GET /v1/session": MEMBER } : { guest: true }),
  "GET /v1/consents": { status: 200, json: { consents: given.map((p, i) => ({ id: `c-${i}`, purpose: p, state: "given", policy_version: TEXTS.policy_version })) } },
  "GET /v1/consents/texts": { status: 200, json: TEXTS },
  "POST /v1/consents": { status: 201, json: { ok: true } },
  "POST /v1/pieces": pieces,
});

/** Visible buttons labelled "Keep this piece" (the own Keep and the refused example control). */
export const keepControls = (page) => page.locator("button:visible", { hasText: "Keep this piece" });
export const ownKeep = (page) => page.locator("[data-keep-own-host] [data-keep-own]");
export const why = (page) => page.textContent("[data-keep-own-host] [data-keep-why]");

export async function toStep3(page) {
  await page.click('[data-next="3"]');
  await page.waitForSelector('[data-step="3"]:not([hidden])');
}
export async function capture(page) {
  const n = await page.locator(".gk-cap").count();
  await page.click("[data-capture]");
  await page.waitForFunction((n) => document.querySelectorAll(".gk-cap").length === n + 1, n);
}

