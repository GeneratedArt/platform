/**
 * Capture records with provenance (REL-106, #48).
 *
 * Every capture says where its data came from and whether it is an example. An example capture
 * is labelled wherever it is shown and is never offered for Keep or for an order; the server
 * refuses a sample recipe as well (REL-305 #46), so this is the visible half of the guard, not
 * the only one.
 *
 * `capture_id` is random, never derived from data. The preview number is text labelled
 * "preview"; it is not put in a file name or a URL. The download name is a constant.
 */
import type { Path } from "./state";

export type CaptureSource = "sample" | "file_import" | "oauth_api";

export interface CaptureRecord {
  capture_id: string;
  source_class: CaptureSource;
  is_example: boolean;
  style: string;
  engine_version: string;
  /** Position in the drawing, ms. */
  t_ms: number;
  /** In memory only: the frame as a data: URL. */
  src: string;
  /** In memory only: the 32-bit preview number as text. */
  preview: string;
  /** In memory only: the visible text description (style and palette words only). */
  desc: string;
  /**
   * In memory only, own data only: the 0..1 recipe and D4 bands of the window this capture was
   * drawn from, so Keep sends this capture's window even after the window is changed.
   */
  own?: { recipe: number[]; bands: { signal_kind?: string; duration_band?: string; coverage_band?: string } };
}

export const DOWNLOAD_NAME = "generatedart-piece.png";

export const EXAMPLE_GUARD = "An example cannot be kept or ordered. If one were sent to us anyway, our server would refuse it.";
export const EXAMPLE_BAND = "Example · not real data";

export function sourceClassFor(path: Path): CaptureSource {
  return path === "example" ? "sample" : path === "import" ? "file_import" : "oauth_api";
}

function randomId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** A capture id this module mints: a UUIDv4, or 32 random hex where randomUUID is missing. */
export const CAPTURE_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[0-9a-f]{32})$/;

/**
 * `capture_id` is given only to rebuild a capture this browser minted before (a reload or the
 * sign-in return, #243's LocalDraft schema 2), so its Keep key replays; any other value is ignored
 * and a fresh random id is minted.
 */
export function newCapture(p: { path: Path; style: string; engineVersion: string; tSeconds: number; src: string; preview: string; desc: string; own?: CaptureRecord["own"]; capture_id?: string }): CaptureRecord {
  const example = p.path === "example";
  return {
    capture_id: !example && p.capture_id && CAPTURE_ID.test(p.capture_id) ? p.capture_id : randomId(),
    source_class: sourceClassFor(p.path),
    is_example: p.path === "example",
    style: p.style,
    engine_version: p.engineVersion,
    t_ms: Math.max(0, Math.round(p.tSeconds * 1000)),
    src: p.src,
    preview: p.preview,
    desc: p.desc,
    ...(!example && p.own ? { own: { recipe: [...p.own.recipe], bands: { ...p.own.bands } } } : {}),
  };
}

/** Keep and order are offered only for a capture of the visitor's own data. */
export const keepable = (c: CaptureRecord | undefined | null): boolean => !!c && !c.is_example && c.source_class !== "sample";
