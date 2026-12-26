/**
 * Accessible window picker (REL-206, #50). One component for import and connect.
 *
 * Markup: a fieldset with a legend and a list of native radio inputs (arrow keys move the
 * selection natively), a detail region for the selected window, two labelled range inputs
 * plus Earlier/Later buttons for trimming by keyboard or touch, a debounced role=status
 * region, and a Continue button that states why it is disabled. No role=listbox/option.
 * The trace drawing is aria-hidden; the same information is in the text summary.
 * Beside the list on a wide screen; on a narrow one the detail opens inside the chosen row.
 *
 * Window times stay in this page. The only event emitted is `window_selected` with exactly
 * `{ source_class, coverage_band }`.
 */
import type { WindowSummary } from "../../src/signals/schema";
import { durationWords, offsetWords, summarise, coverageWords } from "./window-segment";
import { selectionStats, selectionSummary, stepTrim, traceRuns, trimBounds, trimToRecipe, TRIM_STEP_S } from "./window-recipe";
import type { PickerInput, Series, WindowCandidate, WindowSelection } from "./window-types";

export interface PickerOptions {
  series?: Series;
  locale?: string;
  deviceZone?: string;
  /** A choice made earlier over the same data ("Adjust this window"): its radio is checked and its trim set. */
  initial?: WindowSelection;
  onContinue?: (r: { selection: WindowSelection; recipe: { points: number[] }; summary: WindowSummary }) => void;
  onAction?: (action: "import" | "refresh" | "reconnect") => void;
  emit?: (event: "window_selected", payload: { source_class: string; coverage_band: string | null }) => void;
  /** Debounce for the status region, ms. */
  statusDelayMs?: number;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
};

const STATE_PILL: Record<WindowCandidate["state"], string> = { ok: "Ready", partial: "Partial", stale: "Not synced", empty: "No data" };

/** Two columns from here up (ga-window-picker.css). */
const NARROW = "(max-width: 899.98px)";

/** What is absent from a connected list, by what was not allowed at the provider. */
export const MISSING = {
  exercise: ["Nights only. ", "Workouts are not listed because access to them was not allowed. To include them, connect again and allow activity and workouts."],
  sleep: ["Workouts only. ", "Nights are not listed because access to sleep was not allowed. To include them, connect again and allow sleep."],
} as const;

/** Stage statement from /make/'s data-copy-before-keep (ga_copy.yml). Not copied here. */
function beforeKeepCopy(): string {
  return document.querySelector("[data-ga-make]")?.getAttribute("data-copy-before-keep") ?? "";
}

const STATUS_SCREENS = {
  nodevice: { h: "No device on this account.", p: "This account has no wearable linked, so there is nothing to read.", action: "Import a file instead", key: "import" as const },
  empty: { h: "No nights or workouts yet.", p: "The account has no recorded nights or workouts in the period we can read. If you have just worn the device, sync its app first.", action: "Refresh list", key: "refresh" as const },
  stale: { h: "The device has not synced recently.", p: "", action: "Refresh list", key: "refresh" as const },
};

export function mountPicker(root: HTMLElement, input: PickerInput, opts: PickerOptions = {}) {
  const locale = opts.locale ?? "en-GB";
  const deviceZone = opts.deviceZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const series = opts.series;
  const delay = opts.statusDelayMs ?? 250;
  let selected: WindowCandidate | null = null;
  let sel: WindowSelection | null = null;
  let statusTimer: ReturnType<typeof setTimeout> | null = null;

  root.textContent = "";
  root.classList.add("gk-picker");

  // ---- whole-screen states: one heading, one sentence, one action ----
  if (input.status === "nodevice" || input.status === "empty" || (input.status === "stale" && !input.candidates.some((c) => c.state !== "stale" && c.state !== "empty"))) {
    const s = STATUS_SCREENS[input.status];
    const head = h("h2", { tabindex: "-1", "data-picker-heading": "" }, s.h);
    const p = h("p", {}, input.status === "stale" ? `Last sync ${input.last_sync_words ?? "is not known"}. Sync the device app, then refresh.` : s.p);
    const b = h("button", { type: "button", class: "ga-btn", "data-picker-action": s.key }, s.action);
    b.addEventListener("click", () => opts.onAction?.(s.key));
    root.append(head, p, b);
    head.focus();
    return { destroy: () => { root.textContent = ""; }, getSelection: () => null };
  }

  const head = h("h2", { tabindex: "-1", "data-picker-heading": "" }, "Choose one window.");
  const lede = h("p", { class: "gk-picker-lede" }, input.source_class === "import"
    ? "These are the nights, workouts and stretches found in your file. Choose one and trim it if you like."
    : "These are the nights and workouts this browser can see in your wearable account. Choose one, trim it if you like, and your browser reads only that window.");
  const source = h("p", { class: "gk-picker-source" }, input.source_line);
  root.append(head, lede, source);

  for (const m of input.missing ?? []) {
    const n = h("div", { class: "gk-notice", role: "note", "data-missing": m });
    const again = h("button", { type: "button", class: "ga-btn", "data-picker-action": "reconnect" }, "Connect again");
    again.addEventListener("click", () => opts.onAction?.("reconnect"));
    n.append(h("strong", {}, MISSING[m][0]), document.createTextNode(MISSING[m][1]), again);
    root.append(n);
  }
  if (input.dropped_runs) root.append(h("p", { class: "gk-picker-note" }, `${input.dropped_runs === 1 ? "One stretch" : `${input.dropped_runs} stretches`} with fewer than 8 readings ${input.dropped_runs === 1 ? "was" : "were"} left out.`));

  const layout = h("div", { class: "gk-picker-layout" });
  const fs = h("fieldset", { class: "gk-picker-list" });
  fs.append(h("legend", {}, "Choose the window"));
  const ul = h("ul", { role: "list" });
  fs.append(ul);
  const foot = h("p", { class: "gk-picker-foot" }, "Times are local to where the device was, with the zone and its offset from UTC. No measured value is shown on this page.");
  fs.append(foot);

  const groupName = `ga-window-${Math.random().toString(36).slice(2, 8)}`;
  const rows = new Map<string, HTMLElement>();
  for (const c of input.candidates) {
    const s = summarise(c, locale, deviceZone);
    const li = h("li", { class: `gk-win gk-win--${c.state}`, "data-window": c.id });
    const selectable = c.state === "ok" || c.state === "partial";
    const id = `${groupName}-${c.id}`;
    if (selectable) {
      const r = h("input", { type: "radio", name: groupName, id, value: c.id });
      r.addEventListener("change", () => {
        // On a narrow screen the detail leaves the row it was in: the row just chosen stays where it is on screen.
        const top = li.getBoundingClientRect().top;
        choose(c);
        window.scrollBy(0, li.getBoundingClientRect().top - top);
      });
      li.append(r);
    }
    const label = h(selectable ? "label" : "div", selectable ? { for: id } : { class: "gk-win-label" });
    label.append(h("span", { class: "gk-win-title" }, c.title));
    label.append(h("span", { class: "gk-win-when" }, c.timed ? `${s.date} · ${s.timeRange}` : "No times in the file"));
    label.append(h("span", { class: "gk-win-meta" }, [s.duration, s.coverage].filter(Boolean).join(" · ")));
    label.append(h("span", { class: "gk-pill" }, STATE_PILL[c.state]));
    // The full summary is part of the accessible name, in the issue's order.
    label.append(h("span", { class: "ga-sr-only" }, " " + s.sentence));
    li.append(label);
    if (!selectable && c.reason) li.append(h("p", { class: "gk-win-reason" }, c.reason));
    if (s.zoneNote && c.zone_source === "device") li.append(h("p", { class: "gk-win-zone" }, s.zoneNote));
    ul.append(li);
    rows.set(c.id, li);
  }

  const detail = h("section", { class: "gk-picker-detail", "aria-labelledby": `${groupName}-dh` });
  const dh = h("h3", { id: `${groupName}-dh` }, "Selected window");
  const dl = h("dl", {});
  const trace = h("div", { class: "gk-trace", "aria-hidden": "true" });
  const alt = h("p", { class: "gk-trace-alt" });
  detail.append(dh, dl, trace, alt);

  const trim = h("div", { class: "gk-trim", role: "group", "aria-labelledby": `${groupName}-th` });
  trim.append(h("h3", { id: `${groupName}-th` }, "Trim the window"));
  const mkRange = (which: "start" | "end") => {
    const wrap = h("div", { class: "gk-trim-end" });
    const rid = `${groupName}-${which}`;
    const lab = h("label", { for: rid }, which === "start" ? "Start of the selection" : "End of the selection");
    const range = h("input", { type: "range", id: rid, min: "0", max: "0", step: String(TRIM_STEP_S), "data-trim": which });
    const earlier = h("button", { type: "button", class: "ga-btn ga-btn--ghost", "data-trim-step": `${which}:-1` }, "Earlier");
    const later = h("button", { type: "button", class: "ga-btn ga-btn--ghost", "data-trim-step": `${which}:1` }, "Later");
    earlier.setAttribute("aria-label", `Trim ${which}: one minute earlier`);
    later.setAttribute("aria-label", `Trim ${which}: one minute later`);
    wrap.append(lab, range, earlier, later);
    return { wrap, range, earlier, later };
  };
  const rs = mkRange("start"), re = mkRange("end");
  const reset = h("button", { type: "button", class: "ga-btn ga-btn--ghost" }, "Reset trim");
  trim.append(rs.wrap, re.wrap, reset);

  // Announced from one place that never moves; the same words are shown above the button.
  const status = h("p", { role: "status", class: "gk-picker-status ga-sr-only", "aria-live": "polite" });
  const readout = h("p", { class: "gk-picker-readout", "aria-hidden": "true" });
  const cont = h("button", { type: "button", class: "ga-btn ga-btn--accent", "aria-describedby": `${groupName}-why` }, "Make the artwork");
  const why = h("p", { id: `${groupName}-why`, class: "gk-picker-why" }, "Choose a window first.");
  const after = h("p", { class: "gk-picker-after" }, ["Your browser reads this window when you continue.", beforeKeepCopy()].filter(Boolean).join(" "));
  cont.disabled = true;
  const side = h("div", { class: "gk-picker-side" });
  side.append(detail, trim, readout, cont, why, after);
  detail.hidden = true;
  trim.hidden = true;
  layout.append(fs, side);
  root.append(layout, status);
  head.focus();

  const narrow = window.matchMedia(NARROW);
  /** Beside the list, or inside the chosen row; focus stays on the control that had it. */
  function place() {
    if (!root.contains(layout)) { narrow.removeEventListener("change", place); return; }
    const host = (narrow.matches && selected && rows.get(selected.id)) || layout;
    if (side.parentElement === host) return;
    const had = document.activeElement;
    host.append(side);
    if (had instanceof HTMLElement && side.contains(had)) had.focus({ preventScroll: true });
  }
  narrow.addEventListener("change", place);

  const localTime = (t: number, off: number) =>
    new Intl.DateTimeFormat(locale, { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date((t + off) * 1000));
  const offAt = (c: WindowCandidate, t: number) => (t - c.start_s < c.end_s - t ? c.utc_offset_start_s : c.utc_offset_end_s);

  function describeSelection(): string {
    if (!selected || !sel) return "";
    const c = selected;
    const whole = sel.trim_start_s === c.start_s && sel.trim_end_s === c.end_s;
    if (!c.timed) return `Selection: the whole file · ${c.sample_count} readings`;
    const st = series ? selectionStats(series, c, sel) : null;
    const cov = st ? coverageWords(st.coverage, st.gap_seconds, st.gap_count) : coverageWords(c.coverage, c.gap_seconds_total, c.gap_count);
    return `Selection ${localTime(sel.trim_start_s, offAt(c, sel.trim_start_s))} to ${localTime(sel.trim_end_s, offAt(c, sel.trim_end_s))} · ${durationWords(sel.trim_end_s - sel.trim_start_s)} · ${cov}${whole ? " · the whole window" : ""}`;
  }

  function announce(now = false) {
    if (statusTimer) clearTimeout(statusTimer);
    readout.textContent = describeSelection();
    const run = () => { status.textContent = readout.textContent; };
    if (now) run(); else statusTimer = setTimeout(run, delay);
  }

  function syncRanges() {
    if (!selected || !sel) return;
    const c = selected;
    const span = c.end_s - c.start_s;
    for (const [r, val, which] of [[rs.range, sel.trim_start_s, "start"], [re.range, sel.trim_end_s, "end"]] as const) {
      r.max = String(span);
      r.value = String(val - c.start_s);
      const edge = which === "start" ? val - c.start_s : c.end_s - val;
      r.setAttribute("aria-valuetext", `${localTime(val, offAt(c, val))}, ${edge === 0 ? "at the edge of the window" : durationWords(edge) + (which === "start" ? " after the window start" : " before the window end")}`);
    }
    const can = (which: "start" | "end", dir: -1 | 1) => {
      if (!series || !sel || !selected) return false;
      const n = stepTrim(series, selected, sel, which, dir);
      return n.trim_start_s !== sel.trim_start_s || n.trim_end_s !== sel.trim_end_s;
    };
    rs.earlier.disabled = !can("start", -1); rs.later.disabled = !can("start", 1);
    re.earlier.disabled = !can("end", -1); re.later.disabled = !can("end", 1);
  }

  function renderDetail(c: WindowCandidate) {
    const s = summarise(c, locale, deviceZone);
    dh.textContent = `${c.title}`;
    dl.textContent = "";
    const row = (k: string, v: string) => { dl.append(h("dt", {}, k), h("dd", {}, v)); };
    if (c.timed) {
      row("Starts", `${localTime(c.start_s, c.utc_offset_start_s)} · ${offsetWords(c.utc_offset_start_s)}${c.zone ? " · " + c.zone : ""}`);
      row("Ends", `${localTime(c.end_s, c.utc_offset_end_s)} · ${offsetWords(c.utc_offset_end_s)}${c.zone ? " · " + c.zone : ""}`);
    }
    row("Duration", s.duration);
    if (s.coverage) row("Coverage", s.coverage);
    row("Signal", s.quality);
    trace.textContent = "";
    let drawn = "";
    if (series) {
      const runs = traceRuns(series, c);
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 300 60");
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("focusable", "false");
      const line = (cls: string, d: string) => {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        for (const [k, v] of Object.entries({ class: cls, d, fill: "none", stroke: "currentColor", "stroke-linecap": "round", "vector-effect": "non-scaling-stroke" })) path.setAttribute(k, v);
        svg.append(path);
      };
      const at = (x: number) => (x * 300).toFixed(2);
      // `h0`: a single reading between two gaps is a dot.
      for (const r of runs) line("gk-trace-run", "M" + r.map((p) => `${at(p.x)},${(54 - p.y * 52).toFixed(2)}`).join("L") + "h0");
      runs.slice(1).forEach((r, i) => line("gk-trace-gap", `M${at(runs[i].at(-1)!.x)},59H${at(r[0].x)}`));
      trace.append(svg);
      if (runs.length) drawn = " Drawn as a line with no scale and no numbers." + (runs.length > 1 ? " Dashed stretches on the baseline are gaps with no readings." : "");
    }
    alt.textContent = s.sentence + drawn;
    detail.hidden = false;
    trim.hidden = !c.timed || !series;
  }

  function choose(c: WindowCandidate, trimTo?: WindowSelection) {
    selected = c;
    sel = { candidate_id: c.id, trim_start_s: c.start_s, trim_end_s: c.end_s };
    if (trimTo && series && c.timed) {
      const b = trimBounds(series, c, trimTo.trim_start_s, trimTo.trim_end_s);
      sel = { ...sel, trim_start_s: b.start, trim_end_s: b.end };
    }
    renderDetail(c);
    place();
    syncRanges();
    cont.disabled = false;
    why.textContent = "";
    announce(true);
  }

  const onRange = (which: "start" | "end") => () => {
    if (!selected || !sel || !series) return;
    const c = selected;
    const raw = c.start_s + Number((which === "start" ? rs : re).range.value);
    const b = trimBounds(series, c, which === "start" ? raw : sel.trim_start_s, which === "end" ? raw : sel.trim_end_s);
    sel = { ...sel, trim_start_s: b.start, trim_end_s: b.end };
    syncRanges();
    announce();
  };
  rs.range.addEventListener("input", onRange("start"));
  re.range.addEventListener("input", onRange("end"));
  for (const [btn, which, dir] of [[rs.earlier, "start", -1], [rs.later, "start", 1], [re.earlier, "end", -1], [re.later, "end", 1]] as const) {
    btn.addEventListener("click", () => {
      if (!selected || !sel || !series) return;
      sel = stepTrim(series, selected, sel, which, dir);
      syncRanges();
      announce();
    });
  }
  reset.addEventListener("click", () => { if (selected) choose(selected); });

  cont.addEventListener("click", () => {
    if (!selected || !sel) { why.textContent = "Choose a window first."; return; }
    if (!series) { opts.onContinue?.({ selection: sel, recipe: { points: [] }, summary: { source_class: input.source_class, kind: selected.signal_kind, duration_band: null, coverage_band: selected.coverage_band } }); return; }
    const recipe = trimToRecipe(series, selected, sel);
    const summary = selectionSummary(series, selected, sel);
    opts.emit?.("window_selected", { source_class: summary.source_class, coverage_band: summary.coverage_band });
    opts.onContinue?.({ selection: sel, recipe, summary });
  });

  // Nothing is preselected: Continue stays disabled, with its reason, until the person chooses.
  // The one exception is their own earlier choice, handed back by the caller.
  const again = opts.initial && input.candidates.find((c) => c.id === opts.initial!.candidate_id && (c.state === "ok" || c.state === "partial"));
  if (again) {
    fs.querySelectorAll<HTMLInputElement>("input[type=radio]").forEach((r) => { r.checked = r.value === again.id; });
    choose(again, opts.initial);
  }

  return {
    destroy() { if (statusTimer) clearTimeout(statusTimer); narrow.removeEventListener("change", place); root.textContent = ""; },
    getSelection: () => sel,
  };
}
