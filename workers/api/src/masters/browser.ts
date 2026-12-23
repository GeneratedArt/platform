/**
 * REL-307 (#53): the print-master renderer. Browser Run opens the engine page (/engine/ref/,
 * REL-304 #35) and draws the piece at the variant's size.
 *
 * The recipe goes in and the file comes out over the private browser connection only. Nothing is
 * in a URL, the page makes no request with it, and there is no public input or upload route, so
 * there is no render token to leak or replay. The file is read back in parts because one message
 * on that connection may hold at most 32 MiB; its SHA-256 is computed in the page and checked here.
 *
 * Errors carry a code, never the recipe. The service retries everything except RenderRefused.
 */
import type { Env } from "../types";
import { pieceKeys, decryptRecipe } from "../consumer/pieces/crypto";
import { recipeKey } from "../db/consumer/pieces";
import { RenderRefused, type MasterJob, type MasterRenderer, type RenderedMaster } from "./types";

/** What is used of @cloudflare/puppeteer; Playwright has the same calls, so the tests drive a real browser. */
export interface RenderPage {
  goto(url: string, opts?: { timeout?: number }): Promise<{ status(): number } | null>;
  waitForSelector(sel: string, opts?: { timeout?: number }): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
}
export interface RenderBrowser { newPage(): Promise<RenderPage>; version(): string | Promise<string>; close(): Promise<void> }

// A full-size render took 8 to 72 s in local Chromium, depending on the style; Browser Run itself is
// not measured yet (REL-005 #29). Under the 15 min reaper, so a reaped render cannot still be drawing.
export const RENDER_DEADLINE_MS = 4 * 60 * 1000;
export const PART_BYTES = 6 * 1024 * 1024; // 8 MiB as base64

interface PageFile { bytes: number; sha256: string }
interface PageResult { engine_version: string; master: PageFile; preview: PageFile }

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

async function launchBrowserRun(binding: Fetcher): Promise<RenderBrowser> {
  const { default: puppeteer } = await import("@cloudflare/puppeteer");
  // the default closes a browser after a minute without a command, which a long drawing exceeds
  return (await puppeteer.launch(binding as never, { keep_alive: 2 * RENDER_DEADLINE_MS })) as unknown as RenderBrowser;
}

async function readFile(page: RenderPage, which: "master" | "preview", f: PageFile): Promise<Uint8Array> {
  if (!Number.isInteger(f.bytes) || f.bytes <= 0 || f.bytes > 100 * 1024 * 1024) throw new Error("bad_length");
  const out = new Uint8Array(f.bytes);
  for (let at = 0; at < f.bytes; at += PART_BYTES) {
    const part = atob((await page.evaluate(`window.__engineRef.masterPart(${JSON.stringify(which)}, ${at}, ${PART_BYTES})`)) as string);
    if (at + part.length > f.bytes) throw new Error("bad_length");
    for (let i = 0; i < part.length; i++) out[at + i] = part.charCodeAt(i);
  }
  if (hex(await crypto.subtle.digest("SHA-256", out)) !== f.sha256) throw new Error("transfer_mismatch");
  return out;
}

async function pageJob(env: Env, job: MasterJob) {
  // The engine draws 3:4. Another shape would stretch the picture, so it is refused, not drawn.
  if (job.width_px * 4 !== job.height_px * 3) throw new RenderRefused("aspect_unsupported");
  const obj = await env.CONSUMER_BUCKET!.get(recipeKey(job.piece_id));
  if (!obj) throw new RenderRefused("recipe_missing");
  const r = await decryptRecipe(pieceKeys(env), job.piece_id, new Uint8Array(await obj.arrayBuffer()));
  if (r.engine_version !== job.engine_version) throw new RenderRefused("engine_unsupported");
  return {
    points_q16: r.points_q16, style: r.style_id, captureT: r.capture_t_ms, engine_version: r.engine_version,
    width: job.width_px, height: job.height_px, crop: job.crop,
  };
}

/** null when the binding, the site or the bucket is missing: the service then answers 503. */
export function browserRenderer(env: Env, launch?: () => Promise<RenderBrowser>, deadlineMs = RENDER_DEADLINE_MS): MasterRenderer | null {
  const site = env.SITE_ORIGIN?.replace(/\/+$/, "");
  if ((!env.BROWSER && !launch) || !site || !env.CONSUMER_BUCKET || !env.PIECE_KEY_V1) return null;
  return {
    version: "browser-run",
    async render(job): Promise<RenderedMaster> {
      const input = await pageJob(env, job);
      const browser = await (launch ?? (() => launchBrowserRun(env.BROWSER!)))();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const draw = async (): Promise<RenderedMaster> => {
        const page = await browser.newPage();
        const res = await page.goto(`${site}/engine/ref/`, { timeout: 30_000 });
        if (!res || res.status() !== 200) throw new Error("page_unavailable");
        await page.waitForSelector(`html[data-engine-ref="${job.engine_version}"]`, { timeout: 30_000 });
        const r = (await page.evaluate(`window.__engineRef.renderMaster(${JSON.stringify(input)})`)) as PageResult;
        if (r.engine_version !== job.engine_version) throw new Error("engine_mismatch");
        const master = await readFile(page, "master", r.master);
        const preview = await readFile(page, "preview", r.preview);
        return { master, preview, version: `${await browser.version()}; engine ${r.engine_version}` };
      };
      try {
        const work = draw();
        work.catch(() => undefined); // the loser of the race below still settles
        return await Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("render_deadline")), deadlineMs); })]);
      } finally {
        clearTimeout(timer);
        await browser.close().catch(() => undefined);
      }
    },
  };
}
