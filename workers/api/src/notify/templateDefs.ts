// REL-505 (#84): the five notice templates in the REL-110 (#33) registry
// shape (S06, `TemplateDef` in src/mail/templates/registry.ts, PR #189).
// S06 registers them with one line each:
//   import { NOTICE_TEMPLATE_DEFS } from "../../notify/templateDefs";
//   ...Object.fromEntries(NOTICE_TEMPLATE_DEFS.map((d) => [d.name, d]))
// Params are closed: order number, generic item and size, the token-free
// status link and the support page. No param name matches the registry's
// forbidden patterns (test/notify.outbox.test.mjs checks this).
import { NOTICE_KINDS, type NoticeKind } from "./kinds";
import { NOTICE_PARAM_KEYS, renderNotice, validateNotice, type NoticeParams } from "./templates";

export interface NoticeTemplateDef {
  name: NoticeKind;
  version: number;
  paramKeys: readonly string[];
  validate(params: Record<string, unknown>): NoticeParams;
  render(params: NoticeParams): { subject: string; text: string; html: string };
}

export const NOTICE_TEMPLATE_DEFS: NoticeTemplateDef[] = NOTICE_KINDS.map((name) => ({
  name,
  version: 1,
  paramKeys: NOTICE_PARAM_KEYS,
  validate: validateNotice,
  render: (p: NoticeParams) => renderNotice(name, p),
}));
