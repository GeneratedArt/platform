/**
 * REL-308 (#54): /pieces/proof/?id={piece_id}: print option, placement, proof.
 *
 * The working placement lives in page memory and sessionStorage under
 * `ga.proof.{piece_id}` (crop, variant, last proof id). Nothing else is
 * stored. Guides are drawn by the page over the stored preview or the
 * proof image; nothing is baked into an image. The kept number, recipe and
 * description never leave the page.
 */
import { cartProblem } from "./cart/model";
import { consumerFetch, consumerJson, errorView, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { describe } from "./pieces/model";
import {
  artworkBox, centred, clampCrop, continueBlock, formatPrice, IDENTITY, keyAction, moveArtwork, parseSaved, proofView, readout,
  catalogInsetPct, safeInsetPct, sameCrop, scaleArtwork, storageKey, STEP, SCALE_STEP, type Crop, type ProofLite, type ProofView,
} from "./proof/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const POLL_MS = 2000, POLL_MAX = 90;

interface Variant { id: string; name: string; paper: string; aspect: string; size_label: string | null; available: boolean; price: { amount_minor: number; currency: string; varies_by_country?: true }; sheet_mm?: { w: number; h: number } | null; safe_inset_mm?: number | null }
interface ProofFull extends ProofLite {
  variant: { id: string; size_label: string | null };
  master: { width_px: number; height_px: number; renderer_version: string | null };
  safe_inset_px: number | null; preview_url: string | null; approved_at: number | null;
  failure: { code: string | null; retryable: boolean } | null;
}

const root = $("ga-proof")!;
const pieceId = new URLSearchParams(location.search).get("id") ?? "";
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
  for (const li of Array.from(root.querySelectorAll<HTMLElement>("[data-step]"))) {
    if (li.dataset.step === name) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
  }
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
function miniSheet(target: HTMLElement, c: Crop) {
  target.textContent = "";
  const art = el("div", { class: "ga-sheet-art" });
  placeImg(art, c);
  target.append(art, el("div", { class: "ga-sheet-trim", "aria-hidden": "true" }));
}

// ------------------------------------------------------------------ 01 option

async function loadOptions(): Promise<boolean> {
  const list = $("ga-option-list")!;
  const unavailable = $("ga-option-unavailable")!;
  const next = $<HTMLButtonElement>("ga-option-next")!;
  const reason = $("ga-option-reason")!;
  for (const n of Array.from(list.querySelectorAll(".ga-option-card"))) n.remove();
  let variants: Variant[] = [];
  try {
    const cat = await consumerJson<{ cart?: boolean; products: Array<{ variants: Variant[] }> }>("/v1/catalog");
    cartOpen = cat.cart === true;
    variants = cat.products.flatMap((p) => p.variants).filter((v) => v.aspect === "3:4");
  } catch { variants = []; }
  catalogVariants = variants;
  const available = variants.filter((v) => v.available);
  for (const v of variants) {
    const label = el("label", { class: "ga-option-card" });
    const input = el("input", { type: "radio", name: "ga-variant", value: v.id });
    if (!v.available) input.disabled = true;
    if (v.id === variantId || (!variantId && v === available[0])) input.checked = true;
    input.addEventListener("change", () => { variantId = v.id; save(); });
    const text = el("span");
    text.append(
      el("strong", {}, v.name), el("br"),
      document.createTextNode(`${v.paper} · ${formatPrice(v.price.amount_minor, v.price.currency)}${v.price.varies_by_country ? " · depends on the country" : ""} `),
      el("span", { class: "ga-option-pill" }, v.available ? "Available" : "Not available now"),
    );
    label.append(input, text);
    list.append(label);
  }
  const chosen = available.find((v) => v.id === variantId) ?? available[0] ?? null;
  variantId = chosen?.id ?? null;
  unavailable.hidden = !!chosen;
  next.setAttribute("aria-disabled", chosen ? "false" : "true");
  reason.textContent = chosen ? "" : "No print can be made at the moment.";
  return !!chosen;
}

// ------------------------------------------------------------------ 02 placement

function drawPlacement() {
  placeImg($("ga-place-art")!, crop);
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

function stopPolling() { if (pollTimer) clearTimeout(pollTimer); pollTimer = null; }

function showProofView(view: ProofView) {
  for (const b of Array.from(root.querySelectorAll<HTMLElement>("[data-proof-view]"))) {
    b.hidden = !(b.dataset.proofView ?? "").split(" ").includes(view);
  }
  const cont = $<HTMLAnchorElement>("ga-proof-continue")!;
  // The page names its checkout (data-checkout) once that page ships (#57);
  // until then an approved proof is kept and the control says so.
  const checkout = cont.dataset.checkout;
  const block = continueBlock(view, proof) ?? (checkout ? null : "Ordering a print opens soon. Your approved proof is kept for it.");
  if (block) { cont.removeAttribute("href"); cont.setAttribute("aria-disabled", "true"); }
  else { cont.href = `${checkout}?proof=${encodeURIComponent(proof!.id)}`; cont.setAttribute("aria-disabled", "false"); }
  $("ga-proof-continue-reason")!.textContent = block ?? "";
  $("ga-proof-cart")!.hidden = !(cartOpen && !block);

  if (view === "queued") {
    const order = ["saved", "queue", "render", "check"];
    const at = proof && polls > 1 ? 2 : 1;
    for (const li of Array.from(root.querySelectorAll<HTMLElement>("[data-pstep]"))) {
      const i = order.indexOf(li.dataset.pstep!);
      li.dataset.done = String(i < at);
      if (i === at) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
      if (li.dataset.pstep === "render" && proof) li.textContent = `Rendering at full print size, ${proof.master.width_px} × ${proof.master.height_px} px`;
    }
  }
  if (view === "failed") $("ga-proof-failed-msg")!.textContent = "The proof could not be made. Nothing was charged.";
  if (view === "changed" && proof) {
    $("ga-proof-changed-msg")!.textContent = `Needs a new proof. You changed the placement after Proof ${proof.version}.`;
    $("ga-changed-old-label")!.textContent = `Proof ${proof.version} · Out of date`;
    miniSheet($("ga-changed-old")!, proof.crop);
    miniSheet($("ga-changed-new")!, crop);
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
  // The proof's own inset wins; else the catalogue variant's (#36).
  const px = safeInsetPct(p.safe_inset_px, p.master.width_px);
  const inset = px !== null ? { x: px, y: px * (p.master.width_px / p.master.height_px) } : catalogInsetPct(catalogVariants.find((v) => v.id === p.variant.id));
  const safe = $("ga-proof-safe")!;
  safe.hidden = inset === null;
  if (inset !== null) Object.assign(safe.style, { left: `${inset.x}%`, right: `${inset.x}%`, top: `${inset.y}%`, bottom: `${inset.y}%` });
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
      again.addEventListener("click", () => { void drawProof(proofView(crop, proof) === "approved" ? "approved" : "ready").then(() => focusHeading($("ga-proof-heading"))); });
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
  const view = proofView(crop, proof);
  showProofView(view === "none" ? "queued" : view);
  if (focus) {
    const notice = view === "failed" || view === "changed" ? root.querySelector<HTMLElement>(`[data-proof-view="${view}"]`) : null;
    if (notice) notice.focus(); else focusHeading($("ga-proof-heading"));
  }
}

async function fetchProof(pid: string): Promise<ProofFull> {
  return (await consumerJson<{ proof: ProofFull }>(`/v1/pieces/${pieceId}/proofs/${pid}`)).proof;
}

async function poll() {
  stopPolling();
  if (!proof) return;
  try { proof = await fetchProof(proof.id); } catch (e) { return fail(e); }
  polls++;
  if (proof.state === "rendering") {
    render(false);
    if (polls < POLL_MAX) pollTimer = setTimeout(() => void poll(), POLL_MS);
    return;
  }
  save();
  if (proof.state === "ready") announce(`Proof ${proof.version} is ready.`);
  if (proof.state === "failed") announce("The proof could not be made.", "alert");
  render(proof.state === "failed");
}

async function requestProof() {
  stopPolling();
  try {
    const r = await consumerJson<{ proof: ProofFull }>(`/v1/pieces/${pieceId}/proofs`, { method: "POST", body: { variant_id: variantId, crop } });
    proof = r.proof;
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) {
      announce("Too many proofs at once. Wait for the current one, then try again.", "alert");
      return;
    }
    return fail(e);
  }
  save();
  polls = 0;
  screen("proof", false);
  render(true);
  announce(proof.state === "rendering" ? "Proof queued." : `Proof ${proof.version} is ${proof.state}.`);
  if (proof.state === "rendering") pollTimer = setTimeout(() => void poll(), POLL_MS);
}

async function toProof() {
  if (proof && sameCrop(crop, proof.crop)) {
    screen("proof", false);
    render(true);
    if (proof.state === "rendering") void poll();
    return;
  }
  if (proof) { screen("proof", false); render(true); return; } // `changed`: the buyer chooses
  await requestProof();
}

function wireProof() {
  $("ga-proof-check")!.addEventListener("click", () => { polls = Math.max(polls, 1); void poll(); });
  for (const b of Array.from(root.querySelectorAll<HTMLButtonElement>("[data-change-placement]"))) {
    b.addEventListener("click", () => { stopPolling(); screen("placement"); drawPlacement(); });
  }
  $("ga-proof-retry")!.addEventListener("click", () => void requestProof());
  $("ga-proof-rerender")!.addEventListener("click", () => void requestProof());
  $("ga-proof-useold")!.addEventListener("click", () => {
    if (!proof) return;
    crop = { ...proof.crop };
    save();
    render(true);
    announce(`Using the placement of Proof ${proof.version}.`);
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
  $("ga-option-retry")!.addEventListener("click", async () => { if (await loadOptions()) focusHeading($("ga-option-heading")); else $("ga-option-unavailable")!.focus(); });
  $("ga-option-next")!.addEventListener("click", () => {
    if (!variantId) { $("ga-option-unavailable")!.focus(); return; }
    save(); screen("placement"); drawPlacement();
  });
  $("ga-proof-reload")!.addEventListener("click", () => location.reload());

  const hasOption = await loadOptions();
  if (saved?.proof_id) {
    try { proof = await fetchProof(saved.proof_id); variantId = proof.variant.id; } catch { proof = null; }
  }
  if (proof) {
    screen("proof", false);
    render(true);
    if (proof.state === "rendering") pollTimer = setTimeout(() => void poll(), POLL_MS);
    return;
  }
  screen("option");
  if (!hasOption) $("ga-option-unavailable")!.focus();
}

if (root) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void boot()); else void boot(); }
