import test from "node:test";
import assert from "node:assert/strict";
import { daysBetween, isoDay, paymentCounts, penalCharge, penalRate, rowPenal } from "../src/utils/penalCharges.js";

/*
 * Penal charges on overdue dues (human, 2026-11-03): outstanding × rate / 100 × days / 365 per
 * period, ACT/365, the balance falling on each payment's receipt date. Every figure below is
 * worked by hand at 18% p.a., in paise, each period rounded to the paisa:
 *   1,000.00 × 18% × 14 / 365 = 6.9041 → 6.90     800.00 × 18% × 5 / 365  = 1.9726 → 1.97
 *     500.00 × 18% × 10 / 365 = 2.4658 → 2.47   1,000.00 × 18% × 30 / 365 = 14.7945 → 14.79
 */
const DUE = "2026-10-01",
  KEY = "2026-10-31",
  RATE = 18;
const pay = (date, amount, o = {}) => ({ date, amount, status: "Allocated", id: `${date}/${amount}/${o.n ?? ""}`, ...o });
const calc = (payments = [], o = {}) => penalCharge({ amount: 1000, dueDate: DUE, keyDate: KEY, rate: RATE, payments, ...o });
const shape = (r) => r.periods.map((p) => [p.from, p.to, p.days, p.outstanding, p.charge]);

test("dates: plain ISO calendar days in UTC, real dates only", () => {
  assert.equal(daysBetween("2026-10-01", "2026-10-15"), 14);
  // Across India's no-DST year and a DST change elsewhere: whole days, never 30.958.
  assert.equal(daysBetween("2026-03-01", "2026-04-01"), 31);
  assert.equal(daysBetween("2028-02-01", "2028-03-01"), 29, "a leap February");
  assert.equal(daysBetween("2026-12-31", "2027-01-01"), 1);
  assert.equal(isoDay("2026-10-15T00:00:00"), "2026-10-15");
  for (const bad of ["2026-02-30", "15-10-2026", "", null, undefined, "0000-00-00", 20261015]) assert.equal(isoDay(bad), "", String(bad));
});

test("the rate: % per annum as SAP holds it; blank, 0 or not a number is no rate", () => {
  assert.equal(penalRate(18), 18);
  assert.equal(penalRate("2.5"), 2.5);
  for (const none of [null, undefined, "", 0, "0", -1, "18%", NaN]) assert.equal(penalRate(none), null, String(none));
});

test("no payment: the whole amount from the due date to the key date", () => {
  const r = calc();
  assert.deepEqual(shape(r), [["2026-10-01", "2026-10-31", 30, 1000, 14.79]]);
  assert.deepEqual([r.penalCharge, r.outstanding, r.paid, r.available, r.overdue], [14.79, 1000, 0, true, true]);
});

test("the example: 1,000 overdue; 200 on the 15th, 300 on the 20th, 500 on the 30th", () => {
  const r = calc([pay("2026-10-15", 200), pay("2026-10-20", 300), pay("2026-10-30", 500)]);
  assert.deepEqual(shape(r), [
    ["2026-10-01", "2026-10-15", 14, 1000, 6.9],
    ["2026-10-15", "2026-10-20", 5, 800, 1.97],
    ["2026-10-20", "2026-10-30", 10, 500, 2.47],
  ]);
  // Nothing after the 30th: the balance is nil.
  assert.deepEqual([r.penalCharge, r.outstanding, r.paid], [11.34, 0, 1000]);
  // The periods add up to the charge exactly.
  assert.equal(Math.round(r.periods.reduce((s, p) => s + p.charge * 100, 0)) / 100, r.penalCharge);
  // The order the payments come in does not matter.
  assert.equal(calc([pay("2026-10-30", 500), pay("2026-10-15", 200), pay("2026-10-20", 300)]).penalCharge, 11.34);
});

test("one partial payment: the rest charged to the key date", () => {
  const r = calc([pay("2026-10-11", 400)]);
  // 1,000 × 18% × 10/365 = 4.9315 → 4.93; 600 × 18% × 20/365 = 5.9178 → 5.92.
  assert.deepEqual(shape(r), [
    ["2026-10-01", "2026-10-11", 10, 1000, 4.93],
    ["2026-10-11", "2026-10-31", 20, 600, 5.92],
  ]);
  assert.deepEqual([r.penalCharge, r.outstanding, r.paid], [10.85, 600, 400]);
});

test("several partial payments leaving a balance", () => {
  const r = calc([pay("2026-10-15", 200), pay("2026-10-20", 300)]);
  // ... then 500 × 18% × 11/365 = 2.7123 → 2.71 from the 20th to the key date.
  assert.deepEqual(shape(r).at(-1), ["2026-10-20", "2026-10-31", 11, 500, 2.71]);
  assert.deepEqual([r.penalCharge, r.outstanding], [11.58, 500]);
});

test("full payment: charged to the payment date, then nothing; paid on the due date, nothing at all", () => {
  const r = calc([pay("2026-10-11", 1000)]);
  assert.deepEqual(shape(r), [["2026-10-01", "2026-10-11", 10, 1000, 4.93]]);
  assert.deepEqual([r.penalCharge, r.outstanding], [4.93, 0]);
  const onTime = calc([pay(DUE, 1000)]);
  assert.deepEqual([onTime.penalCharge, onTime.outstanding, onTime.periods, onTime.available], [0, 0, [], true]);
});

test("several payments on one date are one", () => {
  const r = calc([pay("2026-10-15", 200, { n: 1 }), pay("2026-10-15", 300, { n: 2 })]);
  // 500 × 18% × 16/365 = 3.9452 → 3.95.
  assert.deepEqual(shape(r), [
    ["2026-10-01", "2026-10-15", 14, 1000, 6.9],
    ["2026-10-15", "2026-10-31", 16, 500, 3.95],
  ]);
  assert.deepEqual(r.payments, [{ date: "2026-10-15", amount: 500 }]);
  assert.equal(r.penalCharge, 10.85);
});

test("a payment larger than the balance takes it to nil, never below", () => {
  const r = calc([pay("2026-10-15", 1500), pay("2026-10-20", 100)]);
  assert.deepEqual(shape(r), [["2026-10-01", "2026-10-15", 14, 1000, 6.9]]);
  assert.deepEqual([r.penalCharge, r.outstanding, r.paid], [6.9, 0, 1000]);
});

test("a rejected, reversed (returned), pending or cancelled receipt pays nothing", () => {
  for (const o of [{ status: "Reversed" }, { status: "Rejected" }, { status: "Pending" }, { status: "04" }, { status: "03" }, { status: "Approved", cancelled: true }, { reversed: true }]) {
    const r = calc([pay("2026-10-15", 500, o)]);
    assert.deepEqual([r.penalCharge, r.outstanding], [14.79, 1000], JSON.stringify(o));
  }
  for (const status of ["Approved", "Allocated", "02", "", undefined]) assert.ok(paymentCounts({ status }), String(status));
  // A reversed one beside one that counts: only the one that counts.
  assert.equal(calc([pay("2026-10-15", 500, { status: "Reversed", n: 1 }), pay("2026-10-15", 200, { n: 2 })]).outstanding, 800);
});

test("a zero balance bears nothing, and says so as a calculated 0", () => {
  const zero = calc([], { amount: 0 });
  assert.deepEqual([zero.penalCharge, zero.outstanding, zero.periods, zero.available], [0, 0, [], true]);
  // Nil before the due date: nothing to charge either.
  const settled = calc([pay("2026-09-25", 1000)]);
  assert.deepEqual([settled.penalCharge, settled.outstanding, settled.periods], [0, 0, []]);
});

test("a payment before the due date reduces the balance from the due date; one after the key date does not count", () => {
  const early = calc([pay("2026-09-20", 300)]);
  // 700 × 18% × 30/365 = 10.3562 → 10.36.
  assert.deepEqual(shape(early), [["2026-10-01", "2026-10-31", 30, 700, 10.36]]);
  assert.deepEqual(early.payments, [{ date: DUE, amount: 300 }]);
  const late = calc([pay("2026-11-05", 500)]);
  assert.deepEqual([late.penalCharge, late.outstanding, late.payments], [14.79, 1000, []]);
  // On the key date itself: it counts, and the period to the key date is charged in full.
  const onKey = calc([pay(KEY, 500)]);
  assert.deepEqual([onKey.penalCharge, onKey.outstanding, shape(onKey).length], [14.79, 500, 1]);
});

test("not overdue: a due on or after the key date bears nothing yet", () => {
  for (const dueDate of [KEY, "2026-11-15"]) {
    const r = calc([pay("2026-10-15", 200)], { dueDate });
    assert.deepEqual([r.penalCharge, r.periods, r.overdue], [0, [], false], dueDate);
  }
  // One day overdue: one day's charge (DPD 1). 1,000 × 18% × 1/365 = 0.4932 → 0.49.
  assert.equal(calc([], { dueDate: "2026-10-30" }).penalCharge, 0.49);
});

test("an invalid amount or date: the due cannot be charged; a bad payment is skipped; one payment counted once", () => {
  for (const amount of ["abc", -100, null, undefined, NaN]) {
    const r = calc([], { amount });
    assert.deepEqual([r.penalCharge, r.available], [null, false], String(amount));
    assert.match(r.reason, /no valid amount/);
  }
  for (const dueDate of ["", "2026-02-30", "01-10-2026", null]) assert.match(calc([], { dueDate }).reason, /no valid due date/, String(dueDate));
  assert.match(calc([], { keyDate: "31-10-2026" }).reason, /key date/);
  // Payments with no date, a bad date or a non-positive or invalid amount are skipped.
  const r = calc([
    pay("", 100),
    pay("15-10-2026", 100),
    pay("2026-10-15", 0),
    pay("2026-10-15", -50),
    pay("2026-10-15", "x"),
    { date: "2026-10-15", amount: 0.001, status: "Allocated", id: "dust" },
    null,
  ]);
  assert.deepEqual([r.penalCharge, r.outstanding], [14.79, 1000]);
  // The same payment twice (one receipt's allocation line read twice) counts once.
  const twice = calc([pay("2026-10-15", 200, { id: "R1/A1" }), pay("2026-10-15", 200, { id: "R1/A1" })]);
  assert.equal(twice.outstanding, 800);
  assert.equal(calc([], { payments: "nonsense" }).penalCharge, 14.79);
});

test("a missing rate: no charge shown, never 0; the periods still say what was outstanding", () => {
  for (const rate of [null, undefined, "", 0]) {
    const r = calc([pay("2026-10-15", 200)], { rate });
    assert.deepEqual([r.penalCharge, r.available], [null, false], String(rate));
    assert.match(r.reason, /no penal interest rate/);
    assert.deepEqual(shape(r), [
      ["2026-10-01", "2026-10-15", 14, 1000, null],
      ["2026-10-15", "2026-10-31", 16, 800, null],
    ]);
    assert.equal(r.outstanding, 800);
  }
});

/* The report row: its overdue dues (GET /api/reports/dpd) and the receipts' allocation history. */
const receipt = (srNo, date, status, lines, o = {}) => ({
  companyCode: "1000",
  srNo,
  date,
  status,
  cancelled: false,
  allocationHistory: lines.map(([allocationNo, payDate, flowType, amount, disbursementNo = "70000010"]) => ({ allocationNo, disbursementNo, payDate, flowType, amount })),
  ...o,
});
const ROW = {
  companyCode: "1000",
  disbursementNo: "70000010",
  dues: [
    { dueDate: "2026-10-01", payDate: "2026-10-01", flowType: "1200", kind: "interest", amount: 1000, paid: 1000 },
    { dueDate: "2026-09-01", payDate: "2026-09-01", flowType: "1110", kind: "principal", amount: 10000, paid: 0 },
    // Not overdue on the key date: no charge.
    { dueDate: KEY, payDate: KEY, flowType: "1200", kind: "interest", amount: 900, paid: 0 },
  ],
};
const RECEIPTS = [
  receipt("00000101", "2026-10-15", "Allocated", [["1", "2026-10-01", "1200", 200]]),
  receipt("102", "2026-10-20", "Approved", [
    ["2", "2026-10-01", "1200", 300],
    // Read twice: counted once.
    ["2", "2026-10-01", "1200", 300],
  ]),
  receipt("103", "2026-10-30", "Allocated", [["3", "2026-10-01", "1200", 500, "0070000010"]]),
  // A reversed receipt, another disbursement's due, another flow: none of them pays this due.
  receipt("104", "2026-10-05", "Reversed", [["4", "2026-10-01", "1200", 1000]]),
  receipt("105", "2026-10-05", "Allocated", [["5", "2026-10-01", "1200", 1000, "70000099"]]),
  receipt("106", "2026-10-05", "Allocated", [["6", "2026-10-01", "1106", 1000]]),
];

test("a report row: the sum over its overdue dues, each paid by its receipts' allocation lines on their receipt dates", () => {
  const r = rowPenal({ row: ROW, receipts: RECEIPTS, keyDate: KEY, rate: RATE });
  // The interest due is the example (11.34); the principal 10,000 × 18% × 60/365 = 295.89.
  assert.deepEqual(
    r.dues.map((d) => [d.dueDate, d.flowType, d.amount, d.penalCharge, d.outstanding, d.incomplete]),
    [
      ["2026-09-01", "1110", 10000, 295.89, 10000, false],
      ["2026-10-01", "1200", 1000, 11.34, 0, false],
    ],
  );
  assert.deepEqual([r.penalCharge, r.available, r.incomplete], [307.23, true, false]);
  // Padded disbursement numbers are the same disbursement.
  assert.equal(rowPenal({ row: { ...ROW, disbursementNo: "0070000010" }, receipts: RECEIPTS, keyDate: KEY, rate: RATE }).penalCharge, 307.23);
  // Another company code's receipt pays nothing here.
  const elsewhere = RECEIPTS.map((x) => ({ ...x, companyCode: "2000" }));
  assert.equal(rowPenal({ row: ROW, receipts: elsewhere, keyDate: KEY, rate: RATE }).dues[1].penalCharge, 14.79);
});

test("a report row: no rate, no history, or no due detail is unavailable; a history short of what SAP records is flagged", () => {
  const none = rowPenal({ row: ROW, receipts: RECEIPTS, keyDate: KEY, rate: null });
  assert.deepEqual([none.penalCharge, none.available], [null, false]);
  assert.match(none.reason, /no penal interest rate/);
  assert.equal(none.dues.length, 2, "the dues still listed, without a charge");
  const unread = rowPenal({ row: ROW, receipts: [...RECEIPTS, { ...RECEIPTS[0], srNo: "107", allocationHistory: null }], keyDate: KEY, rate: RATE });
  assert.deepEqual([unread.penalCharge, unread.available], [null, false]);
  assert.match(unread.reason, /allocation history could not be read/);
  assert.match(rowPenal({ row: { disbursementNo: "70000010" }, receipts: [], keyDate: KEY, rate: RATE }).reason, /no due detail/);
  // SAP records 1,000 paid on the interest due, the history only 200: charged on the history, flagged.
  const short = rowPenal({ row: ROW, receipts: RECEIPTS.slice(0, 1), keyDate: KEY, rate: RATE });
  assert.deepEqual([short.incomplete, short.dues[1].incomplete, short.dues[1].historyPaid, short.dues[1].recordedPaid], [true, true, 200, 1000]);
  assert.equal(short.available, true);
  // Nothing overdue: a calculated 0.
  const none2 = rowPenal({ row: { ...ROW, dues: [ROW.dues[2]] }, receipts: [], keyDate: KEY, rate: RATE });
  assert.deepEqual([none2.penalCharge, none2.available, none2.dues], [0, true, []]);
});
