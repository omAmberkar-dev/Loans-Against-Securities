import test from "node:test";
import assert from "node:assert/strict";
import {
  addMonths,
  repaymentSchedule,
  applyPrincipal,
  overdueDays,
} from "../server/services/schedule.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, today, snapshot } from "../server/services/index.mjs";
test("month-end maturity clamps to calendar days, including leap years", () => {
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(addMonths("2026-09-22", 12), "2027-09-22");
});
test("equal principal installment schedule conserves cents and tracks overdue dues", () => {
  const l = { original: 100, disbursedAt: "2026-01-15" };
  l.schedule = repaymentSchedule(l, {
    productId: "LAS03",
    repayment: "Installment",
    tenure: 3,
  });
  assert.deepEqual(
    l.schedule.map((x) => x.amount),
    [33.33, 33.33, 33.34],
  );
  applyPrincipal(l, 40);
  assert.deepEqual(
    l.schedule.map((x) => x.paid),
    [33.33, 6.67, 0],
  );
  assert.equal(overdueDays(l, "2026-03-20"), 5);
});
test("credit lines and bullet term loans have one maturity obligation", () => {
  const l = { original: 1000, disbursedAt: "2026-01-15" };
  assert.deepEqual(
    repaymentSchedule(l, {
      productId: "LAS01",
      repayment: "Installment",
      tenure: 12,
    }).map((x) => x.due),
    ["2027-01-15"],
  );
});
test("EOD generates due monthly invoice once and leaves next billing in future", () => {
  const s = seed(),
    p = s.proposals[0];
  s.loans[0].accrued = 1500;
  p.nextBilling = "2020-01-01";
  command(s, { username: "maker", role: "maker" }, "eod", { date: today() });
  assert.equal(s.invoices.length, 1);
  assert.equal(s.invoices[0].amount, 1500);
  assert.ok(p.nextBilling > today());
  assert.equal(s.loans[0].accrued, 0);
  assert.equal(s.loans[0].interest, 1500);
});
test("EOD generates unique collateral expiry drafts without sending", () => {
  const s = seed();
  s.collateral[0].expiry = today();
  command(s, { username: "maker", role: "maker" }, "eod", { date: today() });
  assert.equal(
    s.notifications.filter((n) => n.subject === "Collateral expiry reminder")
      .length,
    1,
  );
  assert.equal(s.notifications[0].status, "Draft · not sent");
});
test("snapshot includes schedules for legacy seeded records without changing principal", () => {
  const s = seed();
  s.loans[0].principal -= 100;
  const result = snapshot(s);
  assert.equal(result.loans[0].schedule[0].paid, 100);
  assert.equal(s.loans[0].schedule, undefined);
});
