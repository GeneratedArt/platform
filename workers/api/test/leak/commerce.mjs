// Commerce surfaces of the leak scan (REL-510b #82, register rows 2a-2c):
// outbound payment calls (checkout sessions and refunds), supplier calls
// (create and cancel), order mail (receipt, shipped, cancelled) and the
// exception artifacts (ops attention queue, the Worker's own log), as exported by the
// #69 test hooks (GET /v1/internal/test/captures, #180 on the assembled tree)
// from the fake payment client, the mock supplier and the capture mailer.
// The checks need only those plain shapes, so they run on main today.
//
// checkCommerce(captures) -> { findings, problems, report }
//   findings: sentinel hits (class H anywhere; class P outside its allowed
//             fields, which are masked before the search, so a sentinel that
//             is also in an allowed field is still found elsewhere);
//   problems: structural failures (key allow-lists, ids, URLs);
//   report:   bytes per surface, so an empty capture cannot pass.
// Nothing here prints a sentinel value.

import { scan, buildReport } from "./scan.mjs";

// Register rows 2a-2c: the fields where a class P value may appear.
export const ALLOWED_P = {
  payment: ["customerEmail"],
  supplier: ["recipient.name", "recipient.line1", "recipient.line2", "recipient.city", "recipient.region", "recipient.postal_code", "recipient.country"],
  mail: ["to"],
};
// Personal fields a template carries beyond the register's "recipient field"
// (row 2c). Not masked, so a sentinel in them is a hit; listed in
// `registerQuestions` for the owner to accept in the register or drop.
export const MAIL_PERSONAL_PARAMS = ["ship_name", "ship_city", "ship_postal_code"];

// REL-403 CheckoutSessionRequest: no image URL, no free-form metadata.
export const PAYMENT_CREATE_KEYS = [
  "idempotencyKey", "orderId", "attemptNo", "currency", "unitAmountMinor", "productName", "taxCode",
  "shippingAmountMinor", "shippingLabel", "deliveryDays", "country", "customerEmail", "expiresAt", "successUrl", "cancelUrl",
];
// An order of several prints (#89) adds these; one print never carries them.
export const PAYMENT_ITEM_KEYS = ["unitAmountMinor", "productName", "taxCode", "quantity"];
export const SUPPLIER_ITEM_KEYS = ["sku", "copies", "asset_url"];
// REL-502b SupplierOrderPayload: file, spec, name/address, reference (#82).
export const SUPPLIER_PAYLOAD_KEYS = ["reference", "sku", "copies", "sizing", "asset_url", "callback_url", "shipping_method", "recipient"];
export const SUPPLIER_RECIPIENT_KEYS = ["name", "line1", "line2", "city", "region", "postal_code", "country"];
export const MAIL_TEMPLATES = {
  order_shipped: ["order_number", "carrier", "tracking_url", "status_url"],
  order_cancelled: ["order_number", "refund_minor", "currency", "status_url"],
  order_receipt: ["order_number", "item_name", "size_label", "item_minor", "shipping_minor", "total_minor", "currency", "ship_name", "ship_city", "ship_postal_code", "ship_country", "cancel_until", "status_url", "terms_url"],
};
const MAIL_KEYS = ["template", "idempotencyKey", "to", "params"];
// REL-404 RefundRequest (#56/#66/#67 refunds): amounts and ids, nothing personal.
export const REFUND_KEYS = ["idempotencyKey", "paymentIntentId", "amountMinor", "reason", "metadata"];
export const REFUND_METADATA_KEYS = ["order_id", "refund_id"];
// REL-501 QuoteRequest (#55): what a price needs, and nobody's name, street,
// email, phone, artwork, piece or order id. region only where there is one.
export const SUPPLIER_QUOTE_KEYS = ["sku", "copies", "destination", "currency"];
export const SUPPLIER_QUOTE_DESTINATION_KEYS = ["country", "postal_code", "region"];
// REL-406 cancelOrder: the supplier order id only.
export const SUPPLIER_CANCEL_KEYS = ["id"];
// REL-506a GET /v1/internal/orders/attention items (#67): ids, codes, times.
export const ATTENTION_ITEM_KEYS = ["order_id", "job_id", "reason", "detail_code", "opened_at", "deadline_at", "blocked_at"];
const MAIL_URL_KEYS = ["status_url", "terms_url", "tracking_url"];

/** Splits the optional list of further prints off, reporting any item with other keys. */
function moreItems(obj, field, itemKeys, report) {
  const { [field]: more, ...rest } = obj ?? {};
  if (more !== undefined && (!Array.isArray(more) || !more.length || more.some((i) => !sameSet(Object.keys(i ?? {}), itemKeys)))) report();
  return { rest, more: Array.isArray(more) ? more : [] };
}
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const MASK = "[allowed-p]";

function mask(obj, paths) {
  const o = structuredClone(obj);
  for (const p of paths) {
    const parts = p.split(".");
    let cur = o;
    for (let i = 0; i < parts.length - 1 && cur; i++) cur = cur[parts[i]];
    if (cur && typeof cur === "object" && parts.at(-1) in cur) cur[parts.at(-1)] = MASK;
  }
  return o;
}

function urlsIn(v, out = []) {
  if (typeof v === "string") for (const m of v.matchAll(/https?:\/\/[^\s"']+/g)) out.push(m[0]);
  else if (v && typeof v === "object") for (const x of Object.values(v)) urlsIn(x, out);
  return out;
}

/** captures: { payment: FakeCall[], supplier: { calls: MockCall[] }, mail: OrderMail[] } */
export function checkCommerce(captures, { sitePrefixes = [], apiPrefixes = [] } = {}) {
  const problems = [];
  const surfaces = [];
  const payment = captures.payment ?? [];
  const supplierCalls = captures.supplier?.calls ?? [];
  const mail = captures.mail ?? [];

  // 2a payment
  const creates = payment.filter((c) => c.op === "createCheckoutSession");
  for (const [i, c] of creates.entries()) {
    const { quantity, ...one } = c.input ?? {};
    if (quantity !== undefined && !(Number.isInteger(quantity) && quantity > 1)) problems.push({ surface: "payment", at: i, problem: "quantity" });
    const keys = Object.keys(moreItems(one, "moreItems", PAYMENT_ITEM_KEYS, () => problems.push({ surface: "payment", at: i, problem: "item_keys" })).rest);
    if (!sameSet(keys, PAYMENT_CREATE_KEYS)) problems.push({ surface: "payment", at: i, problem: "session_keys", extra: keys.filter((k) => !PAYMENT_CREATE_KEYS.includes(k)), missing: PAYMENT_CREATE_KEYS.filter((k) => !keys.includes(k)) });
    const urls = urlsIn(mask(c.input, ["successUrl", "cancelUrl"]));
    if (urls.length) problems.push({ surface: "payment", at: i, problem: "url_outside_return_urls", count: urls.length });
    for (const k of ["successUrl", "cancelUrl"]) {
      const u = c.input?.[k];
      if (typeof u === "string" && sitePrefixes.length && !sitePrefixes.some((p) => u.startsWith(p))) problems.push({ surface: "payment", at: i, problem: "return_url_off_site", field: k });
      if (typeof u === "string" && /[?&](email|name|address|piece|proof|kept)/i.test(u)) problems.push({ surface: "payment", at: i, problem: "return_url_carries_personal_param", field: k });
    }
  }
  const refunds = payment.filter((c) => c.op === "createRefund");
  for (const [i, c] of refunds.entries()) {
    const keys = Object.keys(c.input ?? {});
    if (!sameSet(keys, REFUND_KEYS)) problems.push({ surface: "payment", at: i, problem: "refund_keys", extra: keys.filter((k) => !REFUND_KEYS.includes(k)) });
    const meta = Object.keys(c.input?.metadata ?? {});
    if (meta.some((k) => !REFUND_METADATA_KEYS.includes(k))) problems.push({ surface: "payment", at: i, problem: "refund_metadata_keys", extra: meta.filter((k) => !REFUND_METADATA_KEYS.includes(k)) });
    if (urlsIn(c.input).length) problems.push({ surface: "payment", at: i, problem: "url_in_refund" });
  }
  surfaces.push({ name: "2a payment calls", kind: "http_out", content: JSON.stringify(payment.map((c) => ({ op: c.op, input: c.op === "createCheckoutSession" ? mask(c.input, ALLOWED_P.payment) : c.input }))) });

  // 2b supplier
  const orders = supplierCalls.filter((c) => c.op === "createOrder").map((c) => c.input?.payload ?? c.input);
  for (const [i, p] of orders.entries()) {
    const { rest, more } = moreItems(p, "more_items", SUPPLIER_ITEM_KEYS, () => problems.push({ surface: "supplier", at: i, problem: "item_keys" }));
    const keys = Object.keys(rest);
    if (!sameSet(keys, SUPPLIER_PAYLOAD_KEYS)) problems.push({ surface: "supplier", at: i, problem: "payload_keys", extra: keys.filter((k) => !SUPPLIER_PAYLOAD_KEYS.includes(k)), missing: SUPPLIER_PAYLOAD_KEYS.filter((k) => !keys.includes(k)) });
    if (!sameSet(Object.keys(p?.recipient ?? {}), SUPPLIER_RECIPIENT_KEYS)) problems.push({ surface: "supplier", at: i, problem: "recipient_keys" });
    if (typeof p?.reference !== "string" || !/^job_[0-9a-f]{16,}$/.test(p.reference)) problems.push({ surface: "supplier", at: i, problem: "reference_not_job_id" });
    for (const [k, u] of [["asset_url", p?.asset_url], ["callback_url", p?.callback_url], ...more.map((m) => ["asset_url", m?.asset_url])]) {
      if (typeof u !== "string" || (apiPrefixes.length && !apiPrefixes.some((x) => u.startsWith(x)))) problems.push({ surface: "supplier", at: i, problem: "url_off_api", field: k });
      // The last segment is a 43-character random capability token
      // (suppliers/tokens.ts); a case-insensitive match inside it ("Pf_", "pc_")
      // is chance, about 1 URL in 800, not a leak. Check the URL without it.
      const named = typeof u === "string" ? u.replace(/\/[A-Za-z0-9_-]{43}$/, "/{token}") : u;
      if (typeof named === "string" && /(piece|proof|kept|pc_|pf_|mst_)/i.test(named)) problems.push({ surface: "supplier", at: i, problem: "url_names_piece", field: k });
    }
  }
  const cancels = supplierCalls.filter((c) => c.op === "cancelOrder");
  for (const [i, c] of cancels.entries()) {
    if (!sameSet(Object.keys(c.input ?? {}), SUPPLIER_CANCEL_KEYS)) problems.push({ surface: "supplier", at: i, problem: "cancel_keys" });
  }
  for (const [i, c] of supplierCalls.filter((x) => x.op === "quote").entries()) {
    const keys = Object.keys(c.input ?? {});
    for (const m of c.input?.more_items ?? []) {
      if (!sameSet(Object.keys(m ?? {}), ["sku", "copies"])) problems.push({ surface: "supplier", at: i, problem: "quote_item_keys" });
    }
    if (!sameSet(keys.filter((k) => k !== "more_items"), SUPPLIER_QUOTE_KEYS)) problems.push({ surface: "supplier", at: i, problem: "quote_keys", extra: keys.filter((k) => !SUPPLIER_QUOTE_KEYS.includes(k)) });
    const extra = Object.keys(c.input?.destination ?? {}).filter((k) => !SUPPLIER_QUOTE_DESTINATION_KEYS.includes(k));
    if (extra.length) problems.push({ surface: "supplier", at: i, problem: "quote_destination_keys", extra });
  }
  surfaces.push({
    name: "2b supplier calls",
    kind: "http_out",
    content: JSON.stringify(supplierCalls.map((c) => (c.op === "createOrder" ? { op: c.op, input: { ...c.input, payload: mask(c.input?.payload ?? c.input, ALLOWED_P.supplier) } } : c))),
  });

  // 2c mail
  for (const [i, m] of mail.entries()) {
    const keys = Object.keys(m ?? {});
    if (!sameSet(keys, MAIL_KEYS)) problems.push({ surface: "mail", at: i, problem: "message_keys", extra: keys.filter((k) => !MAIL_KEYS.includes(k)) });
    const allowed = MAIL_TEMPLATES[m?.template];
    if (!allowed) problems.push({ surface: "mail", at: i, problem: "unknown_template" });
    else if (!sameSet(Object.keys(m.params ?? {}), allowed)) problems.push({ surface: "mail", at: i, problem: "param_keys", extra: Object.keys(m.params ?? {}).filter((k) => !allowed.includes(k)) });
    for (const k of MAIL_URL_KEYS) {
      const u = m?.params?.[k];
      if (typeof u !== "string" || k === "tracking_url") continue;
      if (sitePrefixes.length && !sitePrefixes.some((p) => u.startsWith(p))) problems.push({ surface: "mail", at: i, problem: "mail_url_off_site", field: k });
    }
    const text = JSON.stringify(m);
    if (/<img|data:image|\.png|\.jpe?g|cid:/i.test(text)) problems.push({ surface: "mail", at: i, problem: "image_in_mail" });
    if (/attachment/i.test(text)) problems.push({ surface: "mail", at: i, problem: "attachment_in_mail" });
  }
  const registerQuestions = [...new Set(mail.flatMap((m) => MAIL_PERSONAL_PARAMS.filter((k) => m?.params && k in m.params).map((k) => `${m.template}.params.${k}`)))];
  surfaces.push({ name: "2c order mail", kind: "mail", content: JSON.stringify(mail.map((m) => mask(m, ALLOWED_P.mail))) });

  // Exception artifacts (#82 with #66/#67): what an operator or the log sees
  // when an order goes wrong. Nothing personal is allowed in either, so
  // nothing is masked. Present only when the caller captured them.
  const exc = captures.exceptions;
  let attention = 0;
  if (exc?.attention !== undefined) {
    const items = exc.attention ?? [];
    attention = items.length;
    for (const [i, it] of items.entries()) {
      const keys = Object.keys(it ?? {});
      if (!sameSet(keys, ATTENTION_ITEM_KEYS)) problems.push({ surface: "exceptions", at: i, problem: "attention_keys", extra: keys.filter((k) => !ATTENTION_ITEM_KEYS.includes(k)) });
    }
    surfaces.push({ name: "2d ops attention queue", kind: "alert", content: JSON.stringify(items) });
  }
  if (typeof exc?.log === "string") surfaces.push({ name: "2e worker log", kind: "log", content: exc.log });

  const findings = scan(surfaces, { includeReserved: true });
  const report = buildReport(surfaces, findings);
  const byTemplate = {};
  for (const m of mail) byTemplate[m?.template ?? "?"] = (byTemplate[m?.template ?? "?"] ?? 0) + 1;
  return {
    findings,
    problems,
    registerQuestions,
    report,
    counts: { payment_creates: creates.length, refunds: refunds.length, supplier_orders: orders.length, supplier_cancels: cancels.length, mail: mail.length, mail_by_template: byTemplate, attention_items: attention },
  };
}
