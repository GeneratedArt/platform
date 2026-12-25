// REL-302 (#44): the consent panel for /make/. One real, unticked checkbox
// per purpose asked for, the 18+ self-declaration, and a Continue button
// that stays disabled with its reason written beside it until every box is
// ticked. Declining leads to one next action. After consent the receipt is
// on screen with a download link and focus is on its heading.
//
// Not mounted by any page yet: /make/ belongs to REL-106 (#48, S03's
// client/make.ts) and Keep to REL-306 (#52, keep.ts). They wire it with
//   consentGate(host, ["make_artwork"])            before import or connect
//   keepHooks.ensureConsent = consentGate(host, ["keep_recipe"])
// The texts and their hashes come from GET /v1/consents/texts; nothing here
// carries consent wording of its own.
import { api, h, announce } from "./api";
import { renderReceipt } from "./consent-receipt";

export type Purpose = "make_artwork" | "keep_recipe" | "print_and_send_to_printer";

export interface ConsentText {
  purpose: Purpose;
  title: string;
  body: string;
  recipients: { role: string; name: string }[];
  storage: string;
  retention: string;
  withdraw: string;
  text_hash: string;
}

export interface ConsentTexts {
  policy_version: string;
  draft?: boolean;
  age_statement: { text: string; note?: string; text_hash: string };
  texts: ConsentText[];
}

export interface PanelOptions {
  locale?: string;
  /** Called before the first POST; must leave a consumer session (guest or member). */
  ensureSession?: () => Promise<boolean>;
  /** Where the one action after declining leads. */
  exampleHref?: string;
  status?: HTMLElement | null;
}

export type PanelResult = { outcome: "given"; ids: string[] } | { outcome: "declined" };

/** Whether Continue may be pressed, and the reason written beside it when not. */
export function continueState(purposes: Purpose[], ticked: Partial<Record<Purpose, boolean>>, age: boolean): { ready: boolean; reason: string } {
  const missing = purposes.filter((p) => !ticked[p]).length;
  if (missing === 0 && !age) return { ready: false, reason: "Confirm that you are 18 or older to continue." };
  if (missing > 0 && age) return { ready: false, reason: missing > 1 ? "Tick every box above to continue." : "Tick the box above to continue." };
  if (missing > 0) return { ready: false, reason: purposes.length === 1 ? "Tick both boxes to continue." : "Tick every box to continue." };
  return { ready: true, reason: "" };
}

/** The strict body POST /v1/consents takes; nothing else is sent. */
export function consentBody(t: ConsentText, policyVersion: string, locale: string) {
  return { purpose: t.purpose, policy_version: policyVersion, text_hash: t.text_hash, age_18: true as const, locale };
}

async function loadTexts(locale: string): Promise<ConsentTexts | null> {
  const r = await api<ConsentTexts>("GET", `/v1/consents/texts?locale=${encodeURIComponent(locale)}`);
  return r.ok && Array.isArray(r.data.texts) ? r.data : null;
}

/** Purposes already given under the current policy version. */
export async function givenPurposes(policyVersion: string): Promise<Set<Purpose>> {
  const r = await api<{ consents: { purpose: Purpose; state: string; policy_version: string }[] }>("GET", "/v1/consents");
  const out = new Set<Purpose>();
  if (!r.ok) return out;
  for (const c of r.data.consents ?? []) if (c.state === "given" && c.policy_version === policyVersion) out.add(c.purpose);
  return out;
}

let seq = 0;

/**
 * Renders the panel into `host` and resolves when the visitor consents or
 * declines. The host is emptied first and keeps the receipt or the decline
 * screen afterwards.
 */
export function mountConsentPanel(host: HTMLElement, purposes: Purpose[], opts: PanelOptions = {}): Promise<PanelResult> {
  const locale = opts.locale ?? "en";
  const id = `ga-consent-${++seq}`;
  return new Promise<PanelResult>((resolve) => {
    const render = async (notice?: string) => {
      const texts = await loadTexts(locale);
      host.replaceChildren();
      const chosen = texts?.texts.filter((t) => purposes.includes(t.purpose)) ?? [];
      if (!texts || chosen.length !== purposes.length) {
        host.append(h("p", { role: "alert", class: "ga-notice ga-notice--warn" }, "The consent text could not be loaded. Reload the page to try again."));
        return;
      }
      const heading = h("h2", { class: "ga-h3", id: `${id}-h`, tabindex: "-1" }, "Before you start");
      const form = h("form", { class: "ga-consent-panel", "aria-labelledby": `${id}-h`, novalidate: true });
      form.append(heading);
      if (notice) form.append(h("p", { role: "alert", class: "ga-notice ga-notice--warn" }, notice));
      if (texts.draft) form.append(h("p", { class: "ga-meta", "data-consent-draft": "" }, "Draft wording, still under legal review."));

      const ticked: Partial<Record<Purpose, boolean>> = {};
      let age = false;
      const boxes: HTMLInputElement[] = [];
      for (const t of chosen) {
        const box = h("input", { type: "checkbox", id: `${id}-${t.purpose}`, name: t.purpose, "data-consent-purpose": t.purpose });
        boxes.push(box);
        box.addEventListener("change", () => {
          ticked[t.purpose] = box.checked;
          update();
        });
        form.append(
          h(
            "div",
            { class: "ga-consent-item" },
            h("p", { class: "ga-small", id: `${id}-${t.purpose}-d` }, t.body),
            h("p", { class: "ga-meta" }, `Who receives it: ${t.recipients.map((r) => r.name).join("; ")}. Stored: ${t.storage} Kept for: ${t.retention}`),
            h("div", { class: "ga-check" }, box, h("label", { for: box.id }, t.title)),
          ),
        );
        box.setAttribute("aria-describedby", `${id}-${t.purpose}-d`);
      }
      const ageBox = h("input", { type: "checkbox", id: `${id}-age`, name: "age_18", "data-consent-age": "" });
      ageBox.addEventListener("change", () => {
        age = ageBox.checked;
        update();
      });
      form.append(h("div", { class: "ga-check" }, ageBox, h("label", { for: ageBox.id }, texts.age_statement.text)));
      if (texts.age_statement.note) form.append(h("p", { class: "ga-meta" }, texts.age_statement.note));

      const reason = h("span", { id: `${id}-reason`, class: "ga-meta", "data-consent-reason": "" });
      const go = h("button", { type: "submit", class: "ga-btn ga-btn--accent", "aria-disabled": "true", "aria-describedby": reason.id, "data-consent-continue": "" }, "Continue");
      const no = h("button", { type: "button", class: "ga-btn", "data-consent-decline": "" }, "Not now");
      form.append(h("div", { class: "ga-row" }, go, reason), h("div", { class: "ga-row" }, no));
      host.append(form);
      const update = () => {
        const s = continueState(purposes, ticked, age);
        go.setAttribute("aria-disabled", s.ready ? "false" : "true");
        reason.textContent = s.reason;
      };
      update();

      let busy = false;
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        // Not ready: the reason is already written beside the button,
        // which keeps focus.
        if (busy || !continueState(purposes, ticked, age).ready) return;
        busy = true;
        go.setAttribute("aria-disabled", "true");
        if (opts.ensureSession && !(await opts.ensureSession())) {
          busy = false;
          update();
          announce(opts.status ?? reason, "A session could not be started. Try again.");
          return;
        }
        const ids: string[] = [];
        for (const t of chosen) {
          const r = await api<{ consent: { id: string } }>("POST", "/v1/consents", consentBody(t, texts.policy_version, locale));
          if (r.status === 409 && (r.data as { error?: string }).error === "stale_consent_text") {
            // The wording changed since the page loaded: show the new text, unticked.
            await render("The wording changed while this page was open. Read it again and tick the boxes to continue.");
            host.querySelector<HTMLElement>("h2")?.focus();
            return;
          }
          if (!r.ok) {
            busy = false;
            update();
            reason.textContent = "Your consent could not be recorded. Try again.";
            go.focus();
            return;
          }
          ids.push(r.data.consent.id);
        }
        await showReceipts(host, ids, id);
        resolve({ outcome: "given", ids });
      });

      no.addEventListener("click", () => {
        host.replaceChildren(
          h("h2", { class: "ga-h3", tabindex: "-1", "data-consent-declined": "" }, "Nothing was recorded"),
          h("p", {}, "Without this consent we cannot use your file or connection. You can still see how it works with an example."),
          h("a", { class: "ga-btn ga-btn--accent", href: opts.exampleHref ?? "/make/" }, "Try an example"),
        );
        host.querySelector<HTMLElement>("h2")?.focus();
        resolve({ outcome: "declined" });
      });
    };
    void render();
  });
}

async function showReceipts(host: HTMLElement, ids: string[], id: string): Promise<void> {
  const heading = h("h2", { class: "ga-h3", tabindex: "-1", id: `${id}-r`, "data-consent-receipt": "" }, ids.length > 1 ? "Your consent receipts" : "Your consent receipt");
  const wrap = h("section", { "aria-labelledby": heading.id }, heading);
  for (const cid of ids) {
    const panel = h("div", { class: "ga-receipt" });
    await renderReceipt(panel, cid);
    wrap.append(panel);
  }
  host.replaceChildren(wrap);
  heading.focus();
}

/**
 * A hook for /make/ and Keep: resolves true when every purpose is already
 * given under the current policy, or once the visitor gives it in a panel
 * rendered into `host`; false when they decline.
 */
export function consentGate(host: HTMLElement, purposes: Purpose[], opts: PanelOptions = {}): () => Promise<boolean> {
  let done = false;
  return async () => {
    if (done) return true;
    const texts = await loadTexts(opts.locale ?? "en");
    if (texts) {
      const have = await givenPurposes(texts.policy_version);
      if (purposes.every((p) => have.has(p))) return (done = true);
    }
    const r = await mountConsentPanel(host, purposes, opts);
    done = r.outcome === "given";
    return done;
  };
}
