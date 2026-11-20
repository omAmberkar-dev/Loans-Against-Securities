import test from "node:test";
import assert from "node:assert/strict";
import { buildStatement, statementQuery } from "../server/services/account-statement.mjs";

const policy = { paidOutCategories: ["10"], principalCategories: ["11", "12", "13"], interestCategories: ["20"] };
const CATS = { 1100: "10", 1110: "11", 1200: "20", 1901: "30" };
const categoryOf = (t) => CATS[t] || "";
const flow = (Zflow, date, Zamt, extra = {}) => ({ Zbukrs: "9990", ZdisburseRfha: "0000000011", ZsanctionNo: "100110", Zflow, ZflowDesc: { 1100: "Disbursement", 1110: "Principal repayment", 1200: "Interest", 1901: "Processing fee" }[Zflow], ZpayDate: date, ZdueDate: date, Zamt, ZaAmt: 0, ZtransFlow: "1", ...extra });
const FLOWS = [
  flow("1100", "2026-04-01", -100),
  flow("1200", "2026-06-30", 2, { ZaAmt: 2, ZaFull: true }),
  flow("1200", "2026-09-30", 2),
  flow("1110", "2026-09-30", 5, { ZaAmt: 5, ZaFull: true }),
  flow("1901", "2026-12-31", 0.5),
];
const RECEIPT = {
  companyCode: "9990", srNo: "10000103", utrNo: "UTR456789012", date: "2026-10-15", status: "Approved",
  allocationHistory: [
    { disbursementNo: "11", payDate: "2026-06-30", flowType: "1200", flowName: "Interest", amount: 2, date: "2026-10-15" },
    { disbursementNo: "11", payDate: "2026-09-30", flowType: "1110", flowName: "Principal repayment", amount: 5, date: "2026-10-15" },
  ],
};
const account = { deals: ["11"], companyCode: "9990" };
const run = (over = {}) => buildStatement({ flows: FLOWS, receipts: [RECEIPT], query: { from: "2026-04-01", to: "2026-12-31" }, categoryOf, policy, account, rateOf: () => null, ...over });

test("every entry moves its own balance and the total after it follows", () => {
  const r = run();
  const kinds = r.rows.map((x) => [x.date, x.kind, x.movement, x.balance.total]);
  assert.deepEqual(kinds, [
    ["2026-04-01", "disbursement", 100, 100],
    ["2026-06-30", "interest", 2, 102],
    ["2026-09-30", "interest", 2, 104],
    ["2026-09-30", "principal", 0, 104], // an instalment falling due moves no balance
    ["2026-10-15", "repayment", -2, 102],
    ["2026-10-15", "repayment", -5, 97],
    ["2026-12-31", "charge", 0.5, 97.5],
  ]);
  assert.deepEqual([r.closing.principal, r.closing.interest, r.closing.charges], [95, 2, 0.5]);
  assert.equal(r.totals.disbursed, 100);
  assert.equal(r.totals.interestCharged, 4);
  assert.equal(r.totals.interestRepaid, 2);
  assert.equal(r.summary.recovered.total, 7);
  assert.equal(r.rows[4].reference, "UTR456789012");
});

test("a period starts from the balances before it, and lists only its own entries", () => {
  const r = run({ query: { from: "2026-09-01", to: "2026-10-31" } });
  assert.equal(r.opening.total, 102);
  assert.deepEqual(r.rows.map((x) => x.kind), ["interest", "principal", "repayment", "repayment"]);
  assert.equal(r.rows[0].balance.total, 104);
  assert.equal(r.closing.total, 97);
  assert.equal(r.rows[2].principalOpening, 100);
});

test("a repayment SAP records without history is kept, marked approximate, and never counted twice", () => {
  const r = run({ receipts: [] });
  const repaid = r.rows.filter((x) => x.kind === "repayment");
  assert.equal(repaid.length, 2);
  assert.ok(repaid.every((x) => x.approximate));
  assert.equal(r.summary.recovered.principal, 5);
  assert.equal(run().rows.filter((x) => x.approximate).length, 0);
});

test("penal interest is one entry a month from the DPD amounts, and none without a rate", () => {
  const r = run({ rateOf: () => 12, receipts: [], flows: FLOWS.filter((f) => f.Zflow !== "1901").map((f) => ({ ...f, ZaAmt: 0, ZaFull: false })) });
  const penal = r.rows.filter((x) => x.kind === "penal");
  assert.ok(penal.length >= 3, "months with overdue dues");
  assert.ok(penal.every((x) => x.penalCharged > 0 && x.balance.penal > 0));
  assert.equal(penal.at(-1).date, "2026-12-31");
  assert.match(run().notes.penal, /No penal interest rate/);
});

test("the query needs a facility and a period that runs forward", () => {
  assert.throws(() => statementQuery({ from: "2026-04-01" }), /Select the facility.*To date/);
  assert.throws(() => statementQuery({ sanction: "100110", from: "2026-05-01", to: "2026-04-01" }), /after the To date/);
  assert.deepEqual(statementQuery({ sanction: "100110", from: "2026-04-01", to: "2027-03-31" }), { sanction: "100110", from: "2026-04-01", to: "2027-03-31" });
});
