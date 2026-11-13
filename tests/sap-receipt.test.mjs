import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { buildReceiptPayload, checkInvoicedDues, receiptFromSap, receiptPath } from "../server/integrations/sap/receipt.mjs";
import { command } from "../server/services/index.mjs";

/*
 * Receipts live in ZFS_LAS_WEB_T007 (ZAPI_FS_LAS_WEB_T007_O4, entity LasWebReceipt): the
 * maker's submission POSTs one row per receipt, all or nothing, and SAP numbers each
 * (ZFS_LAS03); the checker's decision PATCHes the row's Zstatus with its ETag.
 */
const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" };
const ETAG = 'W/"SADL-202610140900"';

/* `fiDefaults`: the FI accounting document service's defaults; null leaves the service out. */
function config(fake, fiDefaults = { DocumentType: "FI" }) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-rcpt-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 500, base: fake.base, defaults: { ProductType: "LAS" } };
  // trmFlowPost and lasAllocation: the flows and dues the invoice check reads (receipt.mjs
  // checkInvoicedDues); `fiDefaults` null leaves the FI service out.
  const services = { lasReceipt: svc, trmFlowPost: svc, lasAllocation: svc, ...(fiDefaults && { fiAccDoc: { ...svc, defaults: fiDefaults } }) };
  writeFileSync(file, JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services }));
  return file;
}
/*
 * SAP's TRM flows (TreasuryFlow) and dues (T008, AllocationItem) as the fake serves them unless a
 * test sets its own: deal 70000008 has an invoiced interest due (posting status 2) that nothing
 * has paid, so a receipt on sanction 100352 passes the invoice check. `flowReads` counts the
 * TreasuryFlow reads.
 */
const flowReads = [];
const sapFlow = (over = {}) => ({
  CompanyCode: "1000",
  FinancialTransaction: "70000008",
  FinTransFlowType: "1200",
  FinTransFlowPaytAmt: 1000,
  FinTransFlowPaytAmtDirection: "+",
  FinTransFlowPaymentDate: "2026-01-31",
  FinTransFlowPaymentDueDate: "2026-01-31",
  FinTransFlowPostingStatus: "2",
  ...over,
});
let dealFlows = () => [sapFlow({ FinTransFlowType: "1100", FinTransFlowPaytAmtDirection: "-", FinTransFlowPaytAmt: 1000000 }), sapFlow()];
let dues = () => [];
const invoiceSets = {
  TreasuryFlow: (url) => {
    flowReads.push(url.searchParams.get("$filter"));
    return { status: 200, body: { value: dealFlows() } };
  },
  AllocationItem: () => ({ status: 200, body: { value: dues() } }),
};
async function live(options, fn, fiDefaults) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
  // The same `sets` object the test holds: some add to it while the fake runs.
  const sets = options.sets || {};
  for (const [k, v] of Object.entries(invoiceSets)) sets[k] ??= v;
  const fake = await startFakeSap({ ...options, sets });
  try {
    await fn(fake, config(fake, fiDefaults));
  } finally {
    await fake.close();
  }
}
/*
 * ZFS_SD_FIACCDOC as the fake serves it: GET JournalEntry answers the documents posted so
 * far (or `lookup`), POST JournalEntry posts one (or `post`), and every other write is
 * `other` (the receipt's PATCH). Use as live({ sets: { ...fi.sets, ... }, respond: fi.respond }).
 */
function fiAccDoc({ post, lookup, other = () => ({ status: 200, body: {} }) } = {}) {
  const docs = [];
  return {
    docs,
    sets: { JournalEntry: (url) => (lookup ? lookup(url) : { status: 200, body: { value: docs } }) },
    respond: (payload, url, method) => {
      if (!url.pathname.endsWith("/JournalEntry")) return other(payload, url, method);
      if (post) return post(payload);
      const doc = { ...payload, FiscalYear: "2027", AccountingDocument: String(1400000123 + docs.length), IsReversed: false };
      docs.push(doc);
      return { status: 201, body: doc };
    },
  };
}
const pendingRow = { CompanyCode: "1000", CustomerNo: "700000121", ProductType: "LAS", SanctionNo: "100352", CollateralID: "", DisbursementNo: "70000008", ZrecDate: "2026-10-14", SrNo: "10000001", UtrType: "N", UtrNo: "UTR-1", Zpurpose: "08", Amount: 2500.5, Currency: "INR", Zstatus: "01", CreatedBy: "MAKER", CreatedDate: "2026-10-14", CreatedTime: "09:00:00" };
/* A facility SAP approved, with an approved drawdown and its TRM deal. */
function facility(s) {
  const p = s.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme Infra Limited", sanctionNo: "100352", currency: "INR" });
  const d = { id: "1000/10000035", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1, createdBy: "maker", sapSrNo: "10000035", sapInstrument: { number: "70000008", companyCode: "1000" } };
  s.requests.push(d);
  return { p, d };
}
const row = (over = {}) => ({
  companyCode: "1000",
  customer: "0700000121",
  sanctionNo: "100352",
  disbursement: "1000/10000035",
  purpose: "08",
  utrType: "N",
  utrNo: "N311260000000001",
  date: "2026-10-14",
  amount: 2500.5,
  ...over,
});
/* SAP's row as it answers a create: the body, numbered. */
const saved = (body, srNo) => ({ ...body, SrNo: srNo, LocalLastChangedAt: "2026-10-14T09:00:00Z" });

test("a receipt's create body: SAP's keys, the TRM deal as DisbursementNo, Amount as a number (Edm.Decimal)", () => {
  const body = buildReceiptPayload(
    { companyCode: "1000", customerCode: "0700000121", sanctionNo: "100352", disbursementDeal: "70000008", date: "2026-10-14", utrType: "N", utrNo: "UTR-1", purpose: "08", amount: 2500.5, createdBy: "maker" },
    { productType: "LAS", currency: "INR" },
    new Date("2026-10-14T09:15:30Z"),
  );
  assert.deepEqual(body, {
    CompanyCode: "1000",
    CustomerNo: "0700000121",
    ProductType: "LAS",
    SanctionNo: "100352",
    CollateralID: "",
    DisbursementNo: "70000008",
    ZrecDate: "2026-10-14",
    UtrType: "N",
    UtrNo: "UTR-1",
    Zpurpose: "08",
    Amount: 2500.5,
    Currency: "INR",
    Zstatus: "01",
    CreatedBy: "maker",
    CreatedDate: "2026-10-14",
    CreatedTime: "09:15:30",
  });
  // SrNo is SAP's (ZFS_LAS03): never sent.
  assert.equal("SrNo" in body, false);
  // A receipt with no sanction or disbursement sends those keys blank.
  const bare = buildReceiptPayload({ companyCode: "1000", customerCode: "0700000121", date: "2026-10-14", utrType: "R", utrNo: "U", purpose: "01", amount: 1, createdBy: "maker" });
  assert.deepEqual([bare.SanctionNo, bare.DisbursementNo, bare.Amount], ["", "", 1]);
  // Rounded to the paisa; SAP refuses a string here since Amount became Edm.Decimal (2026-10-15).
  assert.equal(buildReceiptPayload({ amount: 1000.005 }).Amount, 1000.01);
  assert.equal(JSON.stringify({ Amount: buildReceiptPayload({ amount: 1 }).Amount }), '{"Amount":1}');
  assert.throws(() => buildReceiptPayload({ amount: 10000000000000 }), /above the largest receipt LAS sends to SAP/);
});

test("a row read back: SAP's status, the LAS users who made and decided it, joined to its sanction and drawdown", () => {
  const s = seed();
  const { p, d } = facility(s);
  const base = { CompanyCode: "1000", CustomerNo: "700000121", ProductType: "LAS", SanctionNo: "100352", CollateralID: "", DisbursementNo: "70000008", ZrecDate: "2026-10-14", SrNo: "10000001", UtrType: "N", UtrNo: "UTR-1", Zpurpose: "08", Amount: 2500.5, Currency: "INR", CreatedBy: "MAKER", CreatedDate: "2026-10-14", CreatedTime: "09:00:00" };
  const pending = receiptFromSap({ ...base, Zstatus: "01" }, s);
  assert.equal(pending.id, "1000/10000001");
  assert.equal(pending.srNo, "10000001");
  assert.equal(pending.status, "Pending");
  // SAP drops leading zeros (ALPHA); the join compares unpadded.
  assert.equal(pending.proposalId, p.id);
  assert.equal(pending.disbursementId, d.id);
  assert.equal(pending.amount, 2500.5);
  // ZbAmt, the balance amount: 0 while initial.
  assert.equal(pending.balance, 0);
  assert.equal(receiptFromSap({ ...base, Zstatus: "02", ZbAmt: 1200.25 }, s).balance, 1200.25);
  assert.equal(pending.createdBy, "maker");
  assert.equal(pending.customerName, "Acme Infra Limited");
  assert.equal(pending.sapKey.SrNo, "10000001");

  const approved = receiptFromSap({ ...base, Zstatus: "02", ChangedBy: "CHECKER", ChangedDate: "2026-10-14", ChangedTime: "10:00:00" }, s);
  assert.deepEqual([approved.status, approved.approvedBy], ["Approved", "checker"]);
  const rejected = receiptFromSap({ ...base, Zstatus: "03", ChangedBy: "CHECKER", ChangedDate: "2026-10-14", ChangedTime: "10:00:00", Remark: "WRONG UTR" }, s);
  assert.deepEqual([rejected.status, rejected.rejectedBy, rejected.reason], ["Rejected", "checker", "WRONG UTR"]);
  // The maker cannot decide a receipt read back from SAP: the four-eyes rule holds.
  s.receipts = [pending];
  assert.throws(() => command(structuredClone(s), { username: "maker", role: "admin" }, "receiptApprove", { id: pending.id }), /Maker and checker must be different users/);
});

test("a submission POSTs one row per receipt and returns SAP's numbers", async () => {
  let n = 0;
  await live({ respond: (payload) => ({ status: 201, body: saved(payload, String(10000000 + ++n)) }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    const pre = await prepareCommand(s, maker, "receiptSubmit", { receipts: [row(), row({ utrNo: "N311260000000002", disbursement: "", amount: 100 })] }, cfg);
    assert.deepEqual(pre.receipts, [
      { companyCode: "1000", srNo: "10000001" },
      { companyCode: "1000", srNo: "10000002" },
    ]);
    assert.deepEqual(fake.state.requests.map((r) => [r.method, r.path.split("/").pop()]), [["POST", "LasWebReceipt"], ["POST", "LasWebReceipt"]]);
    assert.deepEqual(fake.state.posts.map((b) => [b.DisbursementNo, b.SanctionNo, b.Amount, b.CreatedBy]), [["70000008", "100352", 2500.5, "maker"], ["", "100352", 100, "maker"]]);
  });
});

test("a submission is checked whole before SAP sees it, and SAP keeps all of it or none", async () => {
  // A bad row: nothing reaches SAP.
  await live({ respond: () => ({ status: 201, body: {} }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    await assert.rejects(prepareCommand(s, maker, "receiptSubmit", { receipts: [row(), row({ utrNo: "x".repeat(23) })] }, cfg), /Receipt 2: A NEFT UTR No\. must be 16 letters or digits/);
    assert.equal(fake.state.requests, undefined);
  });
  // SAP refuses the second row: the first is deleted again, with its ETag.
  let first;
  const sets = {};
  await live(
    {
      sets,
      respond: (payload, url, method) => {
        if (method === "DELETE") return { status: 204, body: {} };
        if (!first) {
          first = saved(payload, "10000001");
          sets[receiptPath(first)] = () => ({ status: 200, body: { ...first, "@odata.etag": ETAG } });
          return { status: 201, body: first };
        }
        return { status: 400, body: { error: { message: "UTR type is invalid" } } };
      },
    },
    async (fake, cfg) => {
      const s = seed();
      facility(s);
      await assert.rejects(
        prepareCommand(s, maker, "receiptSubmit", { receipts: [row(), row({ utrNo: "N311260000000002" })] }, cfg),
        /Nothing was submitted. SAP did not save receipt 2 \(UTR N311260000000002\): UTR type is invalid The 1 receipt SAP had already saved \(10000001\) was removed again/,
      );
      const writes = fake.state.requests.map((r) => [r.method, r.ifMatch]);
      assert.deepEqual(writes, [["POST", undefined], ["POST", undefined], ["DELETE", ETAG]]);
    },
  );
});

/*
 * Receipts against invoiced dues (src/utils/invoicedDues.js, human, 2026-11-11): a receipt that
 * pays a due needs, on its disbursement's deal (or any approved drawdown of its sanction), a flow
 * SAP has invoiced and approved receipts have not fully paid; nothing reaches SAP otherwise.
 */
test("a receipt that pays a due is refused unless a due on its sanction is invoiced and not fully paid", async () => {
  const keep = { dealFlows, dues };
  try {
    // Not invoiced yet (posting status 1): refused, nothing POSTed.
    dealFlows = () => [sapFlow({ FinTransFlowPostingStatus: "1" })];
    await live({ respond: () => ({ status: 201, body: {} }) }, async (fake, cfg) => {
      const s = seed();
      facility(s);
      await assert.rejects(
        prepareCommand(s, maker, "receiptSubmit", { receipts: [row()] }, cfg),
        /Receipt 1: No invoiced due is outstanding on disbursement 1000\/10000035 of sanction 100352\. A Settlement, Balance Transfer or Overdue receipt is taken only against an invoiced due: ask the checker to invoice the due first/,
      );
      // On the sanction alone, its approved drawdown's deal is read: still nothing invoiced.
      await assert.rejects(
        prepareCommand(s, maker, "receiptSubmit", { receipts: [row({ disbursement: "" })] }, cfg),
        /Receipt 1: No invoiced due is outstanding on sanction 100352\./,
      );
      // Every failing row is named together.
      await assert.rejects(prepareCommand(s, maker, "receiptSubmit", { receipts: [row(), row({ utrNo: "N311260000000002", purpose: "08" })] }, cfg), (e) =>
        /Receipt 1: No invoiced due/.test(e.message) && /Receipt 2: No invoiced due/.test(e.message),
      );
      assert.equal(fake.state.requests, undefined);
    });
    // Invoiced, but approved receipts have paid all of it (T008: allocated = amount, full).
    dealFlows = () => [sapFlow()];
    dues = () => [{ Zbukrs: "1000", ZdisburseRfha: "70000008", Zflow: "1200", ZdueDate: "2026-01-31", ZpayDate: "2026-01-31", Zamt: 1000, ZaAmt: 1000, ZaFull: true }];
    await live({ respond: () => ({ status: 201, body: {} }) }, async (fake, cfg) => {
      const s = seed();
      facility(s);
      await assert.rejects(prepareCommand(s, maker, "receiptSubmit", { receipts: [row()] }, cfg), /No invoiced due is outstanding/);
      assert.equal(fake.state.requests, undefined);
    });
    // Partly paid: something is still owed on the invoice, so the receipt is taken.
    dues = () => [{ Zbukrs: "1000", ZdisburseRfha: "70000008", Zflow: "1200", ZdueDate: "2026-01-31", ZpayDate: "2026-01-31", Zamt: 1000, ZaAmt: 400, ZaFull: false }];
    await live({ respond: (payload) => ({ status: 201, body: saved(payload, "10000001") }) }, async (fake, cfg) => {
      const s = seed();
      facility(s);
      const pre = await prepareCommand(s, maker, "receiptSubmit", { receipts: [row()] }, cfg);
      assert.deepEqual(pre.receipts, [{ companyCode: "1000", srNo: "10000001" }]);
    });
  } finally {
    ({ dealFlows, dues } = keep);
  }
});

// Only Settlement, Balance Transfer and Overdue are checked (human, 2026-11-12).
test("Full prepayment and Partial Prepayment need no invoice, and SAP's flows are not read for them", async () => {
  const keep = dealFlows;
  dealFlows = () => [];
  try {
    let n = 0;
    await live({ respond: (payload) => ({ status: 201, body: saved(payload, String(10000000 + ++n)) }) }, async (fake, cfg) => {
      const s = seed();
      facility(s);
      const reads = flowReads.length;
      const receipts = ["06", "09"].map((purpose, i) => row({ purpose, utrNo: `N31126000000100${i}` }));
      const pre = await prepareCommand(s, maker, "receiptSubmit", { receipts }, cfg);
      assert.equal(pre.receipts.length, 2);
      assert.equal(flowReads.length, reads);
    });
  } finally {
    dealFlows = keep;
  }
});

test("without SAP's flow or dues service the invoice check refuses rather than letting a receipt through", async () => {
  const receipts = [{ purpose: "08", companyCode: "1000", sanctionNo: "100352", disbursementDeal: "70000008" }];
  await assert.rejects(checkInvoicedDues({ receipts, requests: [] }, {}), /cashflow or dues service is not configured/);
  // Only exempt receipts: nothing to check, nothing needed.
  await checkInvoicedDues({ receipts: [{ ...receipts[0], purpose: "06" }], requests: [] }, {});
});

test("a returned receipt corrected to a purpose that pays a due is checked against the invoiced dues too", async () => {
  const keep = dealFlows;
  dealFlows = () => [sapFlow({ FinTransFlowPostingStatus: "1" })];
  try {
    await live({ respond: () => ({ status: 200, body: {} }) }, async (fake, cfg) => {
      const s = seed();
      facility(s);
      const key = { CompanyCode: "1000", CustomerNo: "700000121", ProductType: "LAS", SanctionNo: "100352", CollateralID: "", DisbursementNo: "70000008", ZrecDate: "2026-10-14", SrNo: "10000001" };
      s.receipts.push({ id: "1000/10000001", sapKey: key, srNo: "10000001", proposalId: "P2026-001", companyCode: "1000", customerCode: "700000121", sanctionNo: "100352", disbursementNo: "70000008", purpose: "06", utrType: "N", utrNo: "UTR-1", amount: 100, date: "2026-10-14", status: "Reversed", createdBy: "maker", allocations: [] });
      await assert.rejects(
        prepareCommand(s, maker, "receiptResubmit", { id: "1000/10000001", purpose: "08", utrType: "N", utrNo: "N311260000000011", amount: 100 }, cfg),
        (e) => /^No invoiced due is outstanding on disbursement 70000008 of sanction 100352/.test(e.message),
      );
      assert.equal(fake.state.requests, undefined);
    });
  } finally {
    dealFlows = keep;
  }
});

test("the checker's Approve posts the accounting document, then PATCHes Zstatus and DocumentNo with the row's ETag; Reject only PATCHes", async () => {
  const sapRow = pendingRow;
  const sets = { [receiptPath(sapRow)]: () => ({ status: 200, body: { ...sapRow, "@odata.etag": ETAG } }) };
  const fi = fiAccDoc();
  await live({ sets: { ...sets, ...fi.sets }, respond: fi.respond }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(sapRow, s)];
    const id = "1000/10000001";
    // Four eyes, before any write.
    await assert.rejects(prepareCommand(s, { username: "maker", role: "admin" }, "receiptApprove", { id }, cfg), /Maker and checker must be different users/);
    assert.equal(fake.state.requests, undefined);

    const approved = await prepareCommand(s, checker, "receiptApprove", { id }, cfg);
    assert.deepEqual(approved.receiptDecision, {
      srNo: "10000001",
      companyCode: "1000",
      status: "02",
      document: { number: "1400000123", fiscalYear: "2027", companyCode: "1000", reused: false },
    });
    // The document first, then the receipt.
    const [post, patch] = fake.state.requests;
    assert.deepEqual([post.method, patch.method], ["POST", "PATCH"]);
    assert.match(post.path, /\/JournalEntry$/);
    // Shaped as the business's model receipt 1000/100001255/2027: dated on the Receipt Date.
    const day = "2026-10-14";
    assert.deepEqual(post.payload, {
      CompanyCode: "1000",
      AccountingDocumentType: "FI",
      DocumentDate: day,
      PostingDate: day,
      DocumentReferenceID: "LASRCT10000001",
      AccountingDocumentHeaderText: "Customer Receipt",
      TransactionCurrency: "INR",
      _Item: [
        { LineCategory: "G", GLAccount: "100100", AmountInTransactionCurrency: 2500.5, TransactionCurrency: "INR", AssignmentReference: "100352", DocumentItemText: "Customer Receipt" },
        { LineCategory: "D", Customer: "700000121", AmountInTransactionCurrency: -2500.5, TransactionCurrency: "INR", AssignmentReference: "100352", DueCalculationBaseDate: day },
      ],
    });
    assert.match(post.payload.PostingDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(patch.ifMatch, ETAG);
    assert.match(patch.path, /LasWebReceipt\(CompanyCode='1000',CustomerNo='700000121',ProductType='LAS',SanctionNo='100352',CollateralID='',DisbursementNo='70000008',ZrecDate=2026-10-14,SrNo='10000001'\)$/);
    assert.equal(patch.payload.Zstatus, "02");
    assert.equal(patch.payload.DocumentNo, "1400000123");
    assert.equal(patch.payload.ChangedBy, "checker");
    assert.equal("Remark" in patch.payload, false);

    // A rejection needs its reason, which goes to Remark; it posts no document.
    await assert.rejects(prepareCommand(s, checker, "receiptReject", { id }, cfg), /Rejection reason/);
    await prepareCommand(s, checker, "receiptReject", { id, reason: "Wrong UTR" }, cfg);
    const reject = fake.state.requests[2];
    assert.deepEqual([reject.method, reject.payload.Zstatus, reject.payload.Remark, "DocumentNo" in reject.payload], ["PATCH", "03", "Wrong UTR", false]);
    assert.equal(fake.state.requests.length, 3);
  });
  // Reject does not need the accounting document service at all.
  await live({ sets, respond: () => ({ status: 200, body: {} }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(sapRow, s)];
    await prepareCommand(s, checker, "receiptReject", { id: "1000/10000001", reason: "Wrong UTR" }, cfg);
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["PATCH"]);
  }, null);
  // Decided in SAP meanwhile: refused, nothing written.
  const decided = { ...sapRow, Zstatus: "02" };
  await live({ sets: { [receiptPath(decided)]: () => ({ status: 200, body: { ...decided, "@odata.etag": ETAG } }) }, respond: () => ({ status: 200, body: {} }) }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(sapRow, s)];
    await assert.rejects(prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg), /already been decided in SAP/);
    assert.equal(fake.state.requests, undefined);
  });
});

test("a double Approve on one receipt reaches SAP once; the second is refused at once", async () => {
  const sapRow = pendingRow;
  const sets = { [receiptPath(sapRow)]: () => ({ status: 200, body: { ...sapRow, "@odata.etag": ETAG } }) };
  const fi = fiAccDoc();
  await live({ sets: { ...sets, ...fi.sets }, respond: fi.respond }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(sapRow, s)];
    const id = "1000/10000001";
    // Both clicks land before SAP has answered the first.
    const first = prepareCommand(s, checker, "receiptApprove", { id }, cfg);
    const second = prepareCommand(s, checker, "receiptApprove", { id }, cfg);
    await assert.rejects(second, (e) => /already being decided in SAP/.test(e.message) && e.status === 409);
    assert.equal((await first).receiptDecision.document.number, "1400000123");
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["POST", "PATCH"], "one document, one decision");
    // Once the first has finished, the receipt can be acted on again (here: SAP still says
    // pending): the document posted is found by its reference, not posted again.
    const again = await prepareCommand(s, checker, "receiptApprove", { id }, cfg);
    assert.deepEqual([again.receiptDecision.document.number, again.receiptDecision.document.reused], ["1400000123", true]);
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["POST", "PATCH", "PATCH"]);
    assert.equal(fi.docs.length, 1);
  });
});

test("SAP refusing the accounting document leaves the receipt pending: no PATCH, SAP's message shown", async () => {
  const sets = { [receiptPath(pendingRow)]: () => ({ status: 200, body: { ...pendingRow, "@odata.etag": ETAG } }) };
  const fi = fiAccDoc({ post: () => ({ status: 400, body: { error: { code: "F5/702", message: "Balance in transaction currency" } } }) });
  await live({ sets: { ...sets, ...fi.sets }, respond: fi.respond }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(pendingRow, s)];
    await assert.rejects(
      prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg),
      /SAP did not post receipt 10000001's accounting document, so the receipt stays pending: Balance in transaction currency/,
    );
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["POST"], "the receipt is not touched");
  });
});

test("a lost answer to the posting is reported as unknown, and approving again takes the document SAP posted", async () => {
  const sets = { [receiptPath(pendingRow)]: () => ({ status: 200, body: { ...pendingRow, "@odata.etag": ETAG } }) };
  const fi = fiAccDoc();
  let lost = true;
  const respond = (payload, url, method) => {
    const res = fi.respond(payload, url, method);
    // SAP posts the document, but the answer never arrives (a timeout, as client.mjs reports it).
    if (lost && url.pathname.endsWith("/JournalEntry")) {
      lost = false;
      return { status: 504, body: {} };
    }
    return res;
  };
  await live({ sets: { ...sets, ...fi.sets }, respond }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(pendingRow, s)];
    await assert.rejects(prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg), /may or may not have been posted.*stays pending.*reference LASRCT10000001/);
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["POST"]);
    const again = await prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg);
    assert.deepEqual([again.receiptDecision.document.number, again.receiptDecision.document.reused], ["1400000123", true]);
    assert.deepEqual(fake.state.requests.map((r) => r.method), ["POST", "PATCH"], "no second posting");
    assert.equal(fi.docs.length, 1);
  });
});

test("a posted document whose receipt update fails is named, not undone; the retry records that document", async () => {
  const sets = { [receiptPath(pendingRow)]: () => ({ status: 200, body: { ...pendingRow, "@odata.etag": ETAG } }) };
  let patchFails = true;
  const fi = fiAccDoc({
    other: () => (patchFails ? { status: 400, body: { error: { message: "Field DocumentNo is read-only" } } } : { status: 200, body: {} }),
  });
  await live({ sets: { ...sets, ...fi.sets }, respond: fi.respond }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(pendingRow, s)];
    await assert.rejects(prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg), (e) => {
      assert.match(e.message, /Receipt 10000001 was not approved: its accounting document was posted, but SAP did not record the receipt's approval: Field DocumentNo is read-only/);
      assert.match(e.message, /Accounting document 1400000123 \(fiscal year 2027\) is posted in SAP and was not reversed/);
      return true;
    });
    patchFails = false;
    const again = await prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg);
    assert.equal(again.receiptDecision.document.reused, true);
    const methods = fake.state.requests.map((r) => r.method);
    assert.deepEqual(methods, ["POST", "PATCH", "PATCH"], "one document only");
    assert.equal(fake.state.requests[2].payload.DocumentNo, "1400000123");
  });
});

test("approval posts nothing when SAP cannot say whether the receipt already has a document", async () => {
  const sets = { [receiptPath(pendingRow)]: () => ({ status: 200, body: { ...pendingRow, "@odata.etag": ETAG } }) };
  const fi = fiAccDoc({ lookup: () => ({ status: 500, body: { error: { message: "Filter on CompanyCod is required" } } }) });
  await live({ sets: { ...sets, ...fi.sets }, respond: fi.respond }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(pendingRow, s)];
    await assert.rejects(prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg), /already has an accounting document, so none was posted and the receipt stays pending: Filter on CompanyCod is required/);
    assert.equal(fake.state.requests, undefined, "nothing written");
  });
});

test("a pending row that already names its document keeps it, and the receipt read back shows it", async () => {
  const held = { ...pendingRow, DocumentNo: "1400000999" };
  const sets = { [receiptPath(held)]: () => ({ status: 200, body: { ...held, "@odata.etag": ETAG } }) };
  const fi = fiAccDoc();
  await live({ sets: { ...sets, ...fi.sets }, respond: fi.respond }, async (fake, cfg) => {
    const s = seed();
    facility(s);
    s.receipts = [receiptFromSap(held, s)];
    const approved = await prepareCommand(s, checker, "receiptApprove", { id: "1000/10000001" }, cfg);
    assert.equal(approved.receiptDecision.document.number, "1400000999");
    assert.deepEqual(fake.state.requests.map((r) => [r.method, r.payload.DocumentNo]), [["PATCH", "1400000999"]]);
  });
  assert.equal(receiptFromSap({ ...pendingRow, Zstatus: "02", DocumentNo: "1400000999" }).documentNo, "1400000999");
  assert.equal(receiptFromSap({ ...pendingRow, DocumentNo: "0000000000" }).documentNo, "");
});
