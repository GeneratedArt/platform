/**
 * ga-notfound.js — the 404 page's fallback router (REL-601 #95, REL-607b
 * #98). Moved out of an inline <script> in 404.html: the 404 page is also
 * served under consumer prefixes, whose CSP refuses inline script.
 *
 * Old pretty paths are not served as pages; the assets layer answers them
 * with 404.html, and this script sends them to their canonical query URL:
 *   /p/{id}/                 → stays, mounts the project page (?id= in the URL)
 *   /mint/{id}/              → /mint/?id=
 *   /briefs/{id}/            → /briefs/show/?id=
 *   /galleries/{slug}/       → /galleries/show/?slug=
 *   /galleries/{slug}/edit/  → /galleries/edit/?slug=
 *   /@{handle}/, /%40{handle}/ → /u/?handle=   (the assets layer re-encodes @)
 * Anything else shows the static not-found message.
 */

export type Route =
  | { kind: "redirect"; to: string }
  | { kind: "project"; id: string }
  | { kind: "not_found" };

const RESERVED_GALLERY = new Set(["new", "show", "edit"]);

export function route(pathname: string): Route {
  const user = pathname.match(/^\/(?:@|%40)([A-Za-z0-9_.-]{1,64})\/?$/i);
  if (user) return { kind: "redirect", to: "/u/?handle=" + encodeURIComponent(user[1].toLowerCase()) };
  const brief = pathname.match(/^\/briefs\/(\d+)\/?$/);
  if (brief) return { kind: "redirect", to: "/briefs/show/?id=" + brief[1] };
  const mint = pathname.match(/^\/mint\/(\d+)\/?$/);
  if (mint) return { kind: "redirect", to: "/mint/?id=" + mint[1] };
  const galEdit = pathname.match(/^\/galleries\/([a-z0-9-]+)\/edit\/?$/);
  if (galEdit) return { kind: "redirect", to: "/galleries/edit/?slug=" + encodeURIComponent(galEdit[1]) };
  const gal = pathname.match(/^\/galleries\/([a-z0-9-]+)\/?$/);
  if (gal) return RESERVED_GALLERY.has(gal[1]) ? { kind: "not_found" } : { kind: "redirect", to: "/galleries/show/?slug=" + encodeURIComponent(gal[1]) };
  const p = pathname.match(/^\/p\/(\d+)\/?$/);
  if (p) return { kind: "project", id: p[1] };
  return { kind: "not_found" };
}

type GAProjectDetail = { mount(o: { apiBase: string; rootEl: HTMLElement }): unknown };

function run(): void {
  const r = route(location.pathname);
  const root = document.getElementById("ga-project-root");
  const notFound = document.getElementById("ga-404-default");
  if (r.kind === "redirect") { location.replace(r.to); return; }
  if (r.kind === "not_found" || !root) {
    if (root) root.hidden = true;
    if (notFound) notFound.hidden = false;
    return;
  }
  history.replaceState(null, "", "/p/?id=" + r.id);
  const s = document.createElement("script");
  s.type = "module";
  s.src = "/assets/js/ga-project-detail.js";
  document.head.appendChild(s);
  const apiBase = (window as Window & { GA_API_BASE?: string }).GA_API_BASE || document.body.dataset.gaApiBase || "/api";
  const started = Date.now();
  const tryMount = (): void => {
    const g = (window as unknown as { GAProjectDetail?: GAProjectDetail }).GAProjectDetail;
    if (!g) { if (Date.now() - started < 15000) setTimeout(tryMount, 50); return; }
    g.mount({ apiBase, rootEl: root });
  };
  tryMount();
}

if (typeof document !== "undefined" && typeof location !== "undefined") run();
