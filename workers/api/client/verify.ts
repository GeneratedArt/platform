/**
 * /verify/ (REL-508 #86), client side (Session 05). Design B5 screen 6
 * `certificate` on S07's registry (#219):
 *   GET  /v1/certificates/status   {issuing}
 *   POST /v1/certificates/lookup   {id} → valid | revoked | example | 404 | 429
 * The number travels in the POST body only: never in the address bar, a
 * link, storage or analytics. One outcome at a time; the heading takes focus
 * and the outcome is said once through the layout's live region.
 */
import { consumerFetch, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import {
  EMPTY_ERROR, EXAMPLE_ROWS, EXAMPLE_TITLE, LIMIT_REASON, NOT_OPEN_REASON, UNTITLED,
  announcement, copyOf, foundRows, normaliseId, outcomeOf, type Outcome,
} from "./verify/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const TONE = { ok: "ga-notice--ok", warn: "ga-notice--warn", err: "ga-notice--err", info: "" } as const;

function main(root: HTMLElement) {
  const h = $("ga-vf-h")!, lede = $("ga-vf-lede")!;
  const form = $<HTMLFormElement>("ga-vf-form")!, input = $<HTMLInputElement>("ga-vf-id")!, err = $("ga-vf-id-err")!;
  const check = $<HTMLButtonElement>("ga-vf-check")!, reason = $("ga-vf-check-r")!;
  const result = $("ga-vf-result")!, card = $("ga-vf-card")!;
  const again = $("ga-vf-again-p")!, problem = $("ga-vf-problem")!;
  let issuing: boolean | null = null;
  let busy = false;
  let lockedUntil = 0;

  function fieldError(msg: string | null) {
    err.hidden = !msg;
    err.textContent = msg ?? "";
    if (msg) { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", "ga-vf-id-err ga-vf-id-help"); }
    else { input.removeAttribute("aria-invalid"); input.setAttribute("aria-describedby", "ga-vf-id-help"); }
  }

  /** The check button stays focusable with its reason beside it (aria-disabled, not disabled). */
  function gate(off: string | null) {
    if (off) { check.setAttribute("aria-disabled", "true"); reason.textContent = off; }
    else { check.removeAttribute("aria-disabled"); reason.textContent = ""; }
    input.disabled = off === NOT_OPEN_REASON;
  }

  function rows(dl: HTMLElement, list: Array<[string, string]>) {
    dl.textContent = "";
    for (const [k, v] of list) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.append(dt, dd); }
  }

  function show(o: Outcome | { kind: "default" }, focus: "heading" | "none" = "heading") {
    root.dataset.state = o.kind;
    const c = copyOf(o);
    h.textContent = c.heading;
    lede.textContent = c.lede;
    result.hidden = !c.box;
    if (c.box) {
      result.className = `ga-notice ${TONE[c.tone ?? "info"]}`.trim();
      // notfound and failures are alerts in the design; a found result is a status
      result.setAttribute("role", o.kind === "found" || o.kind === "example" ? "status" : "alert");
      $("ga-vf-label")!.textContent = c.label ?? "";
      $("ga-vf-box")!.textContent = c.box;
    }
    card.hidden = !(o.kind === "found" || o.kind === "example");
    if (o.kind === "found") {
      card.removeAttribute("data-label"); card.classList.remove("ga-example");
      $("ga-vf-title")!.textContent = o.cert.title || UNTITLED;
      rows($("ga-vf-rows")!, foundRows(o.cert));
    } else if (o.kind === "example") {
      card.classList.add("ga-example"); card.setAttribute("data-label", "Example · not a certificate");
      $("ga-vf-title")!.textContent = EXAMPLE_TITLE;
      rows($("ga-vf-rows")!, EXAMPLE_ROWS);
    }
    $("ga-vf-example")!.hidden = o.kind === "found" || o.kind === "example";
    const done = o.kind === "found" || o.kind === "example" || o.kind === "revoked";
    form.hidden = done;
    again.hidden = !done;
    problem.hidden = o.kind !== "notfound" && o.kind !== "revoked";
    gate(o.kind === "notissued" ? NOT_OPEN_REASON : Date.now() < lockedUntil ? LIMIT_REASON : null);
    if (o.kind !== "default") announce(announcement(o), o.kind === "notfound" || o.kind === "failed" || o.kind === "limited" ? "alert" : "status");
    if (focus === "heading") focusHeading(h);
  }

  async function lookup(e: Event) {
    e.preventDefault();
    if (busy || check.getAttribute("aria-disabled") === "true") return;
    const typed = input.value.trim();
    if (!typed) { fieldError(EMPTY_ERROR); input.focus(); return; }
    fieldError(null);
    const id = normaliseId(typed);
    busy = true;
    check.setAttribute("aria-busy", "true");
    let status = 0, body: unknown = null, code = "";
    try {
      const r = await consumerFetch("/v1/certificates/lookup", { method: "POST", body: { id } });
      status = r.status; body = await r.json().catch(() => null);
    } catch (x) {
      if (x instanceof ApiError) { status = x.status; body = x.detail; code = x.code; }
    } finally { busy = false; check.removeAttribute("aria-busy"); }
    const o = outcomeOf(status, body, id, issuing);
    if (o.kind === "limited") {
      lockedUntil = o.resetAt ? o.resetAt * 1000 : Date.now() + 600_000;
      setTimeout(() => { if (Date.now() >= lockedUntil && root.dataset.state === "limited") gate(null); }, Math.max(0, lockedUntil - Date.now()) + 50);
    }
    if (o.kind === "failed" && code === "timeout") (o as { offline: boolean }).offline = false;
    if (o.kind === "notfound") input.value = id;
    show(o);
  }

  form.addEventListener("submit", lookup);
  input.addEventListener("input", () => { if (!err.hidden && input.value.trim()) fieldError(null); });
  $("ga-vf-again")!.addEventListener("click", () => { input.value = ""; show({ kind: "default" }, "none"); input.focus(); });

  // The registry state decides whether a lookup is offered at all.
  (async () => {
    try {
      const r = await consumerFetch("/v1/certificates/status");
      const j = (await r.json()) as { issuing?: unknown };
      issuing = typeof j.issuing === "boolean" ? j.issuing : null;
    } catch { issuing = null; }
    if (issuing === false && root.dataset.state === "default") show({ kind: "notissued" }, "none");
  })();
}

const root = document.getElementById("ga-verify");
if (root) main(root);
