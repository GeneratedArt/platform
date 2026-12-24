/**
 * REL-306 (#52): the library (/pieces/) and the piece page (/pieces/view/?id=).
 *
 * The page is a static shell; this bundle fills it from the REL-305 API.
 * Previews are fetched with credentials and shown as object URLs. The
 * recipe fetched for the match check stays in memory. Piece ids, kept
 * numbers, recipes and descriptions are never logged or sent anywhere else.
 */
import { ApiError, consumerFetch, consumerJson, errorView, type ErrorView } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { printVariant, type Catalog } from "./lib/catalog";
import { matchPreview, supportsEngine } from "./art/preview-match";
import {
  cardFacts, DELETE_DEFERRED, DELETE_PAID, deleteConsequences, deletedLines, describe, keptAt, NO_DATES_SENTENCE, orderLine, proofHref, provenanceRows, viewHref,
  type Deleted, type Line, type PieceDetail, type PieceSummary,
} from "./pieces/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const JUST_KEPT = "ga_just_kept";
const DELETED = "ga_deleted";
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

function lineItem(line: Line): HTMLLIElement {
  const li = el("li");
  for (const part of typeof line === "string" ? [line] : line) li.append(typeof part === "string" ? part : el("a", { href: part.href }, part.text));
  return li;
}

/** Read, once, what an earlier page of this tab left. */
function take(key: string): string | null {
  try { const v = sessionStorage.getItem(key); sessionStorage.removeItem(key); return v; } catch { return null; }
}

/** Show exactly one state block inside `root` (elements with data-state). */
function show(root: HTMLElement, state: string) {
  root.dataset.view = state;
  for (const b of Array.from(root.querySelectorAll<HTMLElement>("[data-state]"))) b.hidden = b.dataset.state !== state;
}

/** `lead` is said before the error, in the same announcement. A block with its own heading takes the focus. */
function showError(root: HTMLElement, v: ErrorView, retry: () => void, { next, lead = "" }: { next?: string; lead?: string } = {}) {
  const state = v.state === "signin" ? "signin" : v.state === "notfound" ? "notfound" : v.state === "offline" ? "offline" : "error";
  show(root, state);
  const block = root.querySelector<HTMLElement>(`[data-state="${state}"]`);
  const msg = block?.querySelector<HTMLElement>("[data-msg]");
  if (msg && state !== "signin") msg.textContent = v.message;
  const btn = block?.querySelector<HTMLButtonElement>("[data-retry]");
  if (btn) btn.onclick = () => retry();
  if (state === "signin" && next) block?.querySelector("a")?.setAttribute("href", `/account/?next=${encodeURIComponent(next)}`);
  announce(lead + (state === "offline" ? "You are offline." : v.message.split(":")[0]), state === "error" ? "alert" : "status");
  focusHeading(block?.querySelector<HTMLElement>("h1"));
}

async function previewImage(url: string, alt: string): Promise<HTMLImageElement> {
  const res = await consumerFetch(url);
  const img = new Image();
  img.alt = alt;
  img.decoding = "async";
  img.src = URL.createObjectURL(await res.blob());
  await img.decode().catch(() => undefined);
  return img;
}

// ------------------------------------------------------------------ library

/**
 * Run `load` once, when `target` is within one screen of the viewport (REL-603 #96). A preview is
 * the full kept image, up to 2 MB, and a library page holds twenty.
 */
const pending = new WeakMap<Element, () => void>();
const near = "IntersectionObserver" in window ? new IntersectionObserver((entries, io) => {
  for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); pending.get(e.target)?.(); pending.delete(e.target); }
}, { rootMargin: "100% 0px" }) : null;
function whenNear(target: Element, load: () => void) {
  if (!near) return load();
  pending.set(target, load);
  near.observe(target);
}

async function library(root: HTMLElement) {
  const grid = $<HTMLUListElement>("ga-pieces-grid")!;
  const more = $<HTMLButtonElement>("ga-pieces-more")!;
  let cursor: string | null = null;
  const lead = deletedNotice(root) ? "Piece deleted. " : "";
  const printing = printingOpen();

  async function page(first: boolean) {
    if (first) { show(root, "loading"); grid.textContent = ""; }
    let data: { pieces: PieceSummary[]; next_cursor: string | null };
    try {
      data = await consumerJson(`/v1/pieces${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
    } catch (e) {
      return showError(root, errorView(e, "/pieces/"), () => { cursor = null; void page(true); }, { lead: first ? lead : "" });
    }
    if (first && !data.pieces.length) { show(root, "empty"); if (lead) announce(lead.trim()); return; }
    show(root, "list");
    for (const p of data.pieces) {
      const text = describe(p), facts = cardFacts(p);
      const li = el("li", { class: "ga-piece-cell" });
      // Named here, because the image that carries the description may not be loaded yet. The facts come
      // before the description, which every piece of one style shares.
      const a = el("a", { href: viewHref(p.id), class: "ga-piece-link", "aria-label": `${[...(p.is_sample ? ["Example"] : []), ...facts, text].join(". ")} Open` });
      const frame = el("span", { class: "ga-piece-thumb" });
      a.append(frame);
      if (p.is_sample) a.append(el("span", { class: "ga-piece-tag" }, "Example"));
      for (const f of facts) a.append(el("p", { class: "ga-piece-fact" }, f), " "); // spaces: the words stay apart when read as one text
      a.append(el("p", { class: "ga-piece-caption" }, text), " ", el("span", { class: "ga-btn" }, "Open"));
      li.append(a);
      if (!p.is_sample) void printing.then((open) => { if (open !== false) li.append(el("a", { class: "ga-btn", href: proofHref(p.id), "aria-label": `Make a print: ${[...facts, text].join(". ")}` }, "Make a print")); });
      grid.append(li);
      whenNear(frame, () => void previewImage(p.preview_url, text).then((img) => frame.append(img)).catch(() => frame.append(el("span", { class: "ga-piece-missing" }, "Preview unavailable"))));
    }
    cursor = data.next_cursor;
    more.hidden = !cursor;
    if (first) announce(`${lead}${data.pieces.length === 1 ? "One piece" : `${data.pieces.length} pieces`} loaded.`);
  }
  more.onclick = () => void page(false);
  await page(true);
}

/** What the piece page left about a deletion (REL-309 #77), shown once with the focus on it. */
function deletedNotice(root: HTMLElement): boolean {
  const left = take(DELETED), box = $("ga-pieces-deleted");
  if (!left || !box) return false;
  box.querySelector("ul")!.replaceChildren(...deletedLines(JSON.parse(left) as Deleted, root.dataset.flagOrders === "true").map(lineItem));
  box.hidden = false;
  focusHeading(box.querySelector<HTMLElement>("h2"));
  return true;
}

// ------------------------------------------------------------------ piece page

/** Whether a print can be started, from the server; null when it did not say. */
async function printingOpen(): Promise<boolean | null> {
  try {
    const cat = await consumerJson<Catalog>("/v1/catalog");
    if (cat.proofs === undefined) return null;
    return cat.proofs && !!printVariant(cat);
  } catch (e) {
    // No size on sale is an answer; a failed request is not.
    return e instanceof ApiError && e.code === "catalog_unconfigured" ? false : null;
  }
}

function cannotPrint(print: HTMLAnchorElement, note: HTMLElement, why: string) {
  print.removeAttribute("href"); print.setAttribute("aria-disabled", "true");
  note.textContent = why;
}

async function pieceView(root: HTMLElement, again = false) {
  const id = new URLSearchParams(location.search).get("id") ?? "";
  const here = `/pieces/view/?id=${id}`, linked = root.dataset.flagOrders === "true";
  if (!ID.test(id)) { show(root, "notfound"); focusHeading(root.querySelector<HTMLElement>('[data-state="notfound"] h1')); return; }
  show(root, "loading");
  if (again) focusHeading(root.querySelector<HTMLElement>('[data-state="loading"] h1')); // Retry, which had the focus, is gone
  let p: PieceDetail;
  try {
    p = (await consumerJson<{ piece: PieceDetail }>(`/v1/pieces/${id}`)).piece;
  } catch (e) {
    return showError(root, errorView(e, here), () => void pieceView(root, true), { next: here });
  }
  show(root, "piece");
  const text = describe(p);
  $("ga-piece-description")!.textContent = text;
  $("ga-piece-number")!.textContent = p.kept_number;
  const dl = $<HTMLDListElement>("ga-piece-provenance")!;
  dl.textContent = "";
  for (const [k, v] of provenanceRows(p)) dl.append(el("dt", {}, k), el("dd", {}, v));
  $("ga-piece-nodates")!.textContent = NO_DATES_SENTENCE;
  $("ga-piece-keptat")!.textContent = p.kept_at ? keptAt(p.kept_at) : "";
  // A server that does not say yet: nothing is claimed about prints.
  $("ga-piece-prints")!.hidden = !p.orders;
  $("ga-piece-noorders")!.hidden = !!p.orders?.length;
  $("ga-piece-orders")!.replaceChildren(...(p.orders ?? []).map((o) => lineItem(orderLine(o, linked))));

  const heading = $("ga-piece-heading")!;
  if (take(JUST_KEPT) === id) {
    heading.textContent = "Your piece is kept.";
    $("ga-piece-kept")!.hidden = $("ga-piece-all")!.hidden = false;
    $("ga-piece-back")!.hidden = true;
    announce("Kept. Your piece is saved.");
  }

  const print = $<HTMLAnchorElement>("ga-piece-print")!;
  const printNote = $("ga-piece-print-note")!;
  if (p.is_sample) {
    cannotPrint(print, printNote, "Examples can be kept but not printed.");
  } else {
    print.href = proofHref(id);
    void printingOpen().then((open) => {
      if (open === false) cannotPrint(print, printNote, "Printing is not open yet.");
      else printNote.textContent = open ? "You choose the print and check a proof before you pay." : "The next page shows which prints can be made now.";
    });
  }

  wireDelete(root, id, p, linked);
  focusHeading(heading);

  // artwork: stored preview first, then the match check
  const art = $("ga-piece-art")!;
  art.dataset.previewMatch = "pending";
  const notice = $("ga-piece-engine-notice")!;
  try {
    const img = await previewImage(p.preview_url, text);
    art.textContent = "";
    art.append(img);
    if (p.recipe && supportsEngine(p.engine_version)) {
      const { result } = matchPreview({ source: img, width: img.naturalWidth, height: img.naturalHeight }, { ...p, recipe: p.recipe });
      art.dataset.previewMatch = result.status === "ok" ? "ok" : "mismatch";
      if (result.diff_ratio !== null) art.dataset.diffRatio = result.diff_ratio.toFixed(4);
      notice.hidden = result.status === "ok";
    } else {
      art.dataset.previewMatch = "mismatch";
      notice.hidden = false;
    }
    if (!notice.hidden) notice.textContent = `This piece renders with engine ${p.engine_version}. The stored preview is shown.`;
  } catch {
    art.dataset.previewMatch = "unavailable";
    art.textContent = "The preview could not be loaded.";
  }
}

function wireDelete(root: HTMLElement, id: string, p: PieceDetail, linked: boolean) {
  const open = $<HTMLButtonElement>("ga-piece-delete")!;
  const panel = $("ga-delete-panel")!;
  const heading = $("ga-delete-heading")!;
  const list = $("ga-delete-consequences")!;
  const ack = $<HTMLInputElement>("ga-delete-ack")!;
  const cancel = $<HTMLButtonElement>("ga-delete-cancel")!;
  const confirm = $<HTMLButtonElement>("ga-delete-confirm")!;
  const status = $("ga-delete-status")!;
  const fill = () => list.replaceChildren(...deleteConsequences(p.on_delete, p.orders, linked).map((g) => {
    const box = el("div", { class: "ga-panel-pad" }), ul = el("ul");
    ul.append(...g.lines.map(lineItem));
    box.append(el("h3", { class: "ga-label" }, g.title), ul);
    return box;
  }));
  const untick = () => { ack.checked = false; confirm.disabled = true; };
  fill();
  untick(); // a browser may bring the tick back on a reload
  ack.onchange = () => { confirm.disabled = !ack.checked; };
  open.onclick = () => { panel.hidden = false; open.setAttribute("aria-expanded", "true"); focusHeading(heading); panel.scrollIntoView({ block: "start" }); };
  cancel.onclick = () => { panel.hidden = true; untick(); status.textContent = ""; open.setAttribute("aria-expanded", "false"); open.focus(); };
  confirm.onclick = async () => {
    ack.disabled = confirm.disabled = cancel.disabled = true;
    status.textContent = "Deleting…";
    try {
      const res = await consumerFetch(`/v1/pieces/${id}`, { method: "DELETE" });
      // 200 when a paid order keeps something, else 204 (REL-309 #77)
      const left = res.status === 200 ? ((await res.json().catch(() => null)) as Partial<Deleted> | null) : null;
      const deleted: Deleted = { kept: left?.kept ?? null, kept_until: left?.kept_until ?? null, orders: (p.orders ?? []).map((o) => ({ id: o.id, public_number: o.public_number })) };
      try { sessionStorage.setItem(DELETED, JSON.stringify(deleted)); } catch { /* storage off: no notice */ }
      location.assign("/pieces/");
    } catch (e) {
      const refused = e instanceof ApiError && e.status === 409 ? e.code : "";
      const here = `/pieces/view/?id=${id}`, v = errorView(e, here);
      ack.disabled = cancel.disabled = false;
      if (v.state === "signin") return showError(root, v, () => undefined, { next: here });
      const message = refused === "deferred_live_order" ? DELETE_DEFERRED : refused === "payment_in_progress" ? DELETE_PAID : v.message;
      status.textContent = message;
      announce(message, "alert");
      confirm.disabled = !ack.checked;
      confirm.focus();
      if (refused !== "payment_in_progress") return;
      // The order was paid meanwhile, so what deleting does has changed: read it again and ask again.
      const now = await consumerJson<{ piece: PieceDetail }>(`/v1/pieces/${id}`).catch(() => null);
      if (now) { p = now.piece; fill(); }
      untick();
      ack.focus();
    }
  };
}

function boot() {
  const lib = $("ga-pieces-library");
  if (lib) { void library(lib); return; }
  const view = $("ga-piece-view");
  if (view) void pieceView(view);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
