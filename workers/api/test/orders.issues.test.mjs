// REL-504 (#68): 'Report a problem'. Mock alert and analytics sinks; the
// customer's description must never leave order_issues.

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { captureLogs, seedSession, seedMember } from "./helpers/env.mjs";
import { paidOrder, seedOrder, loadCommerceWorker } from "./fixtures/commerce/builders.mjs";

const W = await loadCommerceWorker();
beforeEach(() => {
  W.resetMockSupplier(new W.MockSupplier());
  W.resetFakePayments(new W.FakePayments());
  W.registerOrderMailer(null);
  W.mockAlerts.length = 0;
  W.mockDatapoints.length = 0;
});
const ENV = { ALERT_MOCK: "1", ANALYTICS_MOCK: "1" };
const SENTINEL = "SENTINEL-ISSUE-TEXT-7f3a the frame arrived bent";
let keyN = 0;
const newKey = () => `iss-${++keyN}-0123456789abcdef`;
const report = (t, body, { key = newKey(), cookie = t.cookie, ...opts } = {}) =>
  captureLogs(() => t.call("POST", `/v1/orders/${t.orderId}/issues`, { cookie, headers: { "Idempotency-Key": key }, body, ...opts }));

test("report: 201, one row, one note event, alert and datapoint without the text; same key replays; timeline shows it", async () => {
  const t = await paidOrder({ env: ENV });
  const key = newKey();
  const { result: r, lines } = await report(t, { type: "damage", description: SENTINEL }, { key });
  assert.equal(r.status, 201, r.text);
  assert.match(r.json.issue.id, /^iss_[0-9a-f]{32}$/);
  assert.deepEqual({ ...r.json.issue, id: 0, created_at: 0 }, { id: 0, type: "damage", state: "open", created_at: 0 });
  const rows = t.db.q("SELECT * FROM order_issues WHERE order_id = ?", t.orderId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].description, SENTINEL);
  const ev = t.db.q("SELECT * FROM order_events WHERE order_id = ? AND kind = 'note'", t.orderId);
  assert.equal(ev.length, 1);
  assert.equal(JSON.parse(ev[0].detail_json).issue_type, "damage");
  const alerts = W.mockAlerts.filter((a) => a.key.startsWith("order_issue_reported"));
  assert.equal(alerts.length, 1);
  assert.ok(W.mockDatapoints.some((d) => d.indexes[0] === "order_issue" && d.blobs.includes("damage")));
  // The text appears nowhere outside the table.
  for (const blob of [JSON.stringify(W.mockAlerts), JSON.stringify(W.mockDatapoints), lines.join("\n"), JSON.stringify(ev)]) assert.ok(!blob.includes("SENTINEL-ISSUE"), "description leaked");

  const again = await report(t, { type: "damage", description: SENTINEL }, { key });
  assert.equal(again.result.status, 200);
  assert.equal(again.result.json.issue.id, r.json.issue.id);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_issues")[0].n, 1);

  const o = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie });
  const issue = o.json.order.timeline.find((e) => e.key === "issue");
  assert.equal(issue.label, "Problem reported");
  assert.equal(issue.state, "problem");
  assert.equal(o.json.order.actions.can_report, true);
});

test("limits: a fourth open issue is 409 issue_limit and can_report turns false; 5 a day per session", async () => {
  const t = await paidOrder({ env: ENV });
  for (let i = 0; i < 3; i++) assert.equal((await report(t, { type: "other", description: `x${i}` })).result.status, 201);
  const fourth = await report(t, { type: "other", description: "x3" });
  assert.equal(fourth.result.status, 409);
  assert.equal(fourth.result.json.error, "issue_limit");
  const o = await t.call("GET", `/v1/orders/${t.orderId}`, { cookie: t.cookie });
  assert.equal(o.json.order.actions.can_report, false);
  // Close them (ops) and keep reporting: the sixth in a day is rate limited.
  t.db.raw.prepare("UPDATE order_issues SET state = 'closed', closed_at = 1").run();
  assert.equal((await report(t, { type: "other", description: "x4" })).result.status, 201);
  assert.equal((await report(t, { type: "other", description: "x5" })).result.status, 201);
  const sixth = await report(t, { type: "other", description: "x6" });
  assert.equal(sixth.result.status, 429);
});

test("validation: unknown key, bad type, empty or 1001-char description, no key → 422; unpaid order 409; other account 404; no origin 403", async () => {
  const t = await paidOrder({ env: ENV });
  for (const body of [
    { type: "damage", description: "ok", extra: 1 },
    { type: "broken", description: "ok" },
    { type: "damage", description: "   " },
    { type: "damage", description: "a".repeat(1001) },
    { type: "damage" },
    [],
  ]) {
    const r = await report(t, body);
    assert.equal(r.result.status, 422, JSON.stringify(body));
  }
  const nokey = await captureLogs(() => t.call("POST", `/v1/orders/${t.orderId}/issues`, { cookie: t.cookie, body: { type: "damage", description: "ok" } }));
  assert.equal(nokey.result.status, 422);

  const unpaid = await seedOrder(t.db, t.account);
  const u = await captureLogs(() => t.call("POST", `/v1/orders/${unpaid.orderId}/issues`, { cookie: t.cookie, headers: { "Idempotency-Key": newKey() }, body: { type: "damage", description: "ok" } }));
  assert.equal(u.result.status, 409);
  assert.equal(u.result.json.error, "order_not_paid");

  const other = seedMember(t.db, "issue-other@example.test");
  const s = seedSession(t.db, other);
  const r404 = await report(t, { type: "damage", description: "ok" }, { cookie: s.cookie });
  assert.equal(r404.result.status, 404);

  const bad = await report(t, { type: "damage", description: "ok" }, { origin: "https://evil.example" });
  assert.equal(bad.result.status, 403);
  assert.equal(t.db.q("SELECT COUNT(*) n FROM order_issues")[0].n, 0);
});

test("list: the owner sees the description; a grant reader does not", async () => {
  const t = await paidOrder({ env: ENV });
  assert.equal((await report(t, { type: "not_received", description: SENTINEL })).result.status, 201);
  const own = await t.call("GET", `/v1/orders/${t.orderId}/issues`, { cookie: t.cookie });
  assert.equal(own.status, 200);
  assert.equal(own.json.issues.length, 1);
  assert.equal(own.json.issues[0].description, SENTINEL);
  assert.equal(own.json.issues[0].closed_at, null);

  const other = seedMember(t.db, "issue-grant@example.test");
  const s = seedSession(t.db, other);
  await W.attachOrderGrant(t.env, { accountId: other, orderId: t.orderId, source: "lookup", now: Math.floor(Date.now() / 1000) });
  const g = await t.call("GET", `/v1/orders/${t.orderId}/issues`, { cookie: s.cookie });
  assert.equal(g.status, 200);
  assert.equal(g.json.issues.length, 1);
  assert.ok(!g.text.includes("SENTINEL-ISSUE"));
  assert.ok(!("description" in g.json.issues[0]));
});
