/**
 * "Export your data" block on /account/privacy/ (REL-310 #94).
 *
 * States: none → requesting → preparing (polls) → ready (download list,
 * expiry) | failed | rate limited. Each state change is announced through
 * the page's role=status region and focus returns to the block heading, so
 * a keyboard user never loses their place. Download links go straight to
 * the API (owner-checked, Content-Disposition: attachment); no id, key or
 * email is written to the page URL.
 */
import { api, apiBase, announce, h } from "./api";
import { mountCodeEntry } from "./code-entry";

interface ExportView {
  id: string;
  status: "queued" | "building" | "ready" | "failed" | "expired";
  requested_at: number;
  ready_at: number | null;
  expires_at: number | null;
  bytes: number | null;
  file_count: number | null;
}

const POLL_MS = 2500;
const POLL_MAX = 48; // two minutes, then the member is told to come back

function day(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

function size(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const preparing = (x: ExportView): boolean => x.status === "queued" || x.status === "building";

export async function mountExportBlock(section: HTMLElement, status: HTMLElement | null): Promise<void> {
  const heading = h("h2", { id: "acct-export", class: "ga-h3", tabindex: "-1" }, "Export your data");
  const intro = h(
    "p",
    { class: "ga-meta" },
    "A file with your account, sign-in methods, consents, kept pieces with their recipes, proofs and orders, plus the images. Nothing is sent by email; you download it here and it is removed after a few days.",
  );
  const body = h("div", { "data-export-body": true });
  section.setAttribute("aria-labelledby", "acct-export");
  section.replaceChildren(heading, intro, body);
  let polls = 0;
  let timer: number | undefined;

  /** Without a text the last result goes: it no longer holds. */
  const settle = (text = "") => {
    announce(status, text);
    heading.focus();
  };

  const requestButton = (label = "Request my data") => {
    const b = h("button", { type: "button", class: "ga-btn", "data-export-request": true }, label);
    b.addEventListener("click", () => void request(b));
    return b;
  };

  const showReady = (x: ExportView) => {
    const links = h("ul", { "data-export-files": true });
    links.append(h("li", {}, h("a", { href: `${apiBase()}/v1/account/exports/${encodeURIComponent(x.id)}/manifest`, download: "generatedart-export.json" }, "Your data (JSON)")));
    for (let n = 1; n <= (x.file_count ?? 0); n++) {
      links.append(h("li", {}, h("a", { href: `${apiBase()}/v1/account/exports/${encodeURIComponent(x.id)}/files/${n}`, download: "" }, `Image ${n}`)));
    }
    body.replaceChildren(
      h("p", { "data-export-state": "ready" }, `Ready${x.ready_at ? ` since ${day(x.ready_at)}` : ""}${x.bytes ? `, ${size(x.bytes)}` : ""}. Available until ${x.expires_at ? day(x.expires_at) : "it expires"}.`),
      links,
    );
  };

  const show = (x: ExportView | undefined, announceIt: boolean) => {
    window.clearTimeout(timer);
    if (!x || x.status === "expired") {
      body.replaceChildren(
        x ? h("p", { class: "ga-meta", "data-export-state": "expired" }, "Your last export has expired and its files are removed.") : "",
        requestButton(),
      );
      return;
    }
    if (preparing(x)) {
      body.replaceChildren(h("p", { "data-export-state": "preparing" }, "Preparing your export. You can leave this page; it will be here when you come back."));
      if (polls++ < POLL_MAX) timer = window.setTimeout(() => void refresh(true), POLL_MS);
      return;
    }
    if (x.status === "failed") {
      body.replaceChildren(h("p", { role: "alert", class: "ga-notice ga-notice--warn", "data-export-state": "failed" }, "The export could not be prepared."), requestButton("Try again"));
      if (announceIt) settle();
      return;
    }
    showReady(x);
    if (announceIt) settle("Your export is ready to download.");
  };

  /** The latest export; null when the list could not be loaded. */
  const refresh = async (moving = false): Promise<ExportView | null | undefined> => {
    const r = await api<{ exports: ExportView[] }>("GET", "/v1/account/exports");
    if (!r.ok) {
      body.replaceChildren(h("p", { role: "alert", class: "ga-notice ga-notice--warn" }, "Your exports could not be loaded. Reload the page to try again."));
      announce(status, "");
      return null;
    }
    const latest = r.data.exports[0];
    // Only announced when the state actually moves on.
    show(latest, moving && !!latest && !preparing(latest));
    return latest;
  };

  const fail = (text: string, again = true) => {
    body.replaceChildren(h("p", { role: "alert", class: "ga-notice ga-notice--warn", tabindex: "-1" }, text), again ? requestButton() : "");
    heading.focus();
  };

  const request = async (button: HTMLButtonElement) => {
    button.setAttribute("disabled", "");
    const r = await api<{ id?: string; status?: string; error?: string; retry_at?: number }>("POST", "/v1/account/exports");
    if (r.status === 202 || r.status === 200) {
      polls = 0;
      const latest = await refresh(true);
      if (latest && preparing(latest)) settle("Your export is being prepared.");
      else if (!latest) settle();
      return;
    }
    if (r.status === 403 && r.data.error === "reauth_required") {
      const reauth = h("div", { "data-export-reauth": true });
      body.replaceChildren(reauth);
      mountCodeEntry(reauth, {
        headingLevel: "h3",
        emailHeading: "Confirm it is you: we send a code to your email.",
        onVerified: () => void request(requestButton()),
      });
      reauth.querySelector<HTMLElement>("h3")?.focus();
      return;
    }
    if (r.status === 429) return fail(`You can request one export a day. Try again after ${r.data.retry_at ? day(r.data.retry_at) : "tomorrow"}.`, false);
    if (r.status === 409) return fail("Your account is being deleted, so no new export can be made.", false);
    if (r.status === 404) return fail("Exporting your data is not open yet.", false);
    fail("The export could not be requested. Try again.");
  };

  await refresh();
}
