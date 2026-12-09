/**
 * /support/ (REL-507 #85), client side (Session 05). Design board B5
 * `problem`: default and sent.
 *   GET  /v1/session                    where we reply (signed in or not)
 *   GET  /v1/orders/:id                 the order it is about (?o=), if readable
 *   POST /v1/support/uploads            one redrawn JPEG per photo
 *   POST /v1/support/requests           the report itself
 * The upload and request routes are S07's (#85); until they land this page
 * is built against the contract proposed on the issue and tested against a
 * synthetic fixture. Photos are redrawn to a canvas (long side ≤ 2400 px)
 * and re-encoded as JPEG, so no EXIF location leaves the browser.
 */
import { consumerFetch, consumerJson, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { turnstileToken } from "./consumer/turnstile";
import { isOrderId, statusWords, type OrderRead } from "./checkout/model";
import {
  DESCRIPTION_MAX, ORDER_REASONS, PHOTO_HELPS, PHOTO_MAX, SENT_KEY, bytesText, nextSteps, parseSent, photoProblem, reasonLabel, scaleTo,
  supportErrors, supportFailure, type SentReport, type SupportError, type SupportField,
} from "./support/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k: string) => { try { sessionStorage.removeItem(k); } catch { /* private mode */ } },
};
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

interface Photo { id: string; name: string; blob: Blob; url: string; uploadId: string | null; key: string }

function views(root: HTMLElement, view: string) {
  root.dataset.view = view;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-view-only]"))) el.hidden = el.dataset.viewOnly !== view;
}

/** Decode and redraw one photo; null when this browser cannot read it (HEIC outside Safari). */
async function redraw(file: File): Promise<Blob | null> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { return null; }
  const { w, h } = scaleTo(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); // PNG transparency on white, as JPEG has none
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return new Promise((res) => canvas.toBlob((b) => res(b), "image/jpeg", 0.88));
}

async function main(root: HTMLElement) {
  const h = $("ga-sp-h")!;
  const sent = parseSent(store.get(SENT_KEY));
  if (sent) return showSent(root, sent);

  // order: ?o= is an id, not a credential; the server decides what we may read
  const q = new URLSearchParams(location.search).get("o");
  let order: OrderRead | null = null;
  if (isOrderId(q)) {
    try { order = (await consumerJson<{ order: OrderRead }>(`/v1/orders/${q}`)).order; } catch { order = null; }
  }
  let replyEmail: string | null = null;
  try {
    const s = await consumerJson<{ has_email?: boolean; email?: string | null }>("/v1/session");
    replyEmail = s.has_email && s.email ? s.email : null;
  } catch { replyEmail = null; }

  const orderBound = !!order;
  h.textContent = orderBound ? "Report a problem" : "Ask us a question";
  $("ga-sp-order")!.hidden = !orderBound;
  if (order) $("ga-sp-order-text")!.textContent = `Order ${order.public_number} · ${order.items[0]?.title ?? "Print"}${order.items[0]?.size_label ? `, ${order.items[0].size_label}` : ""} · ${statusWords(order.status).replace(/\.$/, "")}`;
  const noOrder = $("ga-sp-noorder")!;
  noOrder.hidden = orderBound;
  noOrder.textContent = q
    ? "We could not open that order here. Sign in with the email you ordered with to report a problem with it, or ask your question below."
    : "For a problem with an order, open the order and choose “Report a problem”. For anything else, ask here.";
  $("ga-sp-reason")!.hidden = !orderBound;
  $("ga-sp-photos-field")!.hidden = !orderBound;
  $("ga-sp-description-label")!.textContent = orderBound ? "What happened" : "Your question";
  const back = $<HTMLAnchorElement>("ga-sp-back")!;
  if (order) back.href = `/orders/view/?o=${encodeURIComponent(order.id)}`;

  // reasons
  const box = $("ga-sp-reasons")!;
  for (const r of ORDER_REASONS) {
    const wrap = document.createElement("div"); wrap.className = "ga-radio";
    const input = document.createElement("input"); input.type = "radio"; input.name = "ga-sp-reason"; input.value = r.reason; input.id = `ga-sp-reason-${r.reason}`;
    const label = document.createElement("label"); label.htmlFor = input.id; label.textContent = r.label;
    wrap.append(input, label); box.append(wrap);
    input.addEventListener("change", () => {
      $("ga-sp-photos-help")!.textContent = PHOTO_HELPS.has(r.reason)
        ? "A photo helps here: the whole print, then the problem close up. Up to 4, JPEG, PNG or HEIC, 10 MB each. We shrink each one in your browser and remove its location before it is sent."
        : "Up to 4 photos, JPEG, PNG or HEIC, 10 MB each. We shrink each one in your browser and remove its location before it is sent.";
    });
  }

  // where we reply
  $("ga-sp-reply")!.hidden = !replyEmail;
  if (replyEmail) $("ga-sp-reply")!.textContent = `${replyEmail} (your account email)`;
  $("ga-sp-email-wrap")!.hidden = !!replyEmail;

  // what happens next
  const ol = $("ga-sp-next")!;
  for (const s of nextSteps(orderBound)) { const li = document.createElement("li"); li.textContent = s; ol.append(li); }

  // description count
  const text = $<HTMLTextAreaElement>("ga-sp-description")!;
  const count = () => { $("ga-sp-count")!.textContent = `${text.value.trim().length} of ${DESCRIPTION_MAX} characters`; };
  text.addEventListener("input", count); count();

  // photos
  const photos: Photo[] = [];
  const list = $("ga-sp-photo-list")!;
  const fileInput = $<HTMLInputElement>("ga-sp-photos")!;
  const status = $("ga-sp-photos-status")!;
  function drawPhotos(focusAfter?: number) {
    list.textContent = "";
    photos.forEach((p, i) => {
      const li = document.createElement("li");
      const img = document.createElement("img"); img.src = p.url; img.alt = `Photo ${i + 1}: ${p.name}`; img.width = 72; img.height = 72;
      const meta = document.createElement("span"); meta.textContent = `${p.name} · ${bytesText(p.blob.size)} as sent`;
      const rm = document.createElement("button"); rm.type = "button"; rm.className = "ga-btn"; rm.id = `ga-sp-rm-${i}`;
      rm.textContent = "Remove"; rm.setAttribute("aria-label", `Remove photo ${i + 1}, ${p.name}`);
      rm.addEventListener("click", () => {
        URL.revokeObjectURL(p.url);
        photos.splice(i, 1);
        drawPhotos(i);
        announce(`Photo removed. ${photos.length} of ${PHOTO_MAX}.`);
      });
      li.append(img, meta, rm); list.append(li);
    });
    fileInput.disabled = photos.length >= PHOTO_MAX;
    status.textContent = `${photos.length} of ${PHOTO_MAX} photos added.`;
    if (focusAfter !== undefined) ($(`ga-sp-rm-${Math.min(focusAfter, photos.length - 1)}`) ?? fileInput).focus();
  }
  fileInput.addEventListener("change", async () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = "";
    const refused: string[] = [];
    for (const f of files) {
      const why = photoProblem(f, photos.length);
      if (why) { refused.push(why); continue; }
      status.textContent = `Preparing ${f.name}…`;
      const blob = await redraw(f);
      if (!blob) { refused.push(`${f.name} could not be read in this browser. Save it as a JPEG and add it again.`); continue; }
      photos.push({ id: uuid(), name: f.name, blob, url: URL.createObjectURL(blob), uploadId: null, key: `up-${uuid()}` });
    }
    drawPhotos();
    const err = $("ga-sp-photos-error")!;
    err.hidden = !refused.length; err.textContent = refused.join(" ");
    announce(refused.length ? `${refused.join(" ")} ${photos.length} of ${PHOTO_MAX} photos added.` : `${photos.length} of ${PHOTO_MAX} photos added.`, refused.length ? "alert" : "status");
  });
  drawPhotos();

  // errors
  const FIELD_FOCUS: Record<SupportField, string> = { reason: `ga-sp-reason-${ORDER_REASONS[0].reason}`, description: "ga-sp-description", email: "ga-sp-email", photos: "ga-sp-photos" };
  function clearErrors() {
    $("ga-sp-summary")!.hidden = true; $("ga-sp-problem")!.hidden = true;
    for (const f of ["reason", "description", "email", "photos"] as SupportField[]) {
      const e = $(`ga-sp-${f}-error`); if (e) { e.hidden = true; e.textContent = ""; }
      $(FIELD_FOCUS[f])?.removeAttribute("aria-invalid");
    }
  }
  function showErrors(errors: SupportError[]) {
    const ul = $("ga-sp-summary-list")!; ul.textContent = "";
    for (const e of errors) {
      const li = document.createElement("li"); const a = document.createElement("a");
      a.href = `#${FIELD_FOCUS[e.field]}`; a.textContent = e.message;
      a.addEventListener("click", (ev) => { ev.preventDefault(); $(FIELD_FOCUS[e.field])?.focus(); });
      li.append(a); ul.append(li);
      const el = $(`ga-sp-${e.field}-error`)!; el.textContent = e.message; el.hidden = false;
      $(FIELD_FOCUS[e.field])?.setAttribute("aria-invalid", "true");
    }
    $("ga-sp-summary")!.hidden = false; $("ga-sp-summary")!.focus();
  }

  // send: photos first (each with its own key), then the request with one key per report
  const send = $<HTMLButtonElement>("ga-sp-send")!;
  let busy = false;
  $<HTMLFormElement>("ga-sp-form")!.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (busy) return;
    clearErrors();
    const reason = document.querySelector<HTMLInputElement>('input[name="ga-sp-reason"]:checked')?.value ?? "";
    const email = $<HTMLInputElement>("ga-sp-email")!.value;
    const errors = supportErrors({ orderBound, reason, description: text.value, email, signedInEmail: !!replyEmail, photos: photos.length });
    if (errors.length) return showErrors(errors);
    busy = true; send.disabled = true;
    const progress = $("ga-sp-progress")!;
    const KEY = "ga.support.key";
    const key = store.get(KEY) ?? `sup-${uuid()}`;
    store.set(KEY, key);
    try {
      for (const [i, p] of photos.entries()) {
        if (p.uploadId) continue;
        progress.textContent = `Sending photo ${i + 1} of ${photos.length}…`;
        const res = await consumerFetch("/v1/support/uploads", {
          method: "POST", rawBody: p.blob,
          headers: { "content-type": "image/jpeg", "Idempotency-Key": p.key, ...(order ? { "X-Order-Id": order.id } : {}) },
        });
        p.uploadId = ((await res.json()) as { upload: { id: string } }).upload.id;
      }
      progress.textContent = "Sending the report…";
      const body: Record<string, unknown> = {
        reason: orderBound ? reason : "question", description: text.value.trim(), upload_ids: photos.map((p) => p.uploadId),
      };
      if (order) body.order_id = order.id;
      if (!replyEmail) {
        body.email = email.trim();
        const t = await turnstileToken("support_request");
        if (t) body.turnstile_token = t;
      }
      const r = await consumerJson<{ request: { id: string; reference: string; reason: string; photos: number } }>("/v1/support/requests", {
        method: "POST", body, headers: { "Idempotency-Key": key },
      });
      store.del(KEY);
      for (const p of photos) URL.revokeObjectURL(p.url);
      const done: SentReport = { reference: r.request.reference, reason: r.request.reason, photos: r.request.photos, order_number: order?.public_number ?? null, reply_to: replyEmail ?? email.trim() };
      store.set(SENT_KEY, JSON.stringify(done));
      progress.textContent = "";
      showSent(root, done);
    } catch (e) {
      progress.textContent = "";
      const err = e instanceof ApiError ? e : new ApiError("http", 0, "error");
      // a refusal starts a new report next time; a dropped reply replays the same key
      if (err.kind === "http") store.del(KEY);
      const f = supportFailure(err.kind === "http" ? err.status : 0, err.code);
      $("ga-sp-problem-msg")!.textContent = f.message;
      $("ga-sp-problem")!.hidden = false;
      if (f.field) { const el = $(`ga-sp-${f.field}-error`)!; el.textContent = f.message; el.hidden = false; }
      send.focus();
    } finally { busy = false; send.disabled = false; }
  });

  views(root, "form");
  focusHeading(h);
}

function showSent(root: HTMLElement, s: SentReport) {
  views(root, "sent");
  $("ga-sp-h")!.textContent = "Report received";
  $("ga-sp-sent-h")!.textContent = `Report ${s.reference} · received`;
  const dl = $("ga-sp-sent-summary")!; dl.textContent = "";
  const rows: Array<[string, string]> = [["Reference", s.reference]];
  if (s.order_number) rows.push(["Order", s.order_number]);
  rows.push(["Reason", reasonLabel(s.reason)], ["Photos", s.photos ? String(s.photos) : "None"]);
  if (s.reply_to) rows.push(["We reply to", s.reply_to]);
  for (const [k, v] of rows) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.append(dt, dd); }
  $("ga-sp-another")!.onclick = () => { store.del(SENT_KEY); location.reload(); };
  announce(`Report ${s.reference} received.`);
  $("ga-sp-sent")!.focus();
}

const root = $("ga-support");
if (root) void main(root);
