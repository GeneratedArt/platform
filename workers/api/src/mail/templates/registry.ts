// Template registry (REL-110 #33). Each template is a pure function from a
// closed params object to {subject, text, html}. REL-302 (#44), REL-405
// (#65) and REL-406 (#66) add their templates here.
//
// Hard rule, enforced by test/mail.templates.test.mjs: no template may
// accept an artwork input (recipe, points, window time, device or provider
// name, signal kind, style name, preview or kept number, image).
import type { RenderedMail } from "./layout";
import { signInCode } from "./email_code";
import { consentReceipt } from "./consent_receipt";
import { orderLookupCode } from "./order_lookup_code";
import { accountDeleted } from "./account_deleted";
import { exportReady } from "./export_ready";
import { orderReceipt } from "../../orders/templates/order_receipt";
import { orderShipped } from "./order_shipped";
import { orderCancelled } from "../../orders/templates/order_cancelled";
import { NOTICE_TEMPLATE_DEFS } from "../../notify/templateDefs";
import { supportReceived } from "../../support/template";

export interface TemplateDef<P = unknown> {
  name: string;
  version: number;
  paramKeys: readonly string[];
  validate(params: Record<string, unknown>): P;
  render(params: P): RenderedMail;
}

export const TEMPLATES: Record<string, TemplateDef<any>> = {
  [signInCode.name]: signInCode,
  [consentReceipt.name]: consentReceipt,
  [orderLookupCode.name]: orderLookupCode,
  [accountDeleted.name]: accountDeleted,
  [exportReady.name]: exportReady,
  // S07 order mail (REL-405 #65, REL-503 #63), sent through src/mail/orderMail.ts.
  [orderReceipt.name]: orderReceipt,
  [orderShipped.name]: orderShipped,
  // REL-406 (#66) cancellation, REL-505 (#84) the five order notices and
  // REL-507 (#85) support_received: S07's TemplateDefs, registered by S06.
  [orderCancelled.name]: orderCancelled,
  ...Object.fromEntries(NOTICE_TEMPLATE_DEFS.map((d) => [d.name, d])),
  [supportReceived.name]: supportReceived,
};

// Param names that would carry artwork or health-derived inputs. A
// template that declares one of these fails the registry test.
export const FORBIDDEN_PARAM_PATTERNS: RegExp[] = [
  /recipe/i, /point/i, /sample/i, /signal/i, /window/i, /start/i, /end_?at/i,
  /device/i, /provider/i, /style/i, /preview/i, /kept/i, /piece/i, /image/i,
  /png/i, /hr$|heart/i, /sleep/i, /workout/i, /value/i, /unit/i,
];

export function renderTemplate(
  name: string,
  params: Record<string, unknown>,
): { rendered: RenderedMail; version: number } {
  const def = TEMPLATES[name];
  if (!def) throw new Error("unknown_template");
  if (params === null || typeof params !== "object" || Array.isArray(params)) throw new Error("bad_params");
  for (const k of Object.keys(params)) {
    if (!def.paramKeys.includes(k)) throw new Error(`unknown_param:${k}`);
  }
  const p = def.validate(params);
  return { rendered: def.render(p), version: def.version };
}
