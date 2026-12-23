// Minimal stand-in for /make/ used by make-draft.e2e.mjs: five steps, a
// fake recipe, and the three attachMakeDraft hooks wired exactly as
// make.ts will wire them.
import { attachMakeDraft } from "../../../client/consumer/make-draft";

const root = document.querySelector<HTMLElement>("[data-flow]")!;
const label = document.querySelector<HTMLElement>("[data-current]")!;
let step = 1;
// `data-own`: the visitor's own window; otherwise an example. `data-empty`: nothing chosen yet.
const own = () => "own" in document.body.dataset;
let style = "flow";
let recipe = [0.1, 0.5, 0.9];
// The capture chosen for Keep (REL-306 #52): minted at capture time,
// restored from the draft so a reload keeps the same capture_id.
let captureId: string | null = null;
const showCapture = () => {
  if (captureId) document.body.dataset.capture = captureId;
  else delete document.body.dataset.capture;
};
const show = (s: number) => {
  step = s;
  label.textContent = `step ${s} · ${style}`;
  document.body.dataset.step = String(s);
};

const draft = await attachMakeDraft({
  snapshot: () => "empty" in document.body.dataset ? null : ({ entry_path: own() ? "import" : "sample", is_sample: !own(), style_id: style, recipe, provenance: { source_class: own() ? "import" : "sample" }, capture_time: null, engine_version: "e2e", ...(captureId ? { capture_id: captureId } : {}) }),
  restore: (d, s) => {
    style = d.style_id;
    recipe = d.recipe;
    captureId = d.capture_id ?? null;
    document.body.dataset.restoredVersion = String(d.schema_version);
    showCapture();
    show(s);
  },
  goStep: show,
  notice: document.querySelector<HTMLElement>("[data-notice]") ?? root,
});
document.body.dataset.draftState = draft.state;
if (draft.state !== "other_device") show(step);

document.querySelectorAll<HTMLButtonElement>("[data-go]").forEach((b) =>
  b.addEventListener("click", async () => {
    const s = Number(b.dataset.go);
    if (b.dataset.style) style = b.dataset.style;
    show(s);
    // As make.ts saveStep: a failed save never blocks the flow.
    try {
      await draft.onStep(s);
      document.body.dataset.saved = String(s);
      document.body.dataset.draftState = draft.state;
    } catch {
      document.body.dataset.saveFailed = String(s);
    }
  }),
);
document.querySelector("[data-clear]")?.addEventListener("click", async () => {
  await draft.clear();
  delete document.body.dataset.saved;
  document.body.dataset.cleared = "1";
});
document.querySelector("[data-capture]")?.addEventListener("click", () => {
  captureId = crypto.randomUUID();
  showCapture();
});
