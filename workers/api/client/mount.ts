/**
 * ga-mount.js — REL-607b (#98). Replaces the inline glue that maker pages
 * used to call their bundle with, so those pages can run under a CSP
 * without 'unsafe-inline'. A page declares what to mount in markup:
 *
 *   <div id="ga-explore-root" data-ga-mount="GAExplore"></div>
 *
 * Pages use a hidden marker in place of the old inline block:
 *
 *   <div hidden data-ga-mount="GABriefs" data-ga-mount-fn="mountList"
 *        data-ga-mount-target="ga-briefs-root"></div>
 *
 * Attributes (all optional except data-ga-mount):
 *   data-ga-mount              global the page bundle sets, e.g. GAExplore
 *   data-ga-mount-fn           method to call (default "mount")
 *   data-ga-mount-target       id of the element to pass (default: this one)
 *   data-ga-mount-root         "none": pass no element
 *   data-ga-mount-root-key     option name for the element (default rootEl)
 *   data-ga-mount-mode         passed as `mode`
 *   data-ga-mount-signed-out   id of a hidden signed-out block: on
 *                              onUnauthenticated, hide the root, show it
 *   data-ga-mount-signed-out-el  id passed as `signedOutEl`
 *   data-ga-mount-unauth-message  text shown in the root on onUnauthenticated
 *   data-ga-mount-query-int    "option:param", an integer from the query
 *                              string (missing or bad → 0)
 *
 * And a redirect stub:
 *   <div hidden data-ga-redirect="/models/mine/?new=1" data-ga-redirect-keep-query></div>
 *
 * `apiBase` is always window.GA_API_BASE, set by ga-boot.js in <head>.
 */

type AnyFn = (opts: Record<string, unknown>) => unknown;
type Globals = Record<string, Record<string, AnyFn> | undefined>;

export interface MountSpec {
  global: string;
  fn: string;
  rootKey: string | null;
  target?: string;
  mode?: string;
  signedOut?: string;
  signedOutEl?: string;
  unauthMessage?: string;
  queryInt?: { key: string; param: string };
}

const NAME = /^[A-Za-z_$][\w$]*$/;

export function readMountSpec(el: HTMLElement): MountSpec | null {
  const d = el.dataset;
  const global = (d.gaMount || "").trim();
  const fn = (d.gaMountFn || "mount").trim();
  // Only plain identifiers: the attribute must not become a property path.
  if (!NAME.test(global) || !NAME.test(fn) || !global.startsWith("GA")) return null;
  const spec: MountSpec = {
    global,
    fn,
    rootKey: d.gaMountRoot === "none" ? null : (d.gaMountRootKey || "rootEl"),
  };
  if (d.gaMountTarget) spec.target = d.gaMountTarget;
  if (d.gaMountMode) spec.mode = d.gaMountMode;
  if (d.gaMountSignedOut) spec.signedOut = d.gaMountSignedOut;
  if (d.gaMountSignedOutEl) spec.signedOutEl = d.gaMountSignedOutEl;
  if (d.gaMountUnauthMessage) spec.unauthMessage = d.gaMountUnauthMessage;
  if (d.gaMountQueryInt) {
    const [key, param] = d.gaMountQueryInt.split(":");
    if (key && param && NAME.test(key)) spec.queryInt = { key, param };
  }
  return spec;
}

/** The element passed as the root: the target by id, else the marker itself. */
export function resolveRoot(spec: MountSpec, marker: HTMLElement, doc: Document): HTMLElement | null {
  if (!spec.rootKey) return null;
  return spec.target ? doc.getElementById(spec.target) : marker;
}

export function buildOptions(spec: MountSpec, el: HTMLElement | null, doc: Document, search: string, apiBase: string): Record<string, unknown> {
  const opts: Record<string, unknown> = { apiBase };
  if (spec.rootKey && el) opts[spec.rootKey] = el;
  if (spec.mode) opts.mode = spec.mode;
  if (spec.signedOutEl) opts.signedOutEl = doc.getElementById(spec.signedOutEl);
  if (spec.queryInt) {
    const n = parseInt(new URLSearchParams(search).get(spec.queryInt.param) || "0", 10);
    opts[spec.queryInt.key] = Number.isFinite(n) ? n : 0;
  }
  if (spec.signedOut || spec.unauthMessage) {
    opts.onUnauthenticated = () => {
      if (spec.signedOut) {
        el?.classList.add("d-none");
        doc.getElementById(spec.signedOut)?.classList.remove("d-none");
      }
      if (spec.unauthMessage) {
        const p = doc.createElement("p");
        p.className = "text-muted";
        p.textContent = spec.unauthMessage;
        el?.replaceChildren(p);
      }
    };
  }
  return opts;
}

export function redirectTarget(el: HTMLElement, search: string): string | null {
  const to = el.dataset.gaRedirect || "";
  // Same-site paths only.
  if (!to.startsWith("/") || to.startsWith("//")) return null;
  if (el.hasAttribute("data-ga-redirect-keep-query") && search.length > 1) {
    return to + (to.includes("?") ? "&" : "?") + search.slice(1);
  }
  return to;
}

const WAIT_MS = 50;
const GIVE_UP_MS = 15000;

function mountWhenReady(spec: MountSpec, el: HTMLElement, started = Date.now()): void {
  const g = (window as unknown as Globals)[spec.global];
  const f = g?.[spec.fn];
  if (typeof f !== "function") {
    if (Date.now() - started > GIVE_UP_MS) {
      console.warn(`ga-mount: ${spec.global}.${spec.fn} never loaded`);
      return;
    }
    setTimeout(() => mountWhenReady(spec, el, started), WAIT_MS);
    return;
  }
  const apiBase = (window as Window & { GA_API_BASE?: string }).GA_API_BASE || document.body.dataset.gaApiBase || "/api";
  f.call(g, buildOptions(spec, resolveRoot(spec, el, document), document, location.search, apiBase));
}

function boot(): void {
  for (const el of document.querySelectorAll<HTMLElement>("[data-ga-redirect]")) {
    const to = redirectTarget(el, location.search);
    if (to) { location.replace(to); return; }
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-ga-mount]")) {
    const spec = readMountSpec(el);
    if (spec) mountWhenReady(spec, el);
    else console.warn("ga-mount: ignored", el.dataset.gaMount);
  }
}

if (typeof document !== "undefined" && typeof window !== "undefined") boot();
