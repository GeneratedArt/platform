// The published sale terms an order was placed under (REL-408 #56, REL-400
// #58). _data/policies.json is the append-only register: the hash covers the
// page's text and the owner's values shown in it (scripts/check_commerce_data.mjs).

import policies from "../../../../_data/policies.json";
import type { Env } from "../types";

/** The hash of the terms text in force, or null when TERMS_VERSION names no registered version. */
export function saleTermsHash(env: Pick<Env, "TERMS_VERSION">): string | null {
  const version = (env.TERMS_VERSION ?? "").trim();
  return policies.versions.find((v) => v.kind === "sale_terms" && v.version === version)?.text_sha256 ?? null;
}
