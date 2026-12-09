// Masking shared by order lookup (REL-105 #78), the order page
// (REL-504 #68) and support views (REL-509 #76). A masked value names
// enough to recognise the order and nothing that locates a person.

export interface Destination {
  name?: string | null;
  line1?: string | null;
  line2?: string | null;
  postcode?: string | null;
  city?: string | null;
  country?: string | null; // ISO 3166-1 alpha-2
  phone?: string | null;
}

/** "J. D. · Example City · FR" — recipient initials, city, country. */
export function maskDestination(d: Destination): { initials: string; city: string; country: string } {
  const initials = (d.name ?? "")
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((p) => `${[...p][0]!.toUpperCase()}.`)
    .join(" ");
  return { initials, city: (d.city ?? "").trim(), country: (d.country ?? "").trim().toUpperCase().slice(0, 2) };
}

/** "b•••@e•••.com" — first character of the local part and of the domain
 *  label, the top-level domain kept. */
export function maskEmail(emailNorm: string): string {
  const at = emailNorm.lastIndexOf("@");
  if (at <= 0) return "•••";
  const local = emailNorm.slice(0, at);
  const domain = emailNorm.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  const label = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${[...local][0]}•••@${[...label][0] ?? ""}•••${tld}`;
}

/** Upper case, spaces and dashes removed; null unless 6–20 of A–Z 0–9. */
export function normaliseOrderNumber(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{6,20}$/.test(s) ? s : null;
}
