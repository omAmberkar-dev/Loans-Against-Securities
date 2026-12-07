import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { recorder, startFakePortal } from "./helpers/fake-portal.mjs";

/*
 * LAS's customer emails, copied to the Customer Onboarding portal's Notification Center (human,
 * 2026-11-16; the portal's notification_center.py, POST /las/notifications): a customer created from
 * the portal carries PORTAL-<id> on its business partner (bp-details.mjs externalId), and each email
 * that went to them is pushed with that id, its subject, recipient and attachment, keyed so a repeat
 * changes nothing. A customer not from the portal is skipped; a portal that refuses or never answers
 * never fails, delays or undoes the approval (customerMail's `portal`). MAIL_TRANSPORT=json: nothing
 * is emailed anywhere.
 */
const KEY = "test-portal-key";
let reply = () => [201, { id: "comm-1" }];
const portal = await startFakePortal({ key: KEY, answer: (req, url, body) => (url.pathname === "/las/notifications" ? reply(body) : undefined) });
process.env.PORTAL_API_URL = portal.url;
process.env.PORTAL_LAS_KEY = KEY;
process.env.MAIL_TRANSPORT = "json";
delete process.env.SAP_TRANSPORT;
// LAS's outbox (portal-outbox.mjs) in a temporary directory, never data/.
// The notice's SAP event (sap/notice-event.mjs) is written in the background: off here, so the test never reaches SAP.
process.env.PORTAL_NOTICE_EVENTS = "off";
// The memo's SAP write (sap/memo-notice.mjs) is off here too: this file's portal is a fake, not SAP.
process.env.PORTAL_MEMO_SAP = "off";
process.env.MEMO_DOCS = "off";
process.env.PORTAL_OUTBOX_STORE =path.join(mkdtempSync(path.join(tmpdir(), "las-portal-outbox-")), "portal-outbox.json");

/* The drawdown approval of approval-mail-server.test.mjs, in this process, for a portal customer. */
const json = (value) => () => ({ status: 200, body: { value } });
const DEAL = "InterestRateInstrument(CompanyCode='1000',FinancialTransaction='70000001')";
const ROW = "LasDrawdown(CompanyCode='1000',SrNo='20000007')";
let drawdown = {
  CompanyCode: "1000",
  SrNo: "20000007",
  SanctionNo: "100451",
  BusinessPartner: "0700000121",
  TransactionNo: "",
  ProductType: "23A",
  StartDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  EndDate: "2027-04-16",
  DrawdownAmount: 1000,
  Currency: "INR",
  InterestCategory: "1",
  InterestRate: 5,
  InterestFrequency: "01",
  InterestCalculationMethod: "3",
  MonthEnd: "02",
  CreatedBy: "MAKER",
  CreatedDate: "2026-10-16",
  CreatedTime: "09:00:00",
};
let externalId = "PORTAL-84";
let selected = "";
const partner = (bp, name, ext, email) => ({
  status: 200,
  body: {
    d: {
      BusinessPartner: bp,
      BusinessPartnerFullName: name,
      BusinessPartnerIDByExtSystem: ext,
      to_BusinessPartnerAddress: { results: [{ CityName: "Mumbai", Region: "13", Country: "IN", to_EmailAddress: { results: email ? [{ EmailAddress: email, IsDefaultEmailAddress: true }] : [] } }] },
      to_BusinessPartnerTax: { results: [] },
    },
  },
});
const sap = await startFakeSap({
  sets: {
    companyCodeSet: [{ Companycode: "1000", Companyname: "NIIF IFL" }],
    businessPartnerSet: [{ BusinessPartner: "0700000121", PartnerCategory: "2", PartnerType: "", Name1: "Acme Infra", Name2: "Limited" }],
    Stock: json([]),
    InvestmentCertificate: json([]),
    Bond: json([]),
    LasSanction: json([
      {
        CompanyCode: "1000",
        SrNo: "10000004",
        Status: "02",
        CustomerCode: "0700000121",
        CustomerName: "Acme Infra Limited",
        LoanType: "LAS",
        RequestedAmount: 1000000,
        StartDate: "2026-10-01",
        EndDate: "2027-09-30",
        Currency: "INR",
        CollateralValue: 2000000,
        LtvPct: 50,
        MaxLoanAmount: 1000000,
        SanctionNo: "100451",
        CreatedBy: "FS_DEV3",
        CreatedDate: "2026-10-01",
        CreatedTime: "12:00:00",
        ChangedDate: "2026-10-02",
        ChangedTime: "10:00:00",
        _Collateral: [{ Security: "200300", Quantity: 10, CollateralValue: 200000, LtvPct: 50, MaxLoanAmount: 1000000 }],
      },
    ]),
    LasDrawdown: () => ({ status: 200, body: { value: [drawdown] } }),
    [ROW]: () => ({ status: 200, body: { ...drawdown, "@odata.etag": 'W/"dd-1"' } }),
    LasWebReceipt: json([]),
    ZC_FS_LAS_WEB_T005: json([]),
    Condition: json([{ CompanyCode: "1000", FinancialTransaction: "70000001", Side: "0", ConditionKey: "0100020261016", ConditionTypeCode: "1230", Frequency: "0", FrequencyUnit: "0" }]),
    [DEAL]: () => ({ status: 200, body: { CompanyCode: "1000", FinancialTransaction: "70000001", ActivityCategory: "10", ActiveStatus: "0" } }),
    ProductType: json([{ ProductType: "23A", ProductTypeName: "Loan Txn: LAS", ProductCategory: "550" }]),
    "A_BusinessPartner('0700000121')": (url) => {
      selected = url.searchParams.get("$select") || "";
      return partner("700000121", "Acme Infra Limited", externalId, "finance@acme.example");
    },
    // A customer SAP has no email for: the fallback address is LAS's, never told to the portal.
    "A_BusinessPartner('0700000122')": partner("700000122", "Beta Holdings", "PORTAL-85", ""),
  },
  respond: (payload, url, method) => {
    const at = decodeURIComponent(url.pathname);
    if (at.endsWith("/InterestRateInstrument")) return { status: 201, body: { ...payload, FinancialTransaction: "70000001" } };
    if (at.endsWith(".Settle")) return { status: 200, body: { CompanyCode: "1000", FinancialTransaction: "70000001", ActivityCategory: "20", ActiveStatus: "1" } };
    if (at.endsWith(ROW)) {
      drawdown = { ...drawdown, ...payload };
      return { status: 200, body: drawdown };
    }
    return { status: 200, body: payload || {} };
  },
});
const dir = mkdtempSync(path.join(tmpdir(), "las-portal-notify-"));
const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 4000, base: sap.base };
writeFileSync(
  path.join(dir, "sap-services.json"),
  JSON.stringify({
    auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
    services: {
      bp: svc,
      lasSanc: svc,
      trmSecClass: svc,
      trmMaster: svc,
      lasSanction: svc,
      lasDrawdown: svc,
      lasReceipt: svc,
      lasFee: svc,
      trmDealItem: svc,
      trmFac: svc,
      trmFlowPost: svc,
      trmIrate: { ...svc, defaults: { TransactionType: "100", ValuationClass: "006" } },
    },
  }),
);
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";

const mail = await import("../server/integrations/approval-mail.mjs");
const { readCustomerDetails } = await import("../server/integrations/sap/bp-details.mjs");
const { memoNotice, runCommand } = await import("../server/controllers/command.controller.mjs");
const services = await import("../server/controllers/frontend-services.controller.mjs");
const { findRoute } = await import("../server/routes/index.mjs");
const outbox = await import("../server/integrations/portal-outbox.mjs");
const { readOutbox } = await import("../server/workspace/portal-outbox-store.mjs");
const { invoiceKey } = await import("../src/pages/collections/invoiceReport.js");
const { setRequestIdLookup } = await import("../server/integrations/portal-customer-id.mjs");
// No LasWebTP rows unless a test names some: a partner without a PORTAL- id is then skipped, as before.
setRequestIdLookup(async () => []);
const bp = { ...sap.service, key: "bp-notify-test" };
test.after(async () => {
  await portal.close();
  await sap.close();
});

const pushes = () => portal.state.calls.filter((c) => c.path === "/las/notifications");
/* Every test from a clean slate: what a test left in the outbox delivered (or dropped), then emptied. */
const reset = async () => {
  reply = () => [201, { id: "comm-1" }];
  await outbox.flushOutbox({ force: true }).catch(() => {});
  rmSync(process.env.PORTAL_OUTBOX_STORE, { force: true });
  portal.state.calls.length = 0;
  externalId = "PORTAL-84";
};
const quiet = async (fn) => {
  const saved = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = saved;
  }
};
const quietSync = (fn) => {
  const saved = console.error;
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.error = saved;
  }
};
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
/* A notice's files: these names, each a PDF (base64 of the bytes emailed). */
const assertPdfs = (files, names) => {
  assert.deepEqual((files || []).map((f) => [f.file_name, f.content_type]), names.map((n) => [n, "application/pdf"]));
  for (const f of files) assert.equal(Buffer.from(f.content_base64, "base64").subarray(0, 5).toString(), "%PDF-", f.file_name);
};

test("the customer's details carry its external id, read with the rest", async () => {
  await reset();
  const c = await readCustomerDetails(bp, "700000121");
  assert.equal(c.externalId, "PORTAL-84");
  assert.ok(selected.split(",").includes("BusinessPartnerIDByExtSystem"), selected);
});

test("a drawdown approved for a portal customer: its Drawdown Memo email is pushed, keyed by the journey's drawdown id", async () => {
  await reset();
  const r = recorder();
  await quiet(() => runCommand({ req: Readable.from([Buffer.from(JSON.stringify({ action: "requestDecide", payload: { id: "1000/20000007", decision: "Approve" } }))]), res: r, user: { username: "checker", role: "checker" } }));
  const answer = r.json();
  assert.equal(answer.message, "Successfully approved — Drawdown No. 70000001", JSON.stringify(answer));
  assert.equal(answer.email.sent, true);
  assert.deepEqual([answer.email.externalId, answer.email.partner], ["PORTAL-84", "700000121"]);
  assert.deepEqual(answer.email.portal, { pushed: true });
  // The email's content goes to the portal only: never in the approval's answer.
  assert.equal(["portalCopy", "body", "html"].some((k) => k in answer.email), false);
  assert.equal(pushes().length, 1);
  const { key, body } = pushes()[0];
  assert.equal(key, KEY);
  assert.match(body.sent_at, ISO);
  const { sent_at, body: content, attachments, ...rest } = body;
  assert.match(content, /Your drawdown 70000001 is approved/);
  // The Drawdown Memo as emailed, so the portal keeps the very copy the customer was sent.
  assertPdfs(attachments, ["Drawdown_Memo_70000001.pdf"]);
  assert.doesNotMatch(content, /cid:/, "the inline logo stays in the email");
  assert.deepEqual(rest, {
    portal_id: "84",
    source_key: "drawdown-approved:1000-20000007",
    type: "memo",
    subject: "Drawdown 70000001 approved – Drawdown Memo attached",
    summary: "Drawdown 70000001 approved: ₹1,000.00 against Sanction 100451. The Drawdown Memo is attached.",
    sent_to: "finance@acme.example",
    application_ref: "1000-10000004",
    sanction_no: "100451",
    drawdown_no: "70000001",
    doc_kind: "drawdown",
    doc_id: "1000-20000007",
    attachment: "Drawdown_Memo_70000001.pdf",
    sent_by: "checker",
  });
});

test("the Sanction Memo's notice: keyed by the journey's sanction id, which opens its document", () => {
  assert.deepEqual(memoNotice("sanction", "1000", "10000004", { sanction_no: "100451", sent_by: "checker" }), {
    type: "memo",
    source_key: "sanction-approved:1000-10000004",
    doc_kind: "sanction",
    doc_id: "1000-10000004",
    sanction_no: "100451",
    sent_by: "checker",
  });
  assert.equal(memoNotice("sanction", "", "10000004", {}), null, "no id, no notice");
});

const P = { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme Infra Limited", loanType: "LAS", sanction: 1000000, currency: "INR", startDate: "2026-10-01", endDate: "2027-09-30", penalCharges: 2 };
/* SAP's treasury flow ids (invoice-report.mjs treasuryFlowId: CompanyCode|deal|activity|created on|at|flow no.). */
const INTEREST_ID = "1000|70000001|1|2026-10-16|09:00:00|0001";
const FEE_ID = "1000|70000001|1|2026-10-16|09:00:00|0002";
const POSTING = {
  companyCode: "1000",
  deal: "70000001",
  dueDate: "2026-11-30",
  picked: [
    { id: INTEREST_ID, flowType: "1200", flowName: "Loan: Interest Due", dueDate: "2026-10-31", amount: 1200.5, invoiceNo: "INV/26/0042" },
    { id: FEE_ID, flowType: "1901", flowName: "Loan: Processing Fees", dueDate: "2026-10-20", amount: 1000, invoiceNo: "INV/26/0043" },
  ],
  alsoDue: [],
};
const INVOICE_DEAL = { deal: "70000001", sanctionNo: "100451", customer: "700000121", customerName: "Acme Infra Limited", rate: 5 };
/* The id customer-journey.mjs customerDocument(portalId, "invoice", id) finds: invoiceId(invoiceKey(row)). */
const journeyInvoiceId = (row) => Buffer.from(invoiceKey(row)).toString("base64url");

test("invoices posted: one invoice notice per invoice, each opening the journey's own invoice document", async () => {
  await reset();
  const send = () => mail.customerMail(() => mail.mailInvoicePosted({ posting: POSTING, deal: INVOICE_DEAL }, { bp }), undefined, () => mail.invoiceNotice({ posting: POSTING, deal: INVOICE_DEAL }, "checker"));
  const m = await send();
  assert.equal(m.sent, true);
  assert.deepEqual(m.portal, { notices: [{ pushed: true }, { pushed: true }] });
  assert.equal(pushes().length, 2);
  // Pushed side by side: in the order of their keys here.
  const byKey = (a, b) => a.body.source_key.localeCompare(b.body.source_key);
  const told = [...pushes()].sort(byKey).map(({ body: { sent_at, body, attachments, ...rest } }) => {
    assert.match(sent_at, ISO);
    assert.match(body, /Your 2 invoices are ready/);
    // Each notice carries its own invoice's PDF only, as emailed.
    assertPdfs(attachments, [rest.attachment]);
    return rest;
  });
  const common = { portal_id: "84", type: "invoice", subject: "Invoices for drawdown 70000001 – PDF attached", sent_to: "finance@acme.example", sanction_no: "100451", drawdown_no: "70000001", doc_kind: "invoice", sent_by: "checker" };
  assert.deepEqual(told, [
    {
      ...common,
      source_key: "invoice:1000-70000001-2026-10-1901:INV/26/0043",
      summary: "Loan: Processing Fees: ₹1,000.00, Invoice No. INV/26/0043 (drawdown 70000001).",
      doc_id: journeyInvoiceId({ kind: "Fee", id: FEE_ID }),
      attachment: "Invoice_INV_26_0043.pdf",
    },
    {
      ...common,
      source_key: "invoice:1000-70000001-2026-10-due:INV/26/0042",
      summary: "Dues for Oct 2026: ₹1,200.50, Invoice No. INV/26/0042 (drawdown 70000001).",
      doc_id: journeyInvoiceId({ kind: "Due", companyCode: "1000", customer: "0700000121", dueDate: "2026-10-31" }),
      attachment: "Invoice_INV_26_0042.pdf",
    },
  ]);
  // The same email again: the same keys, so the portal's duplicates.
  const seen = new Set(told.map((t) => t.source_key));
  reply = (b) => (seen.has(b.source_key) ? [200, { duplicate: true }] : [201, { id: "new" }]);
  const again = await send();
  assert.deepEqual(again.portal, { notices: [{ duplicate: true }, { duplicate: true }] });
  assert.deepEqual(pushes().slice(2).map((c) => c.body.source_key).sort(), [...seen].sort());

  // Without SAP's numbers: the posting's due date; any other character made safe, at most 160.
  const bare = { ...POSTING, picked: POSTING.picked.map(({ invoiceNo, ...f }) => f) };
  assert.equal(mail.invoiceNotice({ posting: bare, deal: INVOICE_DEAL })[0].source_key, "invoice:1000-70000001-2026-10-due:2026-11-30");
  assert.equal(mail.portalSourceKey("invoice:7 0#1:a"), "invoice:7_0_1:a");
  const long = mail.portalSourceKey(`invoice:70000001:${Array.from({ length: 30 }, (_, i) => `INV/26/${1000 + i}`).join("|")}`);
  assert.ok(long.length <= 160 && /^[\w.:/|-]{1,160}$/.test(long), long);
  assert.notEqual(long, mail.portalSourceKey(`invoice:70000001:${Array.from({ length: 30 }, (_, i) => `INV/26/${1001 + i}`).join("|")}`));
});

test("the fee invoice a drawdown's disbursement posted: one notice with its application; no document id SAP's journey would not find", async () => {
  await reset();
  // As command.controller.mjs builds it from disbursement.mjs feeInvoices (ids flowType|due|flowNo).
  const fee = {
    posting: {
      companyCode: "1000",
      deal: "70000001",
      dueDate: "2026-10-16",
      picked: [
        { id: "1901|2026-10-16|0002", flowType: "1901", flowName: "Loan: Processing Fees", dueDate: "2026-10-16", amount: 1000, invoiceNo: "INV/26/0050" },
        { id: "1916|2026-10-16|0003", flowType: "1916", flowName: "IGST", dueDate: "2026-10-16", amount: 180, invoiceNo: "INV/26/0050" },
      ],
      alsoDue: [],
    },
    deal: { ...INVOICE_DEAL, applicationRef: "1000-10000004" },
  };
  const m = await mail.customerMail(() => mail.mailInvoicePosted(fee, { bp }), undefined, () => mail.invoiceNotice(fee, "checker"));
  assert.deepEqual(m.portal, { notices: [{ pushed: true }] });
  assert.equal(pushes().length, 1);
  const { sent_at, body, attachments, ...rest } = pushes()[0].body;
  assertPdfs(attachments, ["Invoice_INV_26_0050.pdf"]);
  assert.deepEqual(rest, {
    portal_id: "84",
    source_key: "invoice:1000-70000001-2026-10-1901:INV/26/0050",
    type: "invoice",
    subject: "Invoice for drawdown 70000001 – PDF attached",
    summary: "Loan: Processing Fees: ₹1,180.00, Invoice No. INV/26/0050 (drawdown 70000001).",
    sent_to: "finance@acme.example",
    application_ref: "1000-10000004",
    sanction_no: "100451",
    drawdown_no: "70000001",
    attachment: "Invoice_INV_26_0050.pdf",
    sent_by: "checker",
  });
  // A Due invoice needs no flow id: the journey's is the customer's month.
  assert.equal(mail.invoiceDocId("1000", "0700000121", { kind: "Due", month: "2026-10" }), journeyInvoiceId({ kind: "Due", companyCode: "1000", customer: "700000121", dueDate: "2026-10-05" }));
  assert.equal(mail.invoiceDocId("", "700000121", { kind: "Due", month: "2026-10" }), null);
});

test("a sanction approved: one memo notice carrying the email as sent, its application and the Sanction Memo's document", async () => {
  await reset();
  const notice = memoNotice("sanction", "1000", "10000004", { sanction_no: "100451", application_ref: "1000-10000004", sent_by: "checker" });
  const m = await mail.customerMail(() => mail.mailSanctionApproved({ p: P, sanctionNo: "100451" }, { bp, master: null }), undefined, notice);
  assert.deepEqual(m.portal, { pushed: true });
  assert.equal(pushes().length, 1);
  const { sent_at, body, attachments, ...rest } = pushes()[0].body;
  assert.match(sent_at, ISO);
  assert.match(body, /Your loan sanction 100451 is approved/);
  assert.match(body, /Sanction Memo is attached/);
  assertPdfs(attachments, ["Sanction_Memo_100451.pdf"]);
  assert.deepEqual(rest, {
    portal_id: "84",
    source_key: "sanction-approved:1000-10000004",
    type: "memo",
    subject: "Sanction 100451 approved – Sanction Memo attached",
    summary: "Sanction 100451 approved: limit ₹10,00,000.00. The Sanction Memo is attached.",
    sent_to: "finance@acme.example",
    application_ref: "1000-10000004",
    sanction_no: "100451",
    doc_kind: "sanction",
    doc_id: "1000-10000004",
    attachment: "Sanction_Memo_100451.pdf",
    sent_by: "checker",
  });
});

test("a repeated push is the portal's duplicate; a customer not from the portal is skipped, with no call", async () => {
  await reset();
  reply = () => [200, { duplicate: true }];
  const notice = memoNotice("sanction", "1000", "10000004", { sanction_no: "100451" });
  const again = await mail.customerMail(() => mail.mailSanctionApproved({ p: P, sanctionNo: "100451" }, { bp, master: null }), undefined, notice);
  assert.deepEqual(again.portal, { duplicate: true });
  assert.equal(pushes()[0].body.subject, "Sanction 100451 approved – Sanction Memo attached");
  assert.equal(pushes()[0].body.attachment, "Sanction_Memo_100451.pdf");

  await reset();
  externalId = "";
  const own = await mail.customerMail(() => mail.mailSanctionApproved({ p: P, sanctionNo: "100451" }, { bp, master: null }), undefined, notice);
  assert.equal(own.sent, true);
  assert.deepEqual(own.portal, { skipped: "not a portal customer" });
  externalId = "CR00000001";
  assert.deepEqual((await mail.customerMail(() => mail.mailSanctionApproved({ p: P, sanctionNo: "100451" }, { bp, master: null }), undefined, notice)).portal, { skipped: "not a portal customer" });
  assert.equal(pushes().length, 0);
});

test("no recipient of LAS's own is told to the portal: SAP had no email, so sent_to is left out", async () => {
  await reset();
  const m = await mail.customerMail(() => mail.mailSanctionApproved({ p: { ...P, partner: "0700000122" }, sanctionNo: "100452" }, { bp, master: null }), undefined, memoNotice("sanction", "1000", "10000005", {}));
  assert.equal(m.toFromSap, false);
  assert.deepEqual(m.portal, { pushed: true });
  assert.equal(pushes()[0].body.portal_id, "85");
  assert.equal("sent_to" in pushes()[0].body, false);
});

test("a portal that refuses or never answers never fails the email's result, and is waited on only briefly", async () => {
  await reset();
  reply = () => [500, { error: "Database is down." }];
  const refused = await quiet(() => mail.customerMail(() => mail.mailSanctionApproved({ p: P, sanctionNo: "100451" }, { bp, master: null }), undefined, memoNotice("sanction", "1000", "10000004", {})));
  assert.equal(refused.sent, true);
  assert.equal(refused.portal.error, "Database is down.");
  assert.equal(refused.portal.queued, true, "kept in LAS's outbox, pushed again later");
  assert.deepEqual(readOutbox().map((i) => i.source_key), ["sanction-approved:1000-10000004"]);
  // A notice that cannot be made is an error too, never a throw.
  const broken = await quiet(() => mail.customerMail(async () => ({ to: "x@y.example", externalId: "PORTAL-84" }), undefined, () => {
    throw new Error("no deal");
  }));
  assert.deepEqual([broken.sent, broken.portal.error], [true, "no deal"]);

  reply = () => "hang";
  const started = Date.now();
  const late = await quiet(() => mail.customerMail(async () => ({ to: "x@y.example", subject: "s", externalId: "PORTAL-84" }), undefined, { type: "email", source_key: "k" }));
  assert.equal(late.sent, true);
  assert.ok(late.portal.error, JSON.stringify(late.portal));
  assert.equal(late.portal.queued, true, JSON.stringify(late.portal));
  assert.ok(Date.now() - started < 7500, `waited ${Date.now() - started} ms`);
});

test("no notice, no push: the email's result is as before; a failed email pushes nothing", async () => {
  await reset();
  const m = await mail.customerMail(async () => ({ to: "x@y.example", externalId: "PORTAL-84" }));
  assert.equal("portal" in m, false);
  const failed = await quiet(() => mail.customerMail(async () => { throw new Error("SMTP down"); }, undefined, { type: "email", source_key: "k" }));
  assert.deepEqual([failed.sent, "portal" in failed], [false, false]);
  assert.equal(pushes().length, 0);
});

/* Relay mode: the email is composed and sent in the browser; the push goes through the backend. */
test("POST /api/svc/portal-notify: a checker's, sent_by the signed-in user, only LAS's own types", async () => {
  await reset();
  assert.equal(findRoute("POST", "/api/svc/portal-notify")?.handler, services.postServicePortalNotify);
  const call = async (user, b) => {
    const r = recorder();
    await services.postServicePortalNotify({ req: Readable.from([Buffer.from(JSON.stringify(b))]), res: r, user });
    return r;
  };
  const notification = { portal_id: "84", source_key: "sanction-memo:1000-10000004", type: "memo", subject: "Sanction approved", sent_by: "someone-else" };
  await assert.rejects(call({ username: "maker", role: "maker" }, { notification }), { status: 403 });
  await assert.rejects(call({ username: "checker", role: "checker" }, { notification: { ...notification, type: "agreement" } }), { status: 400 });
  await assert.rejects(call({ username: "checker", role: "checker" }, { notification: { ...notification, portal_id: "PORTAL-84" } }), { status: 400 });
  const r = await call({ username: "checker", role: "checker" }, { notification });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json(), { result: { pushed: true, id: "comm-1" } });
  assert.equal(pushes().length, 1);
  assert.equal(pushes()[0].body.sent_by, "checker");
  reply = () => [400, { error: "doc_kind (sanction | drawdown) and doc_id go together." }];
  const refused = await call({ username: "checker", role: "checker" }, { notification });
  assert.equal(refused.status, 400);
  assert.equal(refused.json().error, "doc_kind (sanction | drawdown) and doc_id go together.");
});

test("the portal down: the notice is kept in LAS's outbox, tried again when due, and delivered once when the portal is back", async () => {
  await reset();
  reply = () => [503, { error: "Down for maintenance." }];
  const m = await quiet(() =>
    mail.customerMail(() => mail.mailSanctionApproved({ p: P, sanctionNo: "100451" }, { bp, master: null }), undefined, memoNotice("sanction", "1000", "10000004", { sanction_no: "100451" })),
  );
  assert.equal(m.sent, true, "the email and the approval stand");
  assert.equal(m.portal.queued, true);
  const [item] = readOutbox();
  assert.deepEqual([item.source_key, item.body.portal_id, item.body.subject, item.attempts], ["sanction-approved:1000-10000004", "84", "Sanction 100451 approved – Sanction Memo attached", 1]);
  // Not due yet (a minute's backoff): the timer's flush leaves it.
  assert.deepEqual(await outbox.flushOutbox(), { delivered: 0, dropped: 0, waiting: 1 });
  // Due, and the portal still down: kept, tried later.
  assert.deepEqual(await quiet(() => outbox.flushOutbox({ now: () => Date.now() + 120000 })), { delivered: 0, dropped: 0, waiting: 1 });
  assert.equal(readOutbox()[0].attempts, 2);
  // Back: delivered once, and gone from the outbox; a flush again sends nothing.
  const taken = [];
  reply = (b) => (taken.push(b.source_key), [201, { id: "comm-9" }]);
  assert.deepEqual(await quiet(() => outbox.flushOutbox({ force: true })), { delivered: 1, dropped: 0, waiting: 0 });
  assert.deepEqual(await outbox.flushOutbox({ force: true }), { delivered: 0, dropped: 0, waiting: 0 });
  assert.deepEqual(readOutbox(), []);
  assert.deepEqual(taken, ["sanction-approved:1000-10000004"]);
  assert.equal(pushes().length, 3, "refused twice, taken once");
});

test("what the outbox holds goes with the next push the portal takes; a refusal no retry can fix is not kept", async () => {
  await reset();
  const to = { to: "finance@acme.example", externalId: "PORTAL-84" };
  reply = () => [502, { error: "Bad gateway." }];
  assert.equal((await quiet(() => mail.pushPortalNotice({ ...to, subject: "First" }, { type: "email", source_key: "test:first" }))).queued, true);
  reply = () => [201, { id: "comm-2" }];
  assert.deepEqual(await mail.pushPortalNotice({ ...to, subject: "Second" }, { type: "email", source_key: "test:second" }), { pushed: true });
  await outbox.flushOutbox(); // the flush that push started, waited for
  assert.deepEqual(readOutbox(), []);
  assert.deepEqual(pushes().map((c) => c.body.source_key), ["test:first", "test:second", "test:first"]);

  reply = () => [422, { error: "subject is too long." }];
  const refused = await quiet(() => mail.pushPortalNotice({ ...to, subject: "Third" }, { type: "email", source_key: "test:third" }));
  assert.deepEqual(refused, { error: "subject is too long." });
  assert.deepEqual(readOutbox(), []);
  // 404: the portal's own "no such customer" is final; a 404 page of a portal not yet updated is retried.
  reply = () => [404, { error: "No portal customer 84." }];
  assert.deepEqual(await quiet(() => mail.pushPortalNotice({ ...to, subject: "Fourth" }, { type: "email", source_key: "test:fourth" })), { error: "No portal customer 84." });
  reply = () => [404, "<html>Not Found</html>", "text/html"];
  assert.equal((await quiet(() => mail.pushPortalNotice({ ...to, subject: "Fifth" }, { type: "email", source_key: "test:fifth" }))).queued, true);
  assert.deepEqual(readOutbox().map((i) => i.source_key), ["test:fifth"]);
});

/* Relay mode: approval-mail.mjs runs in the browser with portal-sync.mjs swapped for the browser's
   (vite.config.mjs), which asks the backend; the backend's outbox keeps what the portal did not take. */
test("relay mode: the browser's push goes through POST /api/svc/portal-notify, and the backend's outbox keeps it when the portal is down", async () => {
  await reset();
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith("/api/")) return real(url, init);
    asked.push(String(url));
    const r = recorder();
    try {
      await services.postServicePortalNotify({ req: Readable.from([Buffer.from(init.body)]), res: r, user: { username: "checker", role: "checker" } });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message }), { status: e.status || 500 });
    }
    return new Response(Buffer.concat(r.chunks), { status: r.status, headers: { "Content-Type": "application/json" } });
  };
  try {
    const { notifyPortal } = await import("../src/local-api/browser/portal-sync.js");
    const notice = { portal_id: "84", source_key: "drawdown-approved:1000-20000007", type: "memo", subject: "Drawdown 70000001 approved", doc_kind: "drawdown", doc_id: "1000-20000007", sent_by: "tab" };
    assert.deepEqual(await notifyPortal(notice), { pushed: true, id: "comm-1" });
    assert.equal(pushes()[0].body.sent_by, "checker", "the signed-in user, never the tab's word");
    reply = () => [500, { error: "Database is down." }];
    const down = await quiet(() => notifyPortal({ ...notice, source_key: "drawdown-approved:1000-20000008" }));
    assert.equal(down.queued, true);
    assert.deepEqual(readOutbox().map((i) => [i.source_key, i.body.sent_by]), [["drawdown-approved:1000-20000008", "checker"]]);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(asked, ["/api/svc/portal-notify", "/api/svc/portal-notify"]);
});

/* The PDFs emailed go to the portal with the notice (human, 2026-11-17: "the pdf and the mail
   content must reflect in the customer onboarding portal"): the very bytes, never in the approval's answer. */
test("a refund emailed to a portal customer: one notice with the email as sent and the Refund Details PDF", async () => {
  await reset();
  const refund = {
    date: "2026-11-17",
    customerNo: "700000121",
    customerName: "Acme Infra Limited",
    companyCode: "1000",
    receipts: [{ receiptNo: "R-901", receiptDate: "2026-11-10", sanctionNo: "100451", disbursementNo: "70000001", receiptAmount: 5000, keptForDues: 4000, refundAmount: 1000, balanceAfter: 0 }],
    refundAmount: 1000,
    currency: "INR",
  };
  const m = await mail.customerMail(() => mail.mailRefund({ refund }, { bp }), undefined, mail.refundNotice(refund, "checker"));
  assert.equal(m.sent, true);
  assert.deepEqual(m.portal, { pushed: true });
  assert.equal(["portalCopy", "pdfs", "attachments"].some((k) => k in m), false, "nothing of the copy in the answer");
  const { sent_at, body, attachments, ...rest } = pushes()[0].body;
  assert.match(body, /Refund of ₹1,000.00 from receipt R-901/);
  assertPdfs(attachments, [rest.attachment]);
  assert.deepEqual(rest, {
    portal_id: "84",
    source_key: "refund:1000-R-901:2026-11-17",
    type: "email",
    subject: "Refund from receipt R-901 – Refund Details attached",
    summary: "Refund of ₹1,000.00 from receipt R-901. The Refund Details are attached.",
    sent_to: "finance@acme.example",
    sanction_no: "100451",
    drawdown_no: "70000001",
    attachment: rest.attachment,
    sent_by: "checker",
  });
  assert.match(rest.attachment, /\.pdf$/);
  assert.equal(mail.refundNotice({ receipts: [] }), null, "no receipt, no notice");
});

/* The approved refund as the portal's Refund screen keeps it (2026-11-20): keyed by the refund request's id, with its record. */
const approvedRefund = {
  date: "2026-11-20",
  requestId: "RF-1A2B3C4D",
  approvedAt: "2026-11-20T09:30:00.000Z",
  customerNo: "700000121",
  customerName: "Acme Infra Limited",
  companyCode: "1000",
  receipts: [
    { documentNo: "1400000001/2026", receiptNo: "R-901", receiptDate: "2026-11-10", utrNo: "UTR1", sanctionNo: "100451", disbursementNo: "70000001", receiptAmount: 5000, keptForDues: 4000, refundAmount: 600, balanceAfter: 400 },
    { documentNo: "1400000001/2026", receiptNo: "R-902", receiptDate: "2026-11-11", utrNo: "UTR2", sanctionNo: "100451", disbursementNo: "70000001", receiptAmount: 900, keptForDues: 500, refundAmount: 400, balanceAfter: 0 },
  ],
  refundAmount: 1000,
  currency: "INR",
  refundedBy: "checker",
};

test("an approved refund is a refund notice keyed by its request id, with the record, its PDF and the email", async () => {
  await reset();
  const m = await mail.customerMail(() => mail.mailRefund({ refund: approvedRefund }, { bp }), undefined, mail.refundNotice(approvedRefund, "checker"));
  assert.equal(m.sent, true);
  assert.deepEqual(m.portal, { pushed: true });
  const { sent_at, body, attachments, refund, ...rest } = pushes()[0].body;
  assert.match(body, /Refund of ₹1,000.00 from 2 receipts/);
  assertPdfs(attachments, [rest.attachment]);
  assert.equal(rest.type, "refund");
  assert.equal(rest.source_key, "refund:1000-RF-1A2B3C4D");
  assert.equal(rest.application_ref, "RF-1A2B3C4D");
  assert.deepEqual(refund, {
    ref: "RF-1A2B3C4D",
    amount: 1000,
    currency: "INR",
    date: "2026-11-20",
    approved_at: "2026-11-20T09:30:00.000Z",
    sanction_nos: ["100451"],
    drawdown_nos: ["70000001"],
    receipts: [
      { receiptNo: "R-901", receiptDate: "2026-11-10", utrNo: "UTR1", sanctionNo: "100451", disbursementNo: "70000001", receiptAmount: 5000, keptForDues: 4000, refundAmount: 600 },
      { receiptNo: "R-902", receiptDate: "2026-11-11", utrNo: "UTR2", sanctionNo: "100451", disbursementNo: "70000001", receiptAmount: 900, keptForDues: 500, refundAmount: 400 },
    ],
  });
  assert.equal(JSON.stringify(refund).includes("1400000001"), false, "SAP's FI document never goes to the customer");
  assert.equal(JSON.stringify(refund).includes("checker"), false, "who approved never goes to the customer");
  // The same approval told again is the portal's duplicate: the key is the request's, not the day's.
  const again = mail.refundNotice({ ...approvedRefund, date: "2026-11-21" }, "checker");
  assert.equal(again.source_key, "refund:1000-RF-1A2B3C4D");
  // Another request for the same receipt on the same day is a refund of its own.
  assert.notEqual(mail.refundNotice({ ...approvedRefund, requestId: "RF-FFFF0000" }).source_key, again.source_key);
});

test("a refund whose email failed still reaches the portal, without the email's body, and the answer says it was not emailed", async () => {
  await reset();
  const copy = mail.emailCopy("<p>Refund</p>", "Refund of ₹1,000.00 from 2 receipts. The Refund Details are attached.", [
    { filename: "Refund_Details_700000121_2026-11-20.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-1.4 refund") },
  ]);
  const failed = { to: "finance@acme.example", toFromSap: false, attachment: "Refund_Details_700000121_2026-11-20.pdf", subject: "Refund from 2 receipts – Refund Details attached", partner: "700000121", externalId: "PORTAL-84", emailFailed: "SMTP down" };
  Object.defineProperty(failed, "portalCopy", { value: copy, enumerable: false });
  const m = await quiet(() => mail.customerMail(async () => failed, undefined, mail.refundNotice(approvedRefund, "checker")));
  assert.equal(m.sent, false);
  assert.match(m.error, /SMTP down/);
  assert.deepEqual(m.portal, { pushed: true });
  const body = pushes()[0].body;
  assert.equal(body.type, "refund");
  assert.equal(body.body, undefined, "the email was never sent: nothing to show as its content");
  assert.equal(body.sent_to, undefined, "and no address is claimed as emailed");
  assert.equal(body.attachments.length, 1, "the PDF still goes");
  // A failed email that is not a refund (no emailFailed) is still the plain failure, nothing pushed.
  await reset();
  const plain = await quiet(() => mail.customerMail(async () => { throw new Error("SMTP down"); }, undefined, mail.refundNotice(approvedRefund)));
  assert.equal(plain.sent, false);
  assert.equal(plain.portal, undefined);
  assert.equal(pushes().length, 0);
});

test("each invoice notice takes its own PDF; files over the portal's limits are left out, the notice still goes", () => {
  const a = { filename: "A.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-a") };
  const b = { filename: "B.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-b") };
  const logo = { filename: "las-logo.png", contentType: "image/png", content: Buffer.from("png"), cid: "las-logo" };
  const copy = mail.emailCopy("<p>x</p>", "s", [logo, a, b]);
  assert.deepEqual(copy.pdfs, [a, b], "the inline logo is no file of the notice");
  assert.deepEqual(mail.pdfsOfNotice(copy.pdfs, {}, 0, 1), [a, b], "one notice: every PDF");
  assert.deepEqual(mail.pdfsOfNotice(copy.pdfs, { attachment: "B.pdf" }, 0, 2), [b], "by name");
  assert.deepEqual(mail.pdfsOfNotice(copy.pdfs, { attachment: "other.pdf" }, 1, 2), [b], "else by place");
  assert.deepEqual(mail.pdfsOfNotice(copy.pdfs, { attachment: "other.pdf" }, 0, 3), [], "neither: none");
  assert.deepEqual(mail.portalFiles([a]), [{ file_name: "A.pdf", content_type: "application/pdf", content_base64: Buffer.from("%PDF-a").toString("base64") }]);
  const big = { ...a, content: Buffer.alloc(mail.PORTAL_FILE_MAX + 1) };
  assert.deepEqual(quietSync(() => mail.portalFiles([big])), []);
  assert.deepEqual(quietSync(() => mail.portalFiles(Array.from({ length: mail.PORTAL_FILES_MAX + 1 }, () => a))), []);
});

test("relay mode: a notice with its PDFs goes through POST /api/svc/portal-notify, beyond the default body limit", async () => {
  await reset();
  const r = recorder();
  const content_base64 = Buffer.alloc(4 * 1024 * 1024, 1).toString("base64"); // over 3 MB as JSON
  const notification = { portal_id: "84", source_key: "test:big", type: "memo", subject: "Big memo", attachments: [{ file_name: "Big.pdf", content_type: "application/pdf", content_base64 }] };
  await services.postServicePortalNotify({ req: Readable.from([Buffer.from(JSON.stringify({ notification }))]), res: r, user: { username: "checker", role: "checker" } });
  assert.equal(r.status, 200);
  assert.equal(pushes()[0].body.attachments[0].content_base64.length, content_base64.length);
});

test("a customer LAS created through its customer request: the one LasWebTP row's RequestID is its portal id; none or two rows are skipped", async () => {
  await reset();
  reply = () => [201, { id: "comm-cr" }];
  const rows = { "700000815": ["CR00000107"], "700000816": ["CR00000108", "CR00000109"] };
  const previous = setRequestIdLookup(async (bp) => rows[bp] || []);
  try {
    const cr = { to: "finance@acme.example", subject: "Drawdown approved", externalId: "", partner: "700000815" };
    assert.deepEqual(await mail.pushPortalNotice(cr, { type: "email", source_key: "test:cr" }), { pushed: true });
    assert.equal(pushes().length, 1);
    assert.equal(pushes()[0].body.portal_id, "CR00000107", "the RequestID, as a string");
    assert.equal(typeof pushes()[0].body.portal_id, "string");

    assert.deepEqual(await mail.pushPortalNotice({ ...cr, partner: "700000816" }, { type: "email", source_key: "test:two" }), { skipped: "not a portal customer" });
    assert.deepEqual(await mail.pushPortalNotice({ ...cr, partner: "700000817" }, { type: "email", source_key: "test:none" }), { skipped: "not a portal customer" });
    assert.equal(pushes().length, 1, "neither was sent");
  } finally {
    setRequestIdLookup(previous);
  }
});
