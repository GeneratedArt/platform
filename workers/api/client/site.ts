/**
 * Public Community surfaces that run without an account:
 *   [data-ga-learn]      /learn/      six lessons, each a live sketch with two
 *                                     sliders that rewrite the shown code line
 *   [data-ga-sandbox]    /sandbox/    a p5.js editor running in the existing
 *                                     sandboxed /studio/preview/ frame; nothing saved
 *   [data-ga-embed]      /embed/      snippet builder for a project's active
 *                                     frozen version (public API)
 *   [data-ga-embedview]  /embed/view/ the embed itself: the frozen bundle from
 *                                     its IPFS gateway at ?seed=
 */
import { GASketches } from "./art/sketches";
import { saveKept, tabStore } from "./lib/sandboxKeep";

const $ = <T extends Element = HTMLElement>(s: string, el: ParentNode = document) => el.querySelector<T>(s);
const $$ = <T extends Element = HTMLElement>(s: string, el: ParentNode = document) => Array.from(el.querySelectorAll<T>(s));
const apiBase = () => (document.body.dataset.gaApiBase || "").trim();
const still = () => new URLSearchParams(location.search).get("motion") === "still" || (!!window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);

// ── learn ─────────────────────────────────────────────────────────────────
function learn(root: HTMLElement) {
  GASketches.setMotion(still() ? "still" : "live");
  $$<HTMLElement>("[data-lesson]", root).forEach((lesson) => {
    const cv = $<HTMLCanvasElement>("canvas[data-sketch]", lesson)!;
    const params: Record<string, number> = {};
    const mount = () => GASketches.mount(cv, { fps: 24, params: { ...params } });
    $$<HTMLInputElement>("input[data-param]", lesson).forEach((inp) => {
      const k = inp.dataset.param!, line = $<HTMLElement>(`[data-line="${k}"]`, lesson)!, tpl = line.dataset.tpl!;
      const apply = () => {
        const v = k === "symmetry" ? Math.round(Number(inp.value)) : Number(inp.value);
        params[k] = v;
        line.textContent = tpl.replace("%v", k === "symmetry" ? String(v) : v.toFixed(2));
      };
      apply();
      inp.addEventListener("input", () => { apply(); mount(); });
    });
    mount();
  });
}

// ── sandbox ───────────────────────────────────────────────────────────────
function sandbox(root: HTMLElement) {
  const frame = $<HTMLIFrameElement>("iframe[data-preview]", root)!, code = $<HTMLTextAreaElement>("textarea[data-code]", root)!;
  const seedEl = $("[data-seed]", root)!, status = $("[data-status]", root)!;
  let seed = Number(new URLSearchParams(location.search).get("seed")) || 4821, timer = 0;
  const run = () => { frame.contentWindow?.postMessage({ type: "studio:setSrc", code: code.value, seed }, "*"); status.textContent = "running · seed " + seed; status.className = "ga-meta"; };
  frame.addEventListener("load", run);
  window.addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "studio:error") { status.textContent = String(e.data.message).split("\n")[0]; status.className = "ga-meta go-err"; }
  });
  code.addEventListener("input", () => { clearTimeout(timer); timer = window.setTimeout(run, 400); });
  $("[data-newseed]", root)!.addEventListener("click", () => { seed = Math.floor(Math.random() * 1e6); seedEl.textContent = String(seed); run(); });
  $("[data-reset]", root)!.addEventListener("click", () => { code.value = $<HTMLTemplateElement>("template[data-starter]", root)!.innerHTML.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim(); run(); });
  seedEl.textContent = String(seed);
  run(); // the frame can have loaded before this script; if it has not, its load event runs the sketch
  // "Keep it": carry the sketch to /studio/new/ in this tab (REL-601, #95).
  $<HTMLAnchorElement>("a[data-keep]", root)?.addEventListener("click", (e) => {
    const r = saveKept(tabStore(), code.value, seed);
    if (r === "ok") return;
    e.preventDefault();
    status.className = "ga-meta go-err";
    status.textContent = r === "empty" ? "The sketch is empty: nothing to keep."
      : r === "too_large" ? "This sketch is too long to carry over. Copy the code before you leave."
      : "This browser will not hold the sketch for the next page. Copy the code before you leave.";
  });
}

// ── embed builder ─────────────────────────────────────────────────────────
interface Frozen { active: { cid: string; gateways: { w3s: string | null; pinata: string | null } } | null }
async function activeBundle(id: string): Promise<string | null> {
  const r = await fetch(`${apiBase()}/v1/projects/${encodeURIComponent(id)}/frozen`, { credentials: "omit" });
  if (!r.ok) return null;
  const j = (await r.json()) as Frozen;
  return j.active ? j.active.gateways.w3s || j.active.gateways.pinata : null;
}
function embed(root: HTMLElement) {
  const form = $<HTMLFormElement>("form[data-embed-form]", root)!, out = $("[data-embed-out]", root)!, snippet = $<HTMLTextAreaElement>("[data-snippet]", root)!;
  const preview = $<HTMLIFrameElement>("iframe[data-embed-preview]", root)!, note = $("[data-embed-note]", root)!;
  const p = new URLSearchParams(location.search);
  if (p.get("id")) ($<HTMLInputElement>("[name=id]", form)!).value = p.get("id")!;
  const build = () => {
    const id = ($<HTMLInputElement>("[name=id]", form)!).value.trim(), seed = ($<HTMLInputElement>("[name=seed]", form)!).value.trim() || "0";
    const size = ($<HTMLSelectElement>("[name=size]", form)!).value;
    if (!/^\d+$/.test(id)) { note.textContent = "Enter a project number — it is in the project's address, /p/?id=…"; out.hidden = true; return; }
    const src = `${location.origin}/embed/view/?id=${id}&seed=${encodeURIComponent(seed)}`;
    snippet.value = `<iframe src="${src}" width="${size}" height="${size}" style="border:0" loading="lazy" title="GeneratedArt project ${id}, seed ${seed}"></iframe>`;
    preview.src = `/embed/view/?id=${id}&seed=${encodeURIComponent(seed)}`;
    out.hidden = false; note.textContent = "";
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); build(); });
  $("[data-copy]", root)!.addEventListener("click", async () => { try { await navigator.clipboard.writeText(snippet.value); note.textContent = "Copied."; } catch { snippet.select(); note.textContent = "Select and copy the snippet."; } });
  if (p.get("id")) build();
}
async function embedView(root: HTMLElement) {
  const p = new URLSearchParams(location.search), id = p.get("id") || "", seed = p.get("seed") || "0";
  const msg = $("[data-embed-msg]", root)!;
  if (!/^\d+$/.test(id)) { msg.textContent = "No project given."; return; }
  try {
    const url = await activeBundle(id);
    if (!url) { msg.textContent = "This project has no frozen version yet, so there is nothing fixed to embed."; return; }
    const f = document.createElement("iframe");
    f.src = url.replace(/\/?$/, "/") + "?seed=" + encodeURIComponent(seed);
    f.title = "GeneratedArt project " + id + ", seed " + seed;
    f.setAttribute("sandbox", "allow-scripts");
    root.querySelector("[data-embed-stage]")!.appendChild(f);
    msg.remove();
    const link = $<HTMLAnchorElement>("[data-embed-link]", root)!; link.href = "/p/?id=" + id; link.hidden = false;
  } catch {
    msg.textContent = "The artwork could not be loaded right now.";
  }
}

const learnRoot = $("[data-ga-learn]"); if (learnRoot) learn(learnRoot);
const sbRoot = $("[data-ga-sandbox]"); if (sbRoot) sandbox(sbRoot);
const emRoot = $("[data-ga-embed]"); if (emRoot) embed(emRoot);
const evRoot = $("[data-ga-embedview]"); if (evRoot) void embedView(evRoot);
