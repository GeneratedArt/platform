// emit(env, event, props): validate against the registry, then write one
// datapoint (REL-604a #41). Layout: indexes = [event], blobs = [event, then
// property values in registry order], doubles = [1]. The index is never tied
// to a session or an account.
//
// Unknown input never reaches the sink: under LOG_STRICT=1 it throws,
// otherwise it is dropped, counted and logged as `analytics_rejected` with
// the reason only (the rejected name or value is not logged).

import type { Env } from "../types";
import { logEvent } from "../lib/log";
import { validate, type Rejection } from "./events";
import { sinkFor, type AnalyticsSink } from "./sinks";

let rejected = 0;
export function rejectedEventCount(): number {
  return rejected;
}

export type EmitResult = "written" | "no_sink" | Rejection;

export function emit(env: Env, event: string, props: Record<string, unknown> = {}, sink: AnalyticsSink | null = sinkFor(env)): EmitResult {
  const v = validate(event, props);
  if (!v.ok) {
    if (env.LOG_STRICT === "1") throw new Error(`analytics: ${v.reason}`);
    rejected++;
    logEvent("analytics_rejected", { reason: v.reason }, "warn");
    return v.reason;
  }
  if (!sink) return "no_sink";
  try {
    sink.write({ indexes: [event], blobs: v.blobs, doubles: [1] });
  } catch {
    // Analytics never breaks a request.
    return "no_sink";
  }
  return "written";
}
