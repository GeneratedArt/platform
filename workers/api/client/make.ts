/**
 * /make/ — the five steps from a moment to an object.
 *
 *   01 bring the moment   file import (parsed here) · voice (analysed here) ·
 *                         wearable accounts (not open yet, shown as such)
 *   02 choose a style     example windows → the six moment styles;
 *                         your own window → six painters driven by your series
 *   03 generate & capture live render in this tab · pause · scrub · capture
 *   04 see it on things   seven forms at their real size, painted from the capture
 *   05 choose & pay       indicative order; checkout and minting are not live
 *
 * Before Keep nothing derived from a moment is sent: no file bytes, no audio,
 * no derived values. The only network call is the signed-in viewer's
 * render-token balance. User-facing data-handling sentences come from
 * _data/ga_copy.yml via data-copy-* on <main data-ga-make> (REL-202, #37);
 * never write a second copy of them here.
 */
import { fetchCatalog, formatMoney, printVariant, type CatalogResult } from "./lib/catalog";
import { BioArt } from "./art/bioart";
import { Moments } from "./art/moments";
import { prefersStill } from "./art/mount";
import { announce, focusHeading, preserveFocus, rovingListbox, rovingTabs } from "./lib/a11y";
import { describeArtwork } from "./lib/describe";

const INK = "#0A0A0A", MUTE = "rgba(10,10,10,0.66)", RULE = "rgba(10,10,10,0.12)";
const PX_MM = 3.7795;
const hex = (n: number) => "0x" + (n >>> 0).toString(16).padStart(8, "0");
const fmt = (t: number) => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const $ = <T extends Element = HTMLElement>(sel: string, el: ParentNode = document) => el.querySelector<T>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, el: ParentNode = document) => Array.from(el.querySelectorAll<T>(sel));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ── data ──────────────────────────────────────────────────────────────────
interface Win { id: string; label: string; when: string; signals: string; example: boolean; ok: boolean; moment?: string; samples?: number[] }
interface Style { id: string; name: string; character: string; kind: "moment" | "data" }

const EXAMPLE_WINDOWS: Win[] = [
  { id: "marathon", moment: "marathon", label: "The race", when: "a marathon · 3 h 51 · 42.195 km", signals: "steps · cadence · pace · heart", example: true, ok: true },
  { id: "sleepless", moment: "sleepless", label: "The night", when: "a sleepless night · 23:00 → 07:00", signals: "wake · restlessness · heart", example: true, ok: true },
  { id: "wedding", moment: "wedding", label: "The hour", when: "a wedding · one hour", signals: "heart · one peak", example: true, ok: true },
  { id: "himalaya", moment: "himalaya", label: "The climb", when: "an ascent · 12 days", signals: "altitude · oxygen · heart · temperature", example: true, ok: true },
  { id: "dive", moment: "dive", label: "The dive", when: "a free dive · 2 min 36", signals: "depth · breath · pressure · heart", example: true, ok: true },
  { id: "stage", moment: "stage", label: "The song", when: "a first song on stage · 3 min", signals: "voice · breath · heart", example: true, ok: true },
];
const MOMENT_STYLES: Style[] = [
  { id: "marathon", name: "Thread", character: "One continuous line, stitched. Suits a distance or a long day.", kind: "moment" },
  { id: "sleepless", name: "Fracture", character: "Layered and broken where you were awake. Suits a restless window.", kind: "moment" },
  { id: "wedding", name: "Bloom", character: "A radial unfolding. Suits one hour and one peak.", kind: "moment" },
  { id: "himalaya", name: "Strata", character: "Contours climbing the frame. Suits an ascent over days.", kind: "moment" },
  { id: "dive", name: "Column", character: "Light dying with depth. Suits a descent and a return.", kind: "moment" },
  { id: "stage", name: "Chorus", character: "Sound as light, phrase by phrase. Suits a voice.", kind: "moment" },
];
const DATA_STYLES: Style[] = [
  { id: "flow", name: "Flow", character: "Long strokes that follow your series. Loud stretches fill; quiet ones keep their paper.", kind: "data" },
  { id: "pigment", name: "Pigment", character: "Layered washes turning slowly. Your variation sets the edges.", kind: "data" },
  { id: "diffuse", name: "Diffuse", character: "Soft fields of colour that breathe with your level.", kind: "data" },
  { id: "light", name: "Light", character: "Points of light drifting at your series' own tempo.", kind: "data" },
  { id: "geo", name: "Geometry", character: "A grid of cut tiles. Quiet samples stay paper.", kind: "data" },
  { id: "type", name: "Type", character: "Your numbers themselves, set in mono, scrolling.", kind: "data" },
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

// ── series from your own samples (mirrors BioArt.series' binning) ─────────
function hash32(arr: number[]) { let h = 2166136261 >>> 0; for (let i = 0; i < arr.length; i++) { h ^= Math.round(arr[i] * 4096) & 0xffff; h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function seriesFrom(samples: number[]) {
  const n = samples.length, nb = Math.max(4, Math.min(12, Math.round(n / 40))), bins = [];
  for (let b = 0; b < nb; b++) {
    const seg = samples.slice(Math.floor((b * n) / nb), Math.max(Math.floor((b * n) / nb) + 1, Math.floor(((b + 1) * n) / nb)));
    const mean = seg.reduce((x, y) => x + y, 0) / seg.length;
    let sd = 0; for (const x of seg) sd += (x - mean) * (x - mean); sd = Math.sqrt(sd / seg.length);
    let jumps = 0; for (let i = 1; i < seg.length; i++) if (Math.abs(seg[i] - seg[i - 1]) > 0.18) jumps++;
    bins.push({ mean, sd, jumps, broke: jumps > 2 });
  }
  const sdAvg = bins.reduce((a, b) => a + b.sd, 0) / bins.length;
  return { samples, bins, seed: hash32(samples), def: null, tempo: 0.35 + sdAvg * 5 };
}
/** Robust 0..1 scaling (2nd–98th percentile) and downsampling to ≤ 600 points. */
function normalise(values: number[]): number[] {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return [];
  const step = Math.max(1, Math.ceil(v.length / 600));
  const ds: number[] = [];
  for (let i = 0; i < v.length; i += step) { const seg = v.slice(i, i + step); ds.push(seg.reduce((a, b) => a + b, 0) / seg.length); }
  const sorted = [...ds].sort((a, b) => a - b), lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  if (!(hi > lo)) return [];
  return ds.map((x) => Math.max(0, Math.min(1, (x - lo) / (hi - lo))));
}

// ── file parsing (all local) ──────────────────────────────────────────────
interface Parsed { ok: boolean; reason?: string; label: string; when: string; signals: string; samples: number[] }
const PREFERRED = /heart|hr\b|bpm|pulse|rate|pace|speed|cadence|steps|altitude|elevation|ele\b|depth|spo2|oxygen|value/i;

function spanOf(times: number[]): string {
  const t = times.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (t.length < 2) return "";
  const ms = t[t.length - 1] - t[0], h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000);
  const d = new Date(t[0]);
  const date = d.toISOString().slice(0, 10);
  return date + " · " + (h >= 48 ? Math.round(h / 24) + " days" : h ? h + " h " + m + " m" : m + " min");
}
function pickColumn(cols: Record<string, number[]>): [string, number[]] | null {
  const entries = Object.entries(cols).filter(([, v]) => v.filter(Number.isFinite).length >= 8);
  if (!entries.length) return null;
  const score = ([k, v]: [string, number[]]) => {
    const f = v.filter(Number.isFinite), mean = f.reduce((a, b) => a + b, 0) / f.length;
    const varc = f.reduce((a, b) => a + (b - mean) * (b - mean), 0) / f.length;
    return (PREFERRED.test(k) ? 1e6 : 0) + (varc > 0 ? Math.log1p(varc) : -1e9) + f.length / 1e4;
  };
  return entries.sort((a, b) => score(b) - score(a))[0];
}
function parseCSV(text: string, name: string): Parsed {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 3) return { ok: false, reason: "The file has fewer than three rows.", label: name, when: "", signals: "—", samples: [] };
  const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ";" : lines[0].includes("\t") ? "\t" : ",";
  const head = lines[0].split(sep).map((h) => h.replace(/^"|"$/g, "").trim());
  const cols: Record<string, number[]> = {}; head.forEach((h) => (cols[h || "value"] = []));
  const times: number[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(sep).map((c) => c.replace(/^"|"$/g, "").trim());
    head.forEach((h, i) => {
      const raw = cells[i] ?? "";
      const n = raw === "" ? NaN : Number(raw.replace(",", "."));
      cols[h || "value"].push(n);
      if (!Number.isFinite(n) && /time|date/i.test(h)) { const t = Date.parse(raw); if (Number.isFinite(t)) times.push(t); }
    });
  }
  head.filter((h) => /time|date|timestamp|epoch/i.test(h)).forEach((h) => delete cols[h]);
  const pick = pickColumn(cols);
  if (!pick) return { ok: false, reason: "No column holds at least eight numbers.", label: name, when: spanOf(times), signals: "—", samples: [] };
  const samples = normalise(pick[1]);
  if (!samples.length) return { ok: false, reason: `“${pick[0]}” never changes, so there is nothing to draw from.`, label: name, when: spanOf(times), signals: pick[0], samples: [] };
  return { ok: true, label: name, when: spanOf(times) || pick[1].length + " rows", signals: pick[0] + " · " + pick[1].filter(Number.isFinite).length + " samples", samples };
}
function parseXML(text: string, name: string): Parsed {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) return { ok: false, reason: "The file is not well-formed XML.", label: name, when: "", signals: "—", samples: [] };
  const pts = Array.from(doc.getElementsByTagNameNS("*", "trkpt")).concat(Array.from(doc.getElementsByTagNameNS("*", "Trackpoint")));
  const cols: Record<string, number[]> = { "heart rate": [], elevation: [], cadence: [] };
  const times: number[] = [];
  for (const p of pts) {
    const get = (tag: string) => { const el = p.getElementsByTagNameNS("*", tag)[0]; return el ? Number(el.textContent) : NaN; };
    const hrEl = p.getElementsByTagNameNS("*", "hr")[0] || p.getElementsByTagNameNS("*", "HeartRateBpm")[0];
    cols["heart rate"].push(hrEl ? Number(hrEl.textContent?.trim()) : NaN);
    cols.elevation.push(Number.isFinite(get("ele")) ? get("ele") : get("AltitudeMeters"));
    cols.cadence.push(Number.isFinite(get("cad")) ? get("cad") : get("Cadence"));
    const t = Date.parse(p.getElementsByTagNameNS("*", "time")[0]?.textContent || p.getElementsByTagNameNS("*", "Time")[0]?.textContent || "");
    if (Number.isFinite(t)) times.push(t);
  }
  if (!pts.length) return { ok: false, reason: "No track points were found in the file.", label: name, when: "", signals: "—", samples: [] };
  const pick = pickColumn(cols);
  if (!pick) return { ok: false, reason: "The track has points but no heart rate, elevation or cadence values.", label: name, when: spanOf(times), signals: "—", samples: [] };
  const samples = normalise(pick[1]);
  if (!samples.length) return { ok: false, reason: `The ${pick[0]} never changes, so there is nothing to draw from.`, label: name, when: spanOf(times), signals: pick[0], samples: [] };
  return { ok: true, label: name, when: spanOf(times) || pts.length + " points", signals: pick[0] + " · " + pts.length + " points", samples };
}
function parseJSON(text: string, name: string): Parsed {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return { ok: false, reason: "The file is not valid JSON.", label: name, when: "", signals: "—", samples: [] }; }
  let best: unknown[] | null = null;
  const walk = (v: unknown, depth: number) => {
    if (depth > 5 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) { if (v.length >= 8 && (!best || v.length > best.length)) best = v; v.slice(0, 3).forEach((x) => walk(x, depth + 1)); return; }
    Object.values(v as Record<string, unknown>).forEach((x) => walk(x, depth + 1));
  };
  walk(data, 0);
  const arr = best as unknown[] | null;
  if (!arr) return { ok: false, reason: "No list of at least eight readings was found.", label: name, when: "", signals: "—", samples: [] };
  const cols: Record<string, number[]> = {}; const times: number[] = [];
  arr.forEach((row) => {
    if (typeof row === "number") (cols.value ||= []).push(row);
    else if (row && typeof row === "object") Object.entries(row as Record<string, unknown>).forEach(([k, v]) => {
      if (typeof v === "number") (cols[k] ||= []).push(v);
      else if (typeof v === "string" && /time|date/i.test(k)) { const t = Date.parse(v); if (Number.isFinite(t)) times.push(t); }
    });
  });
  Object.keys(cols).filter((k) => /time|date|timestamp|epoch|^id$/i.test(k)).forEach((k) => delete cols[k]);
  const pick = pickColumn(cols);
  if (!pick) return { ok: false, reason: "The readings have no numeric field.", label: name, when: spanOf(times), signals: "—", samples: [] };
  const samples = normalise(pick[1]);
  if (!samples.length) return { ok: false, reason: `“${pick[0]}” never changes, so there is nothing to draw from.`, label: name, when: spanOf(times), signals: pick[0], samples: [] };
  return { ok: true, label: name, when: spanOf(times) || arr.length + " readings", signals: pick[0] + " · " + arr.length + " readings", samples };
}
async function parseFile(f: File): Promise<Parsed> {
  if (f.size > 60 * 1024 * 1024) return { ok: false, reason: "The file is larger than 60 MB. Export a shorter window.", label: f.name, when: "", signals: "—", samples: [] };
  const text = await f.text();
  const ext = f.name.toLowerCase().split(".").pop();
  if (ext === "gpx" || ext === "tcx" || ext === "xml") return parseXML(text, f.name);
  if (ext === "json") return parseJSON(text, f.name);
  return parseCSV(text, f.name);
}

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
const params = new URLSearchParams(location.search);
const startStyle = params.get("style");
const S = {
  step: 1,
  entry: "file" as "file" | "voice" | "wear",
  own: [] as Win[],
  win: startStyle && EXAMPLE_WINDOWS.some((w) => w.id === startStyle) ? startStyle : "marathon",
  style: startStyle && MOMENT_STYLES.some((s) => s.id === startStyle) ? startStyle : "marathon",
  captures: [] as { src: string; seed: string; at: string; clock: string; desc: string }[],
  useCap: -1,
  sel: ["pendant", "scarf", "print"],
  opts: {} as Record<string, string>,
  nft: false,
  balance: null as number | null,
};
const winById = (id: string) => [...S.own, ...EXAMPLE_WINDOWS].find((w) => w.id === id)!;
const curWin = () => winById(S.win) || EXAMPLE_WINDOWS[0];
const stylesFor = (w: Win) => (w.example ? MOMENT_STYLES : DATA_STYLES);
const curStyle = () => stylesFor(curWin()).find((s) => s.id === S.style) || stylesFor(curWin())[0];
const winLabel = () => { const w = curWin(); return w.example ? w.label.toLowerCase() : w.label; };

// ── rendering helpers ─────────────────────────────────────────────────────
function sizeCanvas(cv: HTMLCanvasElement) {
  const w = cv.clientWidth || 300, h = cv.clientHeight || 300, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d")!; c.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { c, w, h };
}
function dataSig(w: Win) { return seriesFrom(w.samples || []); }
/** Visible text description: style form and palette colour names only (no values, times or devices). */
function describeFor(styleId: string, w: Win): string {
  return describeArtwork(styleId, w.example ? null : BioArt.palette(dataSig(w).seed, undefined));
}

function setText(sel: string, text: string) { $$(sel, root!).forEach((el) => (el.textContent = text)); }

// ── step 1 ────────────────────────────────────────────────────────────────
let windowsBox: { sync: () => void } | null = null;
function renderWindows() {
  const list = $("[data-windows]", root!)!;
  const all = [...S.own, ...EXAMPLE_WINDOWS];
  preserveFocus(list, () => {
    list.innerHTML = all.map((w) => `
    <div role="option" class="gk-win" id="gk-win-${esc(w.id)}" data-win="${esc(w.id)}" data-focus-key="win:${esc(w.id)}" aria-selected="${S.win === w.id}" ${w.ok ? "" : 'aria-disabled="true"'}>
      <span><span class="gk-win-label">${esc(w.label)}</span><span class="ga-meta gk-win-when">${esc(w.when)}</span></span>
      <span class="ga-meta">${esc(w.signals)}</span>
      <span class="gk-verdict ${w.ok ? "" : "is-bad"}">${w.ok ? (w.example ? "example" : "good for a piece") : "no signal · cannot be used"}</span>
    </div>`).join("");
    windowsBox?.sync();
  });
}
function chooseWindow(id: string) {
  const w = winById(id);
  if (!w.ok) { showNoSignal(w); return; }
  S.win = w.id;
  S.style = stylesFor(w).some((s) => s.id === S.style) ? S.style : (w.example ? w.moment! : "flow");
  if (w.example && w.moment) S.style = w.moment;
  $("[data-nosignal]", root!)!.innerHTML = "";
  renderWindows(); syncLabels();
  announce(`${w.label} chosen${w.example ? " · example, not your data" : ""}.`);
}
function showNoSignal(w: Win, quiet = false) {
  const why = (w as Win & { reason?: string }).reason || "there are no samples to read.";
  $("[data-nosignal]", root!)!.innerHTML = `<div class="ga-notice ga-notice--err" style="margin-top:20px"><span class="ga-label">No signal in this window</span><p>${esc(w.label)} — ${esc(why)} A piece cannot be derived from an empty window, and we will not fill one in. Pick another window, or import a file that covers it.</p></div>`;
  if (!quiet) announce(`No signal in ${w.label}. ${why} Pick another window, or import a file that covers it.`, "alert");
}
function addOwn(w: Win & { reason?: string }) {
  S.own = S.own.filter((x) => x.id !== w.id);
  S.own.unshift(w);
  if (w.ok) { S.win = w.id; S.style = "flow"; $("[data-nosignal]", root!)!.innerHTML = ""; }
  else showNoSignal(w, true); // the caller has already announced why
  renderWindows(); syncLabels();
}

function wireEntries() {
  rovingTabs($('[role="tablist"]', root!)!, {
    onSelect: (b) => {
      S.entry = b.dataset.entry as typeof S.entry;
      $$<HTMLElement>("[data-panel]", root!).forEach((p) => (p.hidden = p.dataset.panel !== S.entry));
      if (S.entry === "voice") drawLevel([]);
    },
  });
  // file
  const drop = $<HTMLLabelElement>("[data-drop]", root!)!, input = $<HTMLInputElement>("[data-file]", root!)!, out = $("[data-file-result]", root!)!;
  const take = async (f?: File | null) => {
    if (!f) return;
    out.innerHTML = `<p class="ga-meta" style="margin:12px 0 0">Reading ${esc(f.name)} in this tab…</p>`;
    const p = await parseFile(f);
    out.innerHTML = p.ok
      ? `<div class="ga-notice ga-notice--ok" style="margin-top:16px"><span class="ga-label">Read in this browser</span><p>${esc(p.label)} · ${esc(p.signals)}${p.when ? " · " + esc(p.when) : ""}. It is now a window below. ${esc(COPY.beforeKeep)}</p></div>`
      : `<div class="ga-notice ga-notice--err" style="margin-top:16px"><span class="ga-label">Cannot read a signal from this file</span><p>${esc(p.reason || "")} Nothing was derived from it.</p></div>`;
    if (p.ok) announce(`Read ${p.label} in this browser. It is now the chosen window. ${COPY.beforeKeep}`);
    else announce(`Cannot read a signal from ${p.label}. ${p.reason || ""} Nothing was derived.`, "alert");
    addOwn({ id: "file", label: p.label, when: p.when || "your file", signals: p.signals, example: false, ok: p.ok, samples: p.samples, reason: p.reason });
  };
  input.addEventListener("change", () => take(input.files?.[0]));
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("is-over")));
  drop.addEventListener("drop", (e) => { e.preventDefault(); take((e as DragEvent).dataTransfer?.files?.[0]); });
}

// voice — level meter and take quality, analysed live; no audio is stored
let rec: { stream: MediaStream; ctx: AudioContext; an: AnalyserNode; t0: number; frames: number[]; raf: number } | null = null;
function drawLevel(frames: number[]) {
  const cv = $<HTMLCanvasElement>("[data-level]", root!); if (!cv) return;
  const { c, w, h } = sizeCanvas(cv); c.clearRect(0, 0, w, h);
  const last = frames.slice(-Math.floor(w / 3));
  for (let i = 0; i < Math.floor(w / 3); i++) {
    const v = last[i] ?? 0, a = Math.min(1, v * 6);
    c.fillStyle = i >= last.length - 1 && rec ? "#E63946" : INK;
    const bh = Math.max(1, a * (h - 8));
    c.fillRect(i * 3, (h - bh) / 2, 2, bh);
  }
}
function wireVoice() {
  const consent = $<HTMLButtonElement>('[data-consent="derive"]', root!)!, btn = $<HTMLButtonElement>("[data-rec]", root!)!, note = $("[data-rec-note]", root!)!, time = $("[data-rec-time]", root!)!;
  consent.addEventListener("click", () => {
    const on = consent.getAttribute("aria-checked") !== "true";
    consent.setAttribute("aria-checked", String(on));
    btn.disabled = !on;
    note.textContent = on ? "Speak or sing for at least 20 seconds." : "Turn on “Analyse the recording” first. Then speak or sing for at least 20 seconds.";
    note.className = "ga-meta";
  });
  const stop = () => {
    if (!rec) return;
    cancelAnimationFrame(rec.raf); rec.stream.getTracks().forEach((t) => t.stop()); void rec.ctx.close();
    const secs = (performance.now() - rec.t0) / 1000, frames = rec.frames; rec = null;
    btn.textContent = "Record again"; btn.classList.add("ga-btn--accent"); btn.classList.remove("ga-btn--ink");
    if (secs < 20) { note.textContent = `Too short — ${fmt(secs)} of a 20 s minimum. Nothing was derived.`; note.style.color = "var(--ga-err)"; announce(note.textContent, "alert"); return; }
    const sorted = [...frames].sort((a, b) => a - b), floor = sorted[Math.floor(sorted.length * 0.1)] || 0;
    const voiced = frames.filter((f) => f > Math.max(0.01, floor * 3)).length / frames.length;
    if (voiced < 0.25) { note.textContent = `Too quiet or too noisy — your voice stands clear of the room for only ${Math.round(voiced * 100)}% of the take. Move somewhere quieter and record again.`; note.style.color = "var(--ga-err)"; announce(note.textContent, "alert"); return; }
    note.textContent = `Good take · ${fmt(secs)} · analysed here, audio discarded`; note.style.color = "var(--ga-ok)";
    announce("Good take. Analysed here, audio discarded. It is now the chosen window.");
    addOwn({ id: "voice", label: "Your recording", when: fmt(secs) + " · just now", signals: "voice level · phrases · pauses", example: false, ok: true, samples: normalise(frames) });
  };
  btn.addEventListener("click", async () => {
    if (rec) { stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia) { note.textContent = "This browser does not offer microphone access."; note.style.color = "var(--ga-err)"; announce(note.textContent, "alert"); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
      const ctx = new AudioContext(), an = ctx.createAnalyser(); an.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(an);
      rec = { stream, ctx, an, t0: performance.now(), frames: [], raf: 0 };
      btn.textContent = "Stop"; btn.classList.remove("ga-btn--accent"); btn.classList.add("ga-btn--ink");
      note.textContent = "recording · level shown live · stays in this tab"; note.style.color = "";
      announce("Recording. Press Stop when you are done.");
      const buf = new Float32Array(an.fftSize);
      const tick = () => {
        if (!rec) return;
        rec.an.getFloatTimeDomainData(buf);
        let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
        rec.frames.push(Math.sqrt(s / buf.length));
        const secs = (performance.now() - rec.t0) / 1000;
        time.textContent = fmt(secs) + " / 2:00";
        drawLevel(rec.frames);
        if (secs >= 120) { stop(); return; }
        rec.raf = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      note.textContent = "Microphone access was not granted, so nothing was recorded.";
      note.style.color = "var(--ga-err)";
      announce(note.textContent, "alert");
    }
  });
}

// ── step 2 ────────────────────────────────────────────────────────────────
function renderStyles() {
  const w = curWin(), list = stylesFor(w), host = $("[data-styles]", root!)!;
  $("[data-style-lede]", root!)!.textContent = w.example
    ? "Each of our models is shown by what it makes, from this example window. This preview renders in your browser and costs nothing."
    : "Each painter is shown working from your own series — painted here, in this tab. This preview costs nothing.";
  preserveFocus(host, () => { host.innerHTML = list.map((st) => `
    <button type="button" class="gk-style" data-style="${st.id}" data-focus-key="style:${st.id}" aria-pressed="${S.style === st.id}" aria-describedby="gk-style-desc-${st.id}">
      <canvas data-example="${st.id}" class="gk-style-art" role="img" aria-label="${esc(st.name)} preview"></canvas>
      <span class="gk-style-head"><span class="gk-style-name">${esc(st.name)}</span><span class="ga-mono ga-small">preview · free</span></span>
      <span class="ga-small ga-muted" style="margin-top:4px">${esc(st.character)}</span>
      <span class="ga-small ga-muted gk-desc" id="gk-style-desc-${st.id}">${esc(describeFor(st.id, w))}</span>
      <span class="ga-meta" style="margin-top:12px;${!w.example || st.id === w.moment ? "color:var(--ga-accent-text)" : ""}">${w.example ? (st.id === w.moment ? "suggested for " + esc(winLabel()) : "example piece · rendered by this model") : "painted from " + esc(w.label)}</span>
    </button>`).join(""); });
  $$<HTMLButtonElement>("[data-style]", host).forEach((b) => b.addEventListener("click", () => {
    S.style = b.dataset.style!;
    $$<HTMLButtonElement>("[data-style]", host).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    syncLabels();
    announce(`${curStyle().name} chosen.`);
  }));
  requestAnimationFrame(() => $$<HTMLCanvasElement>("canvas[data-example]", host).forEach((cv) => {
    const { c, w: cw, h } = sizeCanvas(cv), id = cv.dataset.example!;
    if (w.example) (Moments.R as Record<string, (c: CanvasRenderingContext2D, w: number, h: number, t: number, still: boolean) => void>)[id](c, cw, h, 0, true);
    else { const a = BioArt.offscreen(Math.round(cw), Math.round(h), { kind: id, sig: dataSig(w), margin: 0.08, key: "ex" + id }); a.run(110); c.drawImage(a.cv, 0, 0, cw, h); }
  }));
}

// ── step 3 ────────────────────────────────────────────────────────────────
const gen = { mode: "moment" as "moment" | "data", period: 20, t: 0, paused: false, last: 0, raf: 0, timer: 0, data: null as ReturnType<typeof BioArt.offscreen> | null, shownAt: 0, announcedReady: false };
function genCanvas() { return $<HTMLCanvasElement>("[data-gen]", root!)!; }
function startGen() {
  stopGen();
  const cv = genCanvas(), w = curWin(), st = curStyle();
  gen.mode = st.kind; gen.t = 0; gen.paused = false; gen.last = 0; gen.shownAt = performance.now();
  if (st.kind === "moment") {
    gen.period = (Moments.byId as Record<string, { period: number }>)[st.id].period;
    const m = Moments.mount(cv, st.id, { still });
    if (m) { m.t0 = performance.now(); m.paused = false; m.scrub = null; }
    setText("[data-gen-seed]", Moments.hex((Moments.SIG as Record<string, { seed: number }>)[st.id].seed) + " · example");
  } else {
    gen.period = DATA_PERIOD;
    const { w: cw, h } = sizeCanvas(cv);
    gen.data = BioArt.offscreen(Math.round(cw), Math.round(h), { kind: st.id, sig: dataSig(w), margin: 0.06, key: "gen" + st.id });
    setText("[data-gen-seed]", hex(hash32(w.samples || [])) + " · local preview");
    if (still) { gen.data.run(DATA_PERIOD * 30); gen.t = DATA_PERIOD; paintData(); }
    else {
      const loop = (now: number) => {
        gen.raf = requestAnimationFrame(loop);
        if (now - gen.last < 33) return;
        const dt = gen.last ? Math.min(0.1, (now - gen.last) / 1000) : 0.033; gen.last = now;
        if (!gen.paused) { gen.data!.step(dt); gen.t += dt; paintData(); }
      };
      gen.raf = requestAnimationFrame(loop);
    }
  }
  const scrub = $<HTMLInputElement>("[data-scrub]", root!)!; scrub.max = String(gen.period); scrub.value = st.kind === "data" && still ? String(DATA_PERIOD) : "0";
  $("[data-pause]", root!)!.textContent = "Pause";
  ($("[data-pause]", root!) as HTMLElement).hidden = still;
  ($("[data-still-note]", root!) as HTMLElement).hidden = !still;
  const desc = describeFor(st.id, w);
  setText("[data-gen-desc]", desc);
  cv.setAttribute("aria-label", `The piece, ${st.name}${w.example ? " · example" : ""}`);
  gen.announcedReady = false;
  gen.timer = window.setInterval(tickGen, 250); tickGen();
}
function paintData() { const cv = genCanvas(), { c, w, h } = sizeCanvas(cv); c.drawImage(gen.data!.cv, 0, 0, w, h); }
function stopGen() { cancelAnimationFrame(gen.raf); clearInterval(gen.timer); }
function playT() { return gen.mode === "moment" ? Moments.elapsed(genCanvas()) : gen.t; }
function ready() { return still || playT() >= gen.period || (performance.now() - gen.shownAt) / 1000 >= gen.period; }
function tickGen() {
  const t = playT(), r = ready();
  setText("[data-elapsed]", fmt((performance.now() - gen.shownAt) / 1000) + (r ? " · first pass complete" : " · first pass at " + fmt(gen.period)));
  const scrub = $<HTMLInputElement>("[data-scrub]", root!)!;
  if (!gen.paused && document.activeElement !== scrub) scrub.value = String(Math.min(gen.period, t % (gen.period + 0.0001)));
  $("[data-scrub-label]", root!)!.textContent = fmt(Number(scrub.value)) + " / " + fmt(gen.period);
  const cap = $<HTMLButtonElement>("[data-capture]", root!)!;
  // Assign only when the value changes. Rewriting the label every tick
  // replaces the text node and WebKit can drop a click that lands then.
  if (cap.disabled === r) cap.disabled = !r;
  cap.classList.toggle("ga-btn--accent", r);
  if (r && !gen.announcedReady && S.step === 3) { gen.announcedReady = true; if (!still) announce("First pass complete. You can capture now."); }
  const capLabel = r ? "Capture this instant" : "Capture · after the first pass";
  if (cap.textContent !== capLabel) cap.textContent = capLabel;
  const note = r ? (still ? "Move the slider to any point, then capture. Several captures allowed." : "Several captures allowed. Each is its own piece.") : "Still rendering — " + fmt(Math.max(0, gen.period - (performance.now() - gen.shownAt) / 1000)) + " until the first full pass. You can pause and scrub now; capturing waits so no piece is a half-drawn one.";
  const noteEl = $("[data-cap-note]", root!)!;
  if (noteEl.textContent !== note) noteEl.textContent = note;
}
function wireGen() {
  const pause = $<HTMLButtonElement>("[data-pause]", root!)!, scrub = $<HTMLInputElement>("[data-scrub]", root!)!;
  pause.addEventListener("click", () => {
    gen.paused = !gen.paused;
    if (gen.mode === "moment") Moments.pause(genCanvas(), gen.paused);
    pause.textContent = gen.paused ? "Resume" : "Pause";
  });
  scrub.addEventListener("input", () => {
    const t = Number(scrub.value); gen.paused = true; pause.textContent = "Resume";
    if (gen.mode === "moment") Moments.scrub(genCanvas(), t);
    $("[data-scrub-label]", root!)!.textContent = fmt(t) + " / " + fmt(gen.period);
    scrub.setAttribute("aria-valuetext", fmt(t) + " of " + fmt(gen.period) + " into the drawing");
  });
  scrub.addEventListener("change", () => {
    if (gen.mode !== "data") return;
    // The painters accumulate, so scrubbing replays deterministically to t.
    const cv = genCanvas(), { w, h } = sizeCanvas(cv), t = Number(scrub.value);
    gen.data = BioArt.offscreen(Math.round(w), Math.round(h), { kind: curStyle().id, sig: dataSig(curWin()), margin: 0.06, key: "gen" + curStyle().id });
    gen.data.run(Math.max(1, Math.round(t * 30))); gen.t = t; paintData();
  });
  $("[data-capture]", root!)!.addEventListener("click", () => {
    if (!ready()) return;
    const cv = genCanvas(), t = playT(), d = new Date();
    let src: string, seed: string;
    if (gen.mode === "moment") { const c = Moments.capture(cv); src = c.dataURL; seed = c.seed; }
    else { src = cv.toDataURL("image/png"); seed = hex((hash32(curWin().samples || []) ^ Math.round(t * 1000)) >>> 0); }
    S.captures.push({ src, seed, at: fmt(t), clock: d.toTimeString().slice(0, 8), desc: describeFor(curStyle().id, curWin()) });
    S.useCap = S.captures.length - 1;
    renderCaptures();
    announce(`Capture ${S.captures.length} added at ${fmt(t)} into the drawing. ${S.captures.length === 1 ? "You can now continue." : ""}`);
  });
}
function renderCaptures() {
  const host = $("[data-captures]", root!)!;
  preserveFocus(host, () => { host.innerHTML = S.captures.map((c, i) => `
    <div class="gk-cap">
      <img src="${c.src}" alt="Capture ${i + 1}: ${esc(c.desc)}" />
      <div class="ga-mono" style="font-size:11px"><div>${esc(c.seed)}</div><div class="ga-muted" style="margin-top:2px">captured at ${esc(c.at)} · ${esc(c.clock)}</div><div class="ga-muted gk-desc" style="margin-top:2px;font-family:var(--ga-font-sans)">${esc(c.desc)}</div></div>
      <button type="button" class="ga-btn ga-btn--sm ${S.useCap === i ? "ga-btn--ink" : ""}" data-use="${i}" data-focus-key="use:${i}" aria-pressed="${S.useCap === i}" aria-label="${S.useCap === i ? "Using" : "Use"} capture ${i + 1}">${S.useCap === i ? "using" : "use"}</button>
    </div>`).join(""); }, $<HTMLButtonElement>("[data-capture]", root!));
  $$<HTMLButtonElement>("[data-use]", host).forEach((b) => b.addEventListener("click", () => { S.useCap = Number(b.dataset.use); renderCaptures(); announce(`Using capture ${S.useCap + 1}.`); }));
  setText("[data-cap-count]", String(S.captures.length));
  $("[data-no-captures]", root!)!.hidden = S.captures.length > 0;
  const next = $<HTMLButtonElement>('[data-next="4"]', root!)!; next.disabled = !S.captures.length;
  $("[data-cont3]", root!)!.textContent = S.captures.length ? "Using " + S.captures[S.useCap].seed + " · switch captures above." : "Take at least one capture first.";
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
  setText("[data-use-seed]", S.captures[S.useCap]?.seed || "…");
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
  $<HTMLButtonElement>('[data-next="5"]', root!)!.disabled = !n;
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
function printPrice(): string {
  if (catalogState.state !== "done") return "loading price…";
  const r = catalogState.result;
  const pv = r.ok ? printVariant(r.catalog) : null;
  return pv ? formatMoney(pv.variant.price) : "Price unavailable";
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
      <div class="ga-row" style="justify-content:space-between;align-items:baseline"><span class="ga-h4">${esc(isPrint ? printName(f) : f.title)}</span><span class="ga-mono" ${isPrint ? "data-print-price" : ""}>${isPrint ? esc(printPrice()) : "Preview · cannot be ordered"}</span></div>
      <div class="ga-meta" style="margin:4px 0 12px">${esc(f.lead)} · ${esc(f.spec)}${isPrint ? "" : " · not in our catalogue"}</div>
      ${f.groups.map(([label, opts]) => `<div class="ga-row ga-row--tight" style="margin-bottom:8px"><span class="ga-label" style="width:64px">${esc(label)}</span>${opts.map((o, k) => { const cur = S.opts[f.id + ":" + label] ?? opts[0]; return `<button type="button" class="ga-seg" data-opt="${f.id}:${esc(label)}" data-val="${esc(o)}" data-focus-key="opt:${f.id}:${esc(label)}:${esc(o)}" aria-pressed="${cur === o || (!S.opts[f.id + ":" + label] && k === 0)}">${esc(o)}</button>`; }).join("")}</div>`).join("")}
    </div>`;
  }).join("") : `<div class="ga-unavail" style="margin-bottom:14px"><span class="ga-label">No objects chosen</span>Go back a step and pick the forms you want to see more of.</div>`;
  $$<HTMLButtonElement>("[data-opt]", root!).forEach((b) => b.addEventListener("click", () => { S.opts[b.dataset.opt!] = b.dataset.val!; renderOrder(); }));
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
function go(step: number, opts: { focus?: boolean } = {}) {
  const asked = step;
  let why = "";
  if (step >= 4 && !S.captures.length) { step = Math.min(step, 3); why = `Step ${asked} opens after you take a capture in step 3.`; }
  if (step === 3 && !curWin().ok) { step = 1; why = "The chosen window has no signal. Choose another window first."; }
  if (why && S.step === step) { announce(why, "alert"); return; }
  S.step = step;
  $$<HTMLElement>("[data-step]", root!).forEach((m) => (m.hidden = Number(m.dataset.step) !== step));
  $$<HTMLButtonElement>("[data-go]", root!).forEach((b) => { if (Number(b.dataset.go) === step) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current"); });
  if (step !== 3) stopGen();
  if (step === 2) renderStyles();
  if (step === 3) requestAnimationFrame(startGen);
  if (step === 4) renderForms();
  if (step === 5) renderOrder();
  syncLabels();
  const h = $<HTMLElement>(`#gk-h${step}`, root!);
  document.title = `${step} of 5 · ${h?.dataset.stepTitle || ""} — ${BASE_TITLE.replace(/^\d of 5 · .* — /, "")}`;
  const navBtn = $<HTMLElement>(`[data-go="${step}"]`, root!);
  navBtn?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  window.scrollTo(0, 0);
  if (opts.focus !== false) focusHeading(h);
  if (why) announce(why, "alert");
}

async function loadBalance() {
  const api = (document.body.dataset.gaApiBase || "").trim();
  if (!api) return;
  try {
    const r = await fetch(api + "/v1/tokens/account", { credentials: "include" });
    if (!r.ok) return;
    const j = (await r.json()) as { balance?: number };
    if (typeof j.balance !== "number") return;
    S.balance = j.balance;
    const label = j.balance.toLocaleString("en-US") + " render tokens";
    setText("[data-balance]", label); setText("[data-balance-short]", label);
  } catch { /* signed out or API unreachable: keep the sign-in hint */ }
}

if (root) {
  wireEntries(); wireVoice(); wireGen();
  $$<HTMLButtonElement>("[data-go]", root).forEach((b) => b.addEventListener("click", () => go(Number(b.dataset.go))));
  $$<HTMLButtonElement>("[data-next]", root).forEach((b) => b.addEventListener("click", () => go(Number(b.dataset.next))));
  $("[data-nft]", root)!.addEventListener("click", () => { S.nft = !S.nft; if (S.nft && !S.sel.includes("edition")) S.sel.push("edition"); if (!S.nft) S.sel = S.sel.filter((x) => x !== "edition"); renderOrder(); });
  $("[data-download]", root)!.addEventListener("click", () => {
    const cap = S.captures[S.useCap]; if (!cap) return;
    const a = document.createElement("a"); a.href = cap.src; a.download = "generatedart-" + cap.seed + ".png"; a.click();
  });
  if (startStyle) { const w = EXAMPLE_WINDOWS.find((x) => x.id === startStyle); if (w) S.win = w.id; }
  windowsBox = rovingListbox($("[data-windows]", root)!, {
    onChoose: (o) => chooseWindow(o.dataset.win!),
    onDisabled: (o) => showNoSignal(winById(o.dataset.win!)),
  });
  renderWindows(); renderCaptures(); syncLabels();
  void loadBalance();
}
