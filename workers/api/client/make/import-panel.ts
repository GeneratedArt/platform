/**
 * Import panel (REL-208, #51): drop zone, stated limit, progress with Cancel, column chooser,
 * recoverable errors. Hands a `Series` to the REL-206 window picker.
 *
 * Every failure returns to a usable import state with one alert naming the problem and one
 * next action; the "Reading" text never stays on screen. The file name is shown on this page
 * only; it is never sent, logged or put in an event. Error reports carry a code and a row number.
 */
import type { ColumnInfo } from "../import/engine";
import type { ImportClient, ReadMessage, ScanMessage } from "../import/client";
import { ImportError, isPhone, limitFor, limitSentence, precheck, kindOf, mbText, type ImportErrorCode, type FileKind } from "../import/limits";
import { fromColumnsSliced } from "./window-segment";
import type { Series } from "./window-types";

export interface ImportPanelOptions {
  client: ImportClient;
  phone: boolean;
  deviceZone?: string;
  /** Called with the parsed series and the source line for the picker. */
  onSeries: (series: Series, sourceLine: string) => void;
  /** Error sink (REL-604a / clientErrors): code and row only. */
  reportError?: (code: ImportErrorCode, row?: number) => void;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
};

interface ErrorCopy { title: string; body: string; tries: string[]; columns?: boolean }

export function errorCopy(code: ImportErrorCode, phone: boolean, kind?: FileKind | null): ErrorCopy {
  const limit = mbText(limitFor(kind === "json" ? "json" : "csv", phone));
  switch (code) {
    case "too_large":
      return { title: "This file is larger than the limit.", body: `The limit for this kind of file on this ${phone ? "phone" : "computer"} is ${limit}. The file was refused before any reading started, so nothing was read.`, tries: ["Export a shorter date range, or a single night or workout.", phone ? "Use a computer: the limit there is higher." : "Save the readings you need as CSV, which has the highest limit."] };
    case "too_many_rows":
      return { title: "This file has too many rows.", body: `We stop at ${phone ? "1 million rows on a phone" : "5 million rows"} so this tab stays responsive. Nothing was kept.`, tries: ["Export a shorter date range.", ...(phone ? ["Use a computer: the limit there is higher."] : [])] };
    case "unsupported_type":
      return { title: "We cannot read this kind of file.", body: "Accepted files are .csv, .json, .gpx and .tcx.", tries: ["Export the data again as CSV.", "Choose a different file."] };
    case "health_export_unsupported":
      return { title: "Health app exports are not supported yet.", body: "An archive (.zip) or a Health app export.xml cannot be read here yet. Nothing was read or uploaded.", tries: ["If your app can export one workout or one night as CSV, GPX or TCX, import that file."] };
    case "not_csv":
    case "not_xml":
    case "not_json":
      return { title: "We could not read this file.", body: "It does not look like a CSV, JSON, GPX or TCX file, or it is damaged. Nothing was kept and nothing was uploaded.", tries: ["Export the file again from the app that made it, then import the new copy.", "If it is a spreadsheet, save it as CSV first.", "Choose a different file."] };
    case "csv_unterminated_quote":
      return { title: "A quoted field in this file never ends.", body: "A quote mark opens a field and the file ends before it closes. Nothing was kept.", tries: ["Export the file again from the app that made it.", "Choose a different file."] };
    case "no_numeric_column":
      return { title: "No usable signal in this file.", body: "The file was read to the end, but we did not find a column with at least eight numbers to draw from. Nothing was kept.", tries: ["Check that the export includes heart rate or another measured value, then export it again."], columns: true };
    case "constant_column":
      return { title: "This column never changes.", body: "Every reading in the chosen column is the same, so there is nothing to draw from.", tries: ["Choose another column, or another file."], columns: true };
    case "no_track_points":
      return { title: "No track points in this file.", body: "The workout file has no points with a time, so there is nothing to draw from.", tries: ["Export the workout again with heart rate included."] };
    case "worker_failed":
      return { title: "Reading stopped unexpectedly.", body: "The part of the page that reads files stopped. Nothing was kept.", tries: ["Try the same file again.", "Close other tabs to free memory, then try again."] };
    case "cancelled":
    default:
      return { title: "Import cancelled.", body: "Nothing was read or kept.", tries: [] };
  }
}

/** Fixed kind vocabulary: a column name is never stored, only one of these. */
export function kindForColumn(name: string): { kind: string; unit: string } {
  if (/heart|hr\b|bpm|pulse/i.test(name)) return { kind: "heart_rate", unit: "count/min" };
  if (/cadence|\bcad\b/i.test(name)) return { kind: "cadence", unit: "count/min" };
  if (/step/i.test(name)) return { kind: "steps", unit: "count" };
  return { kind: "value", unit: "unknown" };
}

/** Device hints for the phone test; DOM only, so it lives here rather than in limits.ts (shared with the worker). */
export function readDeviceHints(): { coarsePointer: boolean; viewportWidth: number; deviceMemory?: number } {
  return {
    coarsePointer: !!window.matchMedia?.("(pointer: coarse)").matches,
    viewportWidth: window.innerWidth,
    deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
  };
}

export const phoneFromDevice = () => isPhone(readDeviceHints());

/** Stage statement from /make/'s data-copy-before-keep (ga_copy.yml). Not copied here. */
function beforeKeepCopy(): string {
  return document.querySelector("[data-ga-make]")?.getAttribute("data-copy-before-keep") ?? "";
}

export function mountImportPanel(root: HTMLElement, opts: ImportPanelOptions) {
  const deviceZone = opts.deviceZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  root.textContent = "";
  root.classList.add("gk-import");
  const head = h("h2", { tabindex: "-1", "data-import-heading": "" }, "Import a file.");
  const lede = h("p", {}, "Choose an export from your device or app. It is read in this browser. If the file holds more than one night or workout, you choose one on the next step.");
  const body = h("div", { class: "gk-import-body" });
  const statusEl = h("p", { role: "status", "aria-live": "polite", class: "gk-import-status" });
  const alertEl = h("div", { role: "alert", class: "gk-import-alert" });
  const aside = h("dl", { class: "gk-import-accepted" });
  const acc = (k: string, v: string) => aside.append(h("dt", {}, k), h("dd", {}, v));
  acc(".csv", "A time column and at least one column of numbers. Quoted fields are fine.");
  acc(".json", "A list of time and value pairs.");
  acc(".tcx .gpx", "Workout files. We read heart rate and time only; route and location are ignored.");
  acc("Size limit", limitSentence(opts.phone));
  acc("Read where", "In this browser, in the background.");
  const truth = h("p", { class: "gk-import-true" }, beforeKeepCopy());
  root.append(head, lede, body, statusEl, alertEl, aside, truth);

  let file: File | null = null;
  let scan: ScanMessage | null = null;
  const focusHead = () => head.focus();

  function showDefault(message = "") {
    body.textContent = "";
    file = null;
    scan = null;
    const zone = h("div", { class: "gk-drop", "data-drop": "" });
    const input = h("input", { type: "file", id: "gk-import-file", accept: ".csv,.json,.gpx,.tcx,text/csv,application/json", class: "gk-file" });
    const label = h("label", { for: "gk-import-file", class: "ga-btn ga-btn--primary gk-file-label" }, opts.phone ? "Choose a file from this phone" : "Choose a file");
    zone.append(h("p", {}, opts.phone ? "" : "Drop a file here, or"), input, label);
    input.addEventListener("change", () => { if (input.files?.[0]) start(input.files[0]); });
    zone.addEventListener("dragover", (e) => { e.preventDefault(); });
    zone.addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) start(f); });
    body.append(zone);
    statusEl.textContent = message;
    return input;
  }

  function showError(code: ImportErrorCode, row?: number) {
    opts.reportError?.(code, row);
    const copy = errorCopy(code, opts.phone, file ? (kindOf(file.name) as FileKind | null) : null);
    const hadColumns = !!scan && copy.columns;
    const input = showDefault("");
    alertEl.textContent = "";
    alertEl.append(h("strong", {}, copy.title + " "), document.createTextNode(copy.body + (row !== undefined ? ` (row ${row + 1})` : "")));
    if (copy.tries.length) {
      const ul = h("ul", { class: "gk-import-tries", "aria-label": "What to try" });
      for (const t of copy.tries) ul.append(h("li", {}, t));
      alertEl.append(ul);
    }
    const again = h("button", { type: "button", class: "ga-btn ga-btn--primary" }, "Choose another file");
    again.addEventListener("click", () => input.click());
    alertEl.append(again);
    if (hadColumns && scan) {
      const keep = scan;
      const keepFile = file;
      const own = h("button", { type: "button", class: "ga-btn" }, "Choose the column yourself");
      own.addEventListener("click", () => { file = keepFile; scan = keep; alertEl.textContent = ""; showColumns(); });
      alertEl.append(own);
    }
    focusHead();
  }

  function showProgress(f: File) {
    body.textContent = "";
    alertEl.textContent = "";
    const box = h("div", { class: "gk-import-progress" });
    box.append(h("p", { class: "gk-import-name" }, `${f.name} · ${mbText(f.size)} · read in this browser`));
    const bar = h("progress", { max: "100", value: "0", "aria-label": "Reading the file" });
    const pct = h("p", { class: "gk-import-pct" }, "0%");
    const rows = h("p", { class: "gk-import-rows" }, "");
    const cancel = h("button", { type: "button", class: "ga-btn", "data-import-cancel": "" }, "Cancel");
    box.append(bar, pct, rows, h("p", {}, "Reading in the background. You can keep using this page."), cancel, h("p", { class: "gk-import-small" }, "Cancelling discards what has been read. Nothing is kept and nothing is uploaded."));
    body.append(box);
    cancel.addEventListener("click", () => {
      opts.client.cancel();
      const input = showDefault("Import cancelled. Nothing was read or kept.");
      input.focus();
    });
    let lastAnnounce = 0;
    return (bytes: number, total: number, r: number) => {
      const p = total ? Math.min(100, Math.round((bytes / total) * 100)) : 0;
      bar.value = p;
      pct.textContent = `${p}%`;
      rows.textContent = `${r.toLocaleString("en-GB")} rows read`;
      const now = Date.now();
      if (now - lastAnnounce > 2000) { lastAnnounce = now; statusEl.textContent = `Reading the file: ${p}%`; }
    };
  }

  async function start(f: File) {
    alertEl.textContent = "";
    file = f;
    try {
      precheck(f.name, f.size, opts.phone); // type and size before any reading
    } catch (e) {
      showError(e instanceof ImportError ? e.code : "worker_failed");
      return;
    }
    const tick = showProgress(f);
    try {
      scan = await opts.client.scan(f, opts.phone, (p) => tick(p.bytes, p.total, p.rows));
    } catch (e) {
      const code = e instanceof ImportError ? e.code : "worker_failed";
      if (code !== "cancelled") showError(code, e instanceof ImportError ? e.row : undefined);
      return;
    }
    const valueCols = scan.columns.filter((c) => !c.isTime && c.numericCount >= 8);
    if (valueCols.length === 1 && scan.suggestedTime !== null && scan.columns.filter((c) => c.isTime).length <= 1) await read(scan.suggestedValue ?? valueCols[0].index, scan.suggestedTime);
    else showColumns();
  }

  function showColumns() {
    if (!scan || !file) return;
    const s = scan;
    body.textContent = "";
    statusEl.textContent = "";
    const form = h("form", { class: "gk-columns" });
    form.append(h("h3", {}, "Which column holds the signal?"));
    form.append(h("p", {}, "This file has more than one column we could draw from. Choose the time column and the signal column. No values are shown here, only what each column looks like."));
    const timeCols = s.columns.filter((c) => c.isTime);
    let timeSel: HTMLSelectElement | null = null;
    if (timeCols.length) {
      const tid = "gk-time-col";
      form.append(h("label", { for: tid }, "Time column"));
      timeSel = h("select", { id: tid });
      for (const c of timeCols) { const o = h("option", { value: String(c.index) }, `${c.name} · ${c.looksLike}`); if (c.index === s.suggestedTime) o.selected = true; timeSel.append(o); }
      timeSel.append(h("option", { value: "" }, "None: draw in row order"));
      form.append(timeSel);
    } else form.append(h("p", {}, "No time column was found, so the readings are drawn in row order."));
    const fs = h("fieldset", {});
    fs.append(h("legend", {}, "Signal column"));
    const usable = (c: ColumnInfo) => !c.isTime && c.numericCount >= 8 && c.varies;
    for (const c of s.columns.filter((c) => !c.isTime)) {
      const id = `gk-col-${c.index}`;
      const row = h("div", { class: "gk-col" });
      const r = h("input", { type: "radio", name: "gk-col", id, value: String(c.index) });
      if (!usable(c)) r.disabled = true;
      if (c.index === s.suggestedValue) r.checked = true;
      const l = h("label", { for: id });
      l.append(h("span", { class: "gk-col-name" }, c.name));
      if (c.index === s.suggestedValue) l.append(h("span", { class: "gk-pill" }, "Suggested"));
      l.append(h("span", { class: "gk-col-desc" }, `${c.looksLike}. ${c.numericCount.toLocaleString("en-GB")} numbers.`));
      row.append(r, l);
      fs.append(row);
    }
    form.append(fs);
    const use = h("button", { type: "submit", class: "ga-btn ga-btn--primary" }, "Use this column");
    const other = h("button", { type: "button", class: "ga-btn" }, "Choose a different file");
    other.addEventListener("click", () => showDefault("").focus());
    form.append(use, other);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = form.querySelector<HTMLInputElement>('input[name="gk-col"]:checked');
      if (!v) { alertEl.textContent = "Choose a signal column."; return; }
      void read(Number(v.value), timeSel && timeSel.value !== "" ? Number(timeSel.value) : null);
    });
    body.append(form);
    focusHead();
  }

  async function read(valueCol: number, timeCol: number | null) {
    if (!file || !scan) return;
    const f = file;
    const colName = scan.columns[valueCol]?.name ?? "";
    const tick = showProgress(f);
    let r: ReadMessage;
    try {
      r = await opts.client.read(f, valueCol, timeCol, (p) => tick(p.bytes, p.total, p.rows));
    } catch (e) {
      const code = e instanceof ImportError ? e.code : "worker_failed";
      if (code !== "cancelled") showError(code, e instanceof ImportError ? e.row : undefined);
      return;
    }
    const { kind, unit } = kindForColumn(colName);
    // Built in slices with yields between them (REL-603 #96): one pass over two million readings
    // was a 235–373 ms task at 4× CPU.
    const series = await fromColumnsSliced(r, { kind, unit, source_class: "import", deviceZone });
    // Yield between building the series and drawing the picker so neither shares one long task.
    await new Promise((res) => setTimeout(res, 0));
    body.textContent = "";
    statusEl.textContent = `Read ${r.n.toLocaleString("en-GB")} readings${r.skipped ? `; ${r.skipped.toLocaleString("en-GB")} rows without a usable value or time were skipped` : ""}.`;
    opts.onSeries(series, `${f.name} · read in this browser`);
  }

  showDefault("");
  return {
    /** Start an import programmatically (tests, drag-and-drop from elsewhere). */
    importFile: (f: File) => start(f),
    destroy() { opts.client.cancel(); root.textContent = ""; },
  };
}
