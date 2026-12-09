// Consent state, effects and receipt mail (REL-302 #44).
import type { Env } from "../types";
import {
  claimReceiptMail,
  unmailedGivenEventsForAccount,
  latestEventForAccount,
  type ConsentEventRow,
} from "../db/consents";
import { policyVersion, textsFor, PURPOSES, type Purpose } from "./texts";
import { sendMail } from "../mail";
import { registerMergeRule } from "../consumer/merge";
import { SIGN_IN_HOOKS } from "../consumer/emailAuth";
import { endConnectionsForWithdrawal } from "../db/connect";

// Guest → member merge moves the guest's principal (REL-103 registry).
registerMergeRule({ table: "consent_principals", column: "account_id", mode: "repoint" });

export function siteOrigin(env: Env): string {
  const list = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.find((o) => o.startsWith("https://")) ?? list[0] ?? "https://generatedart.com";
}

// --- withdrawal effects ----------------------------------------------------
// Each purpose's effects run in the withdraw request after the event is
// written. REL-305 (#46) registers piece deletion for keep_recipe;
// REL-406 (#66) / REL-309 (#77) register the order rules (D13).
export type WithdrawEffect = (env: Env, accountId: string) => Promise<string[]>;
export const WITHDRAW_EFFECTS: Record<Purpose, WithdrawEffect[]> = {
  make_artwork: [
    async (env, accountId) => {
      await env.CONSUMER_DB!.prepare("DELETE FROM drafts WHERE account_id = ?").bind(accountId).run();
      return ["server_draft_deleted", "clear_local_draft", "new_imports_and_connections_blocked"];
    },
    // REL-608b (#74): a live connection ends with the consent it was made under.
    async (env, accountId) => {
      const r = await endConnectionsForWithdrawal(env.CONSUMER_DB!, accountId, Math.floor(Date.now() / 1000));
      return r.revoked + r.ended > 0 ? ["connections_ended"] : [];
    },
  ],
  keep_recipe: [async () => ["new_keeps_blocked"]],
  print_and_send_to_printer: [async () => ["new_proofs_quotes_and_orders_blocked"]],
};

export function registerWithdrawEffect(purpose: Purpose, fn: WithdrawEffect): void {
  WITHDRAW_EFFECTS[purpose].push(fn);
}

// --- gate ------------------------------------------------------------------
export type ConsentCheck = { ok: true } | { ok: false; purpose: Purpose };

export async function checkConsents(db: D1Database, accountId: string, purposes: readonly Purpose[]): Promise<ConsentCheck> {
  for (const purpose of purposes) {
    const ev = await latestEventForAccount(db, accountId, purpose);
    if (!ev || ev.event_type !== "given") return { ok: false, purpose };
    const pv = policyVersion(ev.policy_version);
    if (!pv || pv.requires_reconsent) return { ok: false, purpose };
  }
  return { ok: true };
}

// --- receipt mail ----------------------------------------------------------
async function verifiedEmail(db: D1Database, accountId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT subject FROM identities WHERE account_id = ? AND type = 'email' AND verified_at IS NOT NULL ORDER BY verified_at DESC LIMIT 1")
    .bind(accountId)
    .first<{ subject: string }>();
  return row?.subject ?? null;
}

// Mails every not-yet-mailed given event of the account's principal, once
// each (claim row first). Called after POST /v1/consents and after a
// successful email verify.
export async function mailPendingReceipts(env: Env, accountId: string): Promise<number> {
  const db = env.CONSUMER_DB;
  if (!db) return 0;
  const to = await verifiedEmail(db, accountId);
  if (!to) return 0;
  let sent = 0;
  for (const ev of await unmailedGivenEventsForAccount(db, accountId)) {
    if (!(await claimReceiptMail(db, ev.id, Math.floor(Date.now() / 1000)))) continue;
    await sendMail(env, {
      template: "consent_receipt",
      to,
      params: receiptMailParams(env, ev),
      idempotencyKey: `consent:${ev.id}`,
    });
    sent += 1;
  }
  return sent;
}

function receiptMailParams(env: Env, ev: ConsentEventRow) {
  const text = (textsFor(ev.locale) ?? textsFor("en")!).find((t) => t.purpose === ev.purpose)!;
  const recipients = (JSON.parse(ev.recipients_json) as { role: string; name: string }[]).map((r) => `${r.role}: ${r.name}`).join("; ");
  return {
    receipt_id: ev.id,
    purpose_title: text.title,
    purpose_text: text.body,
    given_at: new Date(ev.created_at * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC",
    recipients,
    retention: JSON.parse(ev.retention_json) as string,
    withdraw_url: `${siteOrigin(env)}/account/privacy/`,
    policy_version: ev.policy_version,
  };
}

SIGN_IN_HOOKS.push(async (env, info) => {
  await mailPendingReceipts(env, info.accountId);
});

export { PURPOSES };
