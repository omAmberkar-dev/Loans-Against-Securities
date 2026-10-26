import test from "node:test";
import assert from "node:assert/strict";
import { workspaceFromSap } from "../server/workspace/sap-workspace.mjs";
import { command, snapshot } from "../server/services/index.mjs";
import { drawingPower } from "../server/services/valuation.mjs";
import { pendingDrawdowns } from "../server/services/commands/loans.mjs";

/*
 * The workspace LAS works on is SAP's rows and nothing else (human, 2026-10-14). Every SAP
 * application row is an application LAS can work on, so a facility SAP holds is never
 * "without a LAS application"; its drawdowns are SAP's LasDrawdown rows, approved once
 * SAP holds their TRM deal; what it may still draw is its Max Loan Amount less those.
 */
const t001 = (srNo, over = {}) => ({
  CompanyCode: "9990",
  SrNo: srNo,
  Status: "01",
  CustomerCode: "0700000461",
  CustomerName: "UTI Mutual Fund House",
  CustomerType: "Organization",
  LoanType: "LAS",
  RequestedAmount: 5000000,
  StartDate: "2026-10-07",
  EndDate: "2028-10-07",
  Currency: "INR",
  PenalInterest: 2,
  CollateralValue: 2000000,
  LtvPct: 50,
  MaxLoanAmount: 1000000,
  SanctionNo: "",
  CreatedBy: "FS_DEV",
  CreatedDate: "2026-10-07",
  CreatedTime: "10:00:00",
  _Collateral: [{ Security: "300041", Quantity: 100, CollateralValue: 20000, LtvPct: 50, MaxLoanAmount: 1000000, PurTransaction: "" }],
  ...over,
});
const lasDrawdown = (srNo, over = {}) => ({
  CompanyCode: "9990",
  SrNo: srNo,
  SanctionNo: "100036",
  TransactionNo: "",
  ProductType: "23A",
  BusinessPartner: "0700000461",
  StartDate: "2026-10-10",
  EndDate: "2027-10-09",
  DrawdownAmount: 200000,
  Currency: "INR",
  InterestCategory: "1",
  InterestRate: 9.5,
  InterestCalculationMethod: "3",
  InterestFrequency: "01",
  MonthEnd: "02",
  CreatedBy: "FS_DEV",
  CreatedDate: "2026-10-10",
  CreatedTime: "11:00:00",
  ...over,
});

test("SAP's rows are the workspace: statuses as stages, drawdowns on their facility, approved by their TRM deal", () => {
  const s = workspaceFromSap({
    applications: [
      t001("10000047"),
      t001("10000048", { Status: "02", SanctionNo: "100036", ChangedDate: "2026-10-08", _Collateral: [{ Security: "300041", Quantity: 100, CollateralValue: 20000, LtvPct: 50, MaxLoanAmount: 1000000, PurTransaction: "23000285" }] }),
      t001("10000049", { Status: "03" }),
      t001("10000050", { Status: "04" }),
    ],
    drawdowns: [lasDrawdown("10000051", { TransactionNo: "70000008" }), lasDrawdown("10000052", { DrawdownAmount: 300000 })],
    partners: [{ partner: "0700000461", name: "UTI Mutual Fund House", customerType: "Organization" }],
    securities: [{ securityClass: "300041", longName: "Reliance Industries", isin: "INE002A01018", entitySet: "InvestmentCertificate", productType: "26B" }],
  });
  // No sample data: only what SAP holds.
  assert.deepEqual([s.securities.length, s.collateral.length, s.receipts.length, s.audit.length], [0, 0, 0, 0]);
  assert.deepEqual(s.customers.map((c) => [c.id, c.name]), [["0700000461", "UTI Mutual Fund House"]]);

  const [pending, approved, rejected, returned] = s.proposals;
  assert.deepEqual(
    [pending, approved, rejected, returned].map((p) => [p.id, p.stage, !!p.returned]),
    [["9990/10000047", 10, false], ["9990/10000048", 80, false], ["9990/10000049", 99, false], ["9990/10000050", 10, true]],
  );
  assert.equal(approved.sanctionNo, "100036");
  assert.equal(approved.customerId, "0700000461");
  assert.equal(approved.collateralLines[0].name, "Reliance Industries");
  assert.equal(approved.collateralLines[0].value, 2000000);
  assert.deepEqual(approved.securityDeals, [{ securityClass: "300041", number: "23000285" }]);

  // The drawdowns are on facility 100036; the one with a TRM deal is approved.
  assert.deepEqual(
    s.requests.map((r) => [r.id, r.proposalId, r.status, r.sapInstrument?.number || "", r.terms.frequency, r.terms.interestCategory]),
    [
      ["9990/10000051", "9990/10000048", "Approved", "70000008", "Monthly", "Fixed"],
      ["9990/10000052", "9990/10000048", "Pending", "", "Monthly", "Fixed"],
    ],
  );
  // Drawn: the approved drawdown, as the facility's loan.
  assert.deepEqual(s.loans.map((l) => [l.proposalId, l.principal]), [["9990/10000048", 200000]]);
  // What it may still draw: Max Loan Amount 10,00,000 less 2,00,000 drawn and 3,00,000 pending.
  snapshot(s);
  assert.equal(drawingPower(s, approved) - pendingDrawdowns(s, approved.id), 500000);
});

test("a drawdown is checked against the SAP facility: within its Max Loan Amount, never over it", () => {
  const s = workspaceFromSap({
    applications: [t001("10000048", { Status: "02", SanctionNo: "100036" })],
    drawdowns: [lasDrawdown("10000051", { TransactionNo: "70000008", DrawdownAmount: 900000 })],
    partners: [{ partner: "0700000461", name: "UTI Mutual Fund House", customerType: "Organization" }],
  });
  const maker = { username: "maker", role: "maker" };
  const terms = { startDate: "2026-10-10", endDate: "2027-10-09", interestCategory: "1", rate: 9.5, frequency: "01", interestCalc: "3", monthEnd: "02", productType: "23A" };
  assert.throws(() => command(structuredClone(s), maker, "drawdownRequest", { proposalId: "9990/10000048", amount: 150000, ...terms }), /exceeds available drawing power/);
  command(structuredClone(s), maker, "drawdownRequest", { proposalId: "9990/10000048", amount: 100000, ...terms });
});

test("a drawdown's SAP Status (2026-10-19): 03 reads as Rejected with its Remark; a deal makes it Approved; blank and no deal is Pending", async () => {
  const { drawdownFromSap } = await import("../server/workspace/sap-workspace.mjs");
  const row = { CompanyCode: "9990", SrNo: "20000007", SanctionNo: "100451", DrawdownAmount: 1000, TransactionNo: "", Status: "", Remark: "" };
  assert.equal(drawdownFromSap(row, []).status, "Pending");
  assert.equal(drawdownFromSap({ ...row, Status: "02", TransactionNo: "70000001" }, []).status, "Approved");
  assert.equal(drawdownFromSap({ ...row, TransactionNo: "70000001" }, []).status, "Approved");
  const rejected = drawdownFromSap({ ...row, Status: "03", Remark: "DRAWING POWER TOO LOW" }, []);
  assert.deepEqual([rejected.status, rejected.reason], ["Rejected", "DRAWING POWER TOO LOW"]);
  // 04, Reversed, as every LAS table codes it (src/utils/lasStatus.js).
  assert.equal(drawdownFromSap({ ...row, Status: "04" }, []).status, "Reversed");
});
