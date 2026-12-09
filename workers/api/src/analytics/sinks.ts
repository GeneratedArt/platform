// Analytics sinks (REL-604a #41). Analytics Engine in deployed environments;
// a mock under ANALYTICS_MOCK=1 (CI and local) that keeps datapoints in memory
// and prints each as an allow-listed `analytics_event` log line, so the
// wrangler dev smoke and the leak scan can see exactly what would be written.

import type { Env } from "../types";
import { logEvent } from "../lib/log";

export interface Datapoint {
  indexes: [string];
  blobs: string[];
  doubles: [number];
}

export interface AnalyticsSink {
  write(dp: Datapoint): void;
}

export const mockDatapoints: Datapoint[] = [];

export const mockSink: AnalyticsSink = {
  write(dp) {
    mockDatapoints.push(dp);
    logEvent("analytics_event", { event: dp.indexes[0], props: dp.blobs.slice(1) });
  },
};

export function sinkFor(env: Env): AnalyticsSink | null {
  if (env.ANALYTICS_MOCK === "1") return mockSink;
  if (env.ANALYTICS) return { write: (dp) => env.ANALYTICS!.writeDataPoint(dp) };
  return null;
}
