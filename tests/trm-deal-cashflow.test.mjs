import test from "node:test";
import assert from "node:assert/strict";
import { activeFlowsOf, cashFlowRowsOf, rateText } from "../src/pages/loans/trm-deal/ftr.js";

/* The deal pop-up's Cash Flow tab (human, 2026-11-05: "the cash flow tab ... should be filled"):
   a drawdown read from TreasuryFlow, which has no calculation period, rate or active activity. */
const flow = (n, type, category, payDate, amount, direction = "+", activity = "2") => ({
  FinancialInstrumentActivity: activity,
  FinTransFlowNumber: String(n),
  FinTransFlowType: type,
  FinTransFlowCategory: category,
  FinTransFlowPaymentDate: payDate,
  FinTransFlowPaytAmt: amount,
  FinTransFlowPaytAmtDirection: direction,
  FinTransFlowPaytAmtCrcy: "INR",
});
const deal = {
  TermStartDate: "2026-10-01",
  InterestRate: 12,
  _Flow: [
    flow(1, "1106", "10", "2026-10-01", 600000, "-", "1"),
    flow(1, "1106", "10", "2026-10-01", 600000, "-"),
    flow(2, "1200", "20", "2026-10-31", 5917.81),
    flow(3, "1200", "20", "2026-11-30", 5917.81),
    flow(4, "1120", "12", "2026-11-30", 600000),
  ],
};

test("a deal without an active activity lists its latest activity's flows only", () => {
  const rows = activeFlowsOf(deal);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((f) => f.FinancialInstrumentActivity === "2"));
});

test("an interest flow gets its period, from the start of term or the previous interest, and the deal's rate", () => {
  const rows = cashFlowRowsOf(deal);
  const interest = rows.filter((f) => f.FinTransFlowType === "1200");
  assert.deepEqual(
    interest.map((f) => [f.CalculationPeriodStartDate, f.CalculationPeriodEndDate, f.ConditionPercentageRate]),
    [
      ["2026-10-01", "2026-10-31", 12],
      ["2026-10-31", "2026-11-30", 12],
    ],
  );
  // The disbursement and the repayment are not interest: nothing is made up for them.
  const other = rows.filter((f) => f.FinTransFlowType !== "1200");
  assert.ok(other.every((f) => f.CalculationPeriodStartDate === undefined && f.ConditionPercentageRate === undefined));
  // What SAP gave is kept.
  const sap = cashFlowRowsOf({ ...deal, _Flow: [{ ...flow(2, "1200", "20", "2026-10-31", 1), CalculationPeriodStartDate: "2026-10-05", ConditionPercentageRate: 9.5 }] });
  assert.equal(sap[0].CalculationPeriodStartDate, "2026-10-05");
  assert.equal(sap[0].ConditionPercentageRate, 9.5);
});

test("a flow with no rate shows a blank Percent, never 0.0000000", () => {
  assert.equal(rateText(undefined), "");
  assert.equal(rateText(""), "");
  assert.equal(rateText(12), "12.0000000");
});
