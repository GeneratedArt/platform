/**
 * /support/ (REL-507 #85), client side (Session 05). Design board B5
 * `problem`: default and sent.
 *   GET  /v1/session                    where we reply (signed in or not)
 *   GET  /v1/orders/:id                 the order it is about (?o=), if readable
 *   POST /v1/support/uploads            one redrawn JPEG per photo
 *   POST /v1/support/requests           the report itself
 * The upload and request routes are S07's #215 (contract in
 * docs/release/commerce-contract.md, "Support intake (#85)"). Photos are
 * redrawn to a canvas (long side ≤ 2400 px) and re-encoded as JPEG, so no
 * EXIF location leaves the browser; the server strips metadata as well.
 * An order report needs the session that owns the order (or a grant), so
 * the page binds a report to an order only for a signed-in reader.
 */
import { consumerFetch, consumerJson, ApiError } from "./lib/consumerApi";
import { announce, focusHeading } from "./lib/a11y";
import { turnstileToken } from "./consumer/turnstile";
import { isOrderId, statusWords, type OrderRead } from "./checkout/model";
import {
  CATEGORY, DESCRIPTION_MAX, ORDER_REASONS, PHOTO_HELPS, PHOTO_MAX, SENT_KEY, UPLOAD_BYTES_MAX, bytesText, keySlot, nextSteps, parseSent, photoProblem,
  reasonLabel, scaleTo, stepsAfter, supportErrors, supportFailure, type SentReport, type SupportError, type SupportField, type SupportReason,
} from "./support/model";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const store = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k: string) => { try { sessionStorage.removeItem(k); } catch { /* private mode */ } },
};
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

interface Photo { id: string; name: string; blob: Blob; url: string; photoId: string | null }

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
  // order: ?o= is an id, not a credential; the server decides what we may read
  const q = new URLSearchParams(location.search).get("o");
  // a reload shows the report that was sent, but only on the page it was sent from
  const sent = parseSent(store.get(SENT_KEY));
  if (sent && sent.order_id === (isOrderId(q) ? q : null)) return showSent(root, sent);

  let order: OrderRead | null = null;
  if (isOrderId(q)) {
    try { order = (await consumerJson<{ order: OrderRead }>(`/v1/orders/${q}`)).order; } catch { order = null; }
  }
  let replyEmail: string | null = null;
  try {
    const s = await consumerJson<{ has_email?: boolean; email?: string | null }>("/v1/session");
    replyEmail = s.has_email && s.email ? s.email : null;
  } catch { replyEmail = null; }

  // #215: an order report needs the owner's session (or a grant); a status-link reader asks a general question
  const orderBound = !!order && !!replyEmail;
  h.textContent = orderBound ? "Report a problem" : "Ask us a question";
  $("ga-sp-order")!.hidden = !orderBound;
  if (order) $("ga-sp-order-text")!.textContent = `Order ${order.public_number} · ${order.items[0]?.title ?? "Print"}${order.items[0]?.size_label ? `, ${order.items[0].size_label}` : ""} · ${statusWords(order.status).replace(/\.$/, "")}`;
  const noOrder = $("ga-sp-noorder")!;
  noOrder.hidden = orderBound;
  noOrder.textContent = order
    ? `To report a problem with order ${order.public_number}, sign in with the email you ordered with. You can ask a question below without signing in.`
    : q
    ? "We could not open that order here. Sign in with the email you ordered with to report a problem with it, or ask your question below."
    : "For a problem with an order, open the order and choose “Report a problem”. For anything else, ask here.";
  $("ga-sp-reason")!.hidden = !orderBound;
  $("ga-sp-photos-field")!.hidden = !orderBound;
  $("ga-sp-description-label")!.textContent = orderBound ? "What happened" : "Your question";
  const back = $<HTMLAnchorElement>("ga-sp-back")!;
  if (order) back.href = `/orders/view/?o=${encodeURIComponent(order.id)}`;
  if (order && !orderBound) { $("ga-sp-order")!.hidden = false; }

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

  // where we reply: the account for an order report; for a question, the account email or the one typed
  $("ga-sp-reply")!.hidden = !replyEmail;
  if (replyEmail) $("ga-sp-reply")!.textContent = `${replyEmail} (your account email)`;
  $("ga-sp-email-wrap")!.hidden = !!replyEmail;
  $("ga-sp-send")!.textContent = orderBound ? "Send report" : "Send question";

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
      if (blob.size > UPLOAD_BYTES_MAX) { refused.push(`${f.name} is still larger than 8 MB after shrinking. Take it again at a lower size.`); continue; }
      photos.push({ id: uuid(), name: f.name, blob, url: URL.createObjectURL(blob), photoId: null });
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
    const KEY = keySlot(orderBound && order ? order.id : null);
    const key = store.get(KEY) ?? `sup_${uuid().replace(/[^A-Za-z0-9_-]/g, "")}`;
    store.set(KEY, key);
    try {
      // photos only with an order (#215 refuses them on a general question); each is uploaded once and reused on retry
      if (orderBound && order) {
        for (const [i, p] of photos.entries()) {
          if (p.photoId) continue;
          progress.textContent = `Sending photo ${i + 1} of ${photos.length}…`;
          // bytes, not the Blob: the same request on the wire, and every engine exposes it to interception
          const res = await consumerFetch("/v1/support/uploads", {
            method: "POST", rawBody: await p.blob.arrayBuffer(), headers: { "content-type": "image/jpeg", "X-Order-Ref": order.id },
          });
          p.photoId = ((await res.json()) as { photo_id: string }).photo_id;
        }
      }
      progress.textContent = orderBound ? "Sending the report…" : "Sending the question…";
      const sentReason = (orderBound ? reason : "question") as SupportReason;
      // exactly the #215 fields: the server refuses an unknown one
      const body: Record<string, unknown> = { category: CATEGORY[sentReason], description: text.value.trim(), idempotency_key: key };
      if (orderBound && order) {
        body.order_ref = order.id;
        if (photos.length) body.photo_ids = photos.map((p) => p.photoId);
      } else {
        body.contact_email = (replyEmail ?? email).trim();
        const t = await turnstileToken("support_request");
        if (t) body.turnstile_token = t;
      }
      const r = await consumerJson<{ request_ref: string; policy: string; next_steps: string[]; reply_within_days: number | null }>("/v1/support/requests", { method: "POST", body });
      store.del(KEY);
      for (const p of photos) URL.revokeObjectURL(p.url);
      const done: SentReport = {
        order_id: isOrderId(q) ? q : null, reference: r.request_ref, reason: sentReason, photos: orderBound ? photos.length : 0, order_number: orderBound ? order?.public_number ?? null : null,
        reply_to: replyEmail ?? email.trim(), steps: Array.isArray(r.next_steps) ? r.next_steps : [], reply_within_days: typeof r.reply_within_days === "number" ? r.reply_within_days : null,
      };
      store.set(SENT_KEY, JSON.stringify(done));
      progress.textContent = "";
      showSent(root, done);
    } catch (e) {
      progress.textContent = "";
      const err = e instanceof ApiError ? e : new ApiError("http", 0, "error");
      // a refusal starts a new report next time; a dropped reply replays the same key
      if (err.kind === "http") store.del(KEY);
      const f = supportFailure(err.kind === "http" ? err.status : 0, err.code, typeof err.detail?.field === "string" ? err.detail.field : undefined, orderBound);
      if (f.reupload) for (const p of photos) p.photoId = null;
      $("ga-sp-problem-msg")!.textContent = f.message;
      $("ga-sp-problem")!.hidden = false;
      if (f.field) { const el = $(`ga-sp-${f.field}-error`)!; el.textContent = f.message; el.hidden = false; }
      // re-enable first: a disabled button cannot take focus, and focus would fall to the page
      busy = false; send.disabled = false;
      send.focus();
    } finally { busy = false; send.disabled = false; }
  });

  views(root, "form");
  focusHeading(h);
}

function showSent(root: HTMLElement, s: SentReport) {
  views(root, "sent");
  const question = s.reason === "question";
  $("ga-sp-h")!.textContent = question ? "Question received" : "Report received";
  $("ga-sp-sent-h")!.textContent = `${question ? "Question" : "Report"} ${s.reference} · received`;
  $("ga-sp-keep")!.hidden = question;
  const steps = stepsAfter(s.steps, s.reply_within_days);
  const ol = $("ga-sp-sent-next")!; ol.textContent = "";
  for (const t of steps) { const li = document.createElement("li"); li.textContent = t; ol.append(li); }
  $("ga-sp-sent-next-wrap")!.hidden = !steps.length;
  const dl = $("ga-sp-sent-summary")!; dl.textContent = "";
  const rows: Array<[string, string]> = [["Reference", s.reference]];
  if (s.order_number) rows.push(["Order", s.order_number]);
  rows.push(["Reason", reasonLabel(s.reason)], ["Photos", s.photos ? String(s.photos) : "None"]);
  if (s.reply_to) rows.push(["We reply to", s.reply_to]);
  for (const [k, v] of rows) { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; dl.append(dt, dd); }
  $("ga-sp-another")!.onclick = () => { store.del(SENT_KEY); location.reload(); };
  announce(`${question ? "Question" : "Report"} ${s.reference} received.`);
  focusHeading($("ga-sp-sent-h"));
}

const root = $("ga-support");
if (root) void main(root);
