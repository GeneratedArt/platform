// Minimal stand-in for /make/ used by make-draft.e2e.mjs: five steps, a
// fake recipe, and the three attachMakeDraft hooks wired exactly as
// make.ts will wire them.
import { attachMakeDraft } from "../../../client/consumer/make-draft";

const root = document.querySelector<HTMLElement>("[data-flow]")!;
const label = document.querySelector<HTMLElement>("[data-current]")!;
let step = 1;
let style = "flow";
const show = (s: number) => {
  step = s;
  label.textContent = `step ${s} · ${style}`;
  document.body.dataset.step = String(s);
};

const draft = await attachMakeDraft({
  snapshot: () => ({ entry_path: "sample", is_sample: true, style_id: style, recipe: [0.1, 0.5, 0.9], provenance: { source_class: "sample" }, capture_time: null, engine_version: "e2e" }),
  restore: (d, s) => {
    style = d.style_id;
    show(s);
  },
  goStep: show,
  notice: root,
});
document.body.dataset.draftState = draft.state;
if (draft.state !== "other_device") show(step);

document.querySelectorAll<HTMLButtonElement>("[data-go]").forEach((b) =>
  b.addEventListener("click", async () => {
    const s = Number(b.dataset.go);
    if (b.dataset.style) style = b.dataset.style;
    show(s);
    await draft.onStep(s);
    document.body.dataset.saved = String(s);
  }),
);
document.querySelector("[data-clear]")?.addEventListener("click", async () => {
  await draft.clear();
  delete document.body.dataset.saved;
  document.body.dataset.cleared = "1";
});
