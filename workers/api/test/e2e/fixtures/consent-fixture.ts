// Minimal stand-in for the /make/ consent step used by consent-panel.e2e.mjs:
// the gate guards a "Start" control the way make.ts will guard import and
// connect, with a guest session created on demand.
import { consentGate, type Purpose } from "../../../client/consumer/consent";
import { ensureGuest } from "../../../client/consumer/session";

const host = document.querySelector<HTMLElement>("[data-consent-host]")!;
const start = document.querySelector<HTMLButtonElement>("[data-start]")!;
const purposes = (document.body.dataset.purposes || "make_artwork").split(",") as Purpose[];
const gate = consentGate(host, purposes, { ensureSession: async () => !!(await ensureGuest()), exampleHref: "/make/?example" });
start.addEventListener("click", async () => {
  document.body.dataset.gate = "pending";
  document.body.dataset.gate = String(await gate());
});
document.body.dataset.ready = "1";
