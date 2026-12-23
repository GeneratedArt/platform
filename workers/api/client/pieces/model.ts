/**
 * REL-306 (#52): what the library and piece pages show, as pure functions
 * (unit-tested in node). The provenance panel shows exactly the seven
 * fields D4 allows, then one fixed sentence. The kept number is page text
 * only: never a URL, href, download attribute, filename, title or event.
 */
import { describeArtwork } from "../lib/describe";

export interface PieceSummary { id: string; is_sample: boolean; orderable: boolean; style_id: string; engine_version: string; kept_at: number | null; preview_url: string }
export interface PieceDetail extends PieceSummary {
  kept_number: string;
  capture_t_ms: number;
  provenance: { source_class: string; signal_kind: string; duration_band: string; coverage_band: string };
  recipe?: { points_q16: number[] };
  on_delete?: OnDelete;
}

export const NO_DATES_SENTENCE = "No dates or measured values are stored.";
export const PROVENANCE_FIELDS = ["Source", "Signal", "Length", "Coverage", "Style", "Engine", "Capture time"] as const;

const SOURCE: Record<string, string> = { connect: "Connected service", import: "Imported file", sample: "Example" };
const SIGNAL: Record<string, string> = {
  heart_rate: "Heart rate", workout_heart_rate: "Workout heart rate", sleep_stage: "Sleep stages", steps: "Steps", other: "Other series",
};
const STYLE: Record<string, string> = { flow: "Flow", pigment: "Pigment", diffuse: "Diffuse", light: "Light", geo: "Geometric", type: "Type" };
const COVERAGE: Record<string, string> = { complete: "Complete", most: "Most of the window", partial: "Partial", sparse: "Sparse" };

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

/** What GET /v1/pieces/:id says deleting does to the piece's orders (REL-309 #77). */
export interface OnDelete { unpaid_checkout: boolean; kept: string[] | null; kept_until: string | null }

/** The D12 lines, preceded by what happens to an order of this piece. */
export function deleteConsequences(on?: OnDelete | null): string[] {
  const lines = [
    "Deleting removes the recipe, the stored preview and the kept number from our servers now.",
    "Backups are purged within 30 days and logs within 7 days.",
    "This cannot be undone.",
  ];
  if (on?.kept?.length) {
    const until = on.kept_until ? `until ${on.kept_until.slice(0, 10)}` : "until the order is finished and the time for a reprint has passed";
    lines.unshift(`This piece has a paid order. Deleting the piece does not cancel or refund it. We keep the order record, and the print file ${until}.`);
  }
  if (on?.unpaid_checkout) lines.unshift("The checkout you started for this piece is closed. You are not charged.");
  return lines;
}

export const viewHref = (id: string) => `/pieces/view/?id=${encodeURIComponent(id)}`;
export const proofHref = (id: string) => `/pieces/proof/?id=${encodeURIComponent(id)}`;

/** DELETE /v1/pieces/:id answered 409 payment_in_progress: the checkout for this piece was paid a moment ago. */
export const DELETE_PAID =
  "The order for this piece has just been paid, so it was not deleted. You can cancel the order from its page, or delete the piece again in a minute: the print is then still made.";

/** DELETE /v1/pieces/:id answered 409 deferred_live_order (REL-309 #77): a paid order still needs this piece's print file. */
export const DELETE_DEFERRED =
  "This piece is in a paid order we are still preparing to print, so it cannot be deleted yet. Nothing was deleted, and our team has been told. Try again later.";
