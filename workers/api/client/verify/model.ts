/**
 * /verify/ and the order page's certificate panel (REL-508, #86): pure
 * model. The lookup contract is S07's #219:
 *   POST /v1/certificates/lookup {id}  → valid | revoked | example | 404 not_found | 429
 *   GET  /v1/certificates/status       → {issuing}
 *   GET|PATCH /v1/orders/:id/certificate (owner; PATCH {public_title|null})
 * Nothing here reads or writes a URL. The id is only ever sent in a body.
 */

export const EXAMPLE_ID = "GA-EXAMPLE-C-0001";
const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{17}$/;

/**
 * What the buyer typed → the id the registry keys on. Case, spaces and
 * dashes do not matter; the Crockford look-alikes I, L and O read as 1, 1
 * and 0. Returns null for anything that cannot be a certificate number, so
 * a typo is answered locally without a request only when it is empty.
 */
export function normaliseId(raw: string): string {
  const s = raw.toUpperCase().replace(/[\s\-‐-―_.]/g, "");
  if (s.startsWith("GAEXAMPLEC")) return "GA-EXAMPLE-C-" + s.slice(10);
  if (s.startsWith("GAC")) {
    const body = s.slice(3).replace(/[IL]/g, "1").replace(/O/g, "0");
    return "GA-C-" + body;
  }
  return s;
}
export const isExampleId = (id: string) => id.startsWith("GA-EXAMPLE-C-");
export const looksLikeId = (id: string) => isExampleId(id) || (id.startsWith("GA-C-") && CROCKFORD.test(id.slice(5)));

export interface ValidCert {
  status: "valid";
  certificate_id: string;
  title: string | null;
  edition: string;
  product: { name: string; size_label: string; paper: string };
  order_month: string;
}
export type LookupBody = ValidCert | { status: "revoked"; certificate_id: string } | { status: "example" };

export type Outcome =
  | { kind: "found"; cert: ValidCert }
  | { kind: "revoked"; id: string }
  | { kind: "example" }
  | { kind: "notfound"; shown: string }
  | { kind: "notissued" }
  | { kind: "limited"; resetAt: number | null }
  | { kind: "failed"; offline: boolean };

/** One HTTP answer → one outcome. A 404 is the same for every unknown id. */
export function outcomeOf(status: number, body: unknown, shown: string, issuing: boolean | null): Outcome {
  const b = (body ?? {}) as Record<string, unknown>;
  if (status === 200 && b.status === "valid" && typeof b.certificate_id === "string") return { kind: "found", cert: b as unknown as ValidCert };
  if (status === 200 && b.status === "revoked" && typeof b.certificate_id === "string") return { kind: "revoked", id: b.certificate_id };
  if (status === 200 && b.status === "example") return { kind: "example" };
  if (status === 404) return issuing === false ? { kind: "notissued" } : { kind: "notfound", shown };
  if (status === 429) return { kind: "limited", resetAt: typeof b.reset_at === "number" ? b.reset_at : null };
  return { kind: "failed", offline: status === 0 };
}

export const UNTITLED = "Untitled piece";

/** The rows a found certificate shows: the registry's fields and nothing else. */
export function foundRows(c: ValidCert): Array<[string, string]> {
  return [
    ["certificate", c.certificate_id],
    ["status", "Valid"],
    ["edition", `${c.edition || "1 of 1"} · one print exists`],
    ["print", c.product.name],
    ["size", c.product.size_label],
    ["paper", c.product.paper],
    ["order month", c.order_month],
    ["issued by", "GeneratedArt"],
  ];
}

/** The example: title, edition, print specification and order month only. */
export const EXAMPLE_ROWS: Array<[string, string]> = [
  ["edition", "1 of 1 · one print exists"],
  ["print", "Giclée print"],
  ["size", "30 × 40 cm"],
  ["paper", "Archival matte paper"],
  ["order month", "0000-00 · example"],
];
export const EXAMPLE_TITLE = "An example piece";

export interface Copy { heading: string; lede: string; label?: string; box?: string; tone?: "ok" | "warn" | "err" | "info" }

export function copyOf(o: Outcome | { kind: "default" }): Copy {
  switch (o.kind) {
    case "default":
      return { heading: "Check a certificate.", lede: "Every delivered print comes with a certificate number. Enter it to confirm that the certificate is ours and which print it belongs to." };
    case "found":
      return { heading: "This certificate is valid.", lede: "We issued it for one print. The details below are everything the registry holds about it.", label: "Valid", box: `${o.cert.certificate_id} was issued by GeneratedArt for one print.`, tone: "ok" };
    case "revoked":
      return { heading: "This certificate was withdrawn.", lede: "We issued this number and later withdrew it, so it no longer stands for a print. The registry holds nothing else about it.", label: "Withdrawn", box: `${o.id} is no longer valid. This answer says nothing about any order or any person.`, tone: "err" };
    case "example":
      return { heading: "This is the example number.", lede: "Numbers that start with GA-EXAMPLE-C- are never issued. The example below shows what a certificate looks like; it belongs to no print.", label: "Example · not a certificate", box: "No print has this number. It shows the layout of a certificate and proves nothing about any print.", tone: "info" };
    case "notfound":
      return { heading: "No certificate has this number.", lede: "Check the number on the card and try again. Dashes and spaces do not matter.", label: "Not found", box: `${o.shown} is not in the registry. This answer says nothing about any order or any person; it only means that we did not issue a certificate with this number.`, tone: "err" };
    case "notissued":
      return { heading: "Certificates are not issued yet.", lede: "The certificate registry is not open yet. Until it opens there is nothing to look up.", label: "Not open yet", box: "No certificate has been issued yet, so no certificate number is valid today. A number shown to you before the registry opens did not come from us.", tone: "warn" };
    case "limited":
      return { heading: "Check a certificate.", lede: "Every delivered print comes with a certificate number. Enter it to confirm that the certificate is ours and which print it belongs to.", label: "Too many checks", box: "This network has checked many numbers in a short time. Wait 10 minutes and try again. Nothing was looked up.", tone: "warn" };
    case "failed":
      return { heading: "Check a certificate.", lede: "Every delivered print comes with a certificate number. Enter it to confirm that the certificate is ours and which print it belongs to.", label: "Not checked", box: o.offline ? "You are offline, so the number was not checked. Try again when you are back online." : "We could not check the number just now. This says nothing about the certificate. Try again in a moment.", tone: "warn" };
  }
}

/** The sentence a screen reader hears for each outcome (live region). */
export function announcement(o: Outcome): string {
  const c = copyOf(o);
  return c.box ? `${c.heading} ${c.box}` : c.heading;
}

export const EMPTY_ERROR = "Enter the certificate number from the card.";
export const NOT_OPEN_REASON = "Not available: no certificate has been issued yet.";
export const LIMIT_REASON = "Not available for 10 minutes: too many checks from this network.";

// ── order page: the certificate title ──────────────────────────────────
export const TITLE_MAX = 60;
export const TITLE_WARNING = "Anyone with the certificate number can read this title. Do not put dates, times or readings from your data in it.";
export const TITLE_HELP = `Up to ${TITLE_MAX} characters. Without a title the certificate says “${UNTITLED}”.`;

/** The same rule as the server's titleOk; returns the message to show, or null. */
export function titleError(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "Enter a title, or remove the title instead.";
  if (s.length > TITLE_MAX) return `Use at most ${TITLE_MAX} characters.`;
  if (/[\u0000-\u001f\u007f-\u009f<>]/.test(s) || /&[#a-z0-9]+;/i.test(s)) return "Use plain text: no angle brackets, line breaks or HTML codes.";
  return null;
}

export function titleFailure(status: number, code: string): string {
  if (status === 400) return "Use plain text of 1 to 60 characters: no angle brackets, line breaks or HTML codes.";
  if (status === 409) return "This certificate was withdrawn, so its title can no longer change.";
  if (status === 401 || status === 403) return "Sign in with the email you ordered with to change the title. Only the person who placed the order can change it.";
  if (status === 404) return "We could not find the certificate for this order. Reload the page.";
  if (status === 0) return code === "timeout" ? "The title was not saved: the request took too long. Try again." : "The title was not saved: you are offline. Try again when you are back online.";
  return "The title was not saved. Try again in a moment.";
}
