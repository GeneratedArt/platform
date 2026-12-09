// REL-005 (#29) render spike Worker — STAGING ONLY, deleted when D10 is signed.
//
//   POST /spike/render        X-Spike-Key  → render one synthetic recipe in Browser Run
//   PUT  /spike/upload/:run/:n  one-time token minted by the render call
//   GET  /spike/report/:run   X-Spike-Key  → rows for a run
//   GET  /spike/render-page/  the harness page (engine bundle inlined at build time)
//
// Every dependency on the platform is injected through `deps` so the whole
// contract runs under node --test with mocks (test/worker.test.mjs). Recipes
// never pass through Workflow state: the page receives a fixture id only.

const RECIPES = new Set(["synthetic-01", "synthetic-02"]);
const STYLES = new Set(["flow", "diffuse", "pigment", "light", "geo", "type"]);
const MAX_BYTES = 200 * 1024 * 1024;
const TOKEN_TTL_MS = 10 * 60 * 1000;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));

/** Constant-time string compare. */
function safeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function validateRenderParams(p) {
  if (!p || typeof p !== "object") return "body must be an object";
  if (!RECIPES.has(p.recipe_id)) return "recipe_id";
  if (!STYLES.has(p.style)) return "style";
  for (const k of ["width", "height"]) if (!Number.isInteger(p[k]) || p[k] < 16 || p[k] > 4800) return k;
  if (p.width * 4 !== p.height * 3) return "aspect must be 3:4";
  if (!Number.isInteger(p.steps) || p.steps < 0 || p.steps > 3600) return "steps";
  if (p.upload !== "presigned" && p.upload !== "worker") return "upload";
  return null;
}

/**
 * deps:
 *   now()                       ms clock
 *   randomId()                  url-safe id
 *   renderInBrowser(params, {uploadUrl, uploadToken}) → {sha256_pixels, sha256_file, bytes, browser_version, session_ms, close_reason?, png?}
 *       png is returned only for the "worker" path; on "presigned" the page PUTs directly
 *   presign(key, ttlS)          → S3 presigned PUT URL (EU staging bucket)
 *   bucket                      R2 binding (get/put/head)
 *   kv                          token + report store: get/put/delete
 */
export function makeHandler(deps) {
  const key = (run, n) => `spike/rel-005/${run}/${n}.png`;

  async function readRun(run) { return JSON.parse((await deps.kv.get(`run:${run}`)) ?? "null"); }
  async function writeRun(run, rows) {
    await deps.kv.put(`run:${run}`, JSON.stringify(rows));
    await deps.bucket.put(`spike/rel-005/${run}/report.json`, JSON.stringify({ run, rows }));
  }

  return async function handle(req, env) {
    const url = new URL(req.url);
    const authed = () => safeEq(req.headers.get("x-spike-key") ?? "", env.SPIKE_KEY ?? "\u0000");

    if (req.method === "POST" && url.pathname === "/spike/render") {
      if (!authed()) return json(401, { error: "bad_key" });
      let p; try { p = await req.json(); } catch { return json(422, { error: "bad_params", field: "json" }); }
      const bad = validateRenderParams(p);
      if (bad) return json(422, { error: "bad_params", field: bad });
      const run = typeof p.run === "string" && /^[a-z0-9-]{4,40}$/.test(p.run) ? p.run : deps.randomId();
      const rows = (await readRun(run)) ?? [];
      const n = rows.length + 1, objectKey = key(run, n);
      const token = deps.randomId();
      await deps.kv.put(`tok:${token}`, JSON.stringify({ run, n, exp: deps.now() + TOKEN_TTL_MS }));
      const uploadUrl = p.upload === "presigned" ? await deps.presign(objectKey, 600) : `${url.origin}/spike/upload/${run}/${n}`;
      const t0 = deps.now();
      let res;
      try {
        res = await deps.renderInBrowser(p, { uploadUrl, uploadToken: token });
      } catch (e) {
        const reason = String(e?.message ?? e);
        rows.push({ n, error: /timeout/i.test(reason) ? "render_timeout" : "browser_closed", close_reason: reason, ms: deps.now() - t0 });
        await writeRun(run, rows);
        return /timeout/i.test(reason) ? json(504, { error: "render_timeout" }) : json(502, { error: "browser_closed", close_reason: reason });
      }
      if (p.upload === "worker" && res.png) {
        const up = await handle(new Request(`${url.origin}/spike/upload/${run}/${n}`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: res.png }), env);
        if (up.status !== 201) return json(502, { error: "upload_failed", status: up.status });
      }
      // read back what is stored and compare with the page's hash
      const obj = await deps.bucket.get(objectKey);
      const stored = obj ? await sha256(await obj.arrayBuffer()) : null;
      const row = { n, key: objectKey, upload: p.upload, ms: deps.now() - t0, session_ms: res.session_ms, bytes: res.bytes, sha256_file: res.sha256_file, sha256_pixels: res.sha256_pixels, sha256_stored: stored, stored_matches: stored === res.sha256_file, browser_version: res.browser_version, close_reason: res.close_reason ?? null };
      rows.push(row);
      await writeRun(run, rows);
      return json(200, { run, key: objectKey, sha256_file: res.sha256_file, sha256_pixels: res.sha256_pixels, bytes: res.bytes, ms: row.ms, browser_version: res.browser_version, stored_matches: row.stored_matches });
    }

    const up = url.pathname.match(/^\/spike\/upload\/([a-z0-9-]{4,40})\/(\d{1,4})$/);
    if (req.method === "PUT" && up) {
      const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const rec = bearer ? JSON.parse((await deps.kv.get(`tok:${bearer}`)) ?? "null") : null;
      if (!rec || rec.run !== up[1] || String(rec.n) !== up[2] || rec.exp < deps.now()) return json(401, { error: "bad_token" });
      const objectKey = key(up[1], up[2]);
      if (await deps.bucket.head(objectKey)) return json(409, { error: "already_uploaded" });
      const len = Number(req.headers.get("content-length") ?? "0");
      if (len > MAX_BYTES) return json(413, { error: "too_large" });
      const body = new Uint8Array(await req.arrayBuffer());
      if (body.byteLength > MAX_BYTES) return json(413, { error: "too_large" });
      await deps.kv.delete(`tok:${bearer}`);
      await deps.bucket.put(objectKey, body, { httpMetadata: { contentType: "image/png" } });
      return json(201, { key: objectKey, bytes: body.byteLength, sha256: await sha256(body) });
    }

    const rep = url.pathname.match(/^\/spike\/report\/([a-z0-9-]{4,40})$/);
    if (req.method === "GET" && rep) {
      if (!authed()) return json(401, { error: "bad_key" });
      const rows = await readRun(rep[1]);
      return rows ? json(200, { run: rep[1], rows }) : json(404, { error: "no_such_run" });
    }

    return json(404, { error: "not_found" });
  };
}
