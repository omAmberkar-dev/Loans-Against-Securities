/*
 * Notification Center notices for the loan events that had none (2026-11-23), each WITH its own PDF so the customer finds a document
 * in the portal, not only a line of text. Found missing by the notification test cycle:
 *
 *   Sanction     Pledge Successful              pledgeSuccessfulNotice     Pledge Confirmation        (sanction-pipeline.mjs, once TPI shows every line Pledged)
 *   Refund       Initiation of Refund           refundRequestedNotice      Refund Request             (maker's request, customer's request)
 *   Refund       Payment Processed of Refund    refundPaidNotice           Refund Payment Advice      (the checker's approval went through in SAP)
 *   Prepayment   Prepayment Approved, Os Loan   prepaymentAdvice           Prepayment Advice          (portal-events.mjs, with the outstanding loan amount after it)
 *   Loan Closure Loan Closure Initiated         closureInitiatedNotice     Closure Initiation Notice  (the maker's Initiate; the final documents wait for the approval)
 *   Loan Closure Collateral Unpledged           collateralUnpledgedNotice  Collateral Release Advice  (closure-processor.mjs, once TPI shows every line Unpledged)
 *   Disbursement Payment of Loan                loanPaidNotice             Loan Payment Advice        (builder only: LAS has no payout signal to hang it on yet)
 *
 * A notice is the portal's own shape (notification_center.py POST /las/notifications): keyed so the same event told twice is the portal's
 * duplicate, with its PDF in `attachments` (the bytes the Notification Center keeps and the customer opens). It carries only what the
 * customer's own screens show: numbers, amounts, dates and security names, never a remark, a SAP user, an FI document or a checker's name.
 * Pure but for the clock: nothing here reads SAP or throws.
 */
import { noticeFileName, noticePdf } from "../../src/pages/notices/noticePdf.js";
import { closureRefOf } from "../services/portal-closure-ref.mjs";
import { portalFiles, portalSourceKey } from "./approval-mail.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const inr = (v, c = "INR") => `${c === "INR" ? "Rs." : `${c} `}${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (at) => text(at).slice(0, 10) || new Date().toISOString().slice(0, 10);
const units = (n) => (n == null || n === "" ? "-" : new Intl.NumberFormat("en-IN").format(Number(n)));

/* A notice with its PDF: the file as the portal keeps it (portalFiles: base64, within the portal's limits). */
function withPdf(notice, fileName, bytes) {
  const attachments = portalFiles([{ filename: fileName, content: bytes, contentType: "application/pdf" }]);
  return { ...notice, attachment: fileName, ...(attachments.length && { attachments }) };
}
const lines = (rows) => rows.filter(([, v]) => text(v)).map(([k, v]) => `${k}: ${v}`);

/* The securities of a facility or a closure as the customer reads them: name or class, ISIN, units. */
const securitiesOf = (list = []) =>
  list.filter((l) => l?.securityClass || l?.isin).map((l) => [text(l.name || l.securityClass), text(l.isin) || "-", units(l.quantity)]);
const SECURITY_COLUMNS = [{ label: "Security" }, { label: "ISIN" }, { label: "Quantity", align: "right" }];

/* Sanction / Pledge Successful: TPI shows every collateral line of the application Pledged. `p` is the application. */
export function pledgeSuccessfulNotice(p, by) {
  const ref = `${text(p?.companyCode)}-${unpadded(p?.sapSrNo)}`;
  if (!text(p?.companyCode) || !unpadded(p?.sapSrNo)) return null;
  const rows = securitiesOf(p.collateralLines);
  const date = day();
  const pdf = noticePdf({
    title: "Pledge Confirmation",
    customerName: p.partnerDesc,
    date,
    sections: [{ heading: "Application", rows: [["Application No.", unpadded(p.sapSrNo)], ["Company Code", p.companyCode], ["Sanction Limit", p.sanction == null ? "" : inr(p.sanction, p.currency)], ["Pledged On", date]] }],
    table: rows.length ? { heading: "Securities Pledged", columns: SECURITY_COLUMNS, rows } : undefined,
    note: "The securities above are pledged in favour of the lender through the depository. Your loan facility is created next, and you will be sent your Sanction Memo.",
  });
  const summary = `The securities pledged against your loan application ${unpadded(p.sapSrNo)} are confirmed. Your facility is created next.`;
  return withPdf(
    {
      type: "sanction",
      source_key: portalSourceKey(`pledge-successful:${ref}`),
      subject: `Pledge successful for your loan application ${unpadded(p.sapSrNo)}`,
      summary,
      body: [summary, "", ...lines([["Application No.", unpadded(p.sapSrNo)], ["Securities pledged", String(rows.length)], ["Pledged on", date]])].join("\n"),
      application_ref: ref,
      ...(unpadded(p.sanctionNo) && { sanction_no: unpadded(p.sanctionNo) }),
      sent_by: by,
    },
    noticeFileName("Pledge_Confirmation", unpadded(p.sapSrNo)),
    pdf,
  );
}

const receiptsOf = (r) => (Array.isArray(r?.lines) ? r.lines : []).map((l) => [text(l.receipt?.srNo || l.receiptId), Number(l.amount) || 0]);

/* Refund / Initiation: a refund of a receipt's excess was asked for (by the maker, or by the customer in the portal). `r` is the refund request. */
export function refundRequestedNotice(r, by) {
  if (!text(r?.id)) return null;
  const receipts = receiptsOf(r);
  const date = day(r.requestedAt);
  const pdf = noticePdf({
    title: "Refund Request",
    customerName: r.customerName,
    date,
    sections: [{ heading: "Refund Request", rows: [["Request ID", r.id], ["Requested On", date], ["Total Refund Requested", inr(r.amount)], ["Status", "With the checker for approval"]] }],
    table: receipts.length ? { heading: "Receipts", columns: [{ label: "Receipt No." }, { label: "Refund Amount", align: "right" }], rows: receipts.map(([no, amt]) => [no, inr(amt)]) } : undefined,
    note: "Your request is with the approver. You will be notified when it is decided; an approved refund is credited to your registered bank account.",
  });
  const summary = `A refund of ${inr(r.amount)} was requested (${text(r.id)}). It is with the approver.`;
  return withPdf(
    {
      type: "refund",
      source_key: portalSourceKey(`refund-requested:${text(r.companyCode)}-${r.id}`),
      subject: `Refund request ${r.id} for ${inr(r.amount)}`,
      summary,
      body: [summary, "", ...lines([["Request ID", r.id], ["Receipts", receipts.map(([n]) => n).join(", ")], ["Amount", inr(r.amount)]])].join("\n"),
      application_ref: text(r.id),
      sent_by: by,
    },
    noticeFileName("Refund_Request", r.id),
    pdf,
  );
}

/* Refund request forwarded: the maker sent it to the checker. A plain notice, no PDF and no refund record; the portal matches on application_ref (the request id). */
export function refundForwardedNotice(r, by) {
  if (!text(r?.id)) return null;
  const nos = receiptsOf(r).map(([n]) => n).filter(Boolean);
  const summary = `Your refund request ${text(r.id)} for ${inr(r.amount)}${nos.length ? ` (receipt ${nos.join(", ")})` : ""} was sent to the checker for approval.`;
  return {
    type: "refund",
    source_key: portalSourceKey(`refund-forwarded:${text(r.companyCode)}-${r.id}`),
    subject: `Refund request ${r.id} sent to the checker for approval`,
    summary,
    body: [summary, "", ...lines([["Request ID", r.id], ["Receipts", nos.join(", ")], ["Amount", inr(r.amount)]])].join("\n"),
    application_ref: text(r.id),
    sent_by: by,
  };
}

/* Refund / Payment Processed: the checker's approval went through in SAP and the refund is on its way to the customer's bank account. */
export function refundPaidNotice(r, by) {
  if (!text(r?.id)) return null;
  const receipts = receiptsOf(r);
  const date = day(r.approvedAt);
  const pdf = noticePdf({
    title: "Refund Payment Advice",
    customerName: r.customerName,
    date,
    sections: [{ heading: "Payment", rows: [["Request ID", r.id], ["Payment Date", date], ["Amount Paid", inr(r.amount)], ["Paid To", "Your registered bank account"]] }],
    table: receipts.length ? { heading: "Receipts Refunded", columns: [{ label: "Receipt No." }, { label: "Refund Amount", align: "right" }], rows: receipts.map(([no, amt]) => [no, inr(amt)]) } : undefined,
    note: "The refund has been processed. Please allow up to three working days for it to reflect in your bank account.",
  });
  const summary = `The refund of ${inr(r.amount)} (${text(r.id)}) has been processed to your registered bank account.`;
  return withPdf(
    {
      type: "refund",
      source_key: portalSourceKey(`refund-paid:${text(r.companyCode)}-${r.id}`),
      subject: `Refund ${r.id} paid: ${inr(r.amount)}`,
      summary,
      body: [summary, "", ...lines([["Request ID", r.id], ["Amount paid", inr(r.amount)], ["Payment date", date]])].join("\n"),
      application_ref: text(r.id),
      sent_by: by,
    },
    noticeFileName("Refund_Payment_Advice", r.id),
    pdf,
  );
}

/* Prepayment / Approved: the Prepayment Advice (what was paid and the loan amount still outstanding after it) for the collateral notice. */
export function prepaymentAdvice({ prepaymentNo, sanctionNo, deal, paid, outstandingAfter, customerName = "", date }) {
  const day0 = day(date);
  const bytes = noticePdf({
    title: "Prepayment Advice",
    customerName,
    date: day0,
    sections: [
      {
        heading: "Prepayment",
        rows: [
          ["Prepayment No.", prepaymentNo],
          ["Sanction No.", unpadded(sanctionNo)],
          ["Drawdown No.", unpadded(deal)],
          ["Amount Prepaid", paid == null ? "" : inr(paid)],
          ["Outstanding Loan Amount", outstandingAfter == null ? "" : inr(outstandingAfter)],
          ["Date", day0],
        ].filter(([, v]) => text(v)),
      },
    ],
    note: "The prepayment has been applied to your loan. The outstanding loan amount above is the principal that remains after it.",
  });
  return { fileName: noticeFileName("Prepayment_Advice", prepaymentNo), bytes };
}
export const attachAdvice = (notice, advice) => (notice && advice ? withPdf(notice, advice.fileName, advice.bytes) : notice);

/* Loan Closure / Initiated: the maker started the closure of the facility. The final documents wait for the approval. */
export function closureInitiatedNotice(p, closure, by) {
  const no = unpadded(p?.sanctionNo);
  if (!no || !text(closure?.closureNo)) return null;
  const { ref } = closureRefOf(closure);
  const date = day(closure.initiatedOn);
  const pdf = noticePdf({
    title: "Loan Closure Initiated",
    customerName: p.partnerDesc,
    date,
    sections: [{ heading: "Facility", rows: [["Sanction No.", no], ["Sanctioned Limit", p.sanction == null ? "" : inr(p.sanction, p.currency)], ["Closure Initiated On", date], ["Status", "With the approver"]] }],
    note: "The closure of your loan facility has been initiated. When it is approved the securities pledged against it are released, and you are sent your Loan Closure Letter and No Dues Certificate.",
  });
  const summary = `The closure of your loan facility ${no} has been initiated and is with the approver.`;
  return withPdf(
    {
      type: "closure",
      source_key: portalSourceKey(`closure-initiated:${text(closure.companyCode || p.companyCode)}-${closure.closureNo}`),
      subject: `Loan closure initiated for Facility ${no}`,
      summary,
      body: [summary, "", ...lines([["Sanction No.", no], ["Initiated on", date]])].join("\n"),
      sanction_no: no,
      application_ref: ref.slice(0, 40),
      sent_by: by,
    },
    noticeFileName("Loan_Closure_Initiated", no),
    pdf,
  );
}

/* Loan Closure / Collateral Unpledged: TPI shows every pledged line of the closing facility Unpledged. */
export function collateralUnpledgedNotice(p, closure, by) {
  const no = unpadded(p?.sanctionNo);
  if (!no || !text(closure?.closureNo)) return null;
  const { ref } = closureRefOf(closure);
  const rows = securitiesOf(closure.lines);
  const date = day();
  const pdf = noticePdf({
    title: "Collateral Release Advice",
    customerName: p.partnerDesc,
    date,
    sections: [{ heading: "Facility", rows: [["Sanction No.", no], ["Released On", date]] }],
    table: rows.length ? { heading: "Securities Unpledged", columns: SECURITY_COLUMNS, rows } : undefined,
    note: "The securities above are released from the pledge. Your Loan Closure Letter and No Dues Certificate follow once the closure is complete.",
  });
  const summary = `The securities pledged against your loan facility ${no} have been unpledged.`;
  return withPdf(
    {
      type: "closure",
      source_key: portalSourceKey(`closure-unpledged:${text(closure.companyCode || p.companyCode)}-${closure.closureNo}`),
      subject: `Collateral unpledged for Facility ${no}`,
      summary,
      body: [summary, "", ...lines([["Sanction No.", no], ["Securities unpledged", String(rows.length)], ["Released on", date]])].join("\n"),
      sanction_no: no,
      application_ref: ref.slice(0, 40),
      sent_by: by,
    },
    noticeFileName("Collateral_Release_Advice", no),
    pdf,
  );
}

/* Disbursement / Payment of Loan: the drawn amount was paid out. Builder only: LAS does not yet see the payout (Treasury pays it in SAP),
   so nothing calls this until the business names the signal (see the report). */
export function loanPaidNotice({ companyCode, srNo, dealNo, sanctionNo, amount, currency = "INR", paidOn, customerName = "" }, by) {
  if (!text(companyCode) || !unpadded(srNo)) return null;
  const date = day(paidOn);
  const pdf = noticePdf({
    title: "Loan Payment Advice",
    customerName,
    date,
    sections: [{ heading: "Payment", rows: [["Drawdown No.", unpadded(dealNo)], ["Sanction No.", unpadded(sanctionNo)], ["Amount Paid", inr(amount, currency)], ["Payment Date", date], ["Paid To", "Your registered bank account"]].filter(([, v]) => text(v)) }],
    note: "The loan amount of this drawdown has been paid to your registered bank account.",
  });
  const summary = `The loan amount of ${inr(amount, currency)} for drawdown ${unpadded(dealNo)} has been paid to your registered bank account.`;
  return withPdf(
    {
      type: "drawdown",
      source_key: portalSourceKey(`drawdown-paid:${text(companyCode)}-${unpadded(srNo)}`),
      subject: `Loan amount of ${inr(amount, currency)} paid for drawdown ${unpadded(dealNo)}`,
      summary,
      body: [summary, "", ...lines([["Drawdown No.", unpadded(dealNo)], ["Amount paid", inr(amount, currency)], ["Payment date", date]])].join("\n"),
      application_ref: `${text(companyCode)}-${unpadded(srNo)}`,
      drawdown_no: unpadded(dealNo),
      ...(unpadded(sanctionNo) && { sanction_no: unpadded(sanctionNo) }),
      sent_by: by,
    },
    noticeFileName("Loan_Payment_Advice", unpadded(dealNo) || unpadded(srNo)),
    pdf,
  );
}
