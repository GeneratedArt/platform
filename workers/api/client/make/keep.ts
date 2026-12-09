/**
 * Keep on /make/ (REL-306 #52, step 03): the save-progress, failed and
 * offline view. Mounted by the /make/ shell next to its Keep button with
 * the chosen capture; the shell owns the consent prompt and passes it in.
 *
 *   POST /v1/pieces  (REL-305 #46) Idempotency-Key: one per capture, held in
 *   this tab until the piece is kept, so Retry and a reload never keep twice.
 *
 * The list of four steps has a written state each; one role="status" region
 * says what happened. On success the IndexedDB draft is cleared and the
 * piece page opens (it is the kept confirmation).
 */
import { consumerFetch, ApiError } from "../lib/consumerApi";
import { announce } from "../lib/a11y";
import { clearLocalDraft } from "../consumer/draft-store";
import {
  EXAMPLE_GUARD, OFFLINE, STEP_LABELS, STEP_WORDS, forgetKey, keepBody, keepFailure, keyFor,
  type KeepInput, type KeepState, type StepState, KeepInputError,
} from "./keep-model";

export interface KeepHooks {
  /** Record (or confirm) make_artwork and keep_recipe; false when the visitor did not agree. */
  ensureConsent?: () => Promise<boolean>;
  /** The consent control to return focus to after a 403. */
  consentControl?: () => HTMLElement | null;
  /** Where to go once kept; default: the piece page. */
  onKept?: (pieceId: string) => void;
  /** Sign-in target; default: /account/?next=/make/ */
  signInHref?: string;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

export interface KeepView { start(): Promise<KeepState>; readonly state: KeepState; destroy(): void }

const imageSize = (src: string) => new Promise<{ width: number; height: number }>((ok, no) => {
  const img = new Image();
  img.onload = () => ok({ width: img.naturalWidth, height: img.naturalHeight });
  img.onerror = () => no(new KeepInputError("preview"));
  img.src = src;
});

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

export function mountKeep(container: HTMLElement, input: KeepInput, hooks: KeepHooks = {}): KeepView {
  const store = hooks.storage !== undefined ? hooks.storage : (() => { try { return sessionStorage; } catch { return null; } })();
  let state: KeepState = { kind: "idle" };
  let busy = false;
  let key = keyFor(store, input.capture.capture_id, () => crypto.randomUUID());

  const box = el("section", { class: "ga-keep", "aria-labelledby": "ga-keep-h", "data-keep": "idle" });
  const h = el("h3", { id: "ga-keep-h", class: "ga-label", tabindex: "-1" }, "Keeping your piece");
  const ol = el("ol", { class: "ga-keep-steps" });
  const items = STEP_LABELS.map((label) => {
    const li = el("li");
    const name = el("span", {}, label);
    const st = el("span", { class: "ga-keep-state" });
    li.append(name, document.createTextNode(" · "), st);
    ol.append(li);
    return st;
  });
  const status = el("p", { id: "ga-keep-status", role: "status", "aria-live": "polite", class: "ga-keep-status" });
  const actions = el("p", { class: "ga-row ga-keep-actions" });
  const retry = el("button", { type: "button", class: "ga-btn ga-btn--ink", id: "ga-keep-retry", hidden: "" }, "Keep it again");
  const signIn = el("a", { class: "ga-btn", id: "ga-keep-signin", href: hooks.signInHref ?? "/account/?next=/make/", hidden: "" }, "Sign in again");
  actions.append(retry, signIn);
  box.append(h, ol, status, actions);
  container.replaceChildren(box);

  const steps = (s: StepState[]) => s.forEach((x, i) => { items[i].textContent = STEP_WORDS[x]; items[i].dataset.state = x; });
  steps(["waiting", "waiting", "waiting", "waiting"]);

  function show(s: KeepState, focus = true) {
    state = s;
    box.dataset.keep = s.kind;
    retry.hidden = !((s.kind === "failed" && s.retry) || s.kind === "offline");
    signIn.hidden = !(s.kind === "failed" && s.signIn);
    if (s.kind === "saving") { status.textContent = "Keeping your piece…"; return; }
    if (s.kind === "kept") {
      steps(["done", "done", "done", "done"]);
      status.textContent = s.sample ? "Kept as an example. It is in your library and cannot be ordered." : "Kept. Opening your piece.";
      announce(status.textContent);
      return;
    }
    if (s.kind === "offline" || s.kind === "failed") {
      status.textContent = s.message;
      announce(s.message, s.kind === "failed" ? "alert" : "status");
      if (!focus) return;
      if (s.kind === "failed" && s.consent && hooks.consentControl?.()) { hooks.consentControl()!.focus(); return; }
      if (!retry.hidden) retry.focus();
      else if (!signIn.hidden) signIn.focus();
      else h.focus();
    }
  }

  async function start(): Promise<KeepState> {
    if (busy) return state;
    if (input.capture.is_example || input.capture.source_class === "sample") { show({ kind: "failed", retry: false, message: EXAMPLE_GUARD }); return state; }
    busy = true;
    retry.hidden = true;
    try {
      steps(["working", "waiting", "waiting", "waiting"]);
      show({ kind: "saving" });
      if (hooks.ensureConsent && !(await hooks.ensureConsent())) {
        steps(["not_done", "waiting", "waiting", "waiting"]);
        show(keepFailure(403, "consent_required"));
        return state;
      }
      steps(["done", "working", "working", "working"]);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        steps(["done", "not_done", "not_done", "not_done"]);
        show({ kind: "offline", message: OFFLINE });
        return state;
      }
      let body;
      try { body = keepBody(input, await imageSize(input.capture.src)); }
      catch (e) {
        steps(["done", "not_done", "not_done", "not_done"]);
        show(e instanceof KeepInputError && e.code === "example" ? { kind: "failed", retry: false, message: EXAMPLE_GUARD } : keepFailure(400, "invalid_body"));
        return state;
      }
      try {
        const r = await consumerFetch("/v1/pieces", { method: "POST", body, headers: { "Idempotency-Key": key }, timeoutMs: 60_000 });
        const j = (await r.json()) as { piece: { id: string; is_sample?: boolean } };
        forgetKey(store, input.capture.capture_id);
        try { await clearLocalDraft(); } catch { /* nothing stored */ }
        show({ kind: "kept", pieceId: j.piece.id, sample: !!j.piece.is_sample });
        (hooks.onKept ?? ((id: string) => location.assign(`/pieces/view/?id=${encodeURIComponent(id)}`)))(j.piece.id);
      } catch (e) {
        const a = e instanceof ApiError ? e : new ApiError("offline", 0, "offline");
        steps(["done", "not_done", "not_done", "not_done"]);
        // consumerFetch reports any transport failure as "offline"; only a browser that says so is offline.
        const dropped = a.kind === "timeout" || (a.kind === "offline" && navigator.onLine !== false);
        const s = dropped ? keepFailure(0, "dropped") : keepFailure(a.status, a.code, a.retryAfter);
        if (s.kind === "failed" && s.newKey) { forgetKey(store, input.capture.capture_id); key = keyFor(store, input.capture.capture_id, () => crypto.randomUUID()); }
        show(s);
      }
      return state;
    } finally { busy = false; }
  }

  retry.addEventListener("click", () => void start());
  const online = () => { if (state.kind === "offline") status.textContent = "You are back online. Keep it again to save the piece."; };
  addEventListener("online", online);

  return { start, get state() { return state; }, destroy() { removeEventListener("online", online); container.replaceChildren(); } };
}
