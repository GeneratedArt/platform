// Commerce log lines (#55-#68) through the one sink (src/lib/log.ts, #40).
// Every line is message type "commerce" with an `event` name; alerts are
// `alert_{name}` at error level. Fields are ids, states and codes only: the
// LOG_FIELDS.commerce allow-list drops anything else (an email, an
// address, a provider body never has a key here).

import { logEvent, type LogLevel } from "./log";

export type CommerceFields = Record<string, string | number | boolean | null | undefined>;

export function commerceLog(event: string, fields: CommerceFields = {}, level: LogLevel = "warn"): void {
  logEvent("commerce", { event, ...fields }, level);
}

export function commerceAlert(event: string, fields: CommerceFields = {}): void {
  logEvent("commerce", { event: `alert_${event}`, ...fields }, "error");
}
