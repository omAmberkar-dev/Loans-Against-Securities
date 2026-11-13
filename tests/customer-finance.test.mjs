import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { allocationStatus, dueStatus, kindOf, paymentStatus } from "../server/integrations/customer-finance.mjs";

/*
 * The customer finance API (GET /api/customer-portal/finance, integrations/customer-finance.mjs)
 * through the real request pipeline against a stand-in SAP gateway: only the customer's own
 * facilities, drawdowns, dues and payments; posted money apart from pending; the figures from
 * one source each; and no SAP user, remark, FI document or Allocation No. reaching the portal.
 */
const KEY = "test-finance-key";
let duesFailure = null;
let duesWithout = null; // a flow type T008 leaves out, for a due SAP has not written yet

const sanction = (srNo, status, customer, name, extra = {}) => ({
  CompanyCode: "1000",
  SrNo: srNo,
  Status: status,
  CustomerCode: customer,
  CustomerName: name,
  CustomerType: "Corporate",
  LoanType: "LAS",
  RequestedAmount: "5000000.00",
  Currency: "INR",
  StartDate: "2026-09-01",
  EndDate: "2099-08-31",
  ProposalDate: "2026-08-25",
  SanctionNo: status === "02" ? `1004${srNo}` : "",
  CreatedDate: "2026-08-25",
  CreatedTime: "10:00:00",
  CreatedBy: "FS_DEV",
  ChangedDate: "2026-08-28",
  ChangedTime: "11:00:00",
  ChangedBy: "FS_DEV",
  _Collateral: [],
  ...extra,
});
const drawdown = (srNo, sanctionNo, transactionNo, status, extra = {}) => ({
  CompanyCode: "1000",
  SrNo: srNo,
  SanctionNo: sanctionNo,
  DrawdownAmount: "1000000.00",
  StartDate: "2026-09-01",
  EndDate: "2099-02-28",
  ProductType: "LAS",
  InterestRate: "9.2500",
  TransactionNo: transactionNo,
  Status: status,
  CreatedDate: "2026-09-01",
  CreatedTime: "09:00:00",
  CreatedBy: "FS_DEV",
  ChangedDate: "2026-09-02",
  ...extra,
});
const flow = (deal, type, category, due, posted, amount) => ({
  CompanyCode: "1000",
  FinancialTransaction: deal,
  FinancialInstrumentActivity: 2,
  FinTransFlowCreationDate: "2026-09-01",
  FinTransFlowCreationTime: "09:00:00",
  FinTransFlowNumber: `${type}${due}`,
  FinTransFlowCategory: category,
  FinTransFlowType: type,
  FinTransFlowPaytAmt: amount,
  FinTransFlowPaytAmtCrcy: "INR",
  FinTransFlowPaymentDueDate: due,
  FinTransFlowPostingStatus: posted ? "2" : "0",
});
const due = (customer, deal, flowType, date, amount, paid, extra = {}) => ({
  Zbukrs: "1000",
  Zcustomer: customer,
  ZdisburseRfha: deal,
  ZpayDate: date,
  ZdueDate: date,
  Zflow: flowType,
  ZflowDesc: { 1106: "Disbursement", 1120: "Final repayment", 1200: "Interest" }[flowType],
  ZtransFlow: `${flowType}${date}`,
  Zamt: amount,
  ZaAmt: paid,
  ZaFull: Number(paid) >= Number(amount),
  ChangedBy: "FS_DEV",
  ...extra,
});
const receipt = (srNo, customer, amount, status, extra = {}) => ({
  CompanyCode: "1000",
  CustomerNo: customer,
  ProductType: "LAS",
  SanctionNo: "",
  CollateralID: "",
  DisbursementNo: "",
  ZrecDate: "2026-10-05",
  SrNo: srNo,
  Amount: amount,
  Currency: "INR",
  Zstatus: status,
  UtrType: "NEFT",
  UtrNo: `UTR${srNo}`,
  DocumentNo: "5100000123",
  Remark: "Checker: internal note",
  CreatedBy: "FS_DEV",
  ChangedBy: "FS_DEV",
  ChangedDate: "2026-10-06",
  ...extra,
});

/* Portal 84 is partner 100440 (padded as SAP may answer it); 85 is 100500; 86 has no loans. */
const SANCTIONS = [
  sanction("11", "02", "100440", "Osprey Security Solutions", {
    MaxLoanAmount: "3000000.00",
    _Collateral: [{ Security: "INE001", Quantity: "1000", CollateralValue: "5000.00", LtvPct: "60", MaxLoanAmount: "3000000.00" }],
  }),
  sanction("13", "02", "100440", "Osprey Security Solutions", { ChangedDate: "2026-09-15" }),
  sanction("12", "01", "100440", "Osprey Security Solutions"),
  sanction("21", "02", "100500", "Kestrel Traders"),
];
const DRAWDOWNS = [
  drawdown("501", "100411", "23000068", "02"),
  drawdown("502", "100411", "", "01", { CreatedDate: "2026-10-01" }),
  drawdown("503", "100411", "", "03", { Remark: "Checker: margin shortfall, internal only" }),
  drawdown("504", "100413", "23000070", "02", { DrawdownAmount: "500000.00", CreatedDate: "2026-10-20" }),
  drawdown("505", "100413", "", "04", { DrawdownAmount: "200000.00", CreatedDate: "2026-10-22", ChangedDate: "2026-10-23", Remark: "Checker: wrong rate, internal" }),
  drawdown("601", "100421", "23000099", "02"),
];
const FLOWS = [
  flow("23000068", "1106", "10", "2026-09-01", true, "1000000.00"),
  flow("23000068", "1200", "30", "2026-09-30", true, "7602.74"),
  flow("23000068", "1200", "30", "2026-10-31", true, "7857.53"),
  flow("23000068", "1300", "40", "2026-09-01", true, "5000.00"),
  flow("23000068", "1916", "40", "2026-09-01", true, "450.00"),
  flow("23000068", "1200", "30", "2099-01-31", false, "7800.00"),
  flow("23000070", "1106", "10", "2099-11-15", false, "500000.00"),
  flow("23000099", "1106", "10", "2026-09-01", true, "1000000.00"),
];
const DUES = [
  due("0000100440", "23000068", "1106", "2026-09-01", "1000000.00", "0.00"),
  due("0000100440", "23000068", "1200", "2026-09-30", "7602.74", "7602.74", { ZrecNo: "7001" }),
  due("0000100440", "23000068", "1200", "2026-10-31", "7857.53", "3000.00", { ZrecNo: "7001" }),
  due("0000100440", "23000068", "1200", "2099-01-31", "7800.00", "0.00"),
  due("0000100440", "23000068", "1120", "2099-02-28", "1000000.00", "0.00"),
  due("0000100500", "23000099", "1200", "2026-09-30", "7602.74", "0.00"),
];
const RECEIPTS = [
  receipt("7001", "0000100440", "12000.00", "02", { ZbAmt: "1397.26" }),
  receipt("7002", "0000100440", "5000.00", "01", { ZrecDate: "2026-10-28", UtrType: "N", Zpurpose: "08" }),
  receipt("8001", "0000100500", "9999.00", "02"),
];
const HISTORY = [
  { Zbukrs: "1000", ReceiptID: "7001", ZallcNo: "9001", ZallcDate: "2026-10-06", ZdisbNo: "23000068", ZpayDate: "2026-09-30", Zflow: "1200", ZaAmt: "7602.74", ZdocNo: "5100000999", CreatedBy: "FS_DEV" },
  { Zbukrs: "1000", ReceiptID: "7001", ZallcNo: "9001", ZallcDate: "2026-10-06", ZdisbNo: "23000068", ZpayDate: "2026-10-31", Zflow: "1200", ZaAmt: "3000.00", ZdocNo: "5100000999", CreatedBy: "FS_DEV" },
  // A line on 84's receipt naming 85's deal (bad data in SAP): never shown to 84.
  { Zbukrs: "1000", ReceiptID: "7001", ZallcNo: "9003", ZallcDate: "2026-10-06", ZdisbNo: "23000099", ZpayDate: "2026-09-30", Zflow: "1200", ZaAmt: "1.00", CreatedBy: "FS_DEV" },
  { Zbukrs: "1000", ReceiptID: "8001", ZallcNo: "9002", ZallcDate: "2026-10-06", ZdisbNo: "23000099", ZpayDate: "2026-09-30", Zflow: "1200", ZaAmt: "7602.74", CreatedBy: "FS_DEV" },
];
const v4 = (value) => ({ status: 200, body: { value } });

const sap = await startFakeSap({
  existing: [
    { BusinessPartner: "100440", BusinessPartnerIDByExtSystem: "PORTAL-84" },
    { BusinessPartner: "100500", BusinessPartnerIDByExtSystem: "PORTAL-85" },
    { BusinessPartner: "100600", BusinessPartnerIDByExtSystem: "PORTAL-86" },
  ],
  sets: {
    LasSanction: () => v4(SANCTIONS),
    LasDrawdown: () => v4(DRAWDOWNS),
    TreasuryFlow: (url) => v4(FLOWS.filter((f) => (url.searchParams.get("$filter") || "").includes(`'${f.FinancialTransaction}'`))),
    FlowType: () =>
      v4([
        { FlowType: "1106", FlowTypeName: "Disbursement", FlowCategory: "10" },
        { FlowType: "1200", FlowTypeName: "Interest", FlowCategory: "30" },
        { FlowType: "1300", FlowTypeName: "Processing fee", FlowCategory: "40" },
      ]),
    AllocationItem: () => duesFailure || v4(DUES.filter((d) => d.Zflow !== duesWithout)),
    LasWebReceipt: () => v4(RECEIPTS),
    LasAllocationHistory: () => v4(HISTORY),
  },
});
const dir = mkdtempSync(path.join(tmpdir(), "las-finance-"));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
process.env.PORTAL_JOURNEY_KEY = KEY;
const service = (name) => ({ kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: `${sap.base}/${name}` });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
    services: {
      bp: service("bp"),
      lasSanction: service("lasSanction"),
      lasDrawdown: service("lasDrawdown"),
      trmFlowPost: service("trmFlowPost"),
      trmMaster: service("trmMaster"),
      lasReceipt: service("lasReceipt"),
      lasAllocationHistory: service("lasAllocationHistory"),
      lasAllocation: { ...service("lasAllocation"), defaults: { GstFlowTypes: { cgst: "1916", sgst: "1917", igst: "1915" } } },
    },
  }),
);
const { handleRequest } = await import("../server/app.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${las.address().port}/api/customer-portal`;
test.after(() => {
  las.close();
  sap.close();
});

const call = (p, key = KEY) => fetch(`${base}${p}`, { headers: key ? { "X-Portal-Key": key } : {} });
const finance = async (portalId) => {
  const r = await call(`/finance?portalId=${portalId}`);
  assert.equal(r.status, 200);
  return r.json();
};

test("flow kinds follow LAS's own split: paid out, principal, interest, GST, fee", () => {
  const gst = { cgst: "1916" };
  assert.equal(kindOf("1106", "10", { gst }), "disbursement");
  assert.equal(kindOf("1100", "", { types: new Map([["1100", { category: "10" }]]) }), "disbursement");
  assert.equal(kindOf("1200", "30", { gst }), "interest");
  for (const t of ["1110", "1140", "1120"]) assert.equal(kindOf(t, "", { gst }), "principal");
  assert.equal(kindOf("1916", "40", { gst }), "tax");
  assert.equal(kindOf("1300", "40", { gst }), "fee");
});

test("a due's status: paid, overdue, due within a week, partially paid, upcoming", () => {
  const today = "2026-11-02";
  assert.equal(dueStatus({ dueDate: "2026-10-01", paid: 10, outstanding: 0 }, today), "paid");
  assert.equal(dueStatus({ dueDate: "2026-11-01", paid: 3, outstanding: 7 }, today), "overdue");
  assert.equal(dueStatus({ dueDate: "2026-11-09", paid: 0, outstanding: 7 }, today), "due");
  assert.equal(dueStatus({ dueDate: "2026-11-10", paid: 0, outstanding: 7 }, today), "upcoming");
  assert.equal(dueStatus({ dueDate: "2026-12-31", paid: 2, outstanding: 5 }, today), "partially_paid");
});

test("only an approved or allocated receipt is a confirmed payment", () => {
  assert.equal(paymentStatus({ status: "Pending" }), "pending");
  assert.equal(paymentStatus({ status: "Reversed" }), "pending");
  assert.equal(paymentStatus({ status: "Approved" }), "confirmed");
  assert.equal(paymentStatus({ status: "Allocated" }), "allocated");
  assert.equal(paymentStatus({ status: "Rejected" }), "rejected");
  assert.equal(paymentStatus({ status: "Approved", cancelled: true }), "cancelled");
});

test("the portal's key is required, and the id must be a number", async () => {
  assert.equal((await call("/finance?portalId=84", null)).status, 401);
  assert.equal((await call("/finance?portalId=84", "wrong")).status, 401);
  assert.equal((await call("/finance?portalId=84 OR 1=1")).status, 400);
});

test("facilities and drawdowns are the customer's own, with LAS's utilised and available", async () => {
  const f = await finance(84);
  assert.equal(f.onboarded, true);
  assert.equal(f.customerNo, "100440");
  // Only approved sanctions are facilities.
  assert.deepEqual(f.facilities.map((x) => x.sanctionNo).sort(), ["100411", "100413"]);
  const main = f.facilities.find((x) => x.sanctionNo === "100411");
  assert.equal(main.utilised, 1000000); // the approved drawdown
  assert.equal(main.available, 1000000); // 30 lakh cover − 10 lakh drawn − 10 lakh pending
  assert.equal(main.outstandingPrincipal, 1000000);
  assert.deepEqual(
    Object.fromEntries(f.drawdowns.map((d) => [d.applicationNo, [d.status, d.disbursedAmount, d.disbursedOn]])),
    {
      501: ["disbursed", 1000000, "2026-09-01"],
      502: ["pending_approval", null, ""],
      503: ["rejected", null, ""],
      504: ["approved", null, ""], // approved, the payout not yet posted
      505: ["submitted", null, ""], // returned to the maker
    },
  );
});

test("the schedule is T008 as SAP holds it: paid, partly paid and overdue, the payout left out", async () => {
  const { schedule } = await finance(84);
  assert.equal(schedule.length, 4);
  assert.ok(!schedule.some((l) => l.kind === "disbursement"));
  const at = (date) => schedule.find((l) => l.dueDate === date);
  assert.deepEqual([at("2026-09-30").status, at("2026-09-30").outstanding], ["paid", 0]);
  assert.deepEqual([at("2026-10-31").status, at("2026-10-31").paid, at("2026-10-31").outstanding], ["overdue", 3000, 4857.53]);
  assert.deepEqual([at("2099-02-28").kind, at("2099-02-28").status], ["principal", "upcoming"]);
  assert.deepEqual(
    schedule.map((l) => l.instalment),
    [1, 2, 3, 4],
  );
});

test("transactions: posted money apart from pending and scheduled; a payment split by what it paid", async () => {
  const { transactions, payments } = await finance(84);
  // Cash only: charges are billed, never money moved (their inflow and outflow are 0).
  const posted = transactions.filter((t) => t.status === "posted" && !t.charged);
  assert.deepEqual(
    posted.map((t) => [t.type, t.inflow, t.outflow]).sort(),
    [
      ["disbursement", 1000000, 0],
      ["interest_payment", 0, 3000],
      ["interest_payment", 0, 7602.74],
      ["payment", 0, 1397.26], // received, not yet applied
    ].sort(),
  );
  assert.equal(transactions.find((t) => t.reference === "7002").status, "pending");
  assert.equal(transactions.find((t) => t.disbursementNo === "23000070").status, "scheduled");
  const p = payments.find((x) => x.receiptNo === "7001");
  assert.deepEqual([p.status, p.reference, p.amount, p.applied, p.unapplied], ["confirmed", "UTR7001", 12000, 10602.74, 1397.26]);
});

test("the summary never mixes principal, interest and charges", async () => {
  const { summary: s } = await finance(84);
  assert.equal(s.disbursed, 1000000);
  assert.equal(s.inflows, 1000000);
  assert.equal(s.outflows, 12000); // the confirmed receipt only
  assert.equal(s.net, 988000);
  assert.equal(s.pendingPayments, 5000);
  assert.equal(s.principalRepaid, 0);
  assert.equal(s.interestPaid, 10602.74);
  assert.equal(s.interestCharged, 15460.27); // posted interest flows only
  assert.equal(s.feesCharged, 5450); // fee + its GST
  assert.equal(s.outstandingPrincipal, 1000000);
  assert.equal(s.overdue, 4857.53);
  assert.equal(s.outstanding, 1004857.53); // principal + interest already due
  assert.deepEqual(s.nextDue, { date: "2099-01-31", principal: 0, interest: 7800, charges: 0, total: 7800 });
  assert.equal(s.sanctioned, 10000000);
  assert.deepEqual(s.monthly.map((m) => m.month), ["2026-09", "2026-10"]);
});

test("nothing of another customer's, and no SAP user, remark, FI document or Allocation No.", async () => {
  const raw = JSON.stringify(await finance(84));
  for (const leak of ["Kestrel", "23000099", "100421", "8001", "9999", "FS_DEV", "5100000", "internal", "9001", "margin shortfall"])
    assert.ok(!raw.includes(leak), `leaked ${leak}`);
  const other = await finance(85);
  assert.deepEqual(other.facilities.map((x) => x.sanctionNo), ["100421"]);
  assert.ok(!JSON.stringify(other).includes("Osprey"));
});

test("a customer with no loans gets empty lists; one not yet in SAP is not onboarded", async () => {
  const none = await finance(86);
  assert.equal(none.onboarded, true);
  assert.deepEqual([none.facilities, none.drawdowns, none.transactions, none.schedule], [[], [], [], []]);
  assert.equal(none.summary.outstanding, 0);
  assert.deepEqual(await finance(99), { onboarded: false });
});

test("dues SAP cannot read are unavailable, never zero, and the rest still shows", async (t) => {
  duesFailure = { status: 500, body: { error: { message: "T008 dump" } } };
  t.after(() => (duesFailure = null));
  t.mock.method(console, "error", () => {});
  const f = await finance(84);
  assert.equal(f.available.schedule, false);
  assert.equal(f.schedule, null);
  assert.equal(f.summary.outstanding, null);
  assert.equal(f.summary.overdue, null);
  assert.equal(f.summary.disbursed, 1000000);
  assert.equal(f.facilities[0].outstandingPrincipal, null);
});

test("charges are the interest, fees and GST SAP posted to the customer's own deals, never cash", async () => {
  const { transactions, summary } = await finance(84);
  const charges = transactions.filter((t) => t.charged);
  assert.deepEqual(
    charges.map((t) => [t.type, t.date, t.charged, t.disbursementNo, t.sanctionNo, t.inflow, t.outflow]).sort(),
    [
      ["fee_charge", "2026-09-01", 450, "23000068", "100411", 0, 0],
      ["fee_charge", "2026-09-01", 5000, "23000068", "100411", 0, 0],
      ["interest_charge", "2026-09-30", 7602.74, "23000068", "100411", 0, 0],
      ["interest_charge", "2026-10-31", 7857.53, "23000068", "100411", 0, 0],
    ].sort(),
  );
  // The posted interest is what the summary says was charged; the future interest flow is not charged yet.
  assert.equal(charges.filter((t) => t.type === "interest_charge").reduce((a, t) => a + Math.round(t.charged * 100), 0) / 100, summary.interestCharged);
  assert.ok(!charges.some((t) => t.date === "2099-01-31"));
  assert.ok(!transactions.some((t) => t.disbursementNo === "23000099"));
});

test("each drawdown carries its approval: maker, checker, approved or rejected, with its steps and memo id", async () => {
  const { drawdowns } = await finance(84);
  const by = Object.fromEntries(drawdowns.map((d) => [d.applicationNo, d]));
  assert.deepEqual(
    Object.fromEntries(drawdowns.map((d) => [d.applicationNo, [d.approval, d.stage, d.documentId]])),
    {
      501: ["approved", "disbursed", "1000-501"],
      502: ["checker", "with_checker", ""],
      503: ["rejected", "not_approved", ""],
      504: ["approved", "approved", "1000-504"],
      505: ["maker", "returned_to_maker", ""],
    },
  );
  assert.deepEqual(
    by[501].stageHistory.map((s) => s.key),
    ["raised", "with_checker", "approved", "disbursed"],
  );
  assert.equal(by[505].stageLabel, "Returned to your relationship manager for correction");
  // The steps are the portal's own words: never the checker's remark.
  assert.ok(!JSON.stringify(drawdowns).includes("wrong rate"));
});

test("a receipt's allocation status, and which drawdown and due each part paid", async () => {
  const { payments } = await finance(84);
  const by = Object.fromEntries(payments.map((p) => [p.receiptNo, p]));
  assert.equal(by[7001].allocationStatus, "partially_allocated");
  assert.equal(by[7002].allocationStatus, "pending_approval");
  assert.deepEqual([by[7002].referenceType, by[7002].purpose, by[7002].confirmedOn], ["NEFT", "Overdue", ""]);
  assert.equal(by[7001].confirmedOn, "2026-10-06");
  assert.equal(by[7001].allocatedOn, "2026-10-06");
  assert.deepEqual(
    by[7001].allocations.map((l) => [l.sanctionNo, l.disbursementNo, l.dueDate, l.kind, l.amount]),
    [
      ["100411", "23000068", "2026-09-30", "interest", 7602.74],
      ["100411", "23000068", "2026-10-31", "interest", 3000],
    ],
  );
  // The line naming another customer's deal is left out, and does not count as applied.
  assert.equal(by[7001].applied, 10602.74);
});

test("allocation status follows the receipt's status and what SAP still holds on it", () => {
  assert.equal(allocationStatus({ status: "pending", amount: 10, unapplied: 0 }), "pending_approval");
  assert.equal(allocationStatus({ status: "confirmed", amount: 10, unapplied: 10 }), "unallocated");
  assert.equal(allocationStatus({ status: "confirmed", amount: 10, unapplied: 4 }), "partially_allocated");
  assert.equal(allocationStatus({ status: "confirmed", amount: 10, unapplied: 0 }), "allocated");
  assert.equal(allocationStatus({ status: "allocated", amount: 10, unapplied: 0 }), "allocated");
  assert.equal(allocationStatus({ status: "rejected", amount: 10, unapplied: 0 }), "rejected");
  assert.equal(allocationStatus({ status: "cancelled", amount: 10, unapplied: 0 }), "cancelled");
});

test("a facility whose disbursed principal SAP has not scheduled yet has no outstanding figure, never 0", async (t) => {
  duesWithout = "1120";
  t.after(() => (duesWithout = null));
  const f = await finance(84);
  assert.equal(f.facilities.find((x) => x.sanctionNo === "100411").outstandingPrincipal, null);
  // Nothing disbursed under 100413 yet: nothing owed there.
  assert.equal(f.facilities.find((x) => x.sanctionNo === "100413").outstandingPrincipal, 0);
});

test("the other customer sees only their own drawdowns, charges, receipts and allocations", async () => {
  const f = await finance(85);
  assert.deepEqual(f.drawdowns.map((d) => d.applicationNo), ["601"]);
  assert.ok(f.transactions.every((t) => t.disbursementNo === "23000099" || t.reference === "8001"), JSON.stringify(f.transactions));
  assert.deepEqual(f.payments.map((p) => p.receiptNo), ["8001"]);
  assert.deepEqual(f.payments[0].allocations.map((l) => l.disbursementNo), ["23000099"]);
  const raw = JSON.stringify(f);
  for (const leak of ["Osprey", "23000068", "100411", "7001", "7002", "UTR700"]) assert.ok(!raw.includes(leak), `leaked ${leak}`);
});
