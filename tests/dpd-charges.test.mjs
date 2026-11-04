import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { daysBetween, dpdAmount, disbursementCharges, instalmentCharge } from "../server/services/dpd-charges.mjs";
import { buildDpdReport } from "../server/services/dpd-report.mjs";

/*
 * DPD amounts as Book1.xlsx works them out (human, 2026-11-04). The workbook's figures, kept to
 * ten decimals: D1 5,000 due 30-12-2026 and paid; D2 1,000 due 30-12-2026, 400 paid, 600
 * outstanding; 12% p.a., ACT/365.
 *   Scenario 1 (unpaid)        31-12-2026  1 day   0.1972602739   31-01-2027  31 days 6.1150684932
 *   Scenario 2 (600 on 10-01)  31-12-2026  1 day   0.1972602739   31-01-2027   9 days 1.7753424658
 */
const close = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} is not ${expected}`);
const DUE = "2026-12-30",
  RATE = 12;
let n = 0;
const pay = (date, amount, o = {}) => ({ date, amount, status: "Allocated", id: `p${++n}`, ...o });
// D2: 1,000 with 400 paid on its due date (the workbook's G6), and whatever is added.
const d2 = (keyDate, more = []) => instalmentCharge({ amount: 1000, dueDate: DUE, keyDate, rate: RATE, payments: [pay(DUE, 400), ...more] });

test("1, 2: outstanding is the amount less what was paid (H5 = F5 − G5, H6 = F6 − G6)", () => {
  const d1 = instalmentCharge({ amount: 5000, dueDate: DUE, keyDate: "2026-12-31", rate: RATE, payments: [pay(DUE, 5000)] });
  assert.deepEqual([d1.outstanding, d1.paid, d1.status, d1.toDateAmount, d1.dpdDays], [0, 5000, "Paid", 0, 0]);
  const r = d2("2026-12-31");
  assert.deepEqual([r.outstanding, r.paid, r.status], [600, 400, "Partially Paid"]);
});

test("3: 600 outstanding, 12%, 1 day (F11) = 0.1972602739, as of 31-12-2026", () => {
  close(dpdAmount(60000, 12, 1), 0.1972602739, "the formula");
  const r = d2("2026-12-31");
  assert.equal(daysBetween(DUE, "2026-12-31"), 1, "E11 = D11 − E6");
  assert.deepEqual([r.monthDays, r.toDateDays, r.dpdDays], [1, 1, 1]);
  close(r.monthAmount, 0.1972602739, "December");
  close(r.toDateAmount, 0.1972602739, "to date");
  assert.deepEqual(r.periods.map((p) => [p.from, p.to, p.days, p.outstanding]), [["2026-12-31", "2026-12-31", 1, 600]]);
});

test("4: still unpaid on 31-01-2027: January is 31 days (E14), 6.1150684932 (F14); December's day stays December's", () => {
  close(dpdAmount(60000, 12, 31), 6.1150684932, "the formula");
  const r = d2("2027-01-31");
  assert.deepEqual([r.monthDays, r.toDateDays, r.dpdDays, r.outstanding, r.status], [31, 32, 32, 600, "Partially Paid"]);
  close(r.monthAmount, 6.1150684932, "January");
  // The months add up: December's 0.197… and January's 6.115….
  close(r.toDateAmount, 0.1972602739 + 6.1150684932, "to date");
  assert.deepEqual(r.periods.map((p) => [p.from, p.to, p.days, p.inMonth]), [
    ["2026-12-31", "2026-12-31", 1, false],
    ["2027-01-01", "2027-01-31", 31, true],
  ]);
});

test("5, 6: the 600 paid on 10-01-2027: January is 9 days (E34 = 10-01 − 01-01), 1.7753424658 (F34)", () => {
  assert.equal(daysBetween("2027-01-01", "2027-01-10"), 9, "E34 = J26 − J21");
  close(dpdAmount(60000, 12, 9), 1.7753424658, "the formula");
  const r = d2("2027-01-31", [pay("2027-01-10", 600)]);
  assert.deepEqual([r.monthDays, r.toDateDays, r.dpdDays, r.outstanding, r.status, r.settledOn], [9, 10, 10, 0, "Paid", "2027-01-10"]);
  close(r.monthAmount, 1.7753424658, "January");
  close(r.toDateAmount, 0.1972602739 + 1.7753424658, "to date");
  assert.deepEqual(r.periods.map((p) => [p.from, p.to, p.days]), [["2026-12-31", "2026-12-31", 1], ["2027-01-01", "2027-01-09", 9]]);
  // As of 31-12-2026 the January payment is not yet made: scenario 2 reads as scenario 1 then.
  close(d2("2026-12-31", [pay("2027-01-10", 600)]).monthAmount, 0.1972602739, "December of scenario 2 (F31)");
});

test("7 (scenario A): paid exactly: nothing outstanding, nothing charged after the settlement", () => {
  const late = d2("2027-02-28", [pay("2027-01-10", 600)]);
  assert.deepEqual([late.outstanding, late.status, late.monthDays, late.monthAmount], [0, "Paid", 0, 0]);
  close(late.toDateAmount, 0.1972602739 + 1.7753424658, "nothing after 10-01");
  // Paid in full on the due date: never overdue.
  const onTime = instalmentCharge({ amount: 1000, dueDate: DUE, keyDate: "2027-01-31", rate: RATE, payments: [pay(DUE, 1000)] });
  assert.deepEqual([onTime.outstanding, onTime.toDateAmount, onTime.dpdDays, onTime.status], [0, 0, 0, "Paid"]);
});

test("8 (scenario B): more paid than due: outstanding nil, never negative; the excess kept apart, carried nowhere", () => {
  const r = d2("2027-01-31", [pay("2027-01-10", 900)]);
  assert.deepEqual([r.outstanding, r.paid, r.excess, r.status], [0, 1000, 300, "Paid"]);
  assert.ok(r.periods.every((p) => p.outstanding > 0));
  close(r.toDateAmount, 0.1972602739 + 1.7753424658, "charged as the exact payment");
});

test("9 (scenario C): part payments: each balance charged for its own days, the rest still tracked", () => {
  // 600 outstanding from 31-12; 200 on 10-01, 100 on 20-01: 600 for 31-12..09-01, 400 for 10-01..19-01, 300 from 20-01.
  const r = d2("2027-01-31", [pay("2027-01-10", 200), pay("2027-01-20", 100)]);
  assert.deepEqual([r.outstanding, r.paid, r.status], [300, 700, "Partially Paid"]);
  assert.deepEqual(r.periods.map((p) => [p.from, p.to, p.days, p.outstanding]), [
    ["2026-12-31", "2026-12-31", 1, 600],
    ["2027-01-01", "2027-01-09", 9, 600],
    ["2027-01-10", "2027-01-19", 10, 400],
    ["2027-01-20", "2027-01-31", 12, 300],
  ]);
  close(r.monthAmount, dpdAmount(60000, 12, 9) + dpdAmount(40000, 12, 10) + dpdAmount(30000, 12, 12), "January");
  // Never as if the final 300 had been outstanding all along, nor the first 600.
  assert.notEqual(r.monthAmount, dpdAmount(30000, 12, 31));
  assert.notEqual(r.monthAmount, dpdAmount(60000, 12, 31));
});

/* The report's way in: SAP's dues (T008), receipts with their allocation history (T013). */
const policy = JSON.parse(readFileSync(new URL("../config/dpd-policy.json", import.meta.url), "utf8"));
const categoryOf = (flow) => ({ 1200: "20", 1120: "12" })[flow] || "";
const t008 = (deal, flow, dueDate, amount, paid = 0, o = {}) => ({
  Zbukrs: "9990",
  Zcustomer: "0700000461",
  ZsanctionNo: "100091",
  ZdisburseRfha: deal,
  Zflow: flow,
  ZdueDate: dueDate,
  ZpayDate: dueDate,
  ZtransFlow: `${deal}-${flow}-${dueDate}`,
  Zamt: amount,
  ZaAmt: paid,
  ...o,
});
const receipt = (srNo, date, lines, o = {}) => ({
  companyCode: "9990",
  srNo,
  date,
  status: "Allocated",
  allocationHistory: lines.map(([deal, flow, payDate, amount], i) => ({ allocationNo: `${srNo}${i}`, disbursementNo: deal, flowType: flow, payDate, amount })),
  ...o,
});
const report = (keyDate, flows, receipts, rate = RATE) =>
  buildDpdReport({ flows, query: { keyDate, customer: "", disbursement: "" }, policy, categoryOf, receipts, rateOf: () => rate });

test("10: two drawdowns under one sanction: each its own dues, payments and DPD amount, then their totals", () => {
  const flows = [t008("70000041", "1200", DUE, 5000, 5000), t008("70000042", "1200", DUE, 1000, 400)];
  const receipts = [receipt("101", DUE, [["70000041", "1200", DUE, 5000], ["70000042", "1200", DUE, 400]])];
  const r = report("2027-01-31", flows, receipts);
  const byDeal = Object.fromEntries(r.rows.map((x) => [x.disbursementNo, x]));
  assert.deepEqual(byDeal["70000041"].instalments.map((d) => [d.outstanding, d.status, d.toDateAmount]), [[0, "Paid", 0]]);
  assert.deepEqual(byDeal["70000042"].instalments.map((d) => [d.outstanding, d.status, d.monthDays]), [[600, "Partially Paid", 31]]);
  close(byDeal["70000042"].penalMonth, 6.1150684932, "D2's January");
  close(byDeal["70000041"].penalToDate, 0, "D1 paid on time");
  // The totals are the rows', never one balance across the drawdowns.
  close(r.analysis.total.penalMonth, 6.1150684932, "January total");
  assert.equal(r.analysis.total.penalMissing, 0);
});

test("11: several receipts on one due add up; the same allocation line twice counts once", () => {
  const flows = [t008("70000042", "1200", DUE, 1000, 1000)];
  const first = receipt("101", DUE, [["70000042", "1200", DUE, 400]]);
  const second = receipt("102", "2027-01-10", [["70000042", "1200", DUE, 600]]);
  const once = report("2027-01-31", flows, [first, second]).rows[0];
  const twice = report("2027-01-31", flows, [first, second, second]).rows[0];
  assert.deepEqual([once.instalments[0].paid, once.instalments[0].outstanding], [1000, 0]);
  assert.deepEqual(twice.instalments[0].payments, once.instalments[0].payments);
  close(twice.penalMonth, 1.7753424658, "January, the 600 paid on 10-01");
});

test("12, 13: a receipt not approved, or money not allocated to the due, pays nothing on it", () => {
  const flows = [t008("70000042", "1200", DUE, 1000, 400)];
  const base = receipt("101", DUE, [["70000042", "1200", DUE, 400]]);
  for (const status of ["Pending", "Rejected", "Reversed"]) {
    const r = report("2027-01-31", flows, [base, receipt("102", "2027-01-10", [["70000042", "1200", DUE, 600]], { status })]).rows[0];
    assert.equal(r.instalments[0].outstanding, 600, status);
    close(r.penalMonth, 6.1150684932, status);
  }
  // Approved but held unallocated (no history line on this due), or allocated to another due.
  const unallocated = receipt("103", "2027-01-10", [], { status: "Approved" });
  const elsewhere = receipt("104", "2027-01-10", [["70000042", "1120", DUE, 600]]);
  const r = report("2027-01-31", flows, [base, unallocated, elsewhere]).rows[0];
  assert.equal(r.instalments[0].outstanding, 600);
  close(r.penalMonth, 6.1150684932, "January");
});

test("14: a due not yet due is not overdue: no days, no amount, not listed", () => {
  const ahead = instalmentCharge({ amount: 1000, dueDate: "2027-02-28", keyDate: "2027-01-31", rate: RATE });
  assert.deepEqual([ahead.overdue, ahead.dpdDays, ahead.toDateAmount, ahead.status], [false, 0, 0, "Not due"]);
  // A due on the key date itself is not yet overdue either (the report's rule).
  const today = instalmentCharge({ amount: 1000, dueDate: "2027-01-31", keyDate: "2027-01-31", rate: RATE });
  assert.deepEqual([today.overdue, today.toDateAmount], [false, 0]);
  const flows = [t008("70000042", "1200", DUE, 1000, 400), t008("70000042", "1200", "2027-02-28", 1000)];
  const r = report("2027-01-31", flows, [receipt("101", DUE, [["70000042", "1200", DUE, 400]])]).rows[0];
  assert.deepEqual(r.instalments.map((d) => d.dueDate), [DUE]);
  // The workbook's rows 8–9 (dues of 30-01-2027) are one day overdue on 31-01-2027, not 31.
  const next = instalmentCharge({ amount: 1000, dueDate: "2027-01-30", keyDate: "2027-01-31", rate: RATE });
  assert.deepEqual([next.monthDays, next.dpdDays], [1, 1]);
});

test("15: the same key date and data give the same figures, and nothing given is changed", () => {
  const flows = [t008("70000041", "1200", DUE, 5000, 5000), t008("70000042", "1200", DUE, 1000, 1000)];
  const receipts = [receipt("101", DUE, [["70000041", "1200", DUE, 5000], ["70000042", "1200", DUE, 400]]), receipt("102", "2027-01-10", [["70000042", "1200", DUE, 600]])];
  const before = JSON.stringify({ flows, receipts });
  assert.deepEqual(report("2027-01-31", flows, receipts), report("2027-01-31", flows, receipts));
  assert.equal(JSON.stringify({ flows, receipts }), before);
});

test("no penal rate on the sanction: no DPD amount at all, never a 0; unreadable history: none either", () => {
  const r = d2("2027-01-31").available;
  assert.equal(r, true);
  const none = instalmentCharge({ amount: 1000, dueDate: DUE, keyDate: "2027-01-31", rate: 0 });
  assert.deepEqual([none.monthAmount, none.toDateAmount, none.available, none.monthDays], [null, null, false, 31]);
  const row = report("2027-01-31", [t008("70000042", "1200", DUE, 1000)], [], null).rows[0];
  assert.deepEqual([row.penalMonth, row.penalToDate, row.penalAvailable], [null, null, false]);
  const unread = disbursementCharges({ dues: [{ dueDate: DUE, flowType: "1200", amount: 1000, paid: 0 }], receipts: [{ companyCode: "9990", allocationHistory: null }], keyDate: "2027-01-31", rate: RATE });
  assert.equal(unread.available, false);
});

test("leap years and month ends count as the calendar has them", () => {
  // Due 28-02-2028 (a leap year), unpaid to 31-03-2028: 29-02 then March's 31 days.
  const r = instalmentCharge({ amount: 1000, dueDate: "2028-02-28", keyDate: "2028-03-31", rate: RATE });
  assert.deepEqual(r.periods.map((p) => [p.from, p.to, p.days]), [["2028-02-29", "2028-02-29", 1], ["2028-03-01", "2028-03-31", 31]]);
  assert.deepEqual([r.monthDays, r.toDateDays], [31, 32]);
});

/* A disbursement's dues and receipts as the report passes them (carried over from the screen's
   former calculator, now the server's). 18% p.a.: the interest due of 1,000 paid 200 on 15-10,
   300 on 20-10, 500 on 30-10; the principal of 10,000 unpaid since 01-09; one due on the key date. */
const KEY = "2026-10-31";
const lineReceipt = (srNo, date, status, lines, o = {}) => ({
  companyCode: "1000",
  srNo,
  date,
  status,
  cancelled: false,
  allocationHistory: lines.map(([allocationNo, payDate, flowType, amount, disbursementNo = "70000010"]) => ({ allocationNo, disbursementNo, payDate, flowType, amount })),
  ...o,
});
const DUES = [
  { dueDate: "2026-10-01", payDate: "2026-10-01", flowType: "1200", kind: "interest", amount: 1000, paid: 1000, instalment: "4" },
  { dueDate: "2026-09-01", payDate: "2026-09-01", flowType: "1110", kind: "principal", amount: 10000, paid: 0, instalment: "3" },
  { dueDate: KEY, payDate: KEY, flowType: "1200", kind: "interest", amount: 900, paid: 0 },
];
const LINES = [
  lineReceipt("00000101", "2026-10-15", "Allocated", [["1", "2026-10-01", "1200", 200]]),
  lineReceipt("102", "2026-10-20", "Approved", [["2", "2026-10-01", "1200", 300], ["2", "2026-10-01", "1200", 300]]),
  lineReceipt("103", "2026-10-30", "Allocated", [["3", "2026-10-01", "1200", 500, "0070000010"]]),
  // A reversed receipt, another disbursement's due, another flow: none of them pays this due.
  lineReceipt("104", "2026-10-05", "Reversed", [["4", "2026-10-01", "1200", 1000]]),
  lineReceipt("105", "2026-10-05", "Allocated", [["5", "2026-10-01", "1200", 1000, "70000099"]]),
  lineReceipt("106", "2026-10-05", "Allocated", [["6", "2026-10-01", "1106", 1000]]),
];
const of = (o = {}) => disbursementCharges({ dues: DUES, receipts: LINES, companyCode: "1000", disbursementNo: "70000010", keyDate: KEY, rate: 18, ...o });

test("a disbursement: each overdue due paid by its own allocation lines on their receipt dates, then the totals", () => {
  const r = of();
  // Interest: 1,000 × 13 days + 800 × 5 + 500 × 10 (payment dates not charged on what they paid);
  // principal: 10,000 for 02-09..31-10, 60 days, October's 31.
  const interest = dpdAmount(100000, 18, 13) + dpdAmount(80000, 18, 5) + dpdAmount(50000, 18, 10);
  assert.deepEqual(
    r.instalments.map((d) => [d.instalment, d.dueDate, d.flowType, d.paid, d.outstanding, d.status, d.dpdDays, d.monthDays, d.receipts]),
    [
      ["3", "2026-09-01", "1110", 0, 10000, "Overdue", 60, 31, []],
      ["4", "2026-10-01", "1200", 1000, 0, "Paid", 28, 28, ["101", "102", "103"]],
    ],
  );
  close(r.instalments[1].toDateAmount, interest, "interest");
  close(r.instalments[0].toDateAmount, dpdAmount(1000000, 18, 60), "principal to date");
  close(r.monthAmount, interest + dpdAmount(1000000, 18, 31), "October");
  assert.deepEqual([r.available, r.incomplete], [true, false]);
  // Padded disbursement numbers are the same disbursement.
  close(of({ disbursementNo: "0070000010" }).toDateAmount, r.toDateAmount, "padded");
  // Another company code's receipts pay nothing here.
  const elsewhere = of({ receipts: LINES.map((x) => ({ ...x, companyCode: "2000" })) });
  assert.equal(elsewhere.instalments[1].outstanding, 1000);
});

test("a disbursement: a history short of what SAP records is flagged; nothing overdue is a calculated 0", () => {
  const short = of({ receipts: LINES.slice(0, 1) });
  assert.deepEqual([short.incomplete, short.instalments[1].incomplete, short.instalments[1].historyPaid, short.instalments[1].recordedPaid, short.available], [true, true, 200, 1000, true]);
  const nothing = of({ dues: [DUES[2]] });
  assert.deepEqual([nothing.available, nothing.toDateAmount, nothing.monthAmount, nothing.instalments], [true, 0, 0, []]);
  const noRate = of({ rate: null });
  assert.deepEqual([noRate.available, noRate.toDateAmount, noRate.instalments.length], [false, null, 2]);
  assert.match(noRate.reason, /no penal interest rate/);
});
