/**
 * REL-308 (#54) placement and proof page: pure logic (unit-tested in node).
 *
 * Crop units are the API's (REL-307 #53): integers in thousandths of the
 * sheet. `scale` is the artwork's size as a share of the sheet (1000 = the
 * artwork exactly fills it; at most 4000). `x`, `y` are how far the sheet
 * window starts inside the scaled artwork, so 0 ≤ x, y ≤ scale − 1000 and
 * the artwork always covers the whole print area (no paper border).
 */
export interface Crop { x: number; y: number; scale: number }

export const MIN_SCALE = 1000;
export const MAX_SCALE = 4000;
export const STEP = 5;
export const BIG_STEP = 20;
export const SCALE_STEP = 10;
export const IDENTITY: Crop = { x: 0, y: 0, scale: 1000 };

const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));

export function clampCrop(c: Crop): Crop {
  const scale = clampInt(c.scale, MIN_SCALE, MAX_SCALE);
  const max = scale - 1000;
  return { x: clampInt(c.x, 0, max), y: clampInt(c.y, 0, max), scale };
}

/** Move the artwork on the sheet: dx > 0 moves it right, dy > 0 moves it down. */
export function moveArtwork(c: Crop, dx: number, dy: number): Crop {
  return clampCrop({ ...c, x: c.x - dx, y: c.y - dy });
}

/** Change the scale around the centre of the sheet. */
export function scaleArtwork(c: Crop, d: number): Crop {
  const scale = clampInt(c.scale + d, MIN_SCALE, MAX_SCALE);
  const u = (c.x + 500) / c.scale, v = (c.y + 500) / c.scale;
  return clampCrop({ scale, x: u * scale - 500, y: v * scale - 500 });
}

export function centred(c: Crop): Crop {
  const m = (c.scale - 1000) / 2;
  return clampCrop({ scale: c.scale, x: m, y: m });
}

export const sameCrop = (a: Crop | null | undefined, b: Crop | null | undefined) =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.scale === b.scale;

export function isCrop(v: unknown): v is Crop {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return [o.x, o.y, o.scale].every(Number.isInteger) && sameCrop(clampCrop(o as unknown as Crop), o as unknown as Crop);
}

export type KeyResult = { crop: Crop; handled: true } | { handled: false };
/** Keys with focus on any placement control: arrows, Shift+arrows, + and −, 0 centres. */
export function keyAction(c: Crop, key: string, shift: boolean): KeyResult {
  const s = shift ? BIG_STEP : STEP;
  switch (key) {
    case "ArrowLeft": return { crop: moveArtwork(c, -s, 0), handled: true };
    case "ArrowRight": return { crop: moveArtwork(c, s, 0), handled: true };
    case "ArrowUp": return { crop: moveArtwork(c, 0, -s), handled: true };
    case "ArrowDown": return { crop: moveArtwork(c, 0, s), handled: true };
    case "+": case "=": return { crop: scaleArtwork(c, SCALE_STEP), handled: true };
    case "-": case "_": case "−": return { crop: scaleArtwork(c, -SCALE_STEP), handled: true };
    case "0": return { crop: centred(c), handled: true };
    default: return { handled: false };
  }
}

const pct = (n: number) => `${(Math.round(n * 10) / 10).toFixed(1)}%`;

/** The position in words, so it need not be judged by eye. */
export function readout(c: Crop): string {
  const cut = (n: number) => (n / c.scale) * 100;
  const left = cut(c.x), right = cut(c.scale - 1000 - c.x), top = cut(c.y), bottom = cut(c.scale - 1000 - c.y);
  const size = `The artwork is ${pct(c.scale / 10)} of the sheet.`;
  if (c.scale === 1000) return `${size} It fills the sheet exactly. Nothing is cut off.`;
  return `${size} Cut off: ${pct(left)} at the left, ${pct(right)} at the right, ${pct(top)} at the top, ${pct(bottom)} at the bottom. Part of the artwork is cut off.`;
}

/** CSS box of the artwork inside the sheet, in percent of the sheet. */
export function artworkBox(c: Crop) {
  return { width: c.scale / 10, height: c.scale / 10, left: -c.x / 10, top: -c.y / 10 };
}

/** Safe-area inset as a share of the master width (both from the proof). */
export function safeInsetPct(insetPx: number | null, masterW: number): number | null {
  return insetPx === null || !masterW ? null : (insetPx / masterW) * 100;
}

/**
 * Safe-area inset from the catalogue variant (GET /v1/catalog, #36), as
 * percentages of the sheet: {x, y}. Null when the catalogue does not carry
 * the sheet size and inset yet.
 */
export function catalogInsetPct(v: { sheet_mm?: { w: number; h: number } | null; safe_inset_mm?: number | null } | null | undefined): { x: number; y: number } | null {
  const s = v?.sheet_mm, mm = v?.safe_inset_mm;
  if (!s || typeof mm !== "number" || !(s.w > 0) || !(s.h > 0) || !(mm >= 0) || mm * 2 >= Math.min(s.w, s.h)) return null;
  return { x: (mm / s.w) * 100, y: (mm / s.h) * 100 };
}

export const storageKey = (pieceId: string) => `ga.proof.${pieceId}`;
export interface Saved { variant_id: string | null; crop: Crop; proof_id: string | null }
export function parseSaved(raw: string | null): Saved | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (!o || !isCrop(o.crop)) return null;
    return {
      variant_id: typeof o.variant_id === "string" ? o.variant_id : null,
      crop: o.crop,
      proof_id: typeof o.proof_id === "string" && /^[0-9a-f-]{36}$/.test(o.proof_id) ? o.proof_id : null,
    };
  } catch { return null; }
}

export type ProofState = "rendering" | "ready" | "failed" | "approved";
export interface ProofLite { id: string; version: number; state: ProofState; crop: Crop }

/** What the proof screen shows for the current placement. */
export type ProofView = "none" | "queued" | "ready" | "failed" | "approved" | "changed";
export function proofView(working: Crop, proof: ProofLite | null): ProofView {
  if (!proof) return "none";
  if (!sameCrop(working, proof.crop)) return "changed";
  return proof.state === "rendering" ? "queued" : proof.state;
}

/** Continue is possible only for an approved proof of exactly this placement. */
export function continueBlock(view: ProofView, proof: ProofLite | null): string | null {
  if (view === "approved") return null;
  if (view === "changed" && proof) return `Needs a new proof: this is not the placement in Proof ${proof.version}.`;
  if (view === "ready") return "Approve the proof first.";
  return "There is no approved proof for this placement yet.";
}

export function formatPrice(amountMinor: number, currency: string, locale?: string): string {
  const f = new Intl.NumberFormat(locale, { style: "currency", currency });
  const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
  return f.format(amountMinor / 10 ** digits);
}
