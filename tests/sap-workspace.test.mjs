import test from "node:test";
import assert from "node:assert/strict";
import { workspaceFromSap } from "../server/workspace/sap-workspace.mjs";
import { cachedWorkspace, invalidateWorkspace } from "../server/workspace/workspace-cache.mjs";
import { command, snapshot } from "../server/services/index.mjs";
import { drawingPower } from "../server/services/valuation.mjs";
import { pendingDrawdowns } from "../server/services/commands/loans.mjs";

/*
 * The workspace LAS works on is SAP's rows and nothing else (human, 2026-10-14). Every SAP
 * application row is an application LAS can work on, so a facility SAP holds is never
 * "without a LAS application"; its drawdowns are SAP's LasDrawdown rows, approved once
 * SAP holds their TRM deal; what it may still draw is its Max Loan Amount less those.
 */
// A drawdown starts today or later (loans.mjs, human 2026-11-13): tomorrow, within the sanction.
const SOON = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

const t001 = (srNo, over = {}) => ({
  CompanyCode: "9990",
  SrNo: srNo,
  Status: "01",
  CustomerCode: "0700000461",
  CustomerName: "UTI Mutual Fund House",
  CustomerType: "Organization",
  LoanType: "20A", // Credit Line – Regular: many drawdowns (a legacy LAS row is a Term Loan, one only)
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
test("workspace cache keeps private SAP rows on fresh and cached reads", async () => {
  invalidateWorkspace();
  const applications = [t001("100036")];
  const original = workspaceFromSap({ applications });
  Object.defineProperty(original, "sapRows", { value: { applications } });
  let reads = 0;
  const load = () => {
    reads += 1;
    return original;
  };

  const first = await cachedWorkspace(load);
  first.sapRows.applications[0].SrNo = "changed";
  const second = await cachedWorkspace(load);

  assert.equal(reads, 1);
  assert.deepEqual(second.sapRows.applications, applications);
  assert.equal(second.sapRows.applications[0].SrNo, "100036");
  assert.equal(Object.hasOwn(snapshot(second), "sapRows"), false);
  invalidateWorkspace();
});

test("a workspace read started after invalidation gets fresh SAP rows", async () => {
  invalidateWorkspace();
  const beforeWrite = Promise.withResolvers();
  const oldRead = cachedWorkspace(() => beforeWrite.promise);

  invalidateWorkspace();
  const newRead = cachedWorkspace(() => ({ version: 2 }));
  beforeWrite.resolve({ version: 1 });

  assert.deepEqual(await oldRead, { version: 1 });
  assert.deepEqual(await newRead, { version: 2 });
  assert.deepEqual(await cachedWorkspace(() => assert.fail("fresh read should be cached")), { version: 2 });
  invalidateWorkspace();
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
    // A Credit Line – Regular (23E): it takes further drawdowns (a Term Loan, 23A, would not).
    drawdowns: [lasDrawdown("10000051", { TransactionNo: "70000008", DrawdownAmount: 900000, ProductType: "23E" })],
    partners: [{ partner: "0700000461", name: "UTI Mutual Fund House", customerType: "Organization" }],
  });
  const maker = { username: "maker", role: "maker" };
  const terms = { startDate: SOON, endDate: "2028-01-01", interestCategory: "1", rate: 9.5, frequency: "01", interestCalc: "3", monthEnd: "02", productType: "23E", drawdownProduct: "CREDIT_LINE_REGULAR", repaymentType: "02" };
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

test("a receipt's allocation is its own lines in SAP's history (T013), joined to its due (T008)", () => {
  // Two receipts each paid 100 of the same 1,000 processing fee; T008 names only the latest.
  const receipt = (srNo) => ({ CompanyCode: "9990", CustomerNo: "700000461", ProductType: "LAS", SanctionNo: "100053", CollateralID: "", DisbursementNo: "70000014", ZrecDate: "2026-10-15", SrNo: srNo, UtrType: "R", UtrNo: `UTR${srNo}`, Zpurpose: "08", Amount: 100, Currency: "INR", Zstatus: "02", ZaFull: true, CreatedBy: "MAKER", CreatedDate: "2026-10-15", CreatedTime: "09:00:00" });
  const fee = { Zbukrs: "9990", Zcustomer: "0700000461", ZdisburseRfha: "70000014", ZpayDate: "2026-10-14", ZtransFlow: "0001", Zflow: "1901", ZflowDesc: "Loan: Processing Fees", Zamt: 1000, ZaAmt: 200, ZrecNo: "10000012", ZallocDate: "2026-10-15", ChangedBy: "FS_DEV3" };
  const line = (srNo, allocationNo) => ({ Zbukrs: "9990", Gsart: "23A", ZsancNo: "100053", ZdisbNo: "70000014", ZpayDate: "2026-10-14", Zflow: "1901", ReceiptID: srNo, ZallcNo: allocationNo, ZallcDate: "2026-10-15", ZaAmt: 100, Currency: "INR", ZdocNo: "", CreatedBy: "FS_DEV3", CreatedDate: "2026-10-15" });
  const rows = { receipts: [receipt("10000010"), receipt("10000012")], allocations: [fee] };
  const s = workspaceFromSap({ ...rows, history: [line("10000010", "1000000000"), line("10000012", "1000000001")] });
  const of = (srNo) => s.receipts.find((r) => r.srNo === srNo).allocationHistory.map((h) => [h.allocationNo, h.disbursementNo, h.flowType, h.flowName, h.amount, h.dueAmount, h.dueBalance]);
  assert.deepEqual(of("10000010"), [["1000000000", "70000014", "1901", "Loan: Processing Fees", 100, 1000, 800]]);
  assert.deepEqual(of("10000012"), [["1000000001", "70000014", "1901", "Loan: Processing Fees", 100, 1000, 800]]);
  // T008 alone would credit the fee's running total (200) to the latest receipt only.
  assert.deepEqual(s.receipts.find((r) => r.srNo === "10000012").allocations.map((a) => a.amount), [200]);
  // History not read: no receipt claims to have none.
  assert.equal(workspaceFromSap(rows).receipts[0].allocationHistory, null);
});

test("a drawdown's utilised amount is what is still owed on it: its amount less the principal SAP's dues show repaid (human, 2026-11-04)", () => {
  // T008 dues of TRM deal 70000008: principal 1,20,000 of which 50,000 paid, and an interest due
  // paid in full (not principal); a principal due of another deal counts for that deal only.
  const due = (deal, flow, amount, paid, over = {}) => ({ Zbukrs: "9990", ZdisburseRfha: deal, Zflow: flow, Zamt: amount, ZaAmt: paid, ZpayDate: "2026-11-30", ...over });
  const s = workspaceFromSap({
    applications: [t001("10000048", { Status: "02", SanctionNo: "100036" })],
    drawdowns: [lasDrawdown("10000051", { TransactionNo: "70000008" }), lasDrawdown("10000053", { TransactionNo: "70000009", DrawdownAmount: 100000 })],
    partners: [{ partner: "0700000461", name: "UTI Mutual Fund House", customerType: "Organization" }],
    securities: [{ securityClass: "300041", longName: "Reliance Industries", isin: "INE002A01018", entitySet: "InvestmentCertificate", productType: "26B" }],
    allocations: [due("70000008", "1110", 120000, 50000), due("70000008", "1200", 1500, 1500), due("70000009", "1110", 100000, 0), due("0070000008", "1140", 10000, 10000, { Zbukrs: "1000" })],
  });
  assert.deepEqual(s.loans.map((l) => [l.requestId, l.principal, l.original]), [["9990/10000051", 150000, 200000], ["9990/10000053", 100000, 100000]]);
});

test("what a facility may still draw never passes its sanctioned amount (human, 2026-11-04)", () => {
  // Sanctioned 6,00,000 against collateral allowing 6,96,975; 6,00,000 drawn: nothing left.
  const s = workspaceFromSap({
    applications: [t001("10000148", { Status: "02", SanctionNo: "100091", RequestedAmount: 600000, MaxLoanAmount: 696975 })],
    drawdowns: [lasDrawdown("10000160", { SanctionNo: "100091", TransactionNo: "70000020", DrawdownAmount: 600000 })],
    partners: [{ partner: "0700000461", name: "UTI Mutual Fund House", customerType: "Organization" }],
    securities: [{ securityClass: "300041", longName: "Reliance Industries", isin: "INE002A01018", entitySet: "InvestmentCertificate", productType: "26B" }],
  });
  snapshot(s);
  assert.equal(drawingPower(s, s.proposals[0]), 0);
  // Before anything is drawn: the sanctioned amount, not the max loan.
  s.loans = [];
  assert.equal(drawingPower(s, s.proposals[0]), 600000);
});

test("a cashflow line is Paid once its T008 due has nothing left, Unpaid otherwise, nothing claimed without T008 (human, 2026-11-04)", async () => {
  const { flowSettlement } = await import("../server/integrations/sap/allocation.mjs");
  const flow = { companyCode: "9990", deal: "70000008", flowType: "1200", paymentDate: "2026-11-30", dueDate: "2026-11-30" };
  const due = (paid, over = {}) => ({ Zbukrs: "9990", ZdisburseRfha: "0070000008", Zflow: "1200", ZpayDate: "2026-11-30", Zamt: 1500, ZaAmt: paid, ...over });
  assert.equal(flowSettlement(flow, [due(1500)]), "paid");
  assert.equal(flowSettlement(flow, [due(500)]), "partial");
  assert.equal(flowSettlement(flow, [due(0)]), "unpaid");
  assert.equal(flowSettlement(flow, [due(1500, { Zflow: "1120" })]), "unpaid", "another flow type's due is not this one");
  assert.equal(flowSettlement(flow, []), "unpaid");
  assert.equal(flowSettlement(flow, null), null);
});

test("a cashflow line's Paid and Balance come from its T008 due (human, 2026-11-05)", async () => {
  const { flowPayment } = await import("../server/integrations/sap/allocation.mjs");
  const flow = { companyCode: "9990", deal: "70000008", flowType: "1200", paymentDate: "2026-11-30", dueDate: "2026-11-30", amount: 1500 };
  const due = (paid, over = {}) => ({ Zbukrs: "9990", ZdisburseRfha: "0070000008", Zflow: "1200", ZpayDate: "2026-11-30", Zamt: 1500, ZaAmt: paid, ...over });
  assert.deepEqual(flowPayment(flow, [due(1500)]), { settlement: "paid", paid: 1500, balance: 0 });
  assert.deepEqual(flowPayment(flow, [due(500.25)]), { settlement: "partial", paid: 500.25, balance: 999.75 });
  assert.deepEqual(flowPayment(flow, [due(0)]), { settlement: "unpaid", paid: 0, balance: 1500 });
  // Paid: the whole amount, balance 0, even when SAP marked it full on less or holds an advance.
  assert.deepEqual(flowPayment(flow, [due(1800, { ZaFull: true })]), { settlement: "paid", paid: 1500, balance: 0 });
  assert.deepEqual(flowPayment(flow, [due(1400, { ZaFull: true })]), { settlement: "paid", paid: 1500, balance: 0 });
  // No due in T008: nothing paid, all of it left; T008 unreadable: nothing claimed.
  assert.deepEqual(flowPayment(flow, []), { settlement: "unpaid", paid: 0, balance: 1500 });
  assert.deepEqual(flowPayment(flow, null), { settlement: null, paid: null, balance: null });
});

/* The Term Loan rule on a drawdown read back from SAP (human, 2026-11-13: "in the TL if I create 1
   drawdown for the sanction I am not supposed to be allowed to create another"): SAP keeps no LAS
   product key, so the product is known by the drawdown's ProductType (23A Term Loan). */
test("a Term Loan sanction whose drawdown SAP holds (23A) takes no further drawdown, of any product", () => {
  const s = workspaceFromSap({
    applications: [t001("10000048", { Status: "02", SanctionNo: "100036" })],
    drawdowns: [lasDrawdown("10000051", { TransactionNo: "70000008", DrawdownAmount: 100000, ProductType: "23A" })],
    partners: [{ partner: "0700000461", name: "UTI Mutual Fund House", customerType: "Organization" }],
  });
  const maker = { username: "maker", role: "maker" };
  const terms = { startDate: SOON, endDate: "2028-01-01", interestCategory: "1", rate: 9.5, frequency: "01", interestCalc: "3", monthEnd: "02", repaymentType: "02" };
  for (const drawdownProduct of ["TERM_LOAN", "CREDIT_LINE_REGULAR", "CREDIT_LINE_TRANCHE"])
    assert.throws(
      () => command(structuredClone(s), maker, "drawdownRequest", { proposalId: "9990/10000048", amount: 1000, drawdownProduct, ...terms }),
      /A Term Loan permits one drawdown, and this sanction already has one/,
      drawdownProduct,
    );
});
