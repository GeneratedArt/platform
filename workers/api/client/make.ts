/**
 * /make/ — the five steps from a moment to an object.
 *
 *   01 bring the moment   three ways in, nothing chosen (REL-106 #48): connect
 *                         (invite-only preview), import (S04's import panel and
 *                         window picker, read in a worker here), or an example
 *   02 choose a style     the six engine painters, drawn from the chosen window,
 *                         an example or your own (make/engine-preview.ts, #35)
 *   03 generate & capture live render in this tab · pause · scrub · capture
 *   04 see it on things   seven forms at their real size, painted from the capture
 *   05 choose & pay       indicative order; checkout and minting are not live
 *
 * Before Keep nothing derived from a moment is sent: no file bytes, no audio,
 * no derived values. The only network call is the entry_path_chosen event
 * (REL-604a), which carries the path only. User-facing data-handling sentences come from
 * _data/ga_copy.yml via data-copy-* on <main data-ga-make> (REL-202, #37);
 * never write a second copy of them here.
 */
import { fetchCatalog, formatMoney, printVariant, type CatalogResult } from "./lib/catalog";
import { prefersStill } from "./art/still";
import { announce, focusHeading, preserveFocus, rovingListbox } from "./lib/a11y";
import { describeArtwork } from "./lib/describe";
import { ImportClient } from "./import/client";
import { mountImportPanel, phoneFromDevice } from "./make/import-panel";
import { mountPicker } from "./make/window-picker";
import { selectionSummary, trimToRecipe } from "./make/window-recipe";
import { segmentWindows } from "./make/window-segment";
import type { Series, WindowCandidate, WindowSelection } from "./make/window-types";
import type { WindowSummary } from "../src/signals/schema";
import { DOWNLOAD_NAME, EXAMPLE_GUARD, keepable, newCapture } from "./make/captures";
import { mountKeepStep, type KeepStep } from "./make/keep-step";
import { keepSignalKind } from "./make/keep-model";
import { mountEntry, type Entry } from "./make/entry";
import { continueBlocker, draftSnapshot, type DraftFields, fromDraftPath, initialState, isExampleWindow, reduce, sameRecipe, type Action, type MakeState, type Path } from "./make/state";
import { attachMakeDraft, type DraftSnapshot, type MakeDraft } from "./consumer/make-draft";
import { validateDraft, type LocalDraft } from "./consumer/draft-store";
import { clearDevice, clearedText, type Cleared } from "./consumer/clear-device";
import { track, type BrowserEvent } from "./lib/events";
import { ENGINE_VERSION as ENGINE_V1, context2d, isStyleId } from "./engine/v1/index";
import { renderKeepCapture, renderKeepCaptureInSlices } from "./make/keep-capture";
import { paintStylePreviews, previewPalette, previewSeed, startPlayer, type PreviewPlayer } from "./make/engine-preview";
import { EXAMPLES, exampleById } from "./engine/examples";
import { ensureGuest } from "./consumer/session";
import { mountConnectPanel, type ConnectPanel } from "./connect/panel";
import { hasReturnParam } from "./connect/flow";
import { signInHref } from "./lib/accountSlot";

const INK = "#0A0A0A", MUTE = "rgba(10,10,10,0.66)", RULE = "rgba(10,10,10,0.12)";
const PX_MM = 3.7795;
const hex = (n: number) => "0x" + (n >>> 0).toString(16).padStart(8, "0");
const fmt = (t: number) => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const $ = <T extends Element = HTMLElement>(sel: string, el: ParentNode = document) => el.querySelector<T>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, el: ParentNode = document) => Array.from(el.querySelectorAll<T>(sel));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ── data ──────────────────────────────────────────────────────────────────
interface Win { id: string; label: string; when: string; signals: string; example: boolean; ok: boolean; samples?: number[] }
interface Style { id: string; name: string; character: string }

const EXAMPLE_WINDOWS: Win[] = [
  { id: "marathon", label: "The race", when: "a marathon · 3 h 51 · 42.195 km", signals: "steps · cadence · pace · heart", example: true, ok: true },
  { id: "sleepless", label: "The night", when: "a sleepless night · 23:00 → 07:00", signals: "wake · restlessness · heart", example: true, ok: true },
  { id: "wedding", label: "The hour", when: "a wedding · one hour", signals: "heart · one peak", example: true, ok: true },
  { id: "himalaya", label: "The climb", when: "an ascent · 12 days", signals: "altitude · oxygen · heart · temperature", example: true, ok: true },
  { id: "dive", label: "The dive", when: "a free dive · 2 min 36", signals: "depth · breath · pressure · heart", example: true, ok: true },
  { id: "stage", label: "The song", when: "a first song on stage · 3 min", signals: "voice · breath · heart", example: true, ok: true },
].map((w) => ({ ...w, samples: exampleById(w.id)!.recipe.points }));
/** The engine's six painters, for examples and own data alike (#35). */
const STYLES: Style[] = [
  { id: "flow", name: "Flow", character: "Long strokes that follow the series. Loud stretches fill; quiet ones keep their paper." },
  { id: "pigment", name: "Pigment", character: "Layered washes turning slowly. Its variation sets the edges." },
  { id: "diffuse", name: "Diffuse", character: "Soft fields of colour that breathe with its level." },
  { id: "light", name: "Light", character: "Points of light drifting at the series' own tempo." },
  { id: "geo", name: "Geometry", character: "A grid of cut tiles. Quiet samples stay paper." },
  { id: "type", name: "Type", character: "The numbers themselves, set in mono, scrolling." },
];
const DATA_PERIOD = 20;
const FORM_DEFS = [
  { id: "garment", title: "Garment", scale: "1 : 10", spec: "printed panel · 30 × 40 cm · organic cotton", lead: "4 weeks", groups: [["size", ["XS", "S", "M", "L", "XL"]], ["cut", ["tee", "shirt"]]] as [string, string[]][] },
  { id: "scarf", title: "Scarf", scale: "1 : 20", spec: "jacquard · 200 × 70 cm · merino", lead: "6 weeks", groups: [["cloth", ["merino jacquard", "silk twill"]]] as [string, string[]][] },
  { id: "pendant", title: "Pendant", scale: "1 : 1", spec: "26 mm · enamel on 925 silver", lead: "5 weeks", groups: [["alloy", ["925 silver", "18k gold", "steel"]], ["size", ["26 mm", "18 mm"]], ["finish", ["matte", "polished"]]] as [string, string[]][] },
  { id: "cuff", title: "Cuff", scale: "1 : 1", spec: "58 mm · enamel on 316L steel", lead: "5 weeks", groups: [["alloy", ["steel", "925 silver"]], ["width", ["18 mm", "24 mm"]]] as [string, string[]][] },
  { id: "ring", title: "Ring", scale: "1 : 1", spec: "6 mm band · EU 54", lead: "5 weeks", groups: [["alloy", ["925 silver", "18k gold"]], ["size", ["EU 52", "EU 54", "EU 56"]]] as [string, string[]][] },
  { id: "print", title: "Print", scale: "1 : 10", spec: "giclée on cotton rag · 30 × 40 cm · unframed", lead: "set at the quote", groups: [] as [string, string[]][] },
  { id: "edition", title: "Edition", scale: "1 : 1 px", spec: "token · 1 of 1 · on Base", lead: "at launch", groups: [] as [string, string[]][] },
];

// ── state ─────────────────────────────────────────────────────────────────
const root = $("[data-ga-make]");
/** Stage statements rendered from _data/ga_copy.yml (REL-202, #37). */
const COPY = {
  beforeKeep: root?.dataset.copyBeforeKeep || "",
  connect: root?.dataset.copyConnect || "",
  atKeep: root?.dataset.copyAtKeep || "",
  atOrder: root?.dataset.copyAtOrder || "",
};
const still = prefersStill();
/**
 * Every capture is S05's (make/keep-capture.ts, REL-304 #35 / REL-306 #52): the engine v1 image of
 * the canonical 16-bit recipe, style and capture time at 600×800, the image the master reproduces,
 * so a draft can rebuild the same capture after a reload. Null when it cannot be drawn.
 */
function captureImage(recipe: number[], style: string, tMs: number): string | null {
  return renderKeepCapture({ recipe, style, tMs })?.src ?? null;
}
/** `/make/?style=<example id>` (the links on /moments/) and older drafts name an example; it stands for its painter. */
const painterOf = (style: string) => exampleById(style)?.painter ?? style;
let M: MakeState = initialState(location.search, [...STYLES, ...EXAMPLES].map((x) => x.id));
if (M.style) M = reduce(M, { type: "style", id: painterOf(M.style) });
function dispatch(a: Action) { M = reduce(M, a); }
/**
 * The flow's view of the state. Step, captures, the chosen window and style live in the
 * reducer (make/state.ts); the form choices of steps 4 and 5 stay here.
 */
const S = {
  get step() { return M.step; },
  get captures() { return M.captures; },
  get useCap() { return M.useCap; },
  get win() { return M.windowId; },
  get style() { return M.style ?? ""; },
  set style(id: string) { dispatch({ type: "style", id }); },
  own: [] as Win[],
  sel: ["pendant", "scarf", "print"],
  opts: {} as Record<string, string>,
  nft: false,
};
const winById = (id: string | null) => (id ? [...S.own, ...EXAMPLE_WINDOWS].find((w) => w.id === id) : undefined);
const curWin = () => winById(M.windowPath === M.path ? M.windowId : null) || EXAMPLE_WINDOWS[0];
const hasWin = () => !continueBlocker(M);
const curStyle = () => STYLES.find((s) => s.id === S.style) || STYLES[0];
const winLabel = () => { if (!hasWin()) return "a window"; const w = curWin(); return w.example ? w.label.toLowerCase() : w.label; };

// ── rendering helpers ─────────────────────────────────────────────────────
function sizeCanvas(cv: HTMLCanvasElement) {
  const w = cv.clientWidth || 300, h = cv.clientHeight || 300, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = context2d(cv)! as CanvasRenderingContext2D; c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { c, w, h };
}
/** Visible text description: style form and palette colour names only (no values, times or devices). */
function describeFor(styleId: string, w: Win): string {
  return describeArtwork(styleId, previewPalette(w.samples ?? [], styleId));
}

function setText(sel: string, text: string) { $$(sel, root!).forEach((el) => (el.textContent = text)); }

// ── step 1 ────────────────────────────────────────────────────────────────
let windowsBox: { sync: () => void } | null = null;
let entry: Entry | null = null;
/** The example list. Nothing is selected until the visitor chooses one. */
function renderWindows() {
  const list = $("[data-windows]", root!)!;
  const chosen = M.windowPath === "example" ? M.windowId : null;
  preserveFocus(list, () => {
    list.innerHTML = EXAMPLE_WINDOWS.map((w) => `
    <div role="option" class="gk-ex" id="gk-win-${esc(w.id)}" data-win="${esc(w.id)}" data-focus-key="win:${esc(w.id)}" aria-selected="${chosen === w.id}">
      <span><span class="gk-ex-label">${esc(w.label)}</span><span class="ga-meta gk-ex-when">${esc(w.when)}</span></span>
      <span class="ga-meta">${esc(w.signals)}</span>
      <span class="gk-verdict">example</span>
    </div>`).join("");
    windowsBox?.sync();
  });
}
function chooseWindow(id: string) {
  const w = winById(id);
  if (!w) return;
  dispatch({ type: "window", id: w.id, path: w.example ? "example" : M.path ?? "import" });
  // ?style= preselects a style only; keep it, else take the example's own.
  if (!M.style) dispatch({ type: "style", id: painterOf(w.id) });
  $("[data-nosignal]", root!)!.innerHTML = "";
  renderWindows(); syncStep1();
  announce(`${w.label} chosen${w.example ? " · example, not your data" : ""}.`);
}
function showNoSignal(w: Win, quiet = false) {
  const why = (w as Win & { reason?: string }).reason || "there are no samples to read.";
  $("[data-nosignal]", root!)!.innerHTML = `<div class="ga-notice ga-notice--err" style="margin-top:20px"><span class="ga-label">No signal in this window</span><p>${esc(w.label)} — ${esc(why)} A piece cannot be derived from an empty window, and we will not fill one in. Pick another window, or import a file that covers it.</p></div>`;
  if (!quiet) announce(`No signal in ${w.label}. ${why} Pick another window, or import a file that covers it.`, "alert");
}
/** A window of the visitor's own data, from the picker's recipe (0..1 points, no times or values). */
function addOwn(w: Win, path: Path) {
  S.own = S.own.filter((x) => x.id !== w.id);
  S.own.unshift(w);
  if (!w.ok) { showNoSignal(w, true); return; }
  dispatch({ type: "window", id: w.id, path });
  if (!M.style) dispatch({ type: "style", id: "flow" });
  $("[data-nosignal]", root!)!.innerHTML = "";
  syncStep1();
}
/** Continue's state and the visible reason when it is disabled. */
function syncStep1() {
  const why = continueBlocker(M);
  const next = $<HTMLButtonElement>('[data-next="2"]', root!)!;
  next.disabled = !!why;
  // The connect screens and their window list carry their own way on.
  next.closest<HTMLElement>(".ga-row")!.hidden = !!why && M.path === "connect";
  setText("[data-cont1]", why ?? (isExampleWindow(M) ? "An example is synthesized for this page. It cannot be kept or ordered." : COPY.beforeKeep));
  syncLabels();
  syncExample();
  renderChosen();
}
/** The example band (every step) and the step 3 guard follow the chosen window. */
function syncExample() {
  const ex = hasWin() && isExampleWindow(M);
  ($("[data-example-band]", root!) as HTMLElement).hidden = !ex;
  ($("[data-example-guard]", root!) as HTMLElement).hidden = !ex;
  // One Keep control at a time: the refused one for an example, the own-data mount site otherwise.
  const keepHost = $<HTMLElement>("[data-keep-own-host]", root!);
  if (keepHost) keepHost.hidden = ex;
  keepStep?.refresh();
}

let importPanel: { destroy(): void } | null = null;
function mountImport() {
  if (importPanel) return;
  const host = $<HTMLElement>("[data-import-host]", root!)!, pickHost = $<HTMLElement>("[data-picker-host]", root!)!;
  const client = new ImportClient("/assets/js/ga-import-worker.js");
  importPanel = mountImportPanel(host, {
    client,
    phone: phoneFromDevice(),
    onSeries: (series: Series, sourceLine: string) => showPicker(pickHost, series, sourceLine),
    onReopen: () => pickHost.replaceChildren(),
  });
}
/** Provenance of the visitor's own window, for the draft (bands only, REL-301 D4). */
let ownProvenance: { source_class?: string; signal_kind?: string; duration_band?: string; coverage_band?: string } = {};
function ownWin(path: Path, points: number[], words: string): Win & { reason?: string } {
  const ok = points.length >= 8;
  return { id: "own-" + path, label: "Your window", when: words ? words.replace(/_/g, " ") : path === "connect" ? "from your account" : "your file", signals: "read in this browser", example: false, ok, samples: points, reason: ok ? undefined : "the window has fewer than eight readings." };
}
/** The visitor's read data, in this tab only (never stored): lets "Adjust this window" reopen the picker. */
let ownSource: { series: Series; line: string; path: Path; candidates: WindowCandidate[]; dropped: number; selection?: WindowSelection } | null = null;

/**
 * The window's kind as Keep and the draft name it: S05's canonical mapping (keep-model
 * keepSignalKind, pinned to the server's KEEP_SIGNAL_KINDS). An imported column outside the closed
 * list is `other`, the server's own rule; a connected source names its kind, and one outside the
 * list is undefined here, so Keep is refused with a reason instead of sent with a guess. A missing
 * kind stays missing: nothing is filled in.
 */
function canonicalKind(path: Path, kind: string | null | undefined): string | undefined {
  if (!kind) return undefined;
  try { return keepSignalKind(path === "connect" ? "connect" : "import", kind); } catch { return undefined; }
}
/** The own window becomes the chosen window: recipe (0..1 points) and D4 bands only. */
function takeOwn(path: Path, recipe: { points: number[] }, summary: WindowSummary, how: string) {
  const w = ownWin(path, recipe.points, [summary.duration_band, summary.coverage_band].filter(Boolean).join(" · "));
  ownProvenance = { source_class: summary.source_class, signal_kind: canonicalKind(path, summary.kind), duration_band: summary.duration_band ?? undefined, coverage_band: summary.coverage_band ?? undefined };
  addOwn(w, path);
  if (w.ok) { announce(`${how} ${COPY.beforeKeep}`); go(2); }
}

function showPicker(host: HTMLElement, series: Series, sourceLine: string) {
  const { candidates, dropped } = segmentWindows(series);
  const path: Path = series.source_class === "connect" ? "connect" : "import";
  ownSource = { series, line: sourceLine, path, candidates, dropped };
  if (path === "connect") {
    // The window was chosen at the provider step, in S04's panel. Do not ask again (#213):
    // one readable window is the choice; it can be adjusted or changed from step 1.
    if (candidates.length === 1) {
      host.replaceChildren();
      const c = candidates[0], sel = { candidate_id: c.id, trim_start_s: c.start_s, trim_end_s: c.end_s };
      ownSource.selection = sel;
      takeOwn(path, trimToRecipe(series, c, sel), selectionSummary(series, c, sel), "The window you chose is ready.");
      return;
    }
    if (candidates.length === 0) { showTooFew(host); return; }
  }
  // New data was read: a window chosen from the previous file or account would be stale (its
  // "Adjust this window" would open this data's picker). The visitor chooses again here.
  if (M.windowPath === path) { dispatch({ type: "clearWindow" }); syncStep1(); }
  openPicker(host);
}

/** The picker's `window_selected` event (REL-206 #50): the source class and coverage band, nothing else. */
function windowSelected(_: "window_selected", p: { source_class: string; coverage_band: string | null }) {
  if (p.coverage_band) track("window_selected", { source_class: p.source_class, coverage_band: p.coverage_band } as Extract<BrowserEvent, { event: "window_selected" }>["props"]);
}

/** The shell's picker over the read data: import, a connect window in several parts, or "Adjust this window". */
function openPicker(host: HTMLElement) {
  if (!ownSource) return;
  const source = ownSource, { series, line, path, candidates, dropped } = source;
  host.replaceChildren();
  if (path === "connect" && candidates.length > 1) {
    const p = document.createElement("p");
    p.className = "ga-meta";
    p.dataset.partsNote = "";
    p.textContent = `The window you chose has ${candidates.length} parts with gaps between them. Choose the part to use.`;
    host.append(p);
  }
  const holder = document.createElement("div");
  host.append(holder);
  mountPicker(holder, { source_class: series.source_class, source_line: line, candidates, status: "ok", dropped_runs: dropped }, {
    series,
    initial: source.selection,
    // Once per choice: the connect panel's own picker has already counted it, and an adjustment is not a new one.
    emit: path === "import" && !source.selection ? windowSelected : undefined,
    onContinue: ({ selection, recipe, summary }) => { source.selection = selection; takeOwn(path, recipe, summary, "Your window is chosen."); },
  });
  focusHeading($<HTMLElement>("[data-picker-heading]", holder));
}

/** A connect window with fewer than eight readings: say so, keep any earlier choice, offer the ways on. */
function showTooFew(host: HTMLElement) {
  host.innerHTML = `<div class="ga-notice ga-notice--err" data-too-few><h3 class="ga-h3" tabindex="-1" data-too-few-heading>This window has too few readings.</h3><p>A piece needs at least eight readings, and we will not fill a window in. Nothing was kept.</p><div class="ga-actions"><button type="button" class="ga-btn ga-btn--accent" data-connect-again>Choose another window</button><button type="button" class="ga-btn" data-import-instead-shell>Import a file instead</button></div></div>`;
  $("[data-connect-again]", host)!.addEventListener("click", () => restartConnect());
  $("[data-import-instead-shell]", host)!.addEventListener("click", () => ($('button[data-path="import"]', root!) as HTMLButtonElement).click());
  focusHeading($<HTMLElement>("[data-too-few-heading]", host));
  announce("This window has too few readings. Choose another window, or import a file.", "alert");
}

/** A new provider choice needs a new connection (one read per connection). The current choice stays until it is replaced. */
function restartConnect() {
  connectPanel?.destroy();
  connectPanel = null;
  $("[data-connect-picker-host]", root!)!.replaceChildren();
  if (M.path !== "connect") { dispatch({ type: "path", path: "connect" }); }
  (entry as Entry | null)?.set("connect");
  mountConnect();
}

/** Step 1: the visitor's own chosen window, and an accessible way to change it. */
function renderChosen() {
  const box = $<HTMLElement>("[data-own-chosen]", root!);
  if (!box) return;
  const own = hasWin() && !isExampleWindow(M) ? curWin() : null;
  if (!own) { box.hidden = true; box.replaceChildren(); delete box.dataset.for; return; }
  const key = `${M.path}|${own.id}|${own.when}|${ownSource ? ownSource.candidates.length : 0}`;
  box.hidden = false;
  if (box.dataset.for === key) return;
  box.dataset.for = key;
  const fromWords = M.path === "connect" ? "from your account, read in this browser" : "from your file, read in this browser";
  const canAdjust = !!ownSource && ownSource.path === M.path && ownSource.candidates.length > 0;
  const another = M.path === "connect" ? "Choose another window" : "Choose another file";
  box.innerHTML = `<h3 class="ga-h3" id="gk-chosen-h" tabindex="-1" data-chosen-heading>Your window</h3>
    <p data-chosen-words>${esc(own.when)} · ${esc(fromWords)}</p>
    <div class="ga-actions">${canAdjust ? `<button type="button" class="ga-btn" data-adjust-window>Adjust this window</button>` : ""}<button type="button" class="ga-btn" data-change-window>${esc(another)}</button></div>`;
  $("[data-adjust-window]", box)?.addEventListener("click", () => {
    const host = $<HTMLElement>(M.path === "connect" ? "[data-connect-picker-host]" : "[data-picker-host]", root!)!;
    openPicker(host);
  });
  $("[data-change-window]", box)!.addEventListener("click", () => {
    if (M.path === "connect") { restartConnect(); return; }
    restartImport();
  });
}

/** "Choose another file": a fresh import panel with its file input; the chosen window stays until a new one is read. */
function restartImport() {
  (entry as Entry | null)?.set("import");
  importPanel?.destroy();
  importPanel = null;
  $<HTMLElement>("[data-picker-host]", root!)!.replaceChildren();
  mountImport();
  focusHeading($<HTMLElement>("[data-import-heading]", root!));
}

let connectPanel: ConnectPanel | null = null;
/** S04's connect panel (REL-205 #72, docs/contracts/connect-make.md), mounted on first choice or on a ?connect= return. */
function mountConnect() {
  if (connectPanel) return;
  const host = $<HTMLElement>("#gk-panel-wear", root!)!, pickHost = $<HTMLElement>("[data-connect-picker-host]", root!)!;
  connectPanel = mountConnectPanel(host, {
    originId: "make-connect-card",
    onSeries: (series, line) => showPicker(pickHost, series, line),
    emit: windowSelected,
    onImportInstead: () => ($('button[data-path="import"]', root!) as HTMLButtonElement).click(),
    onBackToEntry: () => entry?.focusCard("connect"),
    onReturnFocus: () => entry?.focusCard("connect"),
    ensureSession: async () => !!(await ensureGuest()),
  });
}

function wireEntries() {
  entry = mountEntry(root!, {
    onChoose: (path) => {
      dispatch({ type: "path", path });
      if (path === "import") mountImport();
      if (path === "connect") mountConnect();
      $("[data-nosignal]", root!)!.innerHTML = "";
      renderWindows(); syncStep1();
    },
  });
  $$<HTMLButtonElement>("[data-own-data]", root!).forEach((b) => b.addEventListener("click", useOwnData));
  // Sign-in returns to this draft: /account/?return_to=/make/?d=<random id>#step-N (S06 contract §3).
  $$<HTMLAnchorElement>("[data-make-signin]", root!).forEach((l) => l.addEventListener("click", () => { l.href = signInHref(location.pathname + location.search + location.hash); }));
  $$<HTMLButtonElement>("[data-guarded]", root!).forEach((b) => b.addEventListener("click", () => announce(EXAMPLE_GUARD, "alert")));
  mountKeepSite();
}

let keepStep: KeepStep | null = null;
/**
 * The one Keep site for own data (REL-306 #52, S05's mountKeep via keep-step).
 * Everything Keep reads comes from the capture in use: its recipe and D4 bands
 * were pinned when it was taken, so a later window change cannot alter what is
 * kept, and an example capture has none (Keep stays refused with the reason).
 * Sign-in is computed at click time so it returns to this draft and step.
 */
function mountKeepSite() {
  const host = $<HTMLElement>("[data-keep-own-host]", root!);
  if (!host || keepStep) return;
  const using = () => S.captures[S.useCap];
  keepStep = mountKeepStep(host, {
    capture: using,
    recipe: () => { const c = using(); return c && keepable(c) && c.own ? c.own.recipe : null; },
    provenance: () => using()?.own?.bands ?? {},
    draftId: () => draft?.draftId() ?? null,
  }, {
    signInHref: () => signInHref(location.pathname + location.search + location.hash),
    beforeKeep: COPY.beforeKeep,
    clear: clearAll,
  });
}
/** "Clear this device": the stored drafts, then the piece this tab still holds, so nothing brings it back. */
async function clearAll(): Promise<Cleared> {
  const c = await (draft ? draft.clear() : clearDevice());
  if (!c.browser) return c;
  importPanel?.destroy(); importPanel = null;
  connectPanel?.destroy(); connectPanel = null;
  for (const host of ["[data-picker-host]", "[data-connect-picker-host]"]) $(host, root!)!.replaceChildren();
  S.own = []; ownSource = null; ownProvenance = {};
  M = initialState("", []);
  entry?.set(null);
  renderWindows(); renderCaptures(); syncStep1();
  go(1, { history: true });
  $("[data-nosignal]", root!)!.innerHTML = `<p class="ga-notice ga-notice--ok" data-cleared>${esc(clearedText(c))}</p>`;
  return c;
}
/** "Use your own data": back to the three ways in, nothing chosen, focus on the step heading. */
function useOwnData() {
  dispatch({ type: "leaveExample" });
  entry?.set(null);
  renderWindows(); renderCaptures(); syncStep1();
  go(1);
}

// ── step 2 ────────────────────────────────────────────────────────────────
function renderStyles() {
  const w = curWin(), list = STYLES, host = $("[data-styles]", root!)!;
  $("[data-style-lede]", root!)!.textContent = w.example
    ? "Each painter is shown working from this example window, not your data. This preview renders in your browser and costs nothing."
    : "Each painter is shown working from your own series — painted here, in this tab. This preview costs nothing.";
  preserveFocus(host, () => { host.innerHTML = list.map((st) => `
    <button type="button" class="gk-style" data-style="${st.id}" data-focus-key="style:${st.id}" aria-pressed="${S.style === st.id}" aria-describedby="gk-style-desc-${st.id}">
      <canvas data-example="${st.id}" class="gk-style-art" role="img" aria-label="${esc(st.name)} preview"></canvas>
      <span class="gk-style-head"><span class="gk-style-name">${esc(st.name)}</span><span class="ga-mono ga-small">preview · free</span></span>
      <span class="ga-small ga-muted" style="margin-top:4px">${esc(st.character)}</span>
      <span class="ga-small ga-muted gk-desc" id="gk-style-desc-${st.id}">${esc(describeFor(st.id, w))}</span>
      <span class="ga-meta" style="margin-top:12px;${!w.example || st.id === painterOf(w.id) ? "color:var(--ga-accent-text)" : ""}">${w.example ? (st.id === painterOf(w.id) ? "suggested for " + esc(winLabel()) : "painted from the example") : "painted from " + esc(w.label)}</span>
    </button>`).join(""); });
  $$<HTMLButtonElement>("[data-style]", host).forEach((b) => b.addEventListener("click", () => {
    S.style = b.dataset.style!;
    $$<HTMLButtonElement>("[data-style]", host).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    syncLabels();
    announce(`${curStyle().name} chosen.`);
  }));
  const gen = ++previewGen;
  requestAnimationFrame(() => {
    const cvs = $$<HTMLCanvasElement>("canvas[data-example]", host);
    paintStylePreviews(cvs, w.samples ?? [], () => gen === previewGen);
  });
}

/** Bumped on every step 2 render, so a superseded preview job stops. */
let previewGen = 0;

// ── step 3 ────────────────────────────────────────────────────────────────
const gen = { player: null as PreviewPlayer | null, period: DATA_PERIOD, paused: false, timer: 0, shownAt: 0, announcedReady: false };
function genCanvas() { return $<HTMLCanvasElement>("[data-gen]", root!)!; }
function startGen() {
  stopGen();
  const cv = genCanvas(), w = curWin(), st = curStyle(), points = w.samples ?? [];
  gen.paused = false; gen.shownAt = performance.now();
  gen.player = startPlayer(cv, points, st.id, { still, periodS: gen.period });
  const player = gen.player;
  void player?.settled().then(() => {
    if (gen.player !== player) return;
    cv.dataset.painter = st.id;
    renderCompleted(st.id, previewSeed(points, st.id));
  });
  setText("[data-gen-seed]", hex(previewSeed(points, st.id)) + (w.example ? " · example" : " · local preview"));
  const scrub = $<HTMLInputElement>("[data-scrub]", root!)!; scrub.max = String(gen.period); scrub.value = still ? String(gen.period) : "0";
  $("[data-pause]", root!)!.textContent = "Pause";
  ($("[data-pause]", root!) as HTMLElement).hidden = still;
  ($("[data-still-note]", root!) as HTMLElement).hidden = !still;
  const desc = describeFor(st.id, w);
  setText("[data-gen-desc]", desc);
  cv.setAttribute("aria-label", `The piece, ${st.name}${w.example ? " · example" : ""}`);
  gen.announcedReady = false;
  gen.timer = window.setInterval(tickGen, 250); tickGen();
}
/** `render_completed` (#41): the style only, once per drawing on this page. Coming back to step 3 is not a new one. */
const counted = new Set<number>();
function renderCompleted(style: string, seed: number) {
  if (!isStyleId(style) || counted.has(seed)) return;
  counted.add(seed);
  track("render_completed", { style });
}
function stopGen() { gen.player?.stop(); gen.player = null; delete genCanvas().dataset.painter; clearInterval(gen.timer); }
/** Capture time of the frame on screen, in ms: whole engine frames, so a capture is that very frame. */
function playMs() { return gen.player?.captureT ?? 0; }
function playT() { return playMs() / 1000; }
function ready() { return still || playT() >= gen.period || (performance.now() - gen.shownAt) / 1000 >= gen.period; }
function tickGen() {
  const t = playT(), r = ready();
  setText("[data-elapsed]", fmt((performance.now() - gen.shownAt) / 1000) + (r ? " · first pass complete" : " · first pass at " + fmt(gen.period)));
  const scrub = $<HTMLInputElement>("[data-scrub]", root!)!;
  if (!gen.paused && document.activeElement !== scrub) scrub.value = String(Math.min(gen.period, t % (gen.period + 0.0001)));
  $("[data-scrub-label]", root!)!.textContent = fmt(Number(scrub.value)) + " / " + fmt(gen.period);
  // Capture works from the first frame (REL-106 #48); the first pass is information only.
  if (r && !gen.announcedReady && S.step === 3) { gen.announcedReady = true; if (!still) announce("First pass complete."); }
}
function wireGen() {
  const pause = $<HTMLButtonElement>("[data-pause]", root!)!, scrub = $<HTMLInputElement>("[data-scrub]", root!)!;
  pause.addEventListener("click", () => {
    gen.paused = !gen.paused;
    if (gen.paused) gen.player?.pause(); else gen.player?.play();
    pause.textContent = gen.paused ? "Resume" : "Pause";
  });
  scrub.addEventListener("input", () => {
    const t = Number(scrub.value); gen.paused = true; gen.player?.pause(); pause.textContent = "Resume";
    $("[data-scrub-label]", root!)!.textContent = fmt(t) + " / " + fmt(gen.period);
    scrub.setAttribute("aria-valuetext", fmt(t) + " of " + fmt(gen.period) + " into the drawing");
  });
  // The painters accumulate, so scrubbing replays deterministically to t, once the handle rests.
  scrub.addEventListener("change", () => gen.player?.seek(Math.round(Number(scrub.value) * 1000)));
  // The drawing on screen and the capture are finished in short tasks (#96), so a capture arrives a
  // moment after the tap. What it is of is fixed at the tap: leaving the step, or another tap, does
  // not lose it. Captures are drawn one after the other.
  const button = $<HTMLButtonElement>("[data-capture]", root!)!, label = button.textContent;
  let waiting = 0, queue: Promise<void> = Promise.resolve();
  button.addEventListener("click", () => {
    if (!hasWin() || !M.windowPath) return;
    // A tap can come before the drawing's first frame on a slow phone: capture what it opens with.
    if (!gen.player) startGen();
    const w = curWin(), style = curStyle().id, points = w.samples ?? [], tMs = playMs(), path = M.windowPath, player = gen.player;
    const own = w.example ? undefined : { recipe: points, bands: { signal_kind: ownProvenance.signal_kind, duration_band: ownProvenance.duration_band, coverage_band: ownProvenance.coverage_band } };
    waiting++; button.setAttribute("aria-busy", "true"); button.textContent = "Capturing…";
    queue = queue.then(async () => {
      await player?.settled();
      const src = (await renderKeepCaptureInSlices({ recipe: points, style, tMs }))?.src;
      if (src) addCapture({ path, style, tMs, src, points, own, desc: describeFor(style, w) });
    }).catch((e) => { console.error(e); }).then(() => {
      if (--waiting === 0) { button.removeAttribute("aria-busy"); button.textContent = label; }
    });
  });
  function addCapture(c: { path: NonNullable<typeof M.windowPath>; style: string; tMs: number; src: string; points: number[]; own: Parameters<typeof newCapture>[0]["own"]; desc: string }) {
    const t = c.tMs / 1000;
    dispatch({ type: "capture", capture: newCapture({ path: c.path, style: c.style, engineVersion: ENGINE_V1, tSeconds: t, src: c.src, preview: hex((previewSeed(c.points, c.style) ^ c.tMs) >>> 0), desc: c.desc, own: c.own }) });
    renderCaptures();
    saveInPlace();
    const ex = M.captures[M.useCap].is_example;
    announce(`Capture ${S.captures.length} added at ${fmt(t)} into the drawing${ex ? ", example, not real data" : ""}. ${S.captures.length === 1 ? "You can now continue." : ""}`);
  }
}
function renderCaptures() {
  const host = $("[data-captures]", root!)!;
  preserveFocus(host, () => { host.innerHTML = S.captures.map((c, i) => `
    <div class="gk-cap${c.is_example ? " is-example" : ""}" data-cap-source="${c.source_class}">
      <span class="gk-cap-art"><img src="${c.src}" alt="Capture ${i + 1}${c.is_example ? ", example, not real data" : ""}: ${esc(c.desc)}" />${c.is_example ? `<span class="gk-example-tag gk-cap-tag">Example</span>` : ""}</span>
      <div class="ga-mono" style="font-size:11px"><div>preview ${esc(c.preview)}</div><div class="ga-muted" style="margin-top:2px">captured at ${esc(fmt(c.t_ms / 1000))}${c.is_example ? " · example · not real data" : ""}</div><div class="ga-muted gk-desc" style="margin-top:2px;font-family:var(--ga-font-sans)">${esc(c.desc)}</div></div>
      <button type="button" class="ga-btn ga-btn--sm ${S.useCap === i ? "ga-btn--ink" : ""}" data-use="${i}" data-focus-key="use:${i}" aria-pressed="${S.useCap === i}" aria-label="${S.useCap === i ? "Using" : "Use"} capture ${i + 1}">${S.useCap === i ? "using" : "use"}</button>
    </div>`).join(""); }, $<HTMLButtonElement>("[data-capture]", root!));
  $$<HTMLButtonElement>("[data-use]", host).forEach((b) => b.addEventListener("click", () => { dispatch({ type: "use", index: Number(b.dataset.use) }); renderCaptures(); saveInPlace(); announce(`Using capture ${S.useCap + 1}${S.captures[S.useCap].is_example ? ", an example" : ""}.`); }));
  setText("[data-cap-count]", String(S.captures.length));
  $("[data-no-captures]", root!)!.hidden = S.captures.length > 0;
  const next = $<HTMLButtonElement>('[data-next="4"]', root!)!; next.disabled = !S.captures.length;
  const using = S.captures[S.useCap];
  keepStep?.refresh();
  $("[data-cont3]", root!)!.textContent = using ? "Using preview " + using.preview + (using.is_example ? " · an example: " + EXAMPLE_GUARD : " · switch captures above.") : "Take at least one capture first.";
}

// ── step 4 ────────────────────────────────────────────────────────────────
let capImg: HTMLImageElement | null = null;
function withCapture(fn: (img: HTMLImageElement) => void) {
  const cap = S.captures[S.useCap];
  if (!cap) return;
  if (capImg && capImg.src === cap.src && capImg.complete) { fn(capImg); return; }
  capImg = new Image(); capImg.onload = () => fn(capImg!); capImg.src = cap.src;
}
function blockedReason(formId: string): string | null {
  if (formId !== "ring") return null;
  if (S.style === "marathon") return "On a 6 mm band the stitches fall to 0.06 mm — below the 0.08 mm enamel line we can hold. The ribbon survives; the steps don't. The cuff keeps them.";
  if (S.style === "stage") return "At 6 mm the phrase lines merge into one band of colour; the voice stops being legible. The pendant keeps the phrases apart.";
  if (S.style === "type") return "At 6 mm the numerals fall below the smallest enamel line we can hold. The pendant or the print keeps them legible.";
  return null;
}
function renderForms() {
  const host = $("[data-forms]", root!)!;
  setText("[data-use-seed]", S.captures[S.useCap]?.preview || "…");
  setText("[data-use-desc]", S.captures[S.useCap]?.desc || "");
  S.sel = S.sel.filter((id) => !blockedReason(id));
  preserveFocus(host, () => { host.innerHTML = FORM_DEFS.map((f) => {
    const reason = blockedReason(f.id), on = S.sel.includes(f.id);
    return `<div class="ga-cell">
      <div class="gk-form-head"><span class="ga-h4">${esc(f.title)}</span><span class="ga-meta">${esc(f.scale)}</span></div>
      <canvas data-form="${f.id}" class="gk-form-art" role="img" aria-label="${esc(f.title)} painted from your capture" aria-describedby="gk-use-desc"></canvas>
      <div class="ga-mono ga-small" style="margin-top:12px">${esc(f.spec)}</div>
      ${reason ? `<div class="ga-notice ga-notice--err" style="margin-top:10px;padding:10px 12px"><span class="ga-label">Can't be made from this capture</span><p style="font-size:13px">${esc(reason)}</p></div>` : ""}
      <div style="flex:1"></div>
      <button type="button" class="ga-btn ga-btn--sm ${on && !reason ? "ga-btn--ink" : ""}" style="margin-top:14px;align-self:flex-start" data-form-toggle="${f.id}" data-focus-key="form:${f.id}" ${reason ? "disabled" : ""} aria-pressed="${on && !reason}">${reason ? "Not available" : on ? "Seeing more ✓" : "See more of this"}</button>
    </div>`;
  }).join(""); });
  $$<HTMLButtonElement>("[data-form-toggle]", host).forEach((b) => b.addEventListener("click", () => {
    const id = b.dataset.formToggle!;
    S.sel = S.sel.includes(id) ? S.sel.filter((x) => x !== id) : [...S.sel, id];
    if (id === "edition") S.nft = S.sel.includes("edition");
    renderForms();
  }));
  const n = S.sel.length; setText("[data-sel-count]", n + (n === 1 ? " form" : " forms"));
  // An example capture can be previewed on things but never ordered (REL-106 #48).
  $<HTMLButtonElement>('[data-next="5"]', root!)!.disabled = !n || !keepable(S.captures[S.useCap]);
  requestAnimationFrame(() => withCapture((img) => $$<HTMLCanvasElement>("canvas[data-form]", host).forEach((cv) => drawForm(cv, img))));
}
function drawForm(cv: HTMLCanvasElement, img: HTMLImageElement) {
  const id = cv.dataset.form!, { c, w, h } = sizeCanvas(cv); c.clearRect(0, 0, w, h);
  const cover = (x: number, y: number, W: number, H: number) => { const iw = img.width || 600, ih = img.height || 600, sc = Math.max(W / iw, H / ih), sw = W / sc, sh = H / sc; c.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, W, H); };
  const ruler = (x: number, y: number, mm: number) => { c.strokeStyle = INK; c.lineWidth = 1; c.beginPath(); c.moveTo(x, y); c.lineTo(x + mm * PX_MM, y); c.stroke(); for (let m = 0; m <= mm; m += 10) { c.beginPath(); c.moveTo(x + m * PX_MM, y); c.lineTo(x + m * PX_MM, y - 5); c.stroke(); } c.fillStyle = MUTE; c.font = "10px 'JetBrains Mono', monospace"; c.fillText(mm + " mm", x, y + 13); };
  const disc = (cx: number, cy: number, d: number, fill: string) => { c.fillStyle = fill; c.beginPath(); c.arc(cx, cy, d / 2, 0, 6.29); c.fill(); c.save(); c.beginPath(); c.arc(cx, cy, d / 2 - 2.2, 0, 6.29); c.clip(); cover(cx - d / 2, cy - d / 2, d, d); c.restore(); };
  c.font = "10px 'JetBrains Mono', monospace";
  if (id === "pendant") { const d = 26 * PX_MM; c.strokeStyle = "#8F8F8A"; c.lineWidth = 1; c.beginPath(); c.arc(w / 2, h / 2 - d / 2 - 12, 4, 0, 6.29); c.stroke(); disc(w / 2, h / 2, d, "#C9C9C4"); ruler(w / 2 - d / 2, h / 2 + d / 2 + 26, 30); }
  else if (id === "cuff") { const D = 58 * PX_MM, cx = w / 2, cy = h / 2 - 8; c.save(); c.beginPath(); c.arc(cx, cy, D / 2, 0, 6.29); c.arc(cx, cy, D / 2 - 18 * PX_MM * 0.35, 0, 6.29, true); c.clip(); c.fillStyle = "#B9BCC0"; c.fillRect(0, 0, w, h); c.save(); c.beginPath(); c.arc(cx, cy, D / 2 - 2, 0, 6.29); c.arc(cx, cy, D / 2 - 18 * PX_MM * 0.35 + 2, 0, 6.29, true); c.clip(); cover(cx - D / 2, cy - D / 2, D, D); c.restore(); c.restore(); c.fillStyle = "#FAFAF7"; c.fillRect(cx - 14, cy + D / 2 - 30, 28, 40); ruler(cx - D / 2, cy + D / 2 + 22, 60); }
  else if (id === "ring") { const D = 20 * PX_MM, cx = w / 2, cy = h / 2 - 8, band = 6 * PX_MM; c.save(); c.beginPath(); c.arc(cx, cy, D / 2 + band / 2, 0, 6.29); c.arc(cx, cy, D / 2 - band / 2, 0, 6.29, true); c.clip(); c.fillStyle = "#C9C9C4"; c.fillRect(0, 0, w, h); c.save(); c.beginPath(); c.arc(cx, cy, D / 2 + band / 2 - 1.5, 0, 6.29); c.arc(cx, cy, D / 2 - band / 2 + 1.5, 0, 6.29, true); c.clip(); cover(cx - D / 2 - band, cy - D / 2 - band, D + band * 2, D + band * 2); c.restore(); c.restore(); ruler(cx - D / 2 - band / 2, cy + D / 2 + band / 2 + 22, 30); }
  else if (id === "scarf") { const W = (200 * PX_MM) / 20 * 2.2, H = (70 * PX_MM) / 20 * 2.2, x = (w - W) / 2, y = (h - H) / 2 - 10; for (let i = 0; i < 3; i++) cover(x + (i * W) / 3, y, W / 3, H); c.strokeStyle = RULE; for (let i = 1; i < 3; i++) { c.beginPath(); c.moveTo(x + (i * W) / 3, y); c.lineTo(x + (i * W) / 3, y + H); c.stroke(); } c.strokeStyle = "rgba(10,10,10,0.35)"; c.strokeRect(x, y, W, H); c.fillStyle = MUTE; c.fillText("200 × 70 cm · repeat joins ruled", x, y + H + 16); }
  else if (id === "garment") { const Sz = 22, cx = w / 2, top = 30; c.strokeStyle = "rgba(10,10,10,0.35)"; c.lineWidth = 1; c.beginPath(); c.moveTo(cx - 3.5 * Sz, top + Sz); c.lineTo(cx - 2.2 * Sz, top); c.lineTo(cx - 0.8 * Sz, top); c.quadraticCurveTo(cx, top + 0.8 * Sz, cx + 0.8 * Sz, top); c.lineTo(cx + 2.2 * Sz, top); c.lineTo(cx + 3.5 * Sz, top + Sz); c.lineTo(cx + 2.6 * Sz, top + 2.4 * Sz); c.lineTo(cx + 2.1 * Sz, top + 2.1 * Sz); c.lineTo(cx + 2.1 * Sz, top + 9 * Sz); c.lineTo(cx - 2.1 * Sz, top + 9 * Sz); c.lineTo(cx - 2.1 * Sz, top + 2.1 * Sz); c.lineTo(cx - 2.6 * Sz, top + 2.4 * Sz); c.closePath(); c.stroke(); cover(cx - (((30 * PX_MM) / 20) * 2.2) / 2 * 1.7, top + 2.8 * Sz, (30 * PX_MM) / 10, (40 * PX_MM) / 10); c.fillStyle = MUTE; c.fillText("panel 30 × 40 cm · 1:10", cx - 2.1 * Sz, top + 9 * Sz + 16); }
  else if (id === "print") { const W = (30 * PX_MM) / 10 * 1.6, H = (40 * PX_MM) / 10 * 1.6, x = (w - W) / 2, y = (h - H) / 2 - 8; c.fillStyle = "#F6F5F0"; c.fillRect(x, y, W, H); c.strokeStyle = RULE; c.strokeRect(x, y, W, H); cover(x + 10, y + 10, W - 20, H - 20); c.fillStyle = MUTE; c.font = "10px 'JetBrains Mono', monospace"; c.fillText("30 × 40 cm · unframed · 1:10", x, y + H + 18); }
  else if (id === "edition") { const Sq = Math.min(w, h) - 56, x = (w - Sq) / 2, y = 10; c.strokeStyle = INK; c.strokeRect(x, y, Sq, Sq); cover(x + 1, y + 1, Sq - 2, Sq - 2); c.fillStyle = MUTE; c.fillText("token · 1 of 1 · 1:1 px", x, y + Sq + 18); }
}

// ── step 5 ────────────────────────────────────────────────────────────────
// Prices come only from GET /v1/catalog (REL-401 #36). The print is the one
// catalogue item; every other form is a preview with no price. Shipping and
// the total are set by the quote, never computed here.
let catalogState: { state: "idle" | "loading" } | { state: "done"; result: CatalogResult } = { state: "idle" };
function loadCatalogOnce() {
  if (catalogState.state !== "idle") return;
  catalogState = { state: "loading" };
  const api = (document.body.dataset.gaApiBase || "").trim();
  fetchCatalog(api).then((result) => { catalogState = { state: "done", result }; if (S.step === 5) renderOrder(); });
}
/** The catalogue could not be read: ask again. The button stays, and keeps focus, while it is asked. */
async function retryCatalog() {
  if (catalogRetrying) return;
  catalogRetrying = true;
  announce("Asking for the print price again.");
  const result = await fetchCatalog((document.body.dataset.gaApiBase || "").trim());
  catalogRetrying = false;
  catalogState = { state: "done", result };
  if (S.step !== 5) return;
  const held = !!document.activeElement?.closest("[data-catalog-retry]");
  renderOrder();
  if (result.ok) {
    if (held) $<HTMLElement>("[data-print-price]", root!)?.focus();
    announce(`The print price is ${printPrice()}.`);
  } else announce("The print price is still not available. Try again in a moment.", "alert");
}
let catalogRetrying = false;
function printPrice(): string {
  if (catalogState.state !== "done") return "loading price…";
  const r = catalogState.result;
  const pv = r.ok ? printVariant(r.catalog) : null;
  return pv ? formatMoney(pv.variant.price) + (pv.variant.price.varies_by_country ? " · depends on the country" : "") : "Price unavailable";
}
function printName(f: (typeof FORM_DEFS)[number]): string {
  if (catalogState.state === "done" && catalogState.result.ok) {
    const pv = printVariant(catalogState.result.catalog);
    if (pv) return pv.product.name + " · " + pv.variant.name;
  }
  return f.title;
}
function renderOrder() {
  preserveFocus($("[data-items]", root!)!, renderOrderInner);
}
function renderOrderInner() {
  loadCatalogOnce();
  const items = FORM_DEFS.filter((f) => S.sel.includes(f.id) && f.id !== "edition");
  $("[data-items]", root!)!.innerHTML = items.length ? items.map((f) => {
    const isPrint = f.id === "print";
    return `
    <div class="ga-box" style="margin-bottom:14px">
      <div class="ga-row" style="justify-content:space-between;align-items:baseline"><span class="ga-h4">${esc(isPrint ? printName(f) : f.title)}</span><span class="ga-mono" ${isPrint ? `data-print-price tabindex="-1"` : ""}>${isPrint ? esc(printPrice()) : "Preview · cannot be ordered"}</span></div>
      <div class="ga-meta" style="margin:4px 0 12px">${esc(f.lead)} · ${esc(f.spec)}${isPrint ? "" : " · not in our catalogue"}</div>
      ${isPrint && catalogState.state === "done" && !catalogState.result.ok ? `<div class="ga-unavail" style="margin-bottom:12px" data-catalog-down><span class="ga-label">Print options are not available right now</span>We could not read our catalogue, so no price is shown. Your capture is not affected.<div class="ga-actions" style="margin-top:10px"><button type="button" class="ga-btn ga-btn--sm" data-catalog-retry data-focus-key="catalog-retry">Retry</button></div></div>` : ""}
      ${f.groups.map(([label, opts]) => `<div class="ga-row ga-row--tight" style="margin-bottom:8px"><span class="ga-label" style="width:64px">${esc(label)}</span>${opts.map((o, k) => { const cur = S.opts[f.id + ":" + label] ?? opts[0]; return `<button type="button" class="ga-seg" data-opt="${f.id}:${esc(label)}" data-val="${esc(o)}" data-focus-key="opt:${f.id}:${esc(label)}:${esc(o)}" aria-pressed="${cur === o || (!S.opts[f.id + ":" + label] && k === 0)}">${esc(o)}</button>`; }).join("")}</div>`).join("")}
    </div>`;
  }).join("") : `<div class="ga-unavail" style="margin-bottom:14px"><span class="ga-label">No objects chosen</span>Go back a step and pick the forms you want to see more of.</div>`;
  $$<HTMLButtonElement>("[data-opt]", root!).forEach((b) => b.addEventListener("click", () => { S.opts[b.dataset.opt!] = b.dataset.val!; renderOrder(); }));
  $("[data-catalog-retry]", root!)?.addEventListener("click", () => void retryCatalog());
  const hasPrint = items.some((f) => f.id === "print");
  $("[data-lines]", root!)!.innerHTML = items.map((f) => `<span>${esc(f.title.toLowerCase())}</span><span>${f.id === "print" ? esc(printPrice()) : "preview"}</span>`).join("")
    + (S.nft ? `<span>edition · wallet</span><span>at launch</span>` : "")
    + (hasPrint ? `<span>shipping</span><span>set at the quote</span><span class="gk-total">total</span><span class="gk-total">set at the quote</span>` : "");
  const sw = $<HTMLButtonElement>("[data-nft]", root!)!; sw.setAttribute("aria-checked", String(S.nft));
  $("[data-nft-more]", root!)!.hidden = !S.nft;
}

// ── navigation ────────────────────────────────────────────────────────────
function syncLabels() {
  setText("[data-win-label]", winLabel());
  setText("[data-style-name]", curStyle().name);
}
const BASE_TITLE = document.title;
function go(step: number, opts: { focus?: boolean; history?: boolean } = {}) {
  const asked = step;
  let why = "";
  if (step >= 2 && !hasWin()) { step = 1; why = `Step ${asked} opens after you choose a window. ${continueBlocker(M)}`; }
  if (step >= 4 && !S.captures.length) { step = Math.min(step, 3); why = `Step ${asked} opens after you take a capture in step 3.`; }
  if (step === 5 && !keepable(S.captures[S.useCap])) { step = 4; why = EXAMPLE_GUARD; }
  if (step === 3 && !curWin().ok) { step = 1; why = "The chosen window has no signal. Choose another window first."; }
  if (why && S.step === step) { announce(why, "alert"); return; }
  dispatch({ type: "step", step });
  $$<HTMLElement>("[data-step]", root!).forEach((m) => (m.hidden = Number(m.dataset.step) !== step));
  $("[data-draft-notice]", root!)!.hidden = true;
  $$<HTMLButtonElement>("[data-go]", root!).forEach((b) => { if (Number(b.dataset.go) === step) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current"); });
  if (step !== 3) stopGen();
  if (step === 2) renderStyles(); else previewGen++; // unfinished style previews stop
  if (step === 3) requestAnimationFrame(() => { if (S.step === 3 && !gen.player) startGen(); });
  if (step === 4) renderForms();
  if (step === 5) renderOrder();
  syncLabels(); syncExample();
  const h = $<HTMLElement>(`#gk-h${step}`, root!);
  document.title = `${step} of 5 · ${h?.dataset.stepTitle || ""} — ${BASE_TITLE.replace(/^\d of 5 · .* — /, "")}`;
  const navBtn = $<HTMLElement>(`[data-go="${step}"]`, root!);
  navBtn?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  window.scrollTo(0, 0);
  if (opts.focus !== false) focusHeading(h);
  if (why) announce(why, "alert");
  // A step change is a history entry and a draft save (REL-102 #42), except when it came from
  // Back/Forward or a restore. A failed save never blocks the flow.
  if (!opts.history && !restoring && draft) queueSave(draft, step);
}

// ── draft (S06, REL-102 #42) ────────────────────────────────────────────────
let draft: MakeDraft | null = null;
let restoring = false;
/** The step's history entry is made at once; the draft module runs the saves behind it in order. */
function queueSave(d: MakeDraft, step: number) {
  // A failed save never blocks the flow, but the visitor is told once: with storage blocked or
  // full (some private windows), a reload or the sign-in return cannot bring this piece back.
  d.onStep(step).catch(showSaveOff);
  root!.dataset.draftState = d.state;
}
/** The capture in use changed: save the draft at the current step (same address, no new history entry). */
function saveInPlace() { if (draft && !restoring && draft.draftId()) queueSave(draft, M.step); }

/** Optional draft fields S06's store accepts today (#243: capture_id; signal_kind once approved). */
function draftAccepts(extra: Partial<LocalDraft> & Record<string, unknown>): boolean {
  try {
    validateDraft({ draft_id: "probe", schema_version: 2, entry_path: "import", is_sample: false, style_id: "flow", step: 3, recipe: [0, 1], provenance: {}, capture_time: 0, engine_version: ENGINE_V1, updated_at: 0, expires_at: 0, ...extra } as unknown as LocalDraft);
    return true;
  } catch { return false; }
}
const DRAFT_FIELDS: DraftFields = {
  captureId: draftAccepts({ capture_id: "00000000-0000-4000-8000-000000000000" }),
  signalKind: (kind: string) => draftAccepts({ provenance: { signal_kind: kind } as unknown as LocalDraft["provenance"] }),
};
function showSaveOff() {
  const first = $<HTMLElement>('[data-step="1"]', root!);
  if (!first?.parentElement || $("[data-save-off]", root!)) return;
  // Above every step (the step 1 notice area is hidden once the visitor has moved on).
  const p = document.createElement("p");
  p.className = "ga-wrap ga-notice ga-notice--warn";
  p.dataset.saveOff = "";
  first.before(p);
  p.textContent = "This browser is not saving your progress here (storage is blocked or full, as in some private windows). You can carry on and keep the piece now; reloading or leaving this page starts again.";
  // After the step's own announcement (one status region, latest wins), not in place of it.
  const text = p.textContent;
  setTimeout(() => announce(text), 1500);
}
/**
 * The capture the draft names (#243 schema 2), rebuilt with its own id from the draft's recipe,
 * style and capture time by engine v1, so Keep after a reload or the sign-in return replays the
 * same Idempotency-Key instead of keeping a second piece. Nothing is rebuilt for a draft without
 * a capture_id (schema 1, or a capture taken before the window changed).
 */
function restoreCapture(d: LocalDraft & { capture_id?: string }, path: Path, w: Win) {
  if (!d.capture_id || d.capture_time === null || d.engine_version !== ENGINE_V1) return;
  const src = captureImage(d.recipe, d.style_id, d.capture_time);
  if (!src) return;
  const pv = d.provenance as LocalDraft["provenance"] & { signal_kind?: string };
  // A stored kind Keep would refuse (e.g. "unknown" from an older build) counts as missing, so the
  // reason is "choose your window again", not a Keep that fails and a new capture that loops (S05, #241).
  const kind = canonicalKind(path, pv.signal_kind);
  dispatch({ type: "capture", capture: newCapture({
    path, style: d.style_id, engineVersion: ENGINE_V1, tSeconds: d.capture_time / 1000, src,
    preview: hex((previewSeed(d.recipe, d.style_id) ^ d.capture_time) >>> 0), desc: describeFor(d.style_id, w),
    own: { recipe: d.recipe, bands: { signal_kind: kind, duration_band: pv.duration_band, coverage_band: pv.coverage_band } },
    capture_id: d.capture_id,
  }) });
}
function draftHooks() {
  return {
    // The store validates every record at runtime (validateDraft); the shell's shape is checked there.
    snapshot: (): DraftSnapshot | null => {
      if (!hasWin() || !M.windowPath) return null;
      const w = curWin();
      return draftSnapshot(M, w.samples ?? [], w.example ? { source_class: "sample" } : ownProvenance, ENGINE_V1, DRAFT_FIELDS, ENGINE_V1) as DraftSnapshot | null;
    },
    restore: (d: LocalDraft, step: number) => {
      restoring = true;
      try {
        const path = fromDraftPath(d.entry_path);
        if (path === "example" || d.is_sample) {
          // An example draft holds the example's recipe; older ones named the example as their style.
          const w = EXAMPLE_WINDOWS.find((x) => sameRecipe(x.samples ?? [], d.recipe)) ?? EXAMPLE_WINDOWS.find((x) => x.id === d.style_id) ?? EXAMPLE_WINDOWS[0];
          dispatch({ type: "window", id: w.id, path: "example" });
        } else {
          const restored = d.provenance as LocalDraft["provenance"] & { signal_kind?: string };
          ownProvenance = { ...d.provenance, signal_kind: canonicalKind(path, restored.signal_kind) };
          const words = [d.provenance.duration_band, d.provenance.coverage_band].filter(Boolean).join(" · ");
          const w = ownWin(path, d.recipe, words);
          S.own = [w, ...S.own.filter((x) => x.id !== w.id)];
          dispatch({ type: "window", id: w.id, path });
          dispatch({ type: "style", id: d.style_id });
          restoreCapture(d, path, w);
        }
        dispatch({ type: "style", id: painterOf(d.style_id) });
        entry?.set(M.path);
        renderWindows(); syncStep1();
        // Captures are images held in this tab only, so a restored draft resumes at most at step 3.
        go(Math.min(step, 3), { history: true });
        renderCaptures();
        announce(`Your draft is restored${isExampleWindow(M) ? ", an example" : ""}${S.captures.length ? ", with the capture you were using" : ""}.`);
      } finally { restoring = false; }
    },
    goStep: (step: number) => go(step, { history: true }),
    notice: $<HTMLElement>("[data-draft-notice]", root!)!,
  };
}

if (root) {
  wireEntries(); wireGen();
  $$<HTMLButtonElement>("[data-go]", root).forEach((b) => b.addEventListener("click", () => go(Number(b.dataset.go))));
  $$<HTMLButtonElement>("[data-next]", root).forEach((b) => b.addEventListener("click", () => go(Number(b.dataset.next))));
  $("[data-nft]", root)!.addEventListener("click", () => { S.nft = !S.nft; if (S.nft && !S.sel.includes("edition")) S.sel.push("edition"); if (!S.nft) S.sel = S.sel.filter((x) => x !== "edition"); renderOrder(); });
  $("[data-download]", root)!.addEventListener("click", () => {
    const cap = S.captures[S.useCap]; if (!cap) return;
    const a = document.createElement("a"); a.href = cap.src; a.download = DOWNLOAD_NAME; a.click();
  });
  windowsBox = rovingListbox($("[data-windows]", root)!, {
    onChoose: (o) => chooseWindow(o.dataset.win!),
    onDisabled: (o) => { const w = winById(o.dataset.win!); if (w) showNoSignal(w); },
  });
  renderWindows(); renderCaptures(); syncStep1();
  // Back from the provider (?connect=…): the panel reads the outcome itself (never from the query).
  if (hasReturnParam()) { dispatch({ type: "path", path: "connect" }); (entry as Entry | null)?.set("connect"); mountConnect(); syncStep1(); }
  void attachMakeDraft(draftHooks()).then((d) => {
    draft = d; root!.dataset.draftState = d.state;
    // A link to a draft that is not here is a screen of its own; "Start a new piece here" or a step leaves it.
    if (d.state === "other_device") {
      $<HTMLElement>('[data-step="1"]', root!)!.hidden = true;
      document.title = `Return to your original tab — ${BASE_TITLE}`;
      window.scrollTo(0, 0);
    }
    return keepStep?.resume();
  }).catch(() => undefined);
}
