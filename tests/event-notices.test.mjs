import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { attachAdvice, closureInitiatedNotice, collateralUnpledgedNotice, loanPaidNotice, pledgeSuccessfulNotice, prepaymentAdvice, refundPaidNotice, refundRequestedNotice } from "../server/integrations/event-notices.mjs";
import { eventsOfCommand } from "../server/integrations/portal-events.mjs";
import { tell, tellCustomer } from "../server/integrations/portal-tell.mjs";
import { processClosure } from "../server/integrations/closure-processor.mjs";
import { noticePdf } from "../src/pages/notices/noticePdf.js";
import { CLOSURE_STATUS, STEP_STATE } from "../src/utils/closure.js";

/*
 * The Notification Center notices that had none (2026-11-23), each with its PDF: Pledge Successful, Refund requested / paid, Prepayment
 * Advice with the outstanding loan amount, Loan Closure initiated, Collateral Unpledged, Loan Payment. The notice is the portal's shape; its
 * PDF is real (a %PDF file the portal keeps); nothing a customer must not see (a remark, a user, an FI document) is in it.
 */
const P = { id: "1000/55", companyCode: "1000", sapSrNo: "0055", partner: "0000000100", partnerDesc: "Acme Ltd", sanctionNo: "0000000009", sanction: 500000, currency: "INR", collateralLines: [{ securityClass: "400117", isin: "INE040A01034", quantity: 1000 }, { securityClass: "400118", isin: "INE002A01018", quantity: 500 }] };
const REFUND = { id: "RF-1A2B3C4D", companyCode: "1000", customer: "100", customerName: "Acme Ltd", amount: 600, requestedAt: "2026-11-23T09:00:00Z", approvedAt: "2026-11-23T10:00:00Z", approvedBy: "checker-secret", lines: [{ receiptId: "R1", amount: 600, receipt: { srNo: "30000005" } }] };
const CLOSURE = { id: "1000/0000000007", closureNo: "7", companyCode: "1000", proposalId: "1000/55", initRemarks: "", lines: [{ securityClass: "400117", isin: "INE040A01034", quantity: 1000 }] };

/* The notice's one PDF as the portal receives it: its bytes. */
const pdfOf = (n) => {
  assert.equal(n.attachments?.length, 1, "one PDF rides with the notice");
  const [a] = n.attachments;
  assert.equal(a.content_type, "application/pdf");
  assert.equal(a.file_name, n.attachment);
  return Buffer.from(a.content_base64, "base64");
};
const isPdf = (bytes) => bytes.subarray(0, 5).toString() === "%PDF-" && bytes.subarray(-8).toString().includes("%%EOF");
/* The words the customer must never read in any notice. */
/* (sent_by is the notice's own convention: the portal keeps it and never shows it to the customer.) */
const clean = (n) => assert.ok(!/checker-secret|FI doc|ZinitBy/i.test(JSON.stringify({ ...n, sent_by: undefined, attachments: undefined })), "no approver, remark or FI document");

test("noticePdf builds a real one-page PDF, a long table is counted and never dropped silently", () => {
  const bytes = noticePdf({ title: "T", customerName: "C", date: "2026-11-23", sections: [{ heading: "H", rows: [["a", "b"]] }], table: { heading: "Rows", columns: [{ label: "x" }, { label: "y", align: "right" }], rows: Array.from({ length: 30 }, (_, i) => [`r${i}`, `${i}`]) }, note: "n" });
  assert.ok(isPdf(Buffer.from(bytes)));
  assert.ok(Buffer.from(bytes).toString("latin1").includes("and 16 more"), "the 16 rows past the page are counted");
});

test("Pledge Successful: a sanction notice with the securities and a Pledge Confirmation PDF, once per application", () => {
  const n = pledgeSuccessfulNotice(P, "LAS");
  assert.deepEqual([n.type, n.source_key, n.application_ref, n.attachment], ["sanction", "pledge-successful:1000-55", "1000-55", "Pledge_Confirmation_55.pdf"]);
  assert.match(n.body, /Securities pledged: 2/);
  assert.ok(isPdf(pdfOf(n)));
  clean(n);
  assert.equal(pledgeSuccessfulNotice({ ...P, sapSrNo: "" }, "LAS"), null);
});

test("Refund requested and paid: refund-type notices with no record, each its own key and PDF, keyed by the request", () => {
  const asked = refundRequestedNotice(REFUND, "maker1");
  const paid = refundPaidNotice(REFUND, "checker1");
  assert.deepEqual([asked.type, asked.source_key, asked.application_ref], ["refund", "refund-requested:1000-RF-1A2B3C4D", "RF-1A2B3C4D"]);
  assert.deepEqual([paid.type, paid.source_key, paid.application_ref], ["refund", "refund-paid:1000-RF-1A2B3C4D", "RF-1A2B3C4D"]);
  assert.ok(!("refund" in asked) && !("refund" in paid));
  assert.match(asked.summary, /Rs\.600\.00/);
  assert.ok(isPdf(pdfOf(asked)) && isPdf(pdfOf(paid)));
  clean(asked);
  clean(paid);
  assert.equal(refundRequestedNotice({}, "x"), null);
});

test("Prepayment approved: the collateral notice gains the outstanding loan amount and a Prepayment Advice PDF; initiated stays plain", () => {
  const S = { proposals: [P], requests: [{ id: "1000/77", proposalId: "1000/55", sapInstrument: { number: "700001" } }] };
  const approve = eventsOfCommand({ action: "prepaymentApprove", s: S, pre: { prepayment: { prepaymentNo: "PP-1", deal: "700001", postedAmount: 10000, outstandingAfter: 90000 } }, payload: {}, by: "checker1" });
  const [n] = approve[0].notices;
  assert.match(n.body, /Outstanding loan amount: Rs\.90,000\.00/);
  assert.equal(n.attachment, "Prepayment_Advice_PP-1.pdf");
  assert.ok(isPdf(pdfOf(n)));
  const submit = eventsOfCommand({ action: "prepaymentSubmit", s: S, pre: { prepayment: { prepaymentNo: "PP-1" } }, payload: { customer: "0000000100", sanctionNo: "0000000009", prepaymentAmount: 10000, disbursementNo: "700001" }, by: "maker1" });
  assert.ok(!submit[0].notices[0].attachments, "initiation carries no PDF");
  const none = eventsOfCommand({ action: "prepaymentApprove", s: S, pre: { prepayment: { prepaymentNo: "PP-2", deal: "700001", postedAmount: 5 } }, payload: {}, by: "c" });
  assert.doesNotMatch(none[0].notices[0].body, /Outstanding loan amount/, "an older result with no outstanding amount says nothing of it");
  assert.equal(attachAdvice(null, prepaymentAdvice({ prepaymentNo: "x" })), null);
});

test("Loan Closure initiated: told by the maker's Initiate, with the customer's request id when the remark carries it, and a PDF", () => {
  const S = { proposals: [P], closures: [] };
  const own = eventsOfCommand({ action: "closureInitiate", s: S, pre: { closureInitiated: { companyCode: "1000", closureNo: "7", sapClosureNo: "0000000007" } }, payload: { id: "1000/55" }, by: "maker1" });
  const [n] = own[0].notices;
  assert.deepEqual([n.type, n.source_key, n.application_ref, n.sanction_no], ["closure", "closure-initiated:1000-7", "CLS-1000-7", "9"]);
  assert.ok(isPdf(pdfOf(n)));
  clean(n);
  const asked = eventsOfCommand({ action: "closureInitiate", s: S, pre: { closureInitiated: { companyCode: "1000", closureNo: "7" } }, payload: { id: "1000/55", reference: "Customer request CR-ABCD1234: please" }, by: "maker1" });
  assert.equal(asked[0].notices[0].application_ref, "CR-ABCD1234");
  assert.deepEqual(eventsOfCommand({ action: "closureInitiate", s: S, pre: {}, payload: { id: "1000/55" }, by: "m" }), []);
});

test("Collateral Unpledged and Loan Payment: notices with their PDFs", () => {
  const n = collateralUnpledgedNotice(P, CLOSURE, "LAS");
  assert.deepEqual([n.type, n.source_key, n.application_ref], ["closure", "closure-unpledged:1000-7", "CLS-1000-7"]);
  assert.ok(isPdf(pdfOf(n)));
  const paid = loanPaidNotice({ companyCode: "1000", srNo: "77", dealNo: "0000700001", sanctionNo: "0000000009", amount: 100000 }, "LAS");
  assert.deepEqual([paid.type, paid.source_key, paid.drawdown_no, paid.application_ref], ["drawdown", "drawdown-paid:1000-77", "700001", "1000-77"]);
  assert.ok(isPdf(pdfOf(paid)));
  assert.equal(loanPaidNotice({}, "x"), null);
});

test("the closure steps tell the customer once, when the pledge step first reads Done", async () => {
  const told = [];
  const steps = (pledge) => ({ pledge: { status: pledge }, collateral: { status: STEP_STATE.pending }, documents: { status: STEP_STATE.pending }, cibil: { status: STEP_STATE.pending } });
  const closure = (pledge) => ({ id: "1000/0000000007", closureNo: "7", companyCode: "1000", proposalId: "1000/55", status: CLOSURE_STATUS.running, mailedAt: "", letterDocNo: "", certificateDocNo: "", lines: [], steps: steps(pledge) });
  const deps = {
    readPledging: async () => ({ records: [{ sanctionNo: "55", lines: [{ status: "03", statusDesc: "Unpledged" }] }] }),
    requestUnpledge: async () => {},
    save: async () => {},
    sell: async () => "",
    mail: async () => ({ sent: false, error: "mailbox down" }),
    store: async () => "",
    updateLine: async () => {},
    tell: async (c, p, key) => told.push([key, c.closureNo]),
  };
  // The pledge was waiting on TPI and now reads Unpledged: told once. (The documents step then stops at the mailbox, as set up here.)
  const first = await processClosure(closure(STEP_STATE.running), { ...P, sapSrNo: "55" }, deps);
  assert.equal(first.stoppedAt, "documents");
  assert.deepEqual(told, [["pledge", "7"]]);
  // A later pass finds the pledge already Done: nothing more is told.
  await processClosure(closure(STEP_STATE.done), { ...P, sapSrNo: "55" }, deps);
  assert.equal(told.length, 1);
});

test("tellCustomer sends nothing under test unless a test injects announce, and never throws", async () => {
  assert.deepEqual(await tellCustomer("100", { source_key: "k" }), { skipped: "under test" });
  assert.deepEqual(await tellCustomer("100", null), { skipped: "no notice" });
  const sent = [];
  tell.announce = async (partner, notices) => (sent.push([partner, notices.map((n) => n.source_key)]), { notices: [{ pushed: true }] });
  try {
    await tellCustomer("100", { source_key: "k1" });
    assert.deepEqual(sent, [["100", ["k1"]]]);
    tell.announce = async () => {
      throw new Error("portal down");
    };
    assert.deepEqual(await tellCustomer("100", { source_key: "k2" }), { error: "portal down" });
  } finally {
    tell.announce = null;
  }
});
