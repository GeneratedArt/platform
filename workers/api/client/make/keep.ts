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
  EXAMPLE_GUARD, OFFLINE, OFFLINE_UNSURE, STEP_LABELS, STEP_WORDS, forgetKey, isUnanswered, keepBody, keepFailure, keepHeading, keyFor, markUnanswered,
  type KeepInput, type KeepState, type StepState, KeepInputError,
} from "./keep-model";

export interface KeepHooks {
  /** Record (or confirm) make_artwork and keep_recipe; false when a box is not ticked, a state when something else stopped it. */
  ensureConsent?: () => Promise<boolean | KeepState>;
  /** After consent: true when there is a member to keep the piece for (it may ask for an emailed code first), false when the visitor went back. */
  signIn?: () => Promise<boolean>;
  /** The visitor signed in to keep this piece: the last message says so. */
  signedIn?: () => boolean;
  /** Right before the piece is sent: from here on, something made from the data has left the browser. */
  onSend?: () => void;
  /** "Sign in" was pressed after a refusal. */
  onSignIn?: () => void;
  /** The consent control to return focus to after a 403. */
  consentControl?: () => HTMLElement | null;
  /** Where to go once kept; default: the piece page. */
  onKept?: (pieceId: string) => void;
  /** Sign-in target, read when it is shown, so it can carry the draft (?d=…#step-3); default: /account/?return_to=/make/ */
  signInHref?: string | (() => string);
  /**
   * Owner binding for stored keys (#243 contract §2, `bindKeepKeys` in
   * client/consumer/keep-scope.ts): awaited right before the key is read, so a
   * change of member, a sign-out or "Clear this device" forgets every key first.
   */
  bindKeys?: () => Promise<void>;
  /** "Keep it again" was pressed; `again` runs it. Default: run it at once. */
  onRetry?: (again: () => Promise<KeepState>) => void;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

const SIGN_IN = "/account/?return_to=%2Fmake%2F";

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
  // One key per capture (#243 contract §2): S03's random capture_id names it, never the data.
  const identity = input.capture.capture_id;
  let key = "";

  const box = el("section", { class: "ga-keep", "aria-labelledby": "ga-keep-h", "data-keep": "idle" });
  const h = el("h3", { id: "ga-keep-h", class: "ga-h3", tabindex: "-1" }, "Keeping your piece");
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
  const retry = el("button", { type: "button", class: "ga-btn ga-btn--accent", id: "ga-keep-retry", hidden: "" }, "Keep it again");
  const signIn = el("a", { class: "ga-btn", id: "ga-keep-signin", href: SIGN_IN, hidden: "" }, "Sign in");
  actions.append(retry, signIn);
  // The reason comes before the list, so on a phone it is on screen with the heading.
  box.append(h, status, ol, actions);
  signIn.addEventListener("click", () => hooks.onSignIn?.());
  container.replaceChildren(box);

  const steps = (s: StepState[]) => s.forEach((x, i) => { items[i].textContent = STEP_WORDS[x]; items[i].dataset.state = x; });
  steps(["waiting", "waiting", "waiting", "waiting"]);

  function show(s: KeepState, focus = true) {
    // An earlier send may have kept the piece, whatever stopped this one.
    if ((s.kind === "failed" || s.kind === "offline") && isUnanswered(store, identity)) s = { ...s, unsure: true, ...(s.kind === "offline" ? { message: OFFLINE_UNSURE } : {}) };
    if ("unsure" in s && s.unsure) steps([items[0].dataset.state as StepState, "unknown", "unknown", "unknown"]);
    state = s;
    box.dataset.keep = s.kind;
    h.textContent = keepHeading(s);
    status.className = `ga-keep-status ga-notice${s.kind === "failed" ? " ga-notice--err" : s.kind === "offline" ? " ga-notice--warn" : s.kind === "kept" ? " ga-notice--ok" : ""}`;
    retry.hidden = !((s.kind === "failed" && s.retry) || s.kind === "offline");
    signIn.hidden = !(s.kind === "failed" && s.signIn);
    signIn.classList.toggle("ga-btn--accent", retry.hidden); // the main action unless "Keep it again" is offered too
    if (!signIn.hidden) signIn.href = (typeof hooks.signInHref === "function" ? hooks.signInHref() : hooks.signInHref) ?? SIGN_IN;
    if (s.kind === "saving") { status.textContent = "Keeping your piece…"; return; }
    if (s.kind === "kept") {
      steps(["done", "done", "done", "done"]);
      status.textContent = s.sample ? "Kept as an example. It is in your library and cannot be ordered." : `${hooks.signedIn?.() ? "Signed in. Your piece is kept." : "Kept."} Opening your piece.`;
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
      // The reason and the control are under the heading: with it at the top, they are on screen too.
      h.scrollIntoView({ block: "start" });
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
      const agreed = hooks.ensureConsent ? await hooks.ensureConsent() : true;
      if (agreed !== true) {
        steps(["not_done", "waiting", "waiting", "waiting"]);
        show(agreed || keepFailure(403, "consent_required"));
        return state;
      }
      steps(["done", "working", "working", "working"]);
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        steps(["done", "not_done", "not_done", "not_done"]);
        show({ kind: "offline", message: OFFLINE });
        return state;
      }
      if (hooks.signIn) {
        box.hidden = true;
        const ready = await hooks.signIn();
        box.hidden = false;
        if (!ready) { state = { kind: "idle" }; container.replaceChildren(); return state; }
        if (hooks.signedIn?.()) h.focus(); // the code field that had focus is gone
      }
      try { await hooks.bindKeys?.(); } catch { /* binding is best effort; the server scopes keys per account */ }
      key = keyFor(store, identity, () => crypto.randomUUID());
      let body;
      try { body = keepBody(input, await imageSize(input.capture.src)); }
      catch (e) {
        steps(["done", "not_done", "not_done", "not_done"]);
        show(e instanceof KeepInputError && e.code === "example" ? { kind: "failed", retry: false, message: EXAMPLE_GUARD } : keepFailure(400, e instanceof KeepInputError && e.code === "engine" ? "unsupported_engine" : "invalid_body"));
        return state;
      }
      hooks.onSend?.();
      try {
        const r = await consumerFetch("/v1/pieces", { method: "POST", body, headers: { "Idempotency-Key": key }, timeoutMs: 60_000 });
        const j = (await r.json()) as { piece: { id: string; is_sample?: boolean } };
        forgetKey(store, identity);
        // the piece page shows its "Kept" banner once for this id (pieces.ts JUST_KEPT)
        try { sessionStorage.setItem("ga_just_kept", j.piece.id); } catch { /* storage off: no banner */ }
        try { await clearLocalDraft(); } catch { /* nothing stored */ }
        show({ kind: "kept", pieceId: j.piece.id, sample: !!j.piece.is_sample });
        (hooks.onKept ?? ((id: string) => location.assign(`/pieces/view/?id=${encodeURIComponent(id)}`)))(j.piece.id);
      } catch (e) {
        const a = e instanceof ApiError ? e : new ApiError("offline", 0, "offline");
        // consumerFetch reports any transport failure as "offline"; only a browser that says so is offline.
        const dropped = a.kind === "timeout" || (a.kind === "offline" && navigator.onLine !== false);
        steps(["done", "not_done", "not_done", "not_done"]);
        if (dropped) markUnanswered(store, identity);
        const s = dropped ? { ...keepFailure(0, "dropped"), unsure: true } as KeepState : keepFailure(a.status, a.code, a.retryAfter);
        if (s.kind === "failed" && s.newKey) { forgetKey(store, identity); key = keyFor(store, identity, () => crypto.randomUUID()); }
        show(s);
      }
      return state;
    } finally { busy = false; }
  }

  retry.addEventListener("click", () => void (hooks.onRetry ? hooks.onRetry(start) : start()));
  const online = () => {
    if (state.kind !== "offline") return;
    if (!state.unsure) h.textContent = "The piece is not kept yet.";
    status.textContent = `You are back online. Keep it again to save the piece${state.unsure ? "; it will not be kept twice" : ""}.`;
  };
  addEventListener("online", online);

  return { start, get state() { return state; }, destroy() { removeEventListener("online", online); container.replaceChildren(); } };
}
