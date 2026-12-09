/**
 * REL-303 (#45): the derivation stage `POST /v1/pieces` runs (REL-305 #46).
 * Parse strictly, classify samples, compute the kept number. Fails closed
 * with `derivation_unconfigured` when SIGNAL_SALT is missing or short.
 */
import { parseKeepRequest, type KeepRequest } from "./recipe";
import { deriveKeptNumber, NumberError } from "./number";
import { classifySource } from "./samples";

export interface Derived {
  request: KeepRequest;
  kept_number: string;
  number_version: number;
  salt_version: number;
  source_class: "import" | "connect" | "sample";
  point_count: number;
}

export class DerivationUnconfigured extends Error {
  code = "derivation_unconfigured" as const;
  status = 503 as const;
}

export async function deriveAtKeep(salt: string | undefined, body: unknown): Promise<Derived> {
  const request = parseKeepRequest(body);
  try {
    const n = await deriveKeptNumber(salt, { schema_version: request.schema_version, engine_version: request.engine_version, style_id: request.style_id, points_q16: request.recipe.points_q16 });
    return { request, ...n, source_class: await classifySource(request.recipe.points_q16, request.provenance.source_class), point_count: request.recipe.points_q16.length };
  } catch (e) {
    if (e instanceof NumberError && e.code === "salt_unconfigured") throw new DerivationUnconfigured("derivation_unconfigured");
    throw e;
  }
}
