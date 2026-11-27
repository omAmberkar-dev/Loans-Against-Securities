import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { loadServices } from "../server/integrations/sap/client.mjs";
import { invoiceQuery, lasDeals, postInvoiceFlows, readInvoiceReport, treasuryFlowId } from "../server/integrations/sap/invoice-report.mjs";
import { getInvoiceReport } from "../server/controllers/sap-posting.controller.mjs";
import { postingBatches } from "../src/pages/collections/invoiceReport.js";

/*
 * The Invoice Report and its Post to Finance (human, 2026-10-15, after ZFS_LMSDEMO_R019):
 * TreasuryFlow at each LAS deal's latest activity, Dues and Fees with GST on the fee,
 * posting status "2" Invoiced with its FI document, and PostFlows per deal after a live
 * re-check. Against a fake gateway: no call here reaches SAP.
 */
const GST = { cgst: "1916", sgst: "1917", igst: "1915" };
const FLOW_TYPES = [
  { FlowType: "1106", FlowTypeName: "Loan Given: Disbursement", FlowCategory: "10" },
  { FlowType: "1200", FlowTypeName: "Loan: Interest Due", FlowCategory: "20" },
  { FlowType: "1120", FlowTypeName: "Final Repayment", FlowCategory: "12" },
  { FlowType: "1901", FlowTypeName: "Loan: Processing Fees", FlowCategory: "90" },
  { FlowType: "1916", FlowTypeName: "CGST", FlowCategory: "90" },
  { FlowType: "1917", FlowTypeName: "SGST", FlowCategory: "90" },
];
const PRODUCT_TYPES = [{ ProductType: "23A", ProductTypeName: "Loan Txn: LAS", ProductCategory: "550" }];

/* One TreasuryFlow row as DS4 answers it (FinTransFlowPostingDate never selected). */
let seq = 0;
const flow = (o = {}) => ({
  CompanyCode: "9990",
  FinancialTransaction: "70000010",
  FinancialInstrumentActivity: "1",
  FinTransFlowCreationDate: "2026-10-14",
  FinTransFlowCreationTime: "07:48:01",
  FinTransFlowNumber: String(++seq),
  FinancialInstrumentProductType: "23A",
  FinTransFlowCategory: "20",
  FinTransFlowType: "1200",
  FinTransFlowPaytAmt: 12.74,
  FinTransFlowPaytAmtCrcy: "INR",
  FinTransFlowPaymentDueDate: "2026-11-14",
  FinTransFlowPostingStatus: "0",
  FinTransFlowPostingBlkgReason: "0",
  ...o,
});

/* The workspace: sanction 100049 of customer 700000461 with drawdown 70000010 (rate 3,
   ACT/365) and sanction 100053 with drawdown 70000014 (rate 5); a drawdown of another
   company, and one with no deal yet. */
function workspace() {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "9990", partner: "0700000461", partnerDesc: "UTI Mutual Fund House", sanctionNo: "100049" });
  const q = { ...p, id: "9990/2", sanctionNo: "100053" };
  s.proposals.push(q);
  const dd = (o) => ({ type: "Drawdown", status: "Approved", amount: 1, terms: { rate: 3, interestCalc: "ACT/365" }, ...o });
  s.requests.push(
    dd({ id: "9990/10000061", proposalId: p.id, sapSrNo: "10000061", sapInstrument: { number: "70000010", companyCode: "9990" } }),
    dd({ id: "9990/10000065", proposalId: q.id, sapSrNo: "10000065", terms: { rate: 5, interestCalc: "ACT/365" }, sapInstrument: { number: "0070000014", companyCode: "9990" } }),
    dd({ id: "1000/1", proposalId: p.id, sapSrNo: "1", sapInstrument: { number: "70000099", companyCode: "1000" } }),
    dd({ id: "9990/10000070", proposalId: p.id, sapSrNo: "10000070", status: "Pending" }),
  );
  return s;
}

/* A fake gateway holding TreasuryFlow and JournalEntry rows; PostFlows answers `post`. */
async function gateway({ flows = [], journal = [], journalFails, post } = {}, fn) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const seen = { flowQueries: [], journalQueries: [], posts: [] };
  const sets = {
    TreasuryFlow: (url) => {
      const filter = url.searchParams.get("$filter") || "";
      seen.flowQueries.push({ filter, select: url.searchParams.get("$select") || "" });
      const cc = filter.match(/CompanyCode eq '([^']*)'/)?.[1];
      const deals = [...filter.matchAll(/FinancialTransaction eq '([^']*)'/g)].map((m) => m[1]);
      return { status: 200, body: { value: flows.filter((f) => f.CompanyCode === cc && deals.includes(f.FinancialTransaction)) } };
    },
    JournalEntry: (url) => {
      const filter = url.searchParams.get("$filter") || "";
      seen.journalQueries.push({ filter, expand: url.searchParams.get("$expand") || "" });
      if (journalFails) return { status: 500, body: { error: { code: "X", message: "Filter on X is not supported by this API" } } };
      const refs = [...filter.matchAll(/DocumentReferenceID eq '([^']*)'/g)].map((m) => m[1]);
      const [, from] = filter.match(/PostingDate ge (\S+)/) || [];
      const [, to] = filter.match(/PostingDate le (\S+)/) || [];
      return { status: 200, body: { value: journal.filter((d) => refs.includes(d.DocumentReferenceID) && d.PostingDate >= from && d.PostingDate <= to) } };
    },
    FlowType: () => ({ status: 200, body: { value: FLOW_TYPES } }),
    ProductType: () => ({ status: 200, body: { value: PRODUCT_TYPES } }),
  };
  const respond = async (payload, url) => {
    seen.posts.push({ path: decodeURIComponent(url.pathname), payload });
    return post ? post(payload) : { status: 200, body: { value: [] } };
  };
  const fake = await startFakeSap({ sets, respond });
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-invoice-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 2000, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: { trmFlowPost: svc, trmMaster: svc, fiAccDoc: svc, lasAllocation: { ...svc, defaults: { Currency: "INR", GstFlowTypes: GST } } },
    }),
  );
  const loaded = loadServices(file);
  const services = { flows: loaded.get("trmFlowPost"), master: loaded.get("trmMaster"), allocation: loaded.get("lasAllocation"), fi: loaded.get("fiAccDoc") };
  try {
    await fn({ services, seen });
  } finally {
    await fake.close();
  }
}
const Q = { companyCode: "9990", dueFrom: "2026-10-01", dueTo: "2026-12-31" };

test("the selection: company code and both due dates, the range forwards", () => {
  assert.deepEqual(invoiceQuery({ companyCode: " 9990 ", dueFrom: "2026-10-01", dueTo: "2026-12-31" }), Q);
  assert.throws(() => invoiceQuery({}), (e) => e.status === 400 && e.message === "Select the company code. Enter the due date range (from and to, YYYY-MM-DD).");
  assert.throws(() => invoiceQuery({ ...Q, dueFrom: "2027-01-01" }), /The due date "from" is later than the "to" date\./);
  assert.throws(() => invoiceQuery({ ...Q, dueTo: "" }), /Enter the due date range/);
});

test("LAS's deals: approved drawdowns holding their TRM deal in the company code, with sanction, customer and terms", () => {
  const deals = lasDeals(workspace(), "9990");
  assert.deepEqual([...deals.keys()], ["70000010", "70000014"]);
  assert.deepEqual(deals.get("70000014"), { deal: "70000014", drawdownNo: "10000065", sanctionNo: "100053", customer: "700000461", customerName: "UTI Mutual Fund House", rate: 5, calcMethod: "ACT/365" });
});

test("the report: latest activity only, dues and fees in the range, money paid out left out, GST on its fee, posted flows Invoiced with their FI document", async () => {
  const flows = [
    // An older activity of 70000010: replaced by activity 2.
    flow({ FinTransFlowPaymentDueDate: "2026-11-14", FinTransFlowPaytAmt: 99 }),
    flow({ FinancialInstrumentActivity: "2", FinTransFlowType: "1106", FinTransFlowCategory: "10", FinTransFlowPaytAmt: 5000, FinTransFlowPaymentDueDate: "2026-10-14" }),
    flow({ FinancialInstrumentActivity: "2", FinTransFlowPaymentDueDate: "2026-11-14", FinTransFlowPaytAmt: 12.74, FinTransFlowPostingStatus: "2" }),
    flow({ FinancialInstrumentActivity: "2", FinTransFlowPaymentDueDate: "2026-12-14", FinTransFlowPaytAmt: 12.33, FinTransFlowPostingStatus: "1" }),
    flow({ FinancialInstrumentActivity: "2", FinTransFlowPaymentDueDate: "2027-01-14", FinTransFlowPaytAmt: 12.74 }),
    // 70000014: a fee with its CGST and SGST, a blocked interest due.
    flow({ FinancialTransaction: "70000014", FinTransFlowType: "1901", FinTransFlowCategory: "90", FinTransFlowPaytAmt: 1000, FinTransFlowPaymentDueDate: "2026-10-14" }),
    flow({ FinancialTransaction: "70000014", FinTransFlowType: "1916", FinTransFlowCategory: "90", FinTransFlowPaytAmt: 90, FinTransFlowPaymentDueDate: "2026-10-14" }),
    flow({ FinancialTransaction: "70000014", FinTransFlowType: "1917", FinTransFlowCategory: "90", FinTransFlowPaytAmt: 90, FinTransFlowPaymentDueDate: "2026-10-14" }),
    flow({ FinancialTransaction: "70000014", FinTransFlowPaytAmt: 84.93, FinTransFlowPostingBlkgReason: "1" }),
    // Not a LAS deal.
    flow({ FinancialTransaction: "70000004", FinTransFlowPaytAmt: 1 }),
  ];
  const journal = [
    // The interest due's TBB1 document: the deal, its due date, a line of its amount.
    { CompanyCode: "9990", FiscalYear: "2027", AccountingDocument: "600000041", AccountingDocumentType: "T1", PostingDate: "2026-11-14", DocumentReferenceID: "70000010", IsReversed: false, _Item: [{ AmountInTransactionCurrency: 12.74 }, { AmountInTransactionCurrency: -12.74 }] },
    // An accrual the same day (another amount) and a reversed one: not the flow's.
    { CompanyCode: "9990", FiscalYear: "2027", AccountingDocument: "100000099", AccountingDocumentType: "SA", PostingDate: "2026-11-14", DocumentReferenceID: "70000010", IsReversed: false, _Item: [{ AmountInTransactionCurrency: 3.1 }] },
    { CompanyCode: "9990", FiscalYear: "2027", AccountingDocument: "600000040", AccountingDocumentType: "T1", PostingDate: "2026-11-14", DocumentReferenceID: "70000010", IsReversed: true, _Item: [{ AmountInTransactionCurrency: 12.74 }] },
  ];
  await gateway({ flows, journal }, async ({ services, seen }) => {
    const report = await readInvoiceReport(workspace(), Q, services);
    assert.equal(report.deals, 2);
    assert.equal(report.documentsError, "");
    assert.deepEqual(
      report.rows.map((r) => [r.disbursementNo, r.flowType, r.kind, r.dueDate, r.amount, r.cgst, r.sgst, r.invoiced, r.blocked]),
      [
        ["70000014", "1901", "Fee", "2026-10-14", 1000, 90, 90, false, ""],
        ["70000010", "1200", "Due", "2026-11-14", 12.74, 0, 0, true, ""],
        ["70000014", "1200", "Due", "2026-11-14", 84.93, 0, 0, false, "1"],
        ["70000010", "1200", "Due", "2026-12-14", 12.33, 0, 0, false, ""],
      ],
    );
    const [fee, posted, , dec] = report.rows;
    assert.deepEqual(
      [posted.companyCode, posted.customer, posted.customerName, posted.sanctionNo, posted.drawdownNo, posted.productType, posted.productName, posted.flowName, posted.interestRate, posted.calcMethod, posted.currency],
      ["9990", "700000461", "UTI Mutual Fund House", "100049", "10000061", "23A", "Loan Txn: LAS", "Loan: Interest Due", 3, "ACT/365", "INR"],
    );
    assert.deepEqual(posted.documents, [{ accountingDocument: "600000041", fiscalYear: "2027", type: "T1", postingDate: "2026-11-14" }]);
    assert.deepEqual(dec.documents, []);
    // A fee has no rate or method; its GST flows ride on it, to be posted with it.
    assert.deepEqual([fee.interestRate, fee.calcMethod, fee.gstFlows.map((g) => g.flowType)], [null, "", ["1916", "1917"]]);
    assert.equal(fee.id, treasuryFlowId(flows[5]));

    // One TreasuryFlow read for both deals, the posting date never selected (DS4's 500).
    assert.equal(seen.flowQueries.length, 1);
    assert.equal(seen.flowQueries[0].filter, "CompanyCode eq '9990' and (FinancialTransaction eq '70000010' or FinancialTransaction eq '70000014')");
    assert.doesNotMatch(seen.flowQueries[0].select, /FinTransFlowPostingDate/);
    assert.match(seen.flowQueries[0].select, /FinTransFlowPostingStatus/);
    // The documents: only the deals with a posted row, posted in the range.
    assert.deepEqual(seen.journalQueries.map((x) => x.filter), ["CompanyCode eq '9990' and PostingDate ge 2026-10-01 and PostingDate le 2026-12-31 and (DocumentReferenceID eq '70000010')"]);
    assert.match(seen.journalQueries[0].expand, /^_Item\(/);

    // Posting batches: one per deal, up to its latest picked date; the GST goes with its fee.
    const batches = postingBatches(report.rows);
    assert.deepEqual(
      batches.map((b) => [b.deal, b.dueDate, b.flowIds.length, b.amount]),
      [
        ["70000010", "2026-12-14", 1, 12.33],
        ["70000014", "2026-10-14", 3, 1180],
      ],
    );
  });
});

test("the report: no LAS deal in the company asks SAP nothing; a document read SAP refuses leaves the rows, said so", async () => {
  await gateway({ flows: [flow({ FinTransFlowPostingStatus: "2" })], journalFails: true }, async ({ services, seen }) => {
    const none = await readInvoiceReport(workspace(), { ...Q, companyCode: "2000" }, services);
    assert.deepEqual([none.rows, none.deals], [[], 0]);
    assert.equal(seen.flowQueries.length, 0);
    const r = await readInvoiceReport(workspace(), Q, services);
    assert.equal(r.rows.length, 1);
    assert.ok(r.rows[0].invoiced);
    assert.match(r.documentsError, /SAP refused the FI documents: Filter on X is not supported by this API/);
  });
});

test("Post to Finance: the picked flows re-read live, then PostFlows for the deal up to the date; the deal's other unposted flows are listed", async () => {
  const dis = flow({ FinTransFlowType: "1106", FinTransFlowCategory: "10", FinTransFlowPaytAmt: 5000, FinTransFlowPaymentDueDate: "2026-10-14" });
  const nov = flow({ FinTransFlowPaymentDueDate: "2026-11-14", FinTransFlowPaytAmt: 12.74 });
  const dec = flow({ FinTransFlowPaymentDueDate: "2026-12-14", FinTransFlowPaytAmt: 12.33 });
  const jan = flow({ FinTransFlowPaymentDueDate: "2027-01-14" });
  const done = flow({ FinTransFlowPaymentDueDate: "2026-10-31", FinTransFlowPostingStatus: "2" });
  const flows = [dis, nov, dec, jan, done];
  const post = (p) => ({
    status: 200,
    body: { value: p.TestRun ? [] : [{ AccountingDocument: "600000050", FiscalYear: "2027", CompanyCode: p.CompanyCode, FinancialTransaction: p.FinancialTransaction, PostingDate: p.DueDate, IsTestRun: false, ReferenceKey: "0000001800R12027" }] },
  });
  await gateway({ flows, post }, async ({ services, seen }) => {
    const s = workspace();
    const body = { companyCode: "9990", deal: "70000010", dueDate: "2026-12-14", flowIds: [treasuryFlowId(dec)] };

    // A test run unless testRun is false.
    const trial = await postInvoiceFlows(s, body, services);
    assert.equal(trial.testRun, true);
    assert.deepEqual(seen.posts.at(-1).payload, { CompanyCode: "9990", FinancialTransaction: "70000010", DueDate: "2026-12-14", TestRun: true });
    assert.match(seen.posts.at(-1).path, /\/TreasuryFlow\/com\.sap\.gateway\.srvd_a2x\.zfs_sd_trmflowpost\.v0001\.PostFlows$/);
    // What TBB1 may post with it: the deal's unposted flows due up to the date, money paid out flagged.
    assert.deepEqual(
      trial.alsoDue.map((x) => [x.flowType, x.dueDate, x.amount, x.paidOut]),
      [
        ["1106", "2026-10-14", 5000, true],
        ["1200", "2026-11-14", 12.74, false],
      ],
    );
    assert.deepEqual(trial.picked.map((x) => [x.flowType, x.dueDate, x.flowName]), [["1200", "2026-12-14", "Loan: Interest Due"]]);

    const real = await postInvoiceFlows(s, { ...body, testRun: false }, services);
    assert.deepEqual(seen.posts.at(-1).payload.TestRun, false);
    assert.deepEqual(real.documents.map((d) => [d.accountingDocument, d.fiscalYear]), [["600000050", "2027"]]);

    // Refused before SAP is asked: posted already, gone from SAP, due after the date, not LAS's.
    const posts = seen.posts.length;
    const refused = async (b, re, status = 409) => assert.rejects(postInvoiceFlows(s, { ...body, ...b, testRun: false }, services), (e) => e.status === status && re.test(e.message));
    await refused({ flowIds: [treasuryFlowId(done)] }, /Flow 1200 due 2026-10-31 is already posted in SAP\./);
    await refused({ flowIds: ["9990|70000010|1|x|y|z"] }, /no longer in SAP/);
    await refused({ flowIds: [treasuryFlowId(jan)] }, /Flow 1200 due 2027-01-14 falls due after 2026-12-14\./);
    await refused({ deal: "70000004" }, /Deal 70000004 is not a LAS disbursement in company code 9990\./, 404);
    await refused({ flowIds: [], dueDate: "14.12.2026" }, /Give the due date to post up to \(YYYY-MM-DD\)\. Pick the flows to post\./, 400);
    assert.equal(seen.posts.length, posts);
  });
});

test("the Invoice Report API is the checker's", async () => {
  await assert.rejects(getInvoiceReport({ res: {}, url: new URL("http://x/api/sap/invoice-report"), user: { role: "maker" } }), (e) => e.status === 403 && e.message === "The Invoice Report is for checkers.");
});
