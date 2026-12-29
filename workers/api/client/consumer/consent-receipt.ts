// Consent list, receipt view and one-action withdrawal (REL-302 #44 views,
// mounted on /account/privacy/ by REL-109 #47). Board B1 `privacy`, B2
// `receipt`. The receipt shows purposes, recipients by role, storage,
// retention, how to withdraw and the receipt id; never a measured value,
// window time, device name, kept or preview number.
import { api, h, announce } from "./api";
import { clearLocalDraft } from "./draft-store";

export interface ConsentRow {
  id: string;
  purpose: "make_artwork" | "keep_recipe" | "print_and_send_to_printer";
  /** Missing only while an older API answers. */
  title?: string;
  state: "given" | "withdrawn";
  given_at: number;
  withdrawn_at: number | null;
  policy_version: string;
}

interface TextView {
  purpose: ConsentRow["purpose"];
  title: string;
  body: string;
  recipients: { role: string; name: string }[];
  storage: string;
  retention: string;
  withdraw: string;
}

const date = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

const EFFECT_WORDS: Record<string, string> = {
  server_draft_deleted: "the draft on our side was deleted",
  clear_local_draft: "the draft in this browser was cleared",
  new_imports_and_connections_blocked: "new imports and connections are off until you agree again",
  new_keeps_blocked: "new pieces cannot be kept until you agree again",
  new_proofs_quotes_and_orders_blocked: "new proofs, prices and orders are off until you agree again",
};

export function effectSentence(effects: string[]): string {
  const words = effects.map((e) => {
    const m = /^pieces_deleted:(\d+)$/.exec(e);
    if (m) return `${m[1]} kept ${m[1] === "1" ? "piece was" : "pieces were"} deleted`;
    const d = /^pieces_deferred:(\d+)$/.exec(e);
    if (d) return `${d[1]} ${d[1] === "1" ? "piece has an order we are still preparing and is" : "pieces have orders we are still preparing and are"} deleted once that is done`;
    return EFFECT_WORDS[e] ?? null;
  }).filter((x): x is string => !!x);
  const said = words.join("; ");
  return said ? said[0].toUpperCase() + said.slice(1) + "." : "Nothing else changed.";
}

export async function mountConsentList(root: HTMLElement, status: HTMLElement): Promise<void> {
  const [list, texts] = await Promise.all([
    api<{ consents: ConsentRow[] }>("GET", "/v1/consents"),
    api<{ texts: TextView[]; draft?: boolean }>("GET", "/v1/consents/texts?locale=en"),
  ]);
  root.replaceChildren();
  if (!list.ok) {
    root.append(h("p", { role: "alert", class: "ga-notice ga-notice--warn" }, "Your consents could not be loaded. Reload the page to try again."));
    return;
  }
  const byPurpose = new Map((texts.data.texts ?? []).map((t) => [t.purpose, t]));
  if (list.data.consents.length === 0) {
    root.append(h("p", { class: "ga-meta" }, "You have not given any consent yet. Consent is asked for when you start a piece and when you keep it."));
    return;
  }
  const ul = h("ul", { class: "ga-list", "aria-label": "Your consents" });
  for (const c of list.data.consents) ul.append(renderRow(c, byPurpose.get(c.purpose), status));
  root.append(ul);
}

function renderRow(c: ConsentRow, text: TextView | undefined, status: HTMLElement): HTMLElement {
  const title = text?.title ?? c.purpose;
  const pill = h("span", { class: `ga-pill ${c.state === "given" ? "ga-pill--ok" : ""}`, "data-state": c.state }, c.state === "given" ? "Given" : "Withdrawn");
  const li = h(
    "li",
    { class: "ga-consent", "data-purpose": c.purpose },
    h("h3", { class: "ga-h4" }, title, " ", pill),
    h("p", { class: "ga-meta" }, `Recorded as ${c.purpose} · given ${date(c.given_at)}${c.withdrawn_at ? ` · withdrawn ${date(c.withdrawn_at)}` : ""} · policy ${c.policy_version}`),
    text ? h("p", { class: "ga-small" }, text.body) : null,
    text ? h("p", { class: "ga-meta" }, `Recipients: ${text.recipients.map((r) => r.name).join("; ")}. Stored: ${text.storage} Kept for: ${text.retention}`) : null,
  );
  const actions = h("div", { class: "ga-row" });
  if (c.state === "given") {
    const btn = h("button", { type: "button", class: "ga-btn", "aria-describedby": `withdraw-${c.id}` }, "Withdraw");
    actions.append(btn, h("span", { id: `withdraw-${c.id}`, class: "ga-meta" }, text?.withdraw ?? ""));
    btn.addEventListener("click", async () => {
      btn.setAttribute("disabled", "");
      const r = await api<{ consent: { state: string }; effects: string[] }>("POST", `/v1/consents/${encodeURIComponent(c.id)}/withdraw`);
      if (!r.ok) {
        btn.removeAttribute("disabled");
        announce(status, "The consent could not be withdrawn. Try again.");
        status.focus();
        return;
      }
      if (r.data.effects.includes("clear_local_draft")) await clearLocalDraft().catch(() => undefined);
      const updated = renderRow({ ...c, state: "withdrawn", withdrawn_at: Math.floor(Date.now() / 1000) }, text, status);
      li.replaceWith(updated);
      announce(status, `Consent withdrawn: ${title}. ${effectSentence(r.data.effects)}`);
      status.focus();
    });
  }
  const view = h("button", { type: "button", class: "ga-link-btn", "aria-expanded": "false" }, "View the receipt");
  const panel = h("div", { class: "ga-receipt", hidden: true });
  view.addEventListener("click", async () => {
    const open = view.getAttribute("aria-expanded") === "true";
    if (open) {
      panel.hidden = true;
      view.setAttribute("aria-expanded", "false");
      return;
    }
    await renderReceipt(panel, c.id);
    panel.hidden = false;
    view.setAttribute("aria-expanded", "true");
    panel.querySelector<HTMLElement>("h4")?.focus();
  });
  actions.append(view);
  li.append(actions, panel);
  return li;
}

export async function renderReceipt(panel: HTMLElement, id: string): Promise<void> {
  const r = await api<{ receipt: Record<string, any> }>("GET", `/v1/consents/${encodeURIComponent(id)}/receipt`);
  panel.replaceChildren();
  if (!r.ok) {
    panel.append(h("p", { role: "alert" }, "The receipt could not be loaded."));
    return;
  }
  const rc = r.data.receipt;
  const dl = h("dl", { class: "ga-kv" });
  const row = (k: string, v: string) => dl.append(h("dt", {}, k), h("dd", {}, v));
  row("Covers", rc.purpose.text);
  row("Recipients", (rc.recipients as { role: string; name: string }[]).map((x) => `${x.role}: ${x.name}`).join("; "));
  row("Stored", rc.storage_location);
  row("Kept for", rc.retention);
  row("Withdraw", `${rc.withdrawal.method}`);
  row("Receipt id", rc.receipt_id);
  row("Policy version", rc.notice.policy_version);
  row("Text hash", rc.notice.text_hash);
  row("Age declaration", rc.age_declaration.declared_18_or_older ? "18 or older, self-declared" : "not declared");
  row("State", rc.event.state === "withdrawn" ? `withdrawn ${String(rc.event.withdrawn_at).slice(0, 10)}` : `given ${String(rc.event.given_at).slice(0, 10)}`);
  const dlLink = h("button", { type: "button", class: "ga-btn ga-btn--sm" }, "Download receipt");
  dlLink.addEventListener("click", async () => {
    const res = await fetch(`${(window.GA_API_BASE || document.body.dataset.gaApiBase || "").replace(/\/$/, "")}/v1/consents/${encodeURIComponent(id)}/receipt?format=text`, { credentials: "include" });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = h("a", { href: url, download: "consent-receipt.txt" });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });
  panel.append(
    h("h4", { class: "ga-h4", tabindex: "-1" }, `Consent receipt · ${rc.purpose.title}`),
    h("p", { class: "ga-meta" }, "A record of what you agreed to, in plain words. It holds no measured value: no heart rate, no times from your window and no device name."),
    dl,
    dlLink,
  );
}
