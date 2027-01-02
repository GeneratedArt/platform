/**
 * REL-308 (#54): /pieces/proof/?id={piece_id}: print option, placement, proof.
 *
 * The working placement lives in page memory and sessionStorage under
 * `ga.proof.{piece_id}` (crop, variant, last proof id). Nothing else is
 * stored. A tab without that finds the piece's newest proof on the server. Guides are drawn by the page over the stored preview or the
 * proof image; nothing is baked into an image. The kept number, recipe and
 * description never leave the page.
 */
import { cartProblem } from "./cart/model";
import { consumerFetch, consumerJson, errorView, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { onStep, paintSteps } from "./lib/steps";
import { describe, viewHref } from "./pieces/model";
import {
  artworkBox, centred, clampCrop, continueBlock, formatPrice, IDENTITY, keyAction, moveArtwork, parseSaved, proofHeading, proofView, quotaText, readout,
  catalogInsetPct, safeInsetPct, sameCrop, scaleArtwork, stepHref, storageKey, STEP, SCALE_STEP, type Crop, type ProofLite, type ProofView,
} from "./proof/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const POLL_MS = 2000, POLL_MAX = 90;

interface Variant { id: string; name: string; paper: string; aspect: string; size_label: string | null; available: boolean; price: { amount_minor: number; currency: string; varies_by_country?: true }; sheet_mm?: { w: number; h: number } | null; safe_inset_mm?: number | null }
interface ProofFull extends ProofLite {
  variant: { id: string; size_label: string | null };
  master: { width_px: number; height_px: number; renderer_version: string | null };
  /** Still in the queue; false once it is being rendered. */
  waiting?: boolean;
  safe_inset_px: number | null; preview_url: string | null; approved_at: number | null;
  failure: { code: string | null; retryable: boolean } | null;
}

const root = $("ga-proof")!;
const query = new URLSearchParams(location.search);
const pieceId = query.get("id") ?? "";
let crop: Crop = { ...IDENTITY };
let variantId: string | null = null;
let proof: ProofFull | null = null;
let previewUrl: string | null = null;
let catalogVariants: Variant[] = [];
let cartOpen = false; // the catalogue says so once the owner opens the cart (#89)
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let polls = 0;
/** The proof whose image is on screen. Approve waits for it (#54): what is approved is what gets printed. */
let shownProofId: string | null = null;
/** The proof the “I have checked” tick is about. A new proof starts unticked. */
let tickProofId: string | null = null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

function save() {
  try { sessionStorage.setItem(storageKey(pieceId), JSON.stringify({ variant_id: variantId, crop, proof_id: proof?.id ?? null })); } catch { /* storage full or blocked */ }
}

function screen(name: string, focus = true) {
  root.dataset.screen = name;
  for (const s of Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-screen]"))) s.hidden = s.dataset.screen !== name;
  paintSteps(root, name, (step) => stepHref(pieceId, step, proof?.id));
  for (const q of Array.from(root.querySelectorAll<HTMLElement>("[data-quota]"))) q.hidden = true;
  if (focus) focusHeading(root.querySelector<HTMLElement>(`:scope > [data-screen="${name}"] h1`));
}

function fail(e: unknown) {
  if (e instanceof ApiError && e.status === 503 && e.code === "proofs_closed") return screen("closed");
  const v = errorView(e, `/pieces/proof/?id=${pieceId}`);
  if (v.state === "notfound") return screen("notfound");
  if (v.state === "sample") return screen("sample");
  if (v.state === "signin") {
    $<HTMLAnchorElement>("ga-proof-signin")!.href = `/account/?next=${encodeURIComponent(`/pieces/proof/?id=${pieceId}`)}`;
    return screen("signin");
  }
  root.querySelector<HTMLElement>('[data-screen="error"] [data-msg]')!.textContent = v.message;
  screen("error");
  announce(v.message, "alert");
}

// ------------------------------------------------------------------ artwork boxes

function placeImg(box: HTMLElement, c: Crop) {
  const b = artworkBox(c);
  Object.assign(box.style, { width: `${b.width}%`, height: `${b.height}%`, left: `${b.left}%`, top: `${b.top}%` });
  if (previewUrl && !box.querySelector("img")) box.append(el("img", { src: previewUrl, alt: "" }));
}
/** Safe-area inset: the proof's own, else the catalogue variant's (#36); null when neither is known. */
function insetOf(id: string | null, p: ProofFull | null = null) {
  const px = p && safeInsetPct(p.safe_inset_px, p.master.width_px);
  return px != null ? { x: px, y: px * (p!.master.width_px / p!.master.height_px) } : catalogInsetPct(catalogVariants.find((v) => v.id === id));
}
function drawSafe(line: HTMLElement, inset: { x: number; y: number } | null) {
  line.hidden = inset === null;
  if (inset) Object.assign(line.style, { left: `${inset.x}%`, right: `${inset.x}%`, top: `${inset.y}%`, bottom: `${inset.y}%` });
}
/** A placement on the sheet: what is cut off stays faintly visible around the trim. */
function drawSheet(sheet: HTMLElement, c: Crop, inset: { x: number; y: number } | null) {
  if (!sheet.firstChild) {
    const clip = el("div", { class: "ga-sheet-clip" });
    clip.append(el("div", { class: "ga-sheet-art" }));
    sheet.append(el("div", { class: "ga-sheet-art ga-sheet-ghost" }), clip, el("div", { class: "ga-sheet-trim" }), el("div", { class: "ga-sheet-safe" }));
  }
  for (const art of Array.from(sheet.querySelectorAll<HTMLElement>(".ga-sheet-art"))) placeImg(art, c);
  drawSafe(sheet.querySelector<HTMLElement>(".ga-sheet-safe")!, inset);
}

// ------------------------------------------------------------------ 01 option

type Options = "ok" | "none" | "failed";
let options: Options = "ok";
const samePrint = () => !proof || !variantId || proof.variant.id === variantId;
const viewNow = () => proofView(crop, proof, samePrint());

function syncOption() {
  const chosen = catalogVariants.some((v) => v.available && v.id === variantId);
  for (const i of Array.from(root.querySelectorAll<HTMLInputElement>('input[name="ga-variant"]'))) i.checked = i.value === variantId;
  $("ga-option-unavailable")!.hidden = options !== "none";
  $("ga-option-failed")!.hidden = options !== "failed";
  $("ga-option-next")!.setAttribute("aria-disabled", String(!chosen));
  $("ga-option-reason")!.textContent = chosen ? "" : options === "failed" ? "The print options are not loaded." : options === "none" ? "No print can be made at the moment." : "Choose a print that is available.";
  return chosen;
}
/** What keeps “Place the artwork” from going on. */
const optionBlock = () => $(options === "failed" ? "ga-option-failed" : options === "none" ? "ga-option-unavailable" : "ga-option-list")!;

async function loadOptions(): Promise<void> {
  const list = $("ga-option-list")!;
  let variants: Variant[] = [], loaded: Options = "ok";
  try {
    const cat = await consumerJson<{ cart?: boolean; products: Array<{ variants: Variant[] }> }>("/v1/catalog");
    cartOpen = cat.cart === true;
    variants = cat.products.flatMap((p) => p.variants).filter((v) => v.aspect === "3:4");
  } catch (e) {
    loaded = "failed";
    $("ga-option-failed-msg")!.textContent = `The print options could not be loaded. ${e instanceof ApiError && e.kind === "offline" ? "You are offline. Try again when you are back online." : "Try again in a moment."} Your piece is kept and nothing was charged.`;
  }
  // Only now: two loads at once then leave one list, not two.
  for (const n of Array.from(list.querySelectorAll(".ga-option-card"))) n.remove();
  catalogVariants = variants;
  list.hidden = !variants.length;
  const available = variants.filter((v) => v.available);
  for (const v of variants) {
    const label = el("label", { class: "ga-option-card" });
    const input = el("input", { type: "radio", name: "ga-variant", value: v.id });
    if (!v.available) input.disabled = true;
    input.addEventListener("change", () => { variantId = v.id; syncOption(); save(); });
    const text = el("span");
    text.append(
      el("strong", {}, v.name), el("br"),
      document.createTextNode(`${v.paper} · ${formatPrice(v.price.amount_minor, v.price.currency)}${v.price.varies_by_country ? " · depends on the country" : ""} `),
      el("span", { class: "ga-option-pill" }, v.available ? "Available" : "Not available now"),
    );
    label.append(input, text);
    list.append(label);
  }
  options = loaded === "ok" && !available.length ? "none" : loaded;
  // A proof keeps its own print, also one that is not on sale now.
  if (!proof && available.length && !available.some((v) => v.id === variantId)) variantId = available[0].id;
  syncOption();
}

async function reloadOptions() {
  await loadOptions();
  focusHeading(options === "ok" ? $("ga-option-heading") : optionBlock());
}

// ------------------------------------------------------------------ 02 placement

function drawPlacement() {
  const v = catalogVariants.find((x) => x.id === variantId), inset = insetOf(variantId), safe = $("ga-place-safe")!;
  drawSheet($("ga-place-sheet")!, crop, inset);
  $("ga-place-trim")!.textContent = `Solid line: the trim, where the paper is cut.${v?.sheet_mm ? ` The sheet is ${v.sheet_mm.w} × ${v.sheet_mm.h} mm.` : ""}`;
  safe.hidden = inset === null;
  if (inset) safe.textContent = `Dashed line: the safe area, ${v!.safe_inset_mm} mm inside the trim. Keep what matters inside it.`;
  $("ga-place-readout")!.textContent = readout(crop);
  const changed = $("ga-place-changed")!;
  if (proof && !sameCrop(crop, proof.crop)) {
    changed.hidden = false;
    changed.textContent = `This is not the placement in Proof ${proof.version}.`;
  } else changed.hidden = true;
  save();
}

function setCrop(c: Crop) { crop = clampCrop(c); drawPlacement(); }

function wirePlacement() {
  const controls = $("ga-place-controls")!;
  controls.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!b) return;
    if (b.dataset.move) { const [dx, dy] = b.dataset.move.split(",").map(Number); setCrop(moveArtwork(crop, dx * STEP, dy * STEP)); }
    else if (b.dataset.scale) setCrop(scaleArtwork(crop, Number(b.dataset.scale) * SCALE_STEP));
    else if (b.dataset.preset === "fill") setCrop({ ...IDENTITY });
    else if (b.dataset.preset === "centre") setCrop(centred(crop));
  });
  controls.addEventListener("keydown", (ev) => {
    const t = ev.target as HTMLElement;
    if (!t.closest("fieldset")) return;
    const r = keyAction(crop, ev.key, ev.shiftKey);
    if (!r.handled) return;
    ev.preventDefault();
    setCrop(r.crop);
  });
  $("ga-place-next")!.addEventListener("click", () => void toProof());
  $("ga-place-back")!.addEventListener("click", () => screen("option"));
}

// ------------------------------------------------------------------ 03 proof

let checking = 0; // which check may still answer: stopping drops the one on its way too
function stopPolling() { checking++; if (pollTimer) clearTimeout(pollTimer); pollTimer = null; }

function showProofView(view: ProofView) {
  const words = proofHeading(view, proof?.version ?? 0, samePrint());
  $("ga-proof-heading")!.textContent = words.heading;
  $("ga-proof-lead")!.textContent = words.lead;
  for (const b of Array.from(root.querySelectorAll<HTMLElement>("[data-proof-view]"))) {
    b.hidden = !(b.dataset.proofView ?? "").split(" ").includes(view);
  }
  const cont = $<HTMLAnchorElement>("ga-proof-continue")!;
  // The page names its checkout (data-checkout) once that page ships (#57);
  // until then an approved proof is kept and the control says so.
  const checkout = cont.dataset.checkout;
  const block = continueBlock(view, proof, samePrint()) ?? (checkout ? null : `${root.dataset.orderingClosed ?? ""} Your approved proof is kept for it.`);
  if (block) { cont.removeAttribute("href"); cont.setAttribute("aria-disabled", "true"); }
  else { cont.href = `${checkout}?proof=${encodeURIComponent(proof!.id)}&piece=${encodeURIComponent(pieceId)}`; cont.setAttribute("aria-disabled", "false"); }
  $("ga-proof-continue-reason")!.textContent = block ?? "";
  $("ga-proof-cart")!.hidden = !(cartOpen && !block);

  if (view === "queued") {
    const order = ["saved", "queue", "render", "check"];
    const at = proof?.waiting === false ? 2 : 1;
    for (const li of Array.from(root.querySelectorAll<HTMLElement>("[data-pstep]"))) {
      const i = order.indexOf(li.dataset.pstep!);
      li.dataset.done = String(i < at);
      if (i === at) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
      if (li.dataset.pstep === "render" && proof) li.textContent = `Rendering at full print size, ${proof.master.width_px} × ${proof.master.height_px} px`;
    }
  }
  if ((view === "queued" || view === "failed") && proof) {
    $("ga-proof-preview")!.hidden = !previewUrl;
    drawSheet($("ga-proof-preview-sheet")!, proof.crop, insetOf(proof.variant.id, proof));
    $("ga-proof-preview-text")!.textContent = view === "queued" ? "Placement preview · the proof replaces it when it is ready" : "Placement preview · no proof was made";
    $("ga-proof-failed-label")!.textContent = `Proof ${proof.version} failed`;
  }
  if (view === "changed" && proof) {
    $("ga-proof-changed-msg")!.textContent = `Render a new proof for the new ${samePrint() ? "placement" : "print"}, or go back to the one Proof ${proof.version} was made for. Nothing was charged and nothing is lost.`;
    $("ga-changed-old-label")!.textContent = `Proof ${proof.version} · Out of date`;
    drawSheet($("ga-changed-old")!, proof.crop, insetOf(proof.variant.id, proof));
    drawSheet($("ga-changed-new")!, crop, insetOf(variantId));
    const what = samePrint() ? "placement" : "print";
    $("ga-changed-new-label")!.textContent = `New ${what} · Not proofed`;
    $("ga-proof-useold")!.textContent = `Use the proofed ${what}`;
  }
  if ((view === "ready" || view === "approved") && proof) drawProof(view);
}

/** What Approve still waits for, or null. */
function approveWaits(): string | null {
  if (!proof || shownProofId !== proof.id) {
    return $("ga-proof-art")!.dataset.image === "failed" ? "Load the proof image first." : "Wait until the proof image is shown.";
  }
  return $<HTMLInputElement>("ga-proof-ack")!.checked ? null : "Tick “I have checked the crop and edges” first.";
}

function syncApprove() {
  const waits = approveWaits();
  $("ga-proof-approve")!.setAttribute("aria-disabled", String(waits !== null));
  $("ga-proof-approve-reason")!.textContent = waits ?? "";
}

async function drawProof(view: "ready" | "approved") {
  const p = proof!;
  if (tickProofId !== p.id) { tickProofId = p.id; $<HTMLInputElement>("ga-proof-ack")!.checked = false; }
  $("ga-proof-title")!.textContent = `Proof ${p.version}`;
  const facts = $("ga-proof-facts")!;
  facts.textContent = "";
  for (const [k, v] of [
    ["Print", p.variant.size_label ?? p.variant.id],
    ["Print file", `${p.master.width_px} × ${p.master.height_px} px`],
    ["Placement", readout(p.crop)],
    ["Renderer", p.master.renderer_version ?? "—"],
  ] as const) facts.append(el("dt", {}, k), el("dd", {}, v));
  const inset = insetOf(p.variant.id, p);
  drawSafe($("ga-proof-safe")!, inset);
  $("ga-toggle-safe-label")!.hidden = $("ga-check-safe")!.hidden = inset === null;
  $("ga-proof-fixes")!.textContent = `Approving fixes Proof ${p.version}. It is never changed afterwards. To change the placement later, you render and approve a new proof.`;
  // Before the image: an approved proof never shows Approve while its image loads.
  const approved = view === "approved";
  $("ga-proof-approve-block")!.hidden = approved;
  const done = $("ga-proof-approved")!;
  done.hidden = !approved;
  if (approved) done.textContent = `Proof ${p.version} is approved and fixed.`;
  const art = $("ga-proof-art")!;
  if (p.preview_url && art.dataset.proofId !== p.id) {
    art.dataset.proofId = p.id;
    art.dataset.image = "loading";
    art.setAttribute("aria-busy", "true");
    art.textContent = "Loading the proof image…";
    shownProofId = null;
    syncApprove();
    try {
      const blob = await (await consumerFetch(p.preview_url)).blob();
      if (art.dataset.proofId !== p.id) return;
      const img = el("img", { src: URL.createObjectURL(blob), alt: `Proof ${p.version} on the sheet. ${readout(p.crop)}` });
      await img.decode(); // bytes that are not a picture count as a failed load
      if (art.dataset.proofId !== p.id) return;
      art.textContent = "";
      art.append(img);
      art.dataset.image = "shown";
      shownProofId = p.id;
    } catch {
      if (art.dataset.proofId !== p.id) return;
      // Recoverable in place: forget the id so the next draw fetches again.
      art.dataset.image = "failed";
      delete art.dataset.proofId;
      const again = el("button", { type: "button", class: "ga-btn", id: "ga-proof-art-retry" }, "Load the proof image again");
      again.addEventListener("click", () => { void drawProof(viewNow() === "approved" ? "approved" : "ready").then(() => focusHeading($("ga-proof-heading"))); });
      art.textContent = "";
      art.append(el("p", {}, "The proof image could not be loaded. Your proof is not changed."), again);
      announce("The proof image could not be loaded.", "alert");
    } finally {
      // A newer proof's load owns the box and the button by now.
      if (!art.dataset.proofId || art.dataset.proofId === p.id) art.removeAttribute("aria-busy");
    }
  }
  syncApprove();
}

function render(focus: boolean) {
  const view = viewNow();
  showProofView(view === "none" ? "queued" : view);
  if (focus) focusHeading($("ga-proof-heading"));
}

async function fetchProof(pid: string): Promise<ProofFull> {
  return (await consumerJson<{ proof: ProofFull }>(`/v1/pieces/${pieceId}/proofs/${pid}`)).proof;
}

async function poll() {
  stopPolling();
  if (!proof) return;
  const mine = checking;
  let p: ProofFull;
  try { p = await fetchProof(proof.id); } catch (e) { return mine === checking ? fail(e) : undefined; }
  if (mine !== checking) return;
  proof = p;
  if (proof.state === "rendering") {
    render(false);
    pollLater();
    return;
  }
  save();
  if (proof.state === "ready") announce(`Proof ${proof.version} is ready.`);
  if (proof.state === "failed") announce("The proof could not be made.", "alert");
  const refused = root.querySelector<HTMLElement>(':scope > [data-screen="proof"] [data-quota="render_in_progress"]:not([hidden]) p');
  if (refused) refused.textContent = "The earlier proof is no longer being made. You can ask for this one now. Nothing was charged.";
  // “Check for the proof” goes away with its view: do not leave the focus nowhere.
  render(viewNow() === "failed" || !!document.activeElement?.closest('[data-proof-view="queued"]'));
}

/** The page asks again by itself for about three minutes, then says that it stopped. */
function pollLater() {
  const go = polls++ < POLL_MAX, note = $("ga-proof-poll")!;
  const text = go
    ? "This page also checks by itself."
    : "This page has stopped checking by itself. The proof is not ready yet. Press “Check for the proof”, or come back later: it is saved with your piece.";
  if (note.textContent !== text) note.textContent = text; // a status region: written again, it can be read out again
  if (go) pollTimer = setTimeout(() => void poll(), POLL_MS);
}

function showQuota(e: ApiError) {
  // The screen that is open now: the buyer may have moved on since asking.
  const box = root.querySelector<HTMLElement>(`:scope > [data-screen="${root.dataset.screen}"] [data-quota]`);
  if (!box) return announce(quotaText(e.detail?.reason), "alert");
  box.dataset.quota = String(e.detail?.reason ?? "");
  box.querySelector("p")!.textContent = quotaText(e.detail?.reason);
  box.hidden = false;
  box.focus();
}

async function requestProof() {
  stopPolling();
  try {
    const r = await consumerJson<{ proof: ProofFull }>(`/v1/pieces/${pieceId}/proofs`, { method: "POST", body: { variant_id: variantId, crop } });
    proof = r.proof;
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) {
      showQuota(e);
      if (root.dataset.screen === "proof" && proof?.state === "rendering") { polls = 0; pollLater(); }
      return;
    }
    return fail(e);
  }
  save();
  polls = 0;
  screen("proof", false);
  render(true);
  announce(proof.state === "rendering" ? "Proof queued." : `Proof ${proof.version} is ${proof.state}.`);
  if (proof.state === "rendering") pollLater();
}

async function toProof() {
  if (!proof) return requestProof();
  polls = 0;
  screen("proof", false);
  render(true); // `changed`: the buyer chooses, and the proof there is still checked on
  if (proof.state === "rendering") void poll();
}

function toPlacement() { stopPolling(); screen("placement"); drawPlacement(); }

function wireProof() {
  $("ga-proof-check")!.addEventListener("click", () => { polls = 0; void poll(); });
  for (const b of Array.from(root.querySelectorAll<HTMLButtonElement>("[data-change-placement]"))) {
    b.addEventListener("click", toPlacement);
  }
  $("ga-proof-retry")!.addEventListener("click", () => void requestProof());
  $("ga-proof-rerender")!.addEventListener("click", () => void requestProof());
  $("ga-proof-useold")!.addEventListener("click", () => {
    if (!proof) return;
    const what = samePrint() ? "placement" : "print";
    crop = { ...proof.crop };
    variantId = proof.variant.id;
    syncOption();
    save();
    render(true);
    announce(`Using the ${what} of Proof ${proof.version}.`);
    if (proof.state === "rendering") { polls = 0; void poll(); }
  });
  const sheet = $("ga-proof-sheet")!;
  const guides = () => {
    const g = [($<HTMLInputElement>("ga-toggle-trim")!.checked ? "trim" : ""), ($<HTMLInputElement>("ga-toggle-safe")!.checked ? "safe" : "")];
    sheet.dataset.guides = g.filter(Boolean).join(" ");
  };
  $("ga-toggle-trim")!.addEventListener("change", guides);
  $("ga-toggle-safe")!.addEventListener("change", guides);
  const ack = $<HTMLInputElement>("ga-proof-ack")!;
  const approve = $<HTMLButtonElement>("ga-proof-approve")!;
  const reason = $("ga-proof-approve-reason")!;
  ack.addEventListener("change", syncApprove);
  syncApprove();
  $("ga-proof-cart")!.addEventListener("click", async () => {
    if (!proof) return;
    const done = $("ga-proof-cart-done")!;
    try {
      await consumerJson(`/v1/cart/items/${encodeURIComponent(proof.id)}`, { method: "PUT", body: { quantity: 1 } });
      done.textContent = "The print is in your cart. ";
      done.append(el("a", { href: "/cart/" }, "Go to the cart"));
      announce("The print is in your cart.");
    } catch (e) { done.textContent = cartProblem(e); announce(cartProblem(e), "alert"); }
    done.hidden = false;
  });
  approve.addEventListener("click", async () => {
    const waits = approveWaits();
    if (waits) {
      if (proof && shownProofId === proof.id) ack.focus(); else $("ga-proof-art-retry")?.focus();
      announce(waits, "alert");
      return;
    }
    if (!proof) return;
    approve.setAttribute("aria-disabled", "true");
    try {
      proof = (await consumerJson<{ proof: ProofFull }>(`/v1/pieces/${pieceId}/proofs/${proof.id}/approve`, { method: "POST", body: { acknowledged: true } })).proof;
    } catch (e) {
      syncApprove();
      if (e instanceof ApiError && e.status === 409) { reason.textContent = e.code === "proof_failed" ? "This proof failed. Render a new one." : "The proof is not ready yet."; announce(reason.textContent, "alert"); return; }
      return fail(e);
    }
    save();
    render(false);
    announce(`Proof ${proof.version} approved.`);
    $("ga-proof-continue")!.focus();
  });
}

// ------------------------------------------------------------------ boot

const orNone = (e: unknown) => { if (e instanceof ApiError && e.status === 404) return null; throw e; };

function useProof(p: ProofFull) { proof = p; crop = { ...p.crop }; variantId = p.variant.id; }

/** The proof to open: the one a link names, this tab's, or the newest. An approved one is offered, not opened: this may be a new print. */
async function findProof(saved: ReturnType<typeof parseSaved>) {
  const named = query.get("proof") ?? "";
  const linked = ID.test(named) ? await fetchProof(named).catch(orNone) : null;
  if (linked) return useProof(linked);
  if (saved?.proof_id) {
    proof = await fetchProof(saved.proof_id).catch(orNone);
    if (proof) { variantId ??= proof.variant.id; return; }
  }
  const list = (await consumerJson<{ proofs: Array<{ id: string; version: number; state: string }> }>(`/v1/pieces/${pieceId}/proofs`).catch(orNone))?.proofs ?? [];
  const last = list.find((p) => p.state === "rendering") ?? list[0];
  if (!last) return;
  if (!saved && last.state !== "approved") { const p = await fetchProof(last.id).catch(orNone); if (p) useProof(p); return; }
  const box = $("ga-option-proof")!, open = $("ga-option-proof-open")!;
  $("ga-option-proof-msg")!.textContent = `Proof ${last.version} of this piece ${last.state === "approved" ? "is approved" : last.state === "ready" ? "is ready to check" : last.state === "failed" ? "could not be rendered" : "is being rendered"}. Open it, or go on below to make another.`;
  open.textContent = `Open Proof ${last.version}`;
  open.addEventListener("click", async () => {
    try { useProof(await fetchProof(last.id)); } catch (e) { return fail(e); }
    box.hidden = true;
    syncOption(); save();
    void toProof();
  });
  box.hidden = false;
}

async function boot() {
  if (!ID.test(pieceId)) return screen("notfound");
  const saved = parseSaved(sessionStorage.getItem(storageKey(pieceId)));
  if (saved) { crop = saved.crop; variantId = saved.variant_id; }
  let piece: { is_sample: boolean; style_id: string; preview_url: string };
  try { piece = (await consumerJson<{ piece: typeof piece }>(`/v1/pieces/${pieceId}`)).piece; } catch (e) { return fail(e); }
  if (piece.is_sample) return screen("sample");
  try { previewUrl = URL.createObjectURL(await (await consumerFetch(piece.preview_url)).blob()); } catch { previewUrl = null; }
  const text = describe(piece);
  for (const n of Array.from(root.querySelectorAll<HTMLElement>("[data-piece-description]"))) n.textContent = text;
  for (const n of Array.from(root.querySelectorAll<HTMLElement>("[data-piece-art]"))) if (previewUrl) n.append(el("img", { src: previewUrl, alt: text }));

  wirePlacement();
  wireProof();
  for (const id of ["ga-option-retry", "ga-option-reload"]) $(id)!.addEventListener("click", () => void reloadOptions());
  $("ga-option-next")!.addEventListener("click", () => {
    if (!syncOption()) { focusHeading(optionBlock()); return; }
    $("ga-option-proof")!.hidden = true;
    save(); toPlacement();
  });
  onStep(root, (step) => {
    if (step === "placement") toPlacement(); else { stopPolling(); screen("option"); }
    return true;
  });
  $<HTMLAnchorElement>("ga-proof-piece")!.href = viewHref(pieceId);
  $("ga-proof-reload")!.addEventListener("click", () => location.reload());

  try { await findProof(saved); } catch (e) { return fail(e); }
  await loadOptions();
  const step = query.get("step");
  // Read once: a reload then keeps what was done here since.
  if (query.has("proof") || step) history.replaceState(history.state, "", `${location.pathname}?id=${pieceId}`);
  if (proof) save();
  if (step === "placement" && variantId) return toPlacement();
  if (proof && step !== "option") return toProof();
  screen("option");
  if (options !== "ok") optionBlock().focus();
}

if (root) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void boot()); else void boot(); }
