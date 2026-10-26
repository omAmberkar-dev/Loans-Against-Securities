import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { loadServices } from "../server/integrations/sap/client.mjs";
import { buildPostFlows, POST_FLOWS, postFlows, readDealFlows } from "../server/integrations/sap/flow-posting.mjs";
import { buildJournalEntryRequest, postJournalEntry } from "../server/integrations/sap/accounting-document.mjs";
import { postJournalEntryRequest, postTreasuryFlows } from "../server/controllers/sap-posting.controller.mjs";

/*
 * The SAP posting APIs (human, 2026-10-15): TBB1 for a TRM deal through ZFS_SD_TRMFLOWPOST
 * (TreasuryFlow, action PostFlows) and an FI journal entry through ZFS_SD_FIACCDOC
 * (JournalEntry), each as the business ran it on DS4 with TestRun true. Against a fake
 * gateway: no call here reaches SAP.
 */
let n = 0;
async function gateway({ sets = {}, respond } = {}, fn) {
  const fake = await startFakeSap({ sets, respond });
  try {
    await fn({ fake, service: { ...fake.service, key: `posting-test-${++n}`, timeoutMs: 2000 } });
  } finally {
    await fake.close();
  }
}
const refusal = (fn) => {
  try {
    fn();
  } catch (e) {
    return [e.status, e.message];
  }
  return null;
};

/* The business's TBB1 test run, 2026-10-15. */
const TXN = { companyCode: "SG03", deal: "100000123456", postingDate: "2026-10-15", documentDate: "2026-10-15", dueDate: "2026-11-16", testRun: true };
const TXN_BODY = { CompanyCode: "SG03", FinancialTransaction: "100000123456", PostingDate: "2026-10-15", DocumentDate: "2026-10-15", DueDate: "2026-11-16", TestRun: true };

test("config: the TBB1 service is in the registry beside FIACCDOC", () => {
  const services = loadServices();
  assert.match(services.get("trmFlowPost").base, /\/sap\/opu\/odata4\/sap\/zfs_sb_trmflowpost_o4_api\/srvd_a2x\/sap\/zfs_sd_trmflowpost\/0001$/);
  assert.equal(services.get("trmFlowPost").client, "100");
  assert.match(services.get("fiAccDoc").base, /zfs_sd_fiaccdoc\/0001$/);
});

test("PostFlows request: the business's call; a test run unless false is said; blank dates left to SAP", () => {
  assert.deepEqual(buildPostFlows(TXN), TXN_BODY);
  assert.deepEqual(buildPostFlows({ companyCode: "1000", deal: " 70000014 ", dueDate: "" }), { CompanyCode: "1000", FinancialTransaction: "70000014", TestRun: true });
  assert.equal(buildPostFlows({ ...TXN, testRun: false }).TestRun, false);
  assert.deepEqual(refusal(() => buildPostFlows({})), [400, "Enter the company code. Enter the deal (Financial Transaction): up to 13 digits."]);
  assert.deepEqual(refusal(() => buildPostFlows({ ...TXN, dueDate: "16.11.2026", testRun: "false" })), [400, "Due date must be a date (YYYY-MM-DD). Test run must be true or false."]);
  assert.deepEqual(refusal(() => buildPostFlows({ ...TXN, deal: "12345678901234" }))?.[0], 400);
});

test("PostFlows: one POST to the action with CSRF; SAP's documents are the result", async () => {
  const answer = {
    "@odata.context": "$metadata#Collection(com.sap.gateway.srvd_a2x.zfs_sd_trmflowpost.v0001.ZFS_AE_TrmFlowPostResult)",
    value: [{ AccountingDocument: "0100000123", AccountingPrinciple: "IFRS", CompanyCode: "SG03", FinancialTransaction: "100000123456", FiscalYear: "2026", IsTestRun: true, PostingDate: "2026-10-15", ReferenceKey: "SG031000001234562026", ValuationArea: "001" }],
  };
  await gateway({ respond: () => ({ status: 200, body: answer }) }, async ({ fake, service }) => {
    const r = await postFlows(service, TXN);
    assert.equal(fake.state.csrfFetches, 1);
    assert.equal(fake.state.requests.length, 1);
    const [sent] = fake.state.requests;
    assert.equal(sent.method, "POST");
    assert.ok(sent.path.endsWith(`/TreasuryFlow/${POST_FLOWS}`), sent.path);
    assert.equal(POST_FLOWS, "com.sap.gateway.srvd_a2x.zfs_sd_trmflowpost.v0001.PostFlows");
    assert.deepEqual(sent.payload, TXN_BODY);
    assert.deepEqual(r, {
      testRun: true,
      request: TXN_BODY,
      documents: [{ companyCode: "SG03", deal: "100000123456", accountingDocument: "0100000123", fiscalYear: "2026", postingDate: "2026-10-15", referenceKey: "SG031000001234562026", accountingPrinciple: "IFRS", valuationArea: "001", testRun: true }],
    });
  });
  // Nothing to post: SAP's empty answer, no documents.
  await gateway({ respond: () => ({ status: 200, body: { value: [] } }) }, async ({ service }) => {
    assert.deepEqual((await postFlows(service, TXN)).documents, []);
  });
});

test("PostFlows: SAP's refusal is the error; a lost answer to a real posting is never retried", async () => {
  await gateway({ respond: () => ({ status: 400, body: { error: { code: "FTR/001", message: "Transaction 100000123456 does not exist" } } }) }, async ({ fake, service }) => {
    await assert.rejects(postFlows(service, TXN), (e) => e.status === 502 && e.message === "SAP did not test-run the flows of deal 100000123456 in company code SG03: Transaction 100000123456 does not exist");
    assert.equal(fake.state.requests.length, 1);
  });
  await gateway({ respond: () => ({ status: 504, body: { error: { message: "Gateway timeout" } } }) }, async ({ fake, service }) => {
    const errors = console.error;
    console.error = () => {};
    try {
      await assert.rejects(postFlows(service, { ...TXN, testRun: false }), (e) => e.status === 503 && /may or may not have been posted/.test(e.message) && /Check the deal's flows' posting status in SAP before posting again/.test(e.message));
    } finally {
      console.error = errors;
    }
    assert.equal(fake.state.requests.length, 1, "posted once, not retried");
    // A test run's lost answer posted nothing: it says so.
    await assert.rejects(postFlows(service, TXN), (e) => e.status === 503 && /a test run posts nothing, so it can be run again/.test(e.message));
  });
});

test("TreasuryFlow: a deal's flows and their posting status, read with the deal's filter", async () => {
  let filter = "";
  const row = {
    CompanyCode: "1000",
    FinancialTransaction: "70000014",
    FinancialInstrumentActivity: "1",
    FinTransFlowCreationDate: "2026-10-01",
    FinTransFlowCreationTime: "16:53:20",
    FinTransFlowNumber: "3",
    FinancialInstrumentProductType: "LAS",
    FinancialInstrTransactionType: "100",
    FinTransFlowCategory: "20",
    FinTransFlowType: "1200",
    FinTransFlowPaytAmt: "1000.50",
    FinTransFlowPaytAmtCrcy: "INR",
    FinTransFlowPaytAmtDirection: "+",
    FinTransFlowPaymentDate: "2026-10-31",
    FinTransFlowPaymentDueDate: "2026-10-31",
    FinTransFlowPostingDate: null,
    FinTransFlowPostingStatus: "0",
    FinTransFlowPostingBlkgReason: "0",
    FinTransFlowPostingRelease: true,
    PaymentRequest: "",
    SAP__Messages: [],
  };
  let select;
  const sets = { TreasuryFlow: (url) => ((filter = url.searchParams.get("$filter")), (select = url.searchParams.get("$select")), { status: 200, body: { value: [row, { ...row, FinTransFlowNumber: "4", FinTransFlowPaytAmt: null }] } }) };
  await gateway({ sets }, async ({ service }) => {
    const flows = await readDealFlows(service, { companyCode: "1000", deal: "70000014" });
    assert.equal(filter, "CompanyCode eq '1000' and FinancialTransaction eq '70000014'");
    // DS4 answers HTTP 500 for a posted flow when its posting date is selected (2026-10-15).
    assert.doesNotMatch(select, /FinTransFlowPostingDate/);
    assert.match(select, /FinTransFlowPostingStatus/);
    assert.deepEqual(flows[0], {
      companyCode: "1000",
      deal: "70000014",
      activity: "1",
      flowNumber: "3",
      createdOn: "2026-10-01",
      createdAt: "16:53:20",
      productType: "LAS",
      transactionType: "100",
      flowCategory: "20",
      flowType: "1200",
      amount: 1000.5,
      currency: "INR",
      direction: "+",
      paymentDate: "2026-10-31",
      dueDate: "2026-10-31",
      postingDate: "",
      postingStatus: "0",
      postingBlockReason: "0",
      postingReleased: true,
      paymentRequest: "",
    });
    // A missing amount stays missing, never 0.
    assert.equal(flows[1].amount, null);
    await assert.rejects(readDealFlows(service, { companyCode: "1000" }), (e) => e.status === 400);
  });
});

/* The business's trade-invoice test run on JournalEntry, 2026-10-15, in LAS's names. */
const TRADE = {
  companyCode: "SG03",
  documentDate: "2026-10-15",
  postingDate: "2026-10-15",
  documentType: "SA",
  reference: "7000000099",
  headerText: "Deal 7000000099 T1",
  currency: "USD",
  testRun: true,
  items: [
    { lineCategory: "G", glAccount: "0000113100", amount: 1000000, text: "Debit", valueDate: "2026-10-15" },
    { lineCategory: "G", glAccount: "0000400100", amount: -1000000, text: "Credit", valueDate: "2026-10-15" },
  ],
};
const TRADE_BODY = {
  CompanyCode: "SG03",
  DocumentDate: "2026-10-15",
  PostingDate: "2026-10-15",
  AccountingDocumentType: "SA",
  DocumentReferenceID: "7000000099",
  AccountingDocumentHeaderText: "Deal 7000000099 T1",
  TransactionCurrency: "USD",
  TestRun: true,
  _Item: [
    { AccountingDocumentItem: "1", LineCategory: "G", GLAccount: "0000113100", TransactionCurrency: "USD", AmountInTransactionCurrency: 1000000.0, DocumentItemText: "Debit", ValueDate: "2026-10-15" },
    { AccountingDocumentItem: "2", LineCategory: "G", GLAccount: "0000400100", TransactionCurrency: "USD", AmountInTransactionCurrency: -1000000.0, DocumentItemText: "Credit", ValueDate: "2026-10-15" },
  ],
};

test("JournalEntry request: the business's call; balanced lines; a real posting needs its reference", () => {
  assert.deepEqual(buildJournalEntryRequest(TRADE), TRADE_BODY);
  const { testRun, ...noFlag } = TRADE;
  assert.equal(buildJournalEntryRequest(noFlag).TestRun, true);
  assert.deepEqual(refusal(() => buildJournalEntryRequest({ ...TRADE, items: [TRADE.items[0], { ...TRADE.items[1], amount: -999999.99 }] })), [400, "The lines do not balance: debits and credits differ by 0.01."]);
  assert.deepEqual(refusal(() => buildJournalEntryRequest({ ...TRADE, reference: "", testRun: false })), [400, "A real posting needs a reference, so a retry finds the document instead of posting it twice."]);
  assert.deepEqual(refusal(() => buildJournalEntryRequest({ ...TRADE, items: [{ ...TRADE.items[0], glAccount: "" }, { ...TRADE.items[1], amount: 0 }] })), [
    400,
    "Line 1: enter the G/L account. Line 2: enter an amount other than zero (debit +, credit −). The lines do not balance: debits and credits differ by 1000000.00.",
  ]);
  assert.deepEqual(refusal(() => buildJournalEntryRequest({ ...TRADE, items: [TRADE.items[0]] })), [400, "A journal entry needs at least two lines."]);
});

test("JournalEntry: a test run posts once without a lookup; a real posting looks its reference up first", async () => {
  let lookups = [];
  let held = [];
  const sets = { JournalEntry: (url) => (lookups.push(url.searchParams.get("$filter")), { status: 200, body: { value: held } }) };
  const respond = (payload) => ({ status: 201, body: { ...payload, AccountingDocument: payload.TestRun ? "0000000000" : "0100000456", FiscalYear: "2026" } });
  await gateway({ sets, respond }, async ({ fake, service }) => {
    // Test run: SAP numbers nothing; no lookup.
    const t = await postJournalEntry(service, TRADE);
    assert.deepEqual([t.testRun, t.document, t.reused, lookups.length], [true, null, false, 0]);
    assert.deepEqual(fake.state.requests[0].payload, TRADE_BODY);
    // Real posting: the reference is looked up, then posted; SAP's number is the result.
    const log = console.log;
    console.log = () => {};
    try {
      const r = await postJournalEntry(service, { ...TRADE, testRun: false });
      assert.deepEqual(lookups, ["CompanyCode eq 'SG03' and DocumentReferenceID eq '7000000099'"]);
      assert.deepEqual([r.testRun, r.document, r.reused], [false, { number: "0100000456", fiscalYear: "2026", companyCode: "SG03" }, false]);
      assert.equal(fake.state.requests.length, 2);
      // Posting it again takes the document SAP holds: no second posting.
      held = [{ CompanyCode: "SG03", FiscalYear: "2026", AccountingDocument: "0100000456", IsReversed: false }];
      const again = await postJournalEntry(service, { ...TRADE, testRun: false });
      assert.deepEqual([again.document.number, again.reused], ["0100000456", true]);
      assert.equal(fake.state.requests.length, 2);
    } finally {
      console.log = log;
    }
  });
  await gateway({ respond: () => ({ status: 400, body: { error: { message: "G/L account 0000113100 is not defined in chart of accounts" } } }) }, async ({ service }) => {
    await assert.rejects(postJournalEntry(service, TRADE), (e) => e.status === 502 && /SAP did not test-run the journal entry \(company code SG03, reference 7000000099\): G\/L account 0000113100 is not defined/.test(e.message));
  });
});

test("the endpoints: posting is the checker's, refused before the request is read", async () => {
  for (const handler of [postTreasuryFlows, postJournalEntryRequest])
    await assert.rejects(handler({ req: null, res: null, user: { username: "maker", role: "maker" } }), (e) => e.status === 403 && e.message === "Only a checker can post to SAP.");
});
