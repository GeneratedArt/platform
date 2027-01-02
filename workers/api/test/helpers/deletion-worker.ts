// Test-only Worker: the real src/index.ts plus fixture deletion
// participants standing in for pieces (REL-305 #46) and orders
// (REL-400/406/410). State is in memory; tests drive it.
import worker from "../../src/index";
import { registerDeletionParticipant } from "../../src/account/deletion";
import { runRetention } from "../../src/jobs/retention";

type Order = { ref: string; accountId: string; stage: "queued" | "in_production" | "terminal"; terminalAt?: number; /** What the preview says for a finished, paid order. */ keptUntil?: string; contact: string | null };
export const fx = {
  pieces: new Map<string, string[]>(), // accountId → piece ids
  orders: [] as Order[],
  openCheckout: new Set<string>(),
  refunds: [] as string[],
  calls: [] as string[],
};

registerDeletionParticipant({
  name: "fixture-orders",
  slot: "orders",
  async preview(_env, accountId) {
    return fx.orders
      .filter((o) => o.accountId === accountId)
      .map((o) => ({
        order_ref: o.ref,
        effect: o.stage === "queued" ? "cancel_and_refund" : o.stage === "terminal" ? "already_terminal" : "finish_then_delete",
        kept: o.stage === "in_production" || o.keptUntil ? ["snapshot", "ordered_master", "delivery_contact", "email"] : [],
        kept_until: o.keptUntil ?? null,
      }));
  },
  async immediate(_env, { accountId }) {
    fx.calls.push(`orders:${accountId}`);
    for (const o of fx.orders) if (o.accountId === accountId && o.stage === "queued") {
      o.stage = "terminal";
      fx.refunds.push(o.ref);
    }
    return { deleted: [] };
  },
  async keepsAccount(_env, accountId) {
    return fx.orders.some((o) => o.accountId === accountId && o.stage === "in_production");
  },
  async blocksGuestPurge(_env, accountId) {
    return fx.openCheckout.has(accountId) || fx.orders.some((o) => o.accountId === accountId);
  },
  async deferred(_env, { now, reprintWindowDays, dryRun }) {
    const due = fx.orders.filter((o) => o.stage === "terminal" && o.contact !== null && (o.terminalAt ?? 0) + reprintWindowDays * 86400 < now);
    if (!dryRun) for (const o of due) o.contact = null;
    return { deleted: due.map((o) => ({ kind: "order_contact" as const, id: o.ref })), released: due.map((o) => o.accountId) };
  },
});

registerDeletionParticipant({
  name: "fixture-pieces",
  slot: "pieces",
  async immediate(_env, { accountId }) {
    fx.calls.push(`pieces:${accountId}`);
    const ids = fx.pieces.get(accountId) ?? [];
    fx.pieces.delete(accountId);
    return { deleted: ids.flatMap((id) => [{ kind: "piece" as const, id }, { kind: "r2_object" as const, id: `recipes/${id}` }]) };
  },
});

export { runRetention };
export default worker;
