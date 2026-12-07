import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { notifyCustomerFallbackEmail } from "../server/config.mjs";
import { approvalEmail, customerMail, mailDrawdownApproved, mailInvoicePosted, mailNote, mailSanctionApproved, postedInvoices } from "../server/integrations/approval-mail.mjs";

/*
 * The customer's approval emails (human, 2026-10-15): sanction and drawdown approved, the
 * memo LAS shows attached, in LAS's look (logo, details table). MAIL_TRANSPORT=json: nothing
 * is sent anywhere; nodemailer hands the message back.
 */
process.env.MAIL_TRANSPORT = "json";
// The memo's SAP write (sap/memo-notice.mjs) is off here: the fake SAP has no lasComm service. tests/memo-notice.test.mjs covers it.
process.env.PORTAL_MEMO_SAP = "off";
process.env.MEMO_DOCS = "off";

const APP = {
  id: "9990/10000099",
  sapSrNo: "10000099",
  companyCode: "9990",
  partner: "0700000607",
  partnerDesc: "Grand Meridian International Capital",
  productId: "LAS01",
  loanType: "LAS",
  sanction: 1000000,
  currency: "INR",
  startDate: "2026-10-15",
  endDate: "2027-10-14",
  penalCharges: 2,
};
const DRAWDOWN = {
  id: "9990/20000099",
  type: "Drawdown",
  proposalId: APP.id,
  amount: 250000,
  status: "Pending",
  sapSrNo: "20000099",
  terms: { startDate: "2026-10-16", endDate: "2027-04-15", productType: "23A", interestCategory: "Fixed", rate: 9.25, frequency: "Quarterly", interestCalc: "ACT/365", monthEnd: "No" },
};
const bpRow = (emails) => ({
  status: 200,
  body: {
    d: {
      BusinessPartner: "700000607",
      BusinessPartnerFullName: "Grand Meridian International Capital",
      to_BusinessPartnerAddress: { results: [{ CityName: "Mumbai", Region: "13", Country: "IN", to_EmailAddress: { results: emails } }] },
      to_BusinessPartnerTax: { results: [] },
    },
  },
});
async function sap(emails = [{ EmailAddress: "treasury@gmic.example", IsDefaultEmailAddress: true }]) {
  const fake = await startFakeSap({
    sets: {
      "A_BusinessPartner('0700000607')": bpRow(emails),
      ProductType: (url) => {
        const code = /ProductType eq '(\w+)'/.exec(url.searchParams.get("$filter") || "")?.[1];
        const names = { LAS: "Facility - Loan Against Sec", "23A": "Loan Txn: LAS" };
        return { status: 200, body: { value: names[code] ? [{ ProductType: code, ProductTypeName: names[code] }] : [] } };
      },
    },
  });
  const service = (key) => ({ ...fake.service, key: `${key}-${Math.random()}` });
  return { fake, bp: service("bp"), master: service("master") };
}
/* An attachment as nodemailer's JSON transport gives it: content base64. */
const attachment = (message, name) => {
  const a = message.attachments.find((x) => x.filename === name);
  return a && { ...a, bytes: Buffer.from(a.content, a.encoding === "base64" ? "base64" : "utf8") };
};
const pdfText = (bytes) => [...bytes.toString("latin1").matchAll(/\((.*?)\) Tj/g)].map((m) => m[1]);

test("the email: LAS's logo inline, the title, the details table, the attached memo named; values escaped; a text copy", () => {
  const { html, text } = approvalEmail({
    title: "Your loan sanction 100999 is approved",
    customerName: "Smith & Sons <Ltd>",
    intro: "We are pleased to inform you.",
    rows: [
      ["Sanction No.", "100999"],
      ["Empty", ""],
    ],
    memoName: "Sanction Memo",
    closing: "Drawdowns can now be requested.",
    date: "2026-10-15",
  });
  assert.match(html, /<img src="cid:las-logo"/);
  assert.match(html, /Your loan sanction 100999 is approved/);
  assert.match(html, /Dear Smith &amp; Sons &lt;Ltd&gt;,/);
  assert.match(html, /Sanction No\.<\/td><td[^>]*>100999<\/td>/);
  assert.doesNotMatch(html, /Empty/);
  assert.match(html, /The Sanction Memo is attached to this email as a PDF\./);
  assert.match(html, /15 Oct 2026/);
  assert.match(text, /Sanction No\.: 100999\n/);
  assert.match(text, /Regards,\nCredit Operations\nLAS Central/);
});

test("sanction approved: to the customer's email in SAP, with its Sanction Memo (SAP's Sanction No) and the logo", async () => {
  const { fake, bp, master } = await sap();
  try {
    const m = await mailSanctionApproved({ p: APP, sanctionNo: "100999", productName: "Credit Line · Regular" }, { bp, master });
    assert.deepEqual([m.mode, m.to, m.toFromSap, m.attachment], ["json", "treasury@gmic.example", true, "Sanction_Memo_100999.pdf"]);
    const msg = m.message;
    assert.equal(msg.subject, "Sanction 100999 approved – Sanction Memo attached");
    assert.deepEqual(msg.to.map((t) => t.address), ["treasury@gmic.example"]);
    assert.match(msg.html, /Your loan sanction 100999 is approved/);
    assert.match(msg.html, /₹10,00,000\.00/);
    assert.equal(attachment(msg, "las-logo.png").cid, "las-logo");
    const pdf = attachment(msg, "Sanction_Memo_100999.pdf");
    assert.equal(pdf.contentType, "application/pdf");
    const shown = pdfText(pdf.bytes);
    assert.ok(shown.includes("100999 - Grand Meridian International Capital"));
    assert.ok(shown.includes("LAS - Facility - Loan Against Sec"));
  } finally {
    await fake.close();
  }
});

test("drawdown approved: its Drawdown Memo with SAP's deal number; no email in SAP goes to the configured address", async () => {
  const { fake, bp, master } = await sap([]);
  try {
    const m = await mailDrawdownApproved({ r: DRAWDOWN, p: { ...APP, sanctionNo: "100999" }, dealNo: "70000099" }, { bp, master });
    assert.deepEqual([m.to, m.toFromSap, m.attachment], [notifyCustomerFallbackEmail, false, "Drawdown_Memo_70000099.pdf"]);
    assert.equal(m.message.subject, "Drawdown 70000099 approved – Drawdown Memo attached");
    assert.match(m.message.html, /Your drawdown 70000099 is approved/);
    assert.match(m.message.html, /9\.25% p\.a\./);
    const shown = pdfText(attachment(m.message, "Drawdown_Memo_70000099.pdf").bytes);
    assert.ok(shown.some((v) => v.startsWith("70000099")), shown.join(" | "));
    assert.ok(shown.includes("23A - Loan Txn: LAS"));
    assert.match(mailNote({ sent: true, ...m }, "Drawdown Memo"), /SAP has no email for this customer/);
  } finally {
    await fake.close();
  }
});

test("an email that fails never undoes the approval: it is reported, and the temporary mailbox is said to deliver nothing", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const failed = await customerMail(async () => {
      throw new Error("SAP has no business partner 700000607.");
    });
    assert.deepEqual([failed.sent, failed.error], [false, "SAP has no business partner 700000607."]);
    assert.equal(mailNote(failed, "Sanction Memo"), "The customer was not emailed: SAP has no business partner 700000607.");
    const slow = await customerMail(() => new Promise(() => {}), 50);
    assert.match(slow.error, /no answer from the mailbox within 0\.05s/);
  } finally {
    console.error = quiet;
  }
  const temp = { sent: true, mode: "temporary", to: "x@y.example", toFromSap: true, previewUrl: "https://ethereal.email/message/abc" };
  assert.equal(mailNote(temp, "Sanction Memo"), "The approval email with the Sanction Memo was caught by the temporary mailbox (meant for x@y.example); nothing was delivered.");
  assert.equal(mailNote({ ...temp, mode: "smtp" }, "Sanction Memo"), "The customer was emailed the Sanction Memo at x@y.example.");
});

/* What postInvoiceFlows answers for a real posting of deal 70000099 up to 30 Nov. */
const POSTING = {
  companyCode: "9990",
  deal: "70000099",
  dueDate: "2026-11-30",
  testRun: false,
  picked: [
    { id: "i-oct", flowType: "1200", flowName: "Loan: Interest Due", dueDate: "2026-10-31", amount: 1200.5 },
    { id: "fee", flowType: "1901", flowName: "Loan: Processing Fees", dueDate: "2026-10-20", amount: 1000 },
    { id: "cgst", flowType: "1916", flowName: "CGST", dueDate: "2026-10-20", amount: 90 },
    { id: "sgst", flowType: "1917", flowName: "SGST", dueDate: "2026-10-20", amount: 90 },
  ],
  // TBB1 posts these too: due by the date, not picked.
  alsoDue: [
    { id: "i-nov", flowType: "1200", flowName: "Loan: Interest Due", dueDate: "2026-11-30", amount: 1300 },
    { id: "out", flowType: "1100", flowName: "Disbursement", dueDate: "2026-10-01", amount: 100000, paidOut: true },
  ],
  documents: [{ accountingDocument: "100000123", fiscalYear: "2026" }],
};
const DEAL = { deal: "70000099", sanctionNo: "100999", customer: "700000607", customerName: "Grand Meridian International Capital", rate: 9.25 };

test("posted invoices: a due month's dues together, each fee with its GST, nothing for money paid out", () => {
  const inv = postedInvoices(POSTING, DEAL);
  assert.deepEqual(
    inv.map((i) => [i.kind, i.month, i.lines.map((l) => l.paymentHead), i.amount]),
    [
      ["Due", "2026-10", ["Loan: Interest Due"], 1200.5],
      ["Due", "2026-11", ["Loan: Interest Due"], 1300],
      ["Fee", "2026-10", ["Loan: Processing Fees", "CGST", "SGST"], 1180],
    ],
  );
  assert.deepEqual([inv[0].lines[0].sanctionNo, inv[0].lines[0].disbursementNo, inv[0].lines[0].rate, inv[2].lines[0].rate], ["100999", "70000099", 9.25, ""]);
});

test("invoice posted: the customer is emailed every invoice's PDF, to its email in SAP", async () => {
  const { fake, bp } = await sap();
  try {
    const m = await mailInvoicePosted({ posting: POSTING, deal: DEAL }, { bp });
    assert.equal(m.to, "treasury@gmic.example");
    assert.equal(m.message.subject, "Invoices for drawdown 70000099 – PDF attached");
    assert.match(m.message.html, /Your 3 invoices are ready/);
    assert.match(m.message.html, /The invoices are attached to this email as PDFs\./);
    assert.match(m.message.html, /₹3,680\.50/);
    const pdfs = m.message.attachments.filter((a) => a.contentType === "application/pdf").map((a) => a.filename);
    assert.deepEqual(pdfs, ["Invoice_700000607_2026-10.pdf", "Invoice_700000607_2026-11.pdf", "Invoice_700000607_2026-10_1901.pdf"]);
    const fee = pdfText(attachment(m.message, "Invoice_700000607_2026-10_1901.pdf").bytes);
    assert.ok(fee.includes("Loan: Processing Fees") && fee.includes("CGST") && fee.includes("Not issued by SAP yet"), fee.join(" | "));
    assert.ok(fee.includes("1,180.00"));
  } finally {
    await fake.close();
  }
});
