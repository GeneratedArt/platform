#!/usr/bin/env node
// Operator caller for the REL-506a (#67) routes. Reads the token from the
// environment (never an argument, so it stays out of shell history), prints
// the stored result. --base names the API host explicitly.
//
//   OPS_ACTION_TOKEN=... node scripts/ops_order_action.mjs list --base URL
//   OPS_ACTION_TOKEN=... node scripts/ops_order_action.mjs <order_id> <action> \
//       --reason "10-500 chars" --operator name [--key K] [--amount N] [--hours H] \
//       [--without-supplier-cancel] --base URL
//
// action: resubmit | reprint | refund | close_job | extend_deadline.
// The idempotency key defaults to a fresh UUID; pass --key to retry safely.

import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const flag = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const token = process.env.OPS_ACTION_TOKEN;
if (!token) {
  console.error("OPS_ACTION_TOKEN is not set");
  process.exit(2);
}
if (!flag("base")) {
  console.error("--base https://<api host> is required (staging unless the owner allows production)");
  process.exit(2);
}
const base = flag("base").replace(/\/$/, "");
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

let res;
if (args[0] === "list") {
  res = await fetch(`${base}/v1/internal/orders/attention`, { headers });
} else {
  const [orderId, action] = args;
  if (!orderId || !action || !flag("reason") || !flag("operator")) {
    console.error("usage: ops_order_action.mjs <order_id> <action> --reason TEXT --operator NAME [...]");
    process.exit(2);
  }
  const params = {};
  if (flag("amount") !== undefined) params.amount_minor = Number(flag("amount"));
  if (flag("hours") !== undefined) params.hours = Number(flag("hours"));
  if (args.includes("--without-supplier-cancel")) params.without_supplier_cancel = true;
  const body = { action, reason: flag("reason"), operator: flag("operator"), idempotency_key: flag("key") ?? randomUUID(), params };
  res = await fetch(`${base}/v1/internal/orders/${encodeURIComponent(orderId)}/actions`, { method: "POST", headers, body: JSON.stringify(body) });
  console.error(`idempotency_key: ${body.idempotency_key}`);
}
console.log(res.status, JSON.stringify(await res.json(), null, 2));
process.exit(res.ok ? 0 : 1);
