// Delivery address validation and normalisation (REL-402 #57). Pure.
// NFC, trimmed, control characters rejected, per-field lengths, upper-case
// alpha-2 country, postal code matched against the country's pattern from
// the catalogue, region required where the country row says so.
// No phone number is collected in v1.

export interface ShipTo {
  name: string;
  line1: string;
  line2: string;
  city: string;
  region: string;
  postal_code: string;
  country: string;
}

export interface FieldError {
  field: keyof ShipTo | "ship_to";
  code: "required" | "too_long" | "invalid_characters" | "invalid_format" | "not_a_string";
}

export interface CountryRule {
  postal_code_pattern: string | null;
  region_required: number;
}

const LIMITS: Record<keyof ShipTo, [min: number, max: number]> = {
  name: [1, 70],
  line1: [1, 100],
  line2: [0, 100],
  city: [1, 60],
  region: [0, 60],
  postal_code: [1, 16],
  country: [2, 2],
};
export const SHIP_TO_FIELDS = Object.keys(LIMITS) as (keyof ShipTo)[];

// C0, DEL, C1, and the Unicode line/paragraph separators and bidi overrides.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

export function normaliseShipTo(
  input: unknown,
  rule: (country: string) => CountryRule | null,
): { ok: true; value: ShipTo } | { ok: false; fields: FieldError[]; unknownField?: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, fields: [{ field: "ship_to", code: "required" }] };
  const raw = input as Record<string, unknown>;
  for (const k of Object.keys(raw)) if (!(SHIP_TO_FIELDS as string[]).includes(k)) return { ok: false, fields: [], unknownField: `ship_to.${k}` };
  const fields: FieldError[] = [];
  const out = {} as ShipTo;
  for (const f of SHIP_TO_FIELDS) {
    const v = raw[f] ?? "";
    if (typeof v !== "string") { fields.push({ field: f, code: "not_a_string" }); continue; }
    const s = v.normalize("NFC").trim();
    const [min, max] = LIMITS[f];
    if (CONTROL.test(s)) { fields.push({ field: f, code: "invalid_characters" }); continue; }
    if (s.length < min) { fields.push({ field: f, code: "required" }); continue; }
    if (s.length > max) { fields.push({ field: f, code: "too_long" }); continue; }
    out[f] = s;
  }
  if (out.country !== undefined) {
    out.country = out.country.toUpperCase();
    if (!/^[A-Z]{2}$/.test(out.country)) fields.push({ field: "country", code: "invalid_format" });
  }
  if (fields.length) return { ok: false, fields };
  const r = rule(out.country);
  if (r) {
    if (r.postal_code_pattern) {
      out.postal_code = out.postal_code.toUpperCase();
      if (!new RegExp(r.postal_code_pattern).test(out.postal_code)) fields.push({ field: "postal_code", code: "invalid_format" });
    }
    if (r.region_required === 1 && !out.region) fields.push({ field: "region", code: "required" });
  }
  return fields.length ? { ok: false, fields } : { ok: true, value: out };
}

export function maskPostalCode(pc: string): string {
  return pc.length <= 2 ? "••" : pc.slice(0, 2) + "•".repeat(Math.min(4, pc.length - 2));
}
