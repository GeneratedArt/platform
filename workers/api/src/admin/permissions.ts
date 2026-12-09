// REL-509 (#76): the one place an operator permission is decided.

export const ROLES = ["admin", "support"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = {
  // reads
  view_queue: ["support", "admin"],
  view_order: ["support", "admin"],
  view_audit: ["admin"],
  view_reconciliation: ["support", "admin"],
  // order actions
  resend_mail: ["support", "admin"],
  note: ["support", "admin"],
  open_issue: ["support", "admin"],
  cancel: ["admin"],
  refund: ["admin"],
  reprint: ["admin"],
  resubmit: ["admin"],
  resolve_issue: ["admin"],
  // administration
  manage_roles: ["admin"],
  resolve_reconciliation: ["admin"],
  // support intake (REL-507 #85)
  view_support: ["support", "admin"],
  review_support: ["support", "admin"],
  resolve_support: ["admin"],
  // certificates (REL-508 #86)
  revoke_certificate: ["admin"],
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;

export const ORDER_ACTIONS = ["resend_mail", "note", "open_issue", "cancel", "refund", "reprint", "resubmit", "resolve_issue"] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

export function can(roles: readonly Role[], p: Permission): boolean {
  return (PERMISSIONS[p] as readonly Role[]).some((r) => roles.includes(r));
}

export function allowedActions(roles: readonly Role[]): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(roles, p));
}
