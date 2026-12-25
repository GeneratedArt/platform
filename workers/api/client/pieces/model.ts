/**
 * REL-306 (#52): what the library and piece pages show, as pure functions
 * (unit-tested in node). The provenance panel shows exactly the seven
 * fields D4 allows, then one fixed sentence. The kept number is page text
 * only: never a URL, href, download attribute, filename, title or event.
 */
import { describeArtwork } from "../lib/describe";

export interface PieceSummary { id: string; is_sample: boolean; orderable: boolean; style_id: string; engine_version: string; kept_at: number | null; preview_url: string; provenance?: Provenance }
export interface Provenance { source_class: string; signal_kind: string; duration_band: string; coverage_band: string }
/** `paid`: money was taken, so the order stays when the piece is deleted. */
export interface PieceOrder { id: string; public_number: string; status_label: string; paid: boolean }
export interface PieceDetail extends PieceSummary {
  kept_number: string;
  capture_t_ms: number;
  provenance: Provenance;
  recipe?: { points_q16: number[] };
  on_delete?: OnDelete;
  orders?: PieceOrder[];
}

export const NO_DATES_SENTENCE = "No dates or measured values are stored.";
export const PROVENANCE_FIELDS = ["Source", "Signal", "Length", "Coverage", "Style", "Engine", "Capture time"] as const;

const SOURCE: Record<string, string> = { connect: "Connected service", import: "Imported file", sample: "Example" };
const SIGNAL: Record<string, string> = {
  heart_rate: "Heart rate", workout_heart_rate: "Workout heart rate", sleep_stage: "Sleep stages", steps: "Steps", other: "Other series",
};
const STYLE: Record<string, string> = { flow: "Flow", pigment: "Pigment", diffuse: "Diffuse", light: "Light", geo: "Geometric", type: "Type" };
const COVERAGE: Record<string, string> = { full: "Complete", most: "Most of the window", partial: "Partial", sparse: "Sparse" };

const label = (m: Record<string, string>, v: string) => m[v] ?? v.replace(/_/g, " ");

/** "12.0 s into the animation": the capture time is animation time, never a clock time. */
export function captureLabel(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s into the animation`;
}

export function provenanceRows(p: PieceDetail): Array<[string, string]> {
  return [
    ["Source", label(SOURCE, p.provenance.source_class)],
    ["Signal", label(SIGNAL, p.provenance.signal_kind)],
    ["Length", p.provenance.duration_band],
    ["Coverage", label(COVERAGE, p.provenance.coverage_band)],
    ["Style", label(STYLE, p.style_id)],
    ["Engine", p.engine_version],
    ["Capture time", captureLabel(p.capture_t_ms)],
  ];
}

export function describe(p: Pick<PieceSummary, "style_id">): string {
  return describeArtwork(p.style_id);
}

/** "2026-12-20, 14:32 UTC": to the minute, because two pieces can come from the same window. */
export const keptAt = (s: number) => `${new Date(s * 1000).toISOString().slice(0, 16).replace("T", ", ")} UTC`;

/** What tells two cards of one style apart. The kept number is not in the list (REL-303). */
export function cardFacts(p: PieceSummary): string[] {
  const v = p.provenance;
  return [
    ...(v ? [`${label(SOURCE, v.source_class)} · ${label(SIGNAL, v.signal_kind)}`, v.duration_band] : []),
    ...(p.kept_at ? [`Kept ${keptAt(p.kept_at)}`] : []),
  ];
}

/** A line of text with links in it, and lines under a heading. */
export interface Link { href: string; text: string }
export type Line = string | Array<string | Link>;
export interface Group { title: string; lines: Line[] }

/** `linked`: the orders pages are open (the `orders` release flag). */
export function orderLine(o: Pick<PieceOrder, "id" | "public_number"> & { status_label?: string }, linked: boolean): Line {
  const name = `Order ${o.public_number}`, state = o.status_label ? ` · ${o.status_label}` : "";
  return linked ? [{ href: `/orders/view/?o=${encodeURIComponent(o.id)}`, text: name + state }] : name + state;
}

/** What GET /v1/pieces/:id says deleting does to the piece's orders (REL-309 #77). */
export interface OnDelete { unpaid_checkout: boolean; kept: string[] | null; kept_until: string | null }

export const ORDERS_TITLE = "Orders for this piece";
/** The server's label of an order whose checkout is open (orders/list.ts); deleting the piece closes it. */
export const AWAITING_PAYMENT = "Awaiting payment";

const printFile = (until: string | null) =>
  `We keep the print file ${until ? `until ${until.slice(0, 10)}` : "until the order is finished and the time for a reprint has passed"}.`;
const ORDER_RECORD = "We keep the record of each order, with your name, your email and the delivery address.";
const TAILS = "Backups are purged within 30 days and logs within 7 days.";

/** What deleting does, before it is confirmed: the piece's orders first, then the D12 lines. */
export function deleteConsequences(on?: OnDelete | null, orders?: PieceOrder[], linked = false): Group[] {
  const lines: Line[] = [];
  if (on?.unpaid_checkout) lines.push("The checkout you started for this piece is closed. You are not charged.");
  if (on?.kept?.length) {
    const n = orders?.filter((o) => o.paid).length ?? 1;
    lines.push(`${n > 1 ? `This piece has ${n} paid orders. Deleting the piece does not cancel or refund them.` : "This piece has a paid order. Deleting the piece does not cancel or refund it."} ${printFile(on.kept_until)}`);
  }
  if (lines.length || orders?.length) lines.push(ORDER_RECORD, ...(orders ?? []).map((o) => orderLine(o, linked)));
  return [
    ...(lines.length ? [{ title: ORDERS_TITLE, lines }] : orders ? [{ title: "No order uses this piece", lines: ["Nothing is held back for a print."] }] : []),
    { title: "Deleted now", lines: ["The recipe, the stored preview and the kept number, from our servers.", "Print files for this piece that are not part of an order."] },
    {
      title: "Still kept",
      lines: [
        ["The record that you agreed to keep a recipe. Deleting this piece does not withdraw that agreement. You can withdraw it under ", PRIVACY, ". That deletes every piece you have kept."],
        TAILS,
      ],
    },
    { title: "After that", lines: ["The piece cannot be opened or drawn again, and no new print can be ordered from it. This cannot be undone.", "Anything on your own device or in your wearable account is not touched."] },
  ];
}
const PRIVACY: Link = { href: "/account/privacy/", text: "Account, Privacy" };

/** What the piece page hands to the library about a deletion: never the piece id. */
export interface Deleted { kept: string[] | null; kept_until: string | null; orders: PieceOrder[] }

export function deletedLines(d: Deleted, linked: boolean): Line[] {
  const paid = d.orders.filter((o) => o.paid).length;
  // The server kept something for a paid order that the page did not know: the states it read are out of date.
  const stale = !!d.kept?.length && !paid;
  const now = (o: PieceOrder) => (stale ? undefined : !o.paid && o.status_label === AWAITING_PAYMENT ? "Checkout closed, not charged" : o.status_label);
  return [
    "The recipe, the stored preview and the kept number were removed from our servers. This cannot be undone.",
    ...(d.kept?.length ? [`Deleting the piece did not cancel or refund ${paid > 1 ? `its ${paid} paid orders` : "its paid order"}. ${printFile(d.kept_until)}`] : []),
    ...(d.kept?.length || d.orders.length ? [ORDER_RECORD] : []),
    ...d.orders.map((o) => orderLine({ ...o, status_label: now(o) }, linked)),
    `We also keep the record that you agreed to keep a recipe. ${TAILS}`,
  ];
}

export const viewHref = (id: string) => `/pieces/view/?id=${encodeURIComponent(id)}`;
export const proofHref = (id: string) => `/pieces/proof/?id=${encodeURIComponent(id)}`;

/** DELETE /v1/pieces/:id answered 409 payment_in_progress: the checkout for this piece was paid a moment ago. */
export const DELETE_PAID =
  "The order for this piece has just been paid, so it was not deleted. You can cancel the order from its page, or delete the piece again in a minute: the print is then still made.";

/** DELETE /v1/pieces/:id answered 409 deferred_live_order (REL-309 #77): a paid order still needs this piece's print file. */
export const DELETE_DEFERRED =
  "This piece is in a paid order we are still preparing to print, so it cannot be deleted yet. Nothing was deleted, and our team has been told. Try again later.";
