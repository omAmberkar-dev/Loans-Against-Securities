/*
 * Receipt, invoice, allocation and loan-closure notices kept in SAP the way memos are (human, 2026-12-07): a customer PDF in DMS, one
 * LasCommunication row (T033), one LasCommAttachment row per PDF (T034). This module only turns a notice into the memo object; the writer
 * is memo-notice.mjs storeMemo (not a second one).
 *
 * The notice's source_key is the row's source_key, so a repeat of the same event returns the row that is there (idempotent on
 * customer_id + source_key). A notice that already carries its PDFs (attachments, base64: the invoice and closure emails) keeps them;
 * a receipt or allocation notice has none, so its PDF is built here with noticePdf from its own text.
 *
 * A SAP failure is logged and returned, never thrown: the portal push and the email go as before (this is the "keep the existing flow"
 * rule). Only the memo emails refuse to send when SAP cannot store them.
 *
 * PORTAL_NOTICE_SAP=off (and PORTAL_MEMO_SAP=off) skips the write.
 */
import { optionalSapService } from "./customer.mjs";
import { noticeFileName, noticePdf } from "../../../src/pages/notices/noticePdf.js";
import { memoSapOn, setMailStatus, storeMemo } from "./memo-notice.mjs";

/* The notices kept in SAP: receipt, invoice, allocation, closure, refund (with its request id), a Limit Monitoring alert (key limit-alert:),
   and a prepayment (CommType collateral, key collateral-repayment:). A sale or an addition of collateral is only pushed to the portal. */
export const isStored = (n) =>
  ["receipt", "invoice", "allocation", "closure", "closure-initiated", "closure-completed", "refund"].includes(n?.type) ||
  (n?.type === "email" && text(n.source_key).startsWith("limit-alert:")) ||
  (n?.type === "collateral" && text(n.source_key).startsWith("collateral-repayment:"));
// The notices with no PDF of their own: the notice body is the email.
const NO_PDF = (n) => n.type === "email";
const text = (v) => String(v ?? "").trim();
export const noticeSapOn = () => memoSapOn() && String(process.env.PORTAL_NOTICE_SAP || "").toLowerCase() !== "off";
const LABEL = { receipt: "Receipt", invoice: "Invoice", allocation: "Allocation", closure: "Loan Closure", refund: "Refund Details", email: "Limit Alert", collateral: "Prepayment" };

const bytesOf = (b64) => Uint8Array.from(Buffer.from(String(b64 || ""), "base64"));

/* "Label: value" lines of a notice's body become the PDF's rows; the first line is its note. */
export function pdfOfNotice(n, customerName = "") {
  const lines = text(n.body).split("\n").map((l) => l.trim()).filter(Boolean);
  const rows = lines.map((l) => /^([^:]{2,40}):\s*(.+)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]);
  const note = lines.find((l) => !/^([^:]{2,40}):\s*(.+)$/.test(l)) || text(n.summary);
  const ref = text(n.source_key).split(":")[1] || n.type;
  return {
    fileName: noticeFileName(LABEL[n.type] || "Notice", ref),
    bytes: noticePdf({ title: text(n.subject) || LABEL[n.type] || "Notice", customerName, date: text(n.sent_at).slice(0, 10), sections: [{ heading: LABEL[n.type] || "Notice", rows }], note }),
  };
}

/* The memo object of a notice: its files are its own PDFs, or the one built from its text. */
export function memoOfNotice(n, { customerId, partner, customerName } = {}) {
  const files = (n.attachments || []).map((a) => ({ fileName: a.file_name, bytes: bytesOf(a.content_base64) }));
  if (!files.length && !NO_PDF(n)) files.push(pdfOfNotice(n, customerName));
  // "<type>:<company>-<number>[:<stage>]": the number may itself hold ":" and "/" (an invoice's FY:26-27/10000124), so only a receipt's stage is cut.
  const key = text(n.source_key);
  const rest = key.slice(key.indexOf(":") + 1).replace(/^[^-]*-/, "");
  const keyed = ["receipt", "invoice", "allocation", "closure", "refund"].includes(n.type); // a limit alert and a prepayment have no document number
  const docId = !keyed ? "" : n.type === "receipt" ? rest.replace(/:[^:]*$/, "") : rest;
  return {
    customerId: text(customerId),
    businessPartner: text(partner),
    sourceKey: text(n.source_key),
    commType: text(n.type),
    subject: text(n.subject),
    summary: text(n.summary),
    body: text(n.body),
    sentTo: "",
    applicationRef: text(n.application_ref),
    sanctionNo: text(n.sanction_no),
    drawdownNo: text(n.drawdown_no),
    docKind: keyed ? text(n.type) : "",
    // The document's own number: the invoice's, the receipt's (source_key "<type>:<company>-<number>[:stage]").
    docId: keyed ? docId || key : "",
    files,
    fileName: files[0]?.fileName || "",
    bytes: files[0]?.bytes,
    bodyFormat: /^\s*<(!doctype|html|body|div|table|p)[\s>]/i.test(text(n.body)) ? "html" : "text",
    sentAt: text(n.sent_at),
    sentByUser: text(n.sent_by),
    label: LABEL[n.type] || "notice",
  };
}

/* Stores one notice. Resolves storeMemo's answer, { skipped } or { error } — never throws. */
export async function storeNotice(n, ctx = {}, deps = {}) {
  if (!noticeSapOn() || !n || !isStored(n) || !text(n.source_key)) return { skipped: true };
  try {
    const stored = await storeMemo(memoOfNotice(n, ctx), deps);
    // A notice whose email went (ctx.sent) is marked so; the rest stay "none" (nothing was emailed).
    if (ctx.sent && stored.commId && !stored.existing) await setMailStatus(deps.comm || optionalSapService("lasComm"), stored.commId, "sent", deps.io);
    return stored;
  } catch (e) {
    console.error(`NOTICE_SAP_FAILED ${n.source_key}: ${e.message}`);
    return { error: e.message };
  }
}
