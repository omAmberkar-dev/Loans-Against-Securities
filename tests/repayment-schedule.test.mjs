import test from "node:test";
import assert from "node:assert/strict";
import { REPAYMENT, addMonths, checkSchedule, dueDates, plannedSchedule } from "../src/utils/repaymentSchedule.js";

/*
 * The principal repayment schedule (src/utils/repaymentSchedule.js; human, 2026-11-06), shared by
 * the + Drawdown popup and the server: Installment and EMI as SAP builds them, User Defined as the
 * maker enters them. Terms of drawdowns 10000176 / 10000175: 3,00,000 at 12%, 06-11-2026 → 31-12-2027.
 */
const TERMS = { amount: 300000, rate: 12, startDate: "2026-11-06", endDate: "2027-12-31" };
const paise = (rows) => rows.reduce((a, r) => a + Math.round(r.principal * 100), 0);

test("due dates step from the start, keep the month end, and always end on the end date", () => {
  assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
  assert.deepEqual(dueDates("2027-01-31", "2027-05-15", 1), ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-15"]);
  // An end date on a due date is not repeated.
  assert.deepEqual(dueDates("2027-01-15", "2027-04-15", 1), ["2027-02-15", "2027-03-15", "2027-04-15"]);
});

test("Installment: equal principal each period, the last takes the rounding, exactly the amount", () => {
  const p = plannedSchedule({ type: REPAYMENT.installment, frequency: "Monthly", ...TERMS });
  assert.equal(p.error, undefined);
  assert.equal(p.rows.length, 14);
  assert.equal(p.firstDueDate, "2026-12-06");
  assert.equal(p.months, 1);
  assert.equal(p.instalment, 21428.57);
  assert.equal(p.rows.at(-1).principal, 21428.59);
  assert.equal(p.rows.at(-1).dueDate, "2027-12-31");
  assert.equal(paise(p.rows), 30000000);
  assert.equal(p.rows[0].outBefore, 300000);
  assert.equal(p.rows.at(-1).outAfter, 0);
});

test("EMI: R004's annuity, interest on what is owed, the balance closes to zero", () => {
  const p = plannedSchedule({ type: REPAYMENT.emi, frequency: "Monthly", ...TERMS });
  assert.equal(p.instalment, 23070.35);
  assert.equal(p.rows[0].interest, 3000);
  assert.equal(p.rows[0].principal, 20070.35);
  assert.equal(paise(p.rows), 30000000);
  assert.equal(p.rows.at(-1).outAfter, 0);
  assert.equal(plannedSchedule({ type: REPAYMENT.emi, frequency: "Quarterly", ...TERMS }).rows.length, 5);
  // No interest: the principal split evenly.
  assert.equal(plannedSchedule({ type: REPAYMENT.emi, frequency: "Monthly", ...TERMS, rate: 0 }).instalment, 21428.57);
});

test("a schedule needs a frequency and a term of at least two instalments", () => {
  assert.match(plannedSchedule({ type: REPAYMENT.installment, frequency: "", ...TERMS }).error, /principal repayment frequency/);
  const short = plannedSchedule({ type: REPAYMENT.installment, frequency: "Annually", ...TERMS, endDate: "2027-06-30" });
  assert.match(short.error, /too short for two annually instalments \(one every 12 months\)/);
  assert.match(plannedSchedule({ type: REPAYMENT.emi, frequency: "Monthly", ...TERMS, endDate: "" }).error, /amount, start date and end date/);
  // Bullet and User Defined have no planned schedule.
  assert.deepEqual(plannedSchedule({ type: REPAYMENT.bullet, frequency: "Monthly", ...TERMS }), { error: "" });
});

test("User Defined: rows in the term, in order, above 0, adding up to the amount", () => {
  const ok = checkSchedule(
    [
      { dueDate: "2027-03-31", principal: "1,00,000" },
      { dueDate: "2027-12-31", principal: 200000 },
    ],
    TERMS,
  );
  assert.deepEqual(ok.rows, [
    { seq: 1, dueDate: "2027-03-31", principal: 100000, outBefore: 300000, outAfter: 200000 },
    { seq: 2, dueDate: "2027-12-31", principal: 200000, outBefore: 200000, outAfter: 0 },
  ]);
  const err = (entries) => checkSchedule(entries, TERMS).error;
  assert.match(err([]), /at least one due date/);
  assert.match(err([{ dueDate: "2027-03-31", principal: 100000 }]), /totals 100000\.00, not the drawdown amount 300000\.00/);
  assert.match(err([{ dueDate: "2026-11-06", principal: 300000 }]), /Row 1: the due date must be after the start date/);
  assert.match(err([{ dueDate: "2028-01-01", principal: 300000 }]), /Row 1: the due date cannot be after the end date/);
  assert.match(err([{ dueDate: "2027-03-31", principal: 1 }, { dueDate: "2027-03-31", principal: 299999 }]), /Row 2: due dates must be in order/);
  assert.match(err([{ dueDate: "2027-03-31", principal: "0" }]), /Row 1: enter a principal amount above 0/);
  assert.match(err([{ dueDate: "2027-03-31", principal: "10.555" }]), /at most two decimals/);
  assert.match(err([{ dueDate: "31-03-2027", principal: 300000 }]), /Row 1: enter a valid due date/);
  // Without an amount (the approval view's read-only display), no total is required.
  assert.equal(checkSchedule([{ dueDate: "2027-03-31", principal: 5 }], {}).rows.length, 1);
});
