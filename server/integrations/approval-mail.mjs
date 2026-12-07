/*
 * The customer's approval notices (human, 2026-10-15): when the checker's Approve of a
 * sanction or a drawdown has gone through in SAP, the customer is emailed with the memo LAS
 * shows attached, the Sanction Memo or the Drawdown Memo, the same PDF the screens build
 * (src/modals/details/sanctionMemo.js, src/pages/loans/drawdownMemo.js). Sent through LAS's own
 * mailbox (mailer.mjs). The email is HTML in the LAS look: the logo, the approval in a short
 * table, the memo named as attached, with a plain-text copy for clients without HTML.
 *
 * The recipient is the customer's email in SAP (the business partner's address, bp-details.mjs),
 * else NOTIFY_CUSTOMER_EMAIL. An email that fails never undoes the approval: customerMail
 * returns what happened, for the approval's message.
 *
 * A customer created from the Customer Onboarding portal (PORTAL-<id> on its business partner,
 * portal-customer.mjs) also finds each communication in the portal's Notification Center (human,
 * 2026-11-16): customerMail's `notice` pushes it there once the email went (portal-sync.mjs), with
 * the email's content and, since 2026-11-17, the PDFs it carried, byte for byte (portalFiles), so the
 * portal shows the very memo, invoice or Refund Details the customer was sent. The push never fails,
 * delays or undoes the approval; its outcome is the result's `portal`.
 */
import { closureRefOf } from "../services/portal-closure-ref.mjs";
import { productOfLoanType } from "../../src/utils/productTypes.js";
import { readFileSync } from "node:fs";
import { notifyCustomerFallbackEmail } from "../config.mjs";
import { localStamp } from "../services/index.mjs";
import { mailMode, sendMail } from "./mailer.mjs";
import { readCustomerDetails } from "./sap/bp-details.mjs";
import { readAll } from "./sap/security-class.mjs";
import { notifyPortal } from "./portal-sync.mjs";
import { portalIdOfPartner } from "./portal-customer-id.mjs";
import { storeNotice } from "./sap/notice-store.mjs";
import { memoSapOn, sendWithMemo } from "./sap/memo-notice.mjs";
import { saveMemoDocumentQuietly } from "./sap/memo-documents.mjs";
import { PORTAL_LOGO_BASE64 } from "./portal-logo.mjs";
import { memoFileName, memoOf, sanctionMemoPdf } from "../../src/modals/details/sanctionMemo.js";
import { drawdownMemoFileName, drawdownMemoOf, drawdownMemoPdf, drawdownOfRequest } from "../../src/pages/loans/drawdownMemo.js";
import { invoicePdf } from "../../src/pages/collections/invoicePdf.js";
import { refundFileName, refundPdf } from "../../src/pages/collections/refundPdf.js";
import { closureDocumentModel, closureLetterFileName, closureLetterPdf, noDuesCertificatePdf, noDuesFileName } from "../../src/pages/closure/closureDocuments.js";

const LOGO = readFileSync(new URL("../../src/assets/fs-logo.png", import.meta.url));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (v, currency = "INR") =>
  `${currency === "INR" ? "₹" : `${currency} `}${new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v) || 0)}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longDate = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || "") ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : "");

/*
 * The email, HTML and text: a 600px card (tables and inline styles, as mail clients need),
 * the logo inline (cid:las-logo), the title, the greeting, what was approved as label/value
 * rows, the attached memo, the sign-off and an automated-message footer.
 */
export function approvalEmail({ title, customerName, intro, rows, table, memoName, closing, date }) {
  const kept = rows.filter(([, v]) => v !== undefined && v !== null && v !== "");
  // An optional list under the rows (human, 2026-11-17: the securities unpledged on a closure): a heading, columns, rows.
  const list = table?.rows?.length ? table : null;
  const cell = "padding:8px 12px;border-top:1px solid #eef0f3;font-size:13px;color:#111827;";
  const listHtml = list
    ? `  <tr><td style="padding:14px 28px 4px;">
    <p style="margin:0 0 8px;font-size:14px;font-weight:bold;color:#111827;">${esc(list.heading)}</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e5e7eb;">
      <tr>${list.columns.map((c, i) => `<td style="padding:8px 12px;background:#f9fafb;font-size:12px;color:#6b7280;${i === list.columns.length - 1 ? "text-align:right;" : ""}">${esc(c)}</td>`).join("")}</tr>
${list.rows.map((r) => `      <tr>${r.map((v, i) => `<td style="${cell}${i === r.length - 1 ? "text-align:right;" : ""}">${esc(v)}</td>`).join("")}</tr>`).join("\n")}
    </table>
  </td></tr>
`
    : "";
  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2933;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;">
  <tr><td style="padding:18px 28px;border-bottom:3px solid #c8202a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="40" style="vertical-align:middle;"><img src="cid:las-logo" width="26" height="41" alt="LAS Central" style="display:block;border:0;"></td>
      <td style="vertical-align:middle;font-size:18px;font-weight:bold;color:#111827;">LAS Central</td>
      <td align="right" style="vertical-align:middle;font-size:12px;color:#6b7280;">${esc(longDate(date))}</td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:28px 28px 6px;">
    <h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;color:#111827;">${esc(title)}</h1>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">Dear ${esc(customerName || "Customer")},</p>
    <p style="margin:0 0 8px;font-size:14px;line-height:1.6;">${esc(intro)}</p>
  </td></tr>
  <tr><td style="padding:8px 28px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;border:1px solid #e5e7eb;border-radius:6px;">
${kept
  .map(
    ([label, value], i) =>
      `      <tr><td style="padding:10px 14px;width:44%;color:#6b7280;${i ? "border-top:1px solid #eef0f3;" : ""}">${esc(label)}</td><td style="padding:10px 14px;font-weight:bold;color:#111827;${i ? "border-top:1px solid #eef0f3;" : ""}">${esc(value)}</td></tr>`,
  )
  .join("\n")}
    </table>
  </td></tr>
${listHtml}  <tr><td style="padding:16px 28px 4px;">
    <p style="margin:0 0 16px;padding:12px 14px;background:#f0f7f2;border-left:3px solid #1d7a3c;font-size:13px;line-height:1.5;">The ${esc(memoName)} ${/s$/.test(memoName) ? "are" : "is"} attached to this email as ${/s$/.test(memoName) ? "PDFs" : "a PDF"}.</p>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.6;">${esc(closing)}</p>
    <p style="margin:0 0 24px;font-size:14px;line-height:1.6;">Regards,<br><b>Credit Operations</b><br>LAS Central</p>
  </td></tr>
  <tr><td style="padding:14px 28px;background:#f9fafb;border-top:1px solid #e5e7eb;border-radius:0 0 8px 8px;font-size:11px;line-height:1.5;color:#6b7280;">
    This is an automated message from LAS Central. Please do not reply to this email; contact your relationship manager for any query.
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
  const text = [
    title,
    "",
    `Dear ${customerName || "Customer"},`,
    "",
    intro,
    "",
    ...kept.map(([l, v]) => `${l}: ${v}`),
    "",
    ...(list ? [list.heading, ...list.rows.map((r) => `- ${r.join(" | ")}`), ""] : []),
    `The ${memoName} ${/s$/.test(memoName) ? "are" : "is"} attached to this email as ${/s$/.test(memoName) ? "PDFs" : "a PDF"}.`,
    "",
    closing,
    "",
    "Regards,",
    "Credit Operations",
    "LAS Central",
  ].join("\n");
  return { html, text };
}

/* SAP's name for a TRM product type (ZFS_SD_TRMMASTER), else LAS's own name for a Product Type
   code (config/product-types.json: 20A Credit Line – Regular, …, human 2026-11-12), else "". */
export async function productTypeName(master, code) {
  if (!code) return "";
  const own = productOfLoanType(code)?.label || "";
  if (!master) return own;
  try {
    const rows = await readAll(master, "ProductType", `$filter=${encodeURIComponent(`ProductType eq '${String(code).replace(/'/g, "''")}'`)}`, "product type");
    return String(rows.find((r) => String(r.ProductType || "").trim() === code)?.ProductTypeName ?? "").trim() || own;
  } catch {
    return own;
  }
}

/* The customer's email in SAP, else the configured fallback. A failed read throws. Its partner and
   external id (PORTAL-<id> for a portal customer) go back with the email, for the portal's notice. */
async function recipient(bp, partner) {
  const c = await readCustomerDetails(bp, partner);
  return { email: c.email || notifyCustomerFallbackEmail, name: c.name, fromSap: !!c.email, partner: c.partner, externalId: c.externalId || "" };
}

const pdf = (bytes, filename) => ({ filename, content: Buffer.from(bytes), contentType: "application/pdf" });
const logo = { filename: "las-logo.png", content: LOGO, contentType: "image/png", cid: "las-logo" };
/* The PDFs a portal notice carries (human, 2026-11-17: "the pdf and the mail content must reflect in
   the customer onboarding portal"): the very bytes emailed, so the portal keeps the copy the customer
   was sent (a memo rebuilt later from SAP could differ: its date, a renamed product, a new address).
   Within the portal's limits (notification_center.py): a larger set goes without its files, and the
   portal still opens memos and invoices by doc_kind / doc_id, rebuilt by LAS. */
export const PORTAL_FILE_MAX = 5 * 1024 * 1024;
export const PORTAL_FILES_MAX = 10;
export const PORTAL_FILES_TOTAL_MAX = 15 * 1024 * 1024;
export function portalFiles(attachments = []) {
  const pdfs = attachments.filter((a) => a && !a.cid && a.contentType === "application/pdf" && a.content);
  const sizes = pdfs.map((a) => a.content.length);
  const total = sizes.reduce((t, n) => t + n, 0);
  if (pdfs.length > PORTAL_FILES_MAX || sizes.some((n) => n > PORTAL_FILE_MAX) || total > PORTAL_FILES_TOTAL_MAX) {
    console.error(`PORTAL_NOTIFICATION_FILES_OMITTED ${pdfs.length} PDF(s), ${total} bytes: over the portal's limits`);
    return [];
  }
  return pdfs.map((a) => ({ file_name: String(a.filename), content_type: "application/pdf", content_base64: toBase64(a.content) }));
}
/* By hand with btoa, as the browser build (relay mode) runs this too and its Buffer may not know base64. */
function toBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
/* What the portal's notice copies from the email (pushPortalNotice): its content as sent, with
   the LAS logo inline as a data: image (other cid: images are dropped), a one-line summary and its PDF
   attachments as emailed (each notice takes its own: pdfsOfNotice). Not enumerable, so it never
   rides along in an approval's answer. */
export const emailCopy = (html, summary, attachments = []) => ({
  body: String(html || "")
    .replace(/src="cid:las-logo"/g, `src="data:image/png;base64,${PORTAL_LOGO_BASE64}"`)
    .replace(/<img[^>]*src="cid:[^"]*"[^>]*>/g, ""),
  summary,
  pdfs: attachments.filter((a) => a && !a.cid && a.contentType === "application/pdf" && a.content),
});
/* The PDFs of the email that belong to one of its notices: an email of one notice gives it all of
   them; an email of several (one per invoice) gives each the file it names (`attachment`), else the
   file in its place (both lists come from postedInvoices, in the same order). */
export function pdfsOfNotice(pdfs = [], notice, index, count) {
  if (count <= 1) return pdfs;
  const named = pdfs.filter((a) => notice?.attachment && a.filename === notice.attachment);
  if (named.length) return named;
  return pdfs.length === count && pdfs[index] ? [pdfs[index]] : [];
}
const withCopy = (result, html, summary, attachments) =>
  Object.defineProperty(result, "portalCopy", { value: emailCopy(html, summary, attachments), enumerable: false });

/* A memo as SAP keeps it (sap/memo-notice.mjs): the customer's portal id, and the key memoNotice gives the portal (<kind>-approved:<cc>-<srNo>). */
async function memoOfEmail(to, m) {
  const docId = `${m.cc}-${m.srNo}`;
  return {
    customerId: memoSapOn() ? await portalIdOfPartner({ partner: to.partner, externalId: to.externalId }) : "",
    businessPartner: to.partner,
    sourceKey: `${m.kind}-approved:${docId}`,
    commType: m.kind,
    subject: m.subject,
    summary: m.summary,
    body: m.body,
    sentTo: to.toFromSap === false ? "" : to.email || "",
    applicationRef: docId,
    sanctionNo: m.sanctionNo,
    drawdownNo: m.drawdownNo,
    docKind: m.kind,
    docId,
    fileName: m.fileName,
    bytes: m.bytes,
    sentByUser: m.by,
    label: m.label,
  };
}

/* The sanction approved: its Sanction Memo with SAP's Sanction No. `p` is the application. */
export async function mailSanctionApproved({ p, sanctionNo, productName = "", by }, { bp, master }) {
  const today = localStamp().date;
  // Two independent SAP reads, side by side: the checker's Approve waits for this email.
  const [to, typeName] = await Promise.all([recipient(bp, p.partner), productTypeName(master, p.loanType)]);
  const memo = memoOf({ ...p, sanctionNo }, { productName, productTypeName: typeName, today });
  const { html, text } = approvalEmail({
    title: `Your loan sanction ${sanctionNo} is approved`,
    customerName: p.partnerDesc || to.name,
    intro: "We are pleased to inform you that your loan against securities sanction has been approved. Its details are below.",
    rows: [
      ["Sanction No.", sanctionNo],
      ["Sanction limit", money(p.sanction, p.currency || "INR")],
      ["Product", memo.productCategory],
      ["Start date", longDate(p.startDate)],
      ["End date", longDate(p.endDate)],
    ],
    memoName: "Sanction Memo",
    closing: "Drawdowns can now be requested against this sanction, subject to its terms and your available drawing power.",
    date: today,
  });
  const subject = `Sanction ${sanctionNo} approved – Sanction Memo attached`;
  const memoPdf = pdf(sanctionMemoPdf(memo), memoFileName(memo));
  const summary = `Sanction ${sanctionNo} approved: limit ${money(p.sanction, p.currency || "INR")}. The Sanction Memo is attached.`;
  // The memo is also kept in SAP as the application's document (T015, type D01): never fails the approval or holds the email.
  await saveMemoDocumentQuietly({ kind: "sanction", companyCode: p.companyCode, srNo: p.sapSrNo, fileName: memoFileName(memo), bytes: memoPdf.content, username: by });
  // The memo is in SAP before the email goes (memo-notice.mjs): a SAP failure sends nothing and throws here.
  const sent = await sendWithMemo(
    await memoOfEmail(to, { kind: "sanction", cc: p.companyCode, srNo: p.sapSrNo, label: "Sanction Memo", subject, summary, body: text, sanctionNo, fileName: memoFileName(memo), bytes: memoPdf.content, by }),
    () => sendMail({ to: to.email, subject, html, text, attachments: [logo, memoPdf] }),
  );
  return withCopy(
    { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: memoFileName(memo), subject, partner: to.partner, externalId: to.externalId },
    html,
    summary,
    [memoPdf],
  );
}

/*
 * The checker approved the application (agreement flow, human 2026-11-17): the customer gets the loan
 * agreement to sign, with how. A portal customer signs it on the portal (the notice below opens it
 * there); any other customer signs the attached copy and returns it to LAS, whose maker uploads it.
 * `offer` is sanction-agreement.mjs offerAgreement's agreementOffer; `file` its agreementFile.
 */
export async function mailAgreementOffered({ p, offer, file }, { bp }) {
  const today = localStamp().date;
  const to = await recipient(bp, p.partner);
  const portal = PORTAL_CUSTOMER.test(String(to.externalId ?? "").trim());
  const { html, text } = approvalEmail({
    title: "Your loan agreement is ready to sign",
    customerName: p.partnerDesc || to.name,
    intro: "Your loan against securities application has been approved. Please read and sign the loan agreement attached. Your securities are pledged, and your loan becomes available, once we receive the signed agreement.",
    rows: [
      ["Application", `${p.companyCode}-${String(p.sapSrNo ?? "").replace(/^0+(?=\d)/, "")}`],
      ["Sanction amount", money(p.sanction ?? p.requested, p.currency || "INR")],
      ["Start date", longDate(p.startDate)],
      ["End date", longDate(p.endDate)],
      ["Sign by", longDate(offer.expiresOn)],
    ],
    memoName: "Loan Agreement",
    closing: portal
      ? "Sign it on the customer portal: open My loans and choose Review and sign."
      : "Sign the attached agreement and return it to us; we will record it and pledge your securities.",
    date: today,
  });
  const subject = "Your loan agreement is ready to sign";
  const attachment = file ? pdf(file.bytes, file.fileName) : null;
  const sent = await sendMail({ to: to.email, subject, html, text, attachments: [logo, ...(attachment ? [attachment] : [])] });
  return withCopy(
    { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: file?.fileName || "", subject, partner: to.partner, externalId: to.externalId },
    html,
    `Your loan agreement for ${money(p.sanction ?? p.requested, p.currency || "INR")} is ready to sign, by ${longDate(offer.expiresOn)}.`,
    attachment ? [attachment] : [],
  );
}
/* The portal's notice of an offered agreement: it opens the agreement to sign (docs/CO-PROMPT-SANCTION-AGREEMENT.md). */
export const agreementNotice = (p, offer, sentBy) => ({
  type: "agreement",
  source_key: `agreement-offered:${offer.agreementId}`,
  subject: "Your loan agreement is ready to sign",
  application_ref: `${p.companyCode}-${String(p.sapSrNo ?? "").replace(/^0+(?=\d)/, "")}`,
  doc_kind: "agreement",
  doc_id: offer.agreementId,
  sent_by: sentBy,
});

/* The drawdown approved: its Drawdown Memo with SAP's deal number. `r` is the request, `p` its application. */
export async function mailDrawdownApproved({ r, p, dealNo, by }, { bp, master }) {
  const today = localStamp().date;
  const d = drawdownOfRequest({ ...r, status: "Approved", sapInstrument: { ...(r.sapInstrument || {}), number: dealNo } }, p);
  // Two independent SAP reads, side by side: the checker's Approve waits for this email.
  const [to, typeName] = await Promise.all([recipient(bp, p?.partner), productTypeName(master, d.productType)]);
  const memo = drawdownMemoOf(d, { productTypeName: typeName, today });
  const { html, text } = approvalEmail({
    title: `Your drawdown ${dealNo} is approved`,
    customerName: p?.partnerDesc || to.name,
    intro: "We are pleased to inform you that your drawdown request has been approved. Its details are below.",
    rows: [
      ["Drawdown No.", dealNo],
      ["Sanction No.", d.sanctionNo],
      ["Drawdown amount", money(d.amount, d.currency)],
      ["Start date", longDate(d.startDate)],
      ["End date", longDate(d.endDate)],
      ["Interest rate", d.rate === null || d.rate === undefined || d.rate === "" ? "" : `${Number(d.rate)}% p.a.`],
      ["Interest frequency", memo.frequency],
    ],
    memoName: "Drawdown Memo",
    closing: "Interest and repayments will follow the terms set out in the attached memo and your loan agreement.",
    date: today,
  });
  const subject = `Drawdown ${dealNo} approved – Drawdown Memo attached`;
  const memoPdf = pdf(drawdownMemoPdf(memo), drawdownMemoFileName(memo));
  const summary = `Drawdown ${dealNo} approved: ${money(d.amount, d.currency)} against Sanction ${d.sanctionNo}. The Drawdown Memo is attached.`;
  // The memo is also kept in SAP as the drawdown's document (T016, type D02): never fails the approval or holds the email.
  await saveMemoDocumentQuietly({ kind: "drawdown", companyCode: p?.companyCode, srNo: r?.sapSrNo, fileName: drawdownMemoFileName(memo), bytes: memoPdf.content, username: by });
  // The memo is in SAP before the email goes (memo-notice.mjs): a SAP failure sends nothing and throws here.
  const sent = await sendWithMemo(
    await memoOfEmail(to, { kind: "drawdown", cc: p?.companyCode, srNo: r?.sapSrNo, label: "Drawdown Memo", subject, summary, body: text, sanctionNo: d.sanctionNo, drawdownNo: dealNo, fileName: drawdownMemoFileName(memo), bytes: memoPdf.content, by }),
    () => sendMail({ to: to.email, subject, html, text, attachments: [logo, memoPdf] }),
  );
  return withCopy(
    { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: drawdownMemoFileName(memo), subject, partner: to.partner, externalId: to.externalId },
    html,
    summary,
    [memoPdf],
  );
}

/*
 * The invoices a posting made (human, 2026-10-16): TBB1 posts every unposted flow of the
 * deal due up to the date, so the posted flows are the picked ones and those also due.
 * Grouped as the Invoicing screen groups them: a due month's dues (1200, 1110, 1140, 1120)
 * are one invoice; each fee is its own, with the GST flows (1915, 1916, 1917) of its due
 * date. Money paid out is no invoice line. Each invoice's lines are the invoice PDF's, and its
 * number the one SAP gave its flows (invoice-register.mjs, ZFS_LAS_WEB_T010), "" without one.
 */
const DUE_FLOWS = new Set(["1200", "1110", "1130", "1140", "1120"]);
const GST_FLOWS = new Set(["1915", "1916", "1917"]);
export function postedInvoices(posting, deal) {
  const flows = [...(posting.picked || []), ...(posting.alsoDue || [])].filter((f) => !f.paidOut);
  const line = (f) => ({
    sanctionNo: deal?.sanctionNo || "",
    disbursementNo: posting.deal,
    paymentHead: f.flowName || f.flowType,
    dueDate: f.dueDate,
    amount: f.amount,
    rate: f.flowType === "1200" && deal?.rate != null ? deal.rate : "",
  });
  const invoices = new Map();
  for (const f of flows.filter((x) => DUE_FLOWS.has(x.flowType))) {
    const k = `D|${String(f.dueDate).slice(0, 7)}`;
    if (!invoices.has(k)) invoices.set(k, { kind: "Due", month: String(f.dueDate).slice(0, 7), invoiceNo: "", lines: [] });
    const inv = invoices.get(k);
    inv.lines.push(line(f));
    if (!inv.invoiceNo && f.invoiceNo) inv.invoiceNo = f.invoiceNo;
  }
  for (const f of flows.filter((x) => !DUE_FLOWS.has(x.flowType) && !GST_FLOWS.has(x.flowType)))
    invoices.set(`F|${f.id}`, { kind: "Fee", month: String(f.dueDate).slice(0, 7), flowType: f.flowType, flowId: f.id, dueDate: f.dueDate, invoiceNo: f.invoiceNo || "", lines: [line(f)] });
  // Each GST flow on the fee of its due date (the first such fee), else an invoice of its own.
  for (const f of flows.filter((x) => GST_FLOWS.has(x.flowType))) {
    const fee = [...invoices.values()].find((i) => i.kind === "Fee" && i.dueDate === f.dueDate);
    if (fee) fee.lines.push(line(f));
    else invoices.set(`F|${f.id}`, { kind: "Fee", month: String(f.dueDate).slice(0, 7), flowType: f.flowType, flowId: f.id, dueDate: f.dueDate, invoiceNo: f.invoiceNo || "", lines: [line(f)] });
  }
  // The deal's penal charges, calculated month by month and never posted, are lines of the dues invoice of the posting month (or the first).
  const dmy = (iso) => String(iso || "").split("-").reverse().join("-");
  const penalLines = (posting.penal?.lines || [])
    .filter((l) => Number(l.amount) > 0)
    .map((l) => ({
      sanctionNo: deal?.sanctionNo || "",
      disbursementNo: posting.deal,
      paymentHead: `Loan: Penal Charges (${dmy(l.from)} to ${dmy(l.to)}, ${l.days} ${l.days === 1 ? "day" : "days"})`,
      dueDate: l.dueDate,
      amount: l.amount,
      rate: "",
    }));
  if (penalLines.length) {
    const dues = [...invoices.values()].filter((i) => i.kind === "Due");
    const month = String(posting.dueDate || "").slice(0, 7);
    const target = dues.find((i) => i.month === month) || dues[0] || [...invoices.values()][0];
    if (target) target.lines.push(...penalLines);
  }
  return [...invoices.values()].map((i) => ({ ...i, amount: Math.round(i.lines.reduce((a, l) => a + (Number(l.amount) || 0), 0) * 100) / 100 }));
}
/* By SAP's invoice number when it has one (as the Invoicing screen names it), else customer and month. */
export const invoiceFileName = (customer, inv) =>
  `Invoice_${inv.invoiceNo || `${customer}_${inv.month}${inv.kind === "Due" ? "" : `_${inv.flowType}`}`}.pdf`.replace(/[^\w.-]+/g, "_");

/*
 * Invoices posted to Finance (TBB1 done for a deal): the customer is emailed each invoice's
 * PDF, the Invoicing screen's layout, with its address and GSTIN from SAP. `posting` is what
 * postInvoiceFlows answered; `deal` is the deal as lasDeals has it (customer, sanction, rate).
 * Each PDF carries SAP's invoice number (ZFS_LAS_WEB_T010); one without says so, as the screen does.
 */
export async function mailInvoicePosted({ posting, deal }, { bp }) {
  const today = localStamp().date;
  const c = await readCustomerDetails(bp, deal.customer);
  const to = { email: c.email || notifyCustomerFallbackEmail, fromSap: !!c.email };
  const invoices = postedInvoices(posting, deal);
  if (!invoices.length) throw new Error(`deal ${posting.deal}: SAP posted nothing to invoice.`);
  const attachments = invoices.map((inv) =>
    pdf(
      invoicePdf({ date: today, invoiceNo: inv.invoiceNo || "", currency: "INR", customer: { ...c, partner: c.partner || deal.customer, name: c.name || deal.customerName }, lines: inv.lines }),
      invoiceFileName(c.partner || deal.customer, inv),
    ),
  );
  const total = invoices.reduce((a, i) => a + i.amount, 0);
  const { html, text } = approvalEmail({
    title: invoices.length === 1 ? "Your invoice is ready" : `Your ${invoices.length} invoices are ready`,
    customerName: c.name || deal.customerName,
    intro: "Your dues have been posted and invoiced. The details are below; each invoice is attached as a PDF.",
    rows: [
      ["Sanction No.", deal.sanctionNo],
      ["Drawdown No.", posting.deal],
      ["Invoiced up to", longDate(posting.dueDate)],
      ["Invoices", String(invoices.length)],
      ["Total amount", money(total)],
    ],
    memoName: invoices.length === 1 ? "invoice" : "invoices",
    closing: "Please arrange payment by the due dates shown, through the payment channels communicated to you.",
    date: today,
  });
  const subject = `Invoice${invoices.length === 1 ? "" : "s"} for drawdown ${posting.deal} – PDF attached`;
  const sent = await sendMail({
    to: to.email,
    subject,
    html,
    text,
    attachments: [logo, ...attachments],
  });
  return withCopy(
    {
      ...sent,
      to: to.email || sent.to,
      toFromSap: to.fromSap,
      attachment: attachments.map((a) => a.filename).join(", "),
      subject,
      partner: c.partner || String(deal.customer ?? "").trim(),
      externalId: c.externalId || "",
    },
    html,
    `${invoices.length === 1 ? "Invoice" : `${invoices.length} invoices`} for drawdown ${posting.deal}: ${money(total)}. The PDF${invoices.length === 1 ? " is" : "s are"} attached.`,
    attachments,
  );
}

/* The portal's key for one communication: letters, digits and . : / | - _ only, at most 160 (its
   notification_center.py); a longer one keeps its start and a hash of the whole, so it stays one key. */
export function portalSourceKey(raw) {
  const key = String(raw ?? "").replace(/[^\w.:/|-]+/g, "_");
  if (key.length <= 160) return key;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return `${key.slice(0, 151)}-${h.toString(16).padStart(8, "0")}`;
}

/* The id the portal's GET /api/customer-portal/documents/invoice/<id> serves for an invoice
   (customer-journey.mjs invoiceId of invoiceReport.js invoiceKey): a month's dues are one invoice
   per company code, customer and month (D|cc|customer|YYYY-MM), a fee its own (F|<treasury flow
   id>: CompanyCode|deal|activity|created on|at|flow no., invoice-report.mjs treasuryFlowId). A fee
   known only by another id (a disbursement's, disbursement.mjs) has none: null. base64url by hand,
   as the browser's Buffer may not know it. */
const base64url = (s) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
export function invoiceDocId(companyCode, customer, inv) {
  const cc = String(companyCode ?? "").trim();
  if (!cc) return null;
  if (inv.kind === "Due") return base64url(`D|${cc}|${unpad(customer)}|${inv.month}`);
  const id = String(inv.flowId ?? "");
  return id.split("|").length === 6 && id.startsWith(`${cc}|`) ? base64url(`F|${id}`) : null;
}

/*
 * An invoice email's notices for the portal: one per invoice in it (each is its own document),
 * keyed invoice:<cc>-<deal>-<YYYY-MM>-<due | the fee's flow type>:<SAP's invoice number, else the
 * posting's due date>, so the same invoice told again is the portal's duplicate and a later
 * posting's invoice for the same month is a notice of its own.
 */
export function invoiceNotice({ posting, deal }, sentBy) {
  const cc = String(posting.companyCode || deal?.companyCode || "").trim();
  const customer = unpad(deal?.customer);
  const seen = new Set();
  return postedInvoices(posting, deal).map((inv) => {
    // invoice:<company code>-<SAP invoice number> (the number is the invoice's own, so a repeat is the same row); an invoice SAP gave no number keeps the long key.
    const base = inv.invoiceNo ? `invoice:${cc}-${inv.invoiceNo}` : `invoice:${cc}-${posting.deal}-${inv.month}-${inv.kind === "Due" ? "due" : inv.flowType}:${posting.dueDate}`;
    let key = portalSourceKey(base);
    for (let n = 2; seen.has(key); n++) key = portalSourceKey(`${base}-${n}`);
    seen.add(key);
    const docId = invoiceDocId(cc, customer, inv);
    const what = inv.kind === "Due" ? `Dues for ${longDate(`${inv.month}-01`).replace(/^1 /, "")}` : inv.lines[0]?.paymentHead || "Fee";
    return {
      type: "invoice",
      source_key: key,
      summary: `${what}: ${money(inv.amount)}${inv.invoiceNo ? `, Invoice No. ${inv.invoiceNo}` : ""} (drawdown ${posting.deal}).`,
      sanction_no: deal?.sanctionNo || "",
      drawdown_no: posting.deal,
      ...(docId && { doc_kind: "invoice", doc_id: docId }),
      attachment: invoiceFileName(customer, inv),
      ...(deal?.applicationRef && { application_ref: deal.applicationRef }),
      ...(sentBy && { sent_by: sentBy }),
    };
  });
}

const PORTAL_CUSTOMER = /^PORTAL-(\d+)$/;
const PORTAL_WAIT = 6000;

/*
 * The email that went, told to the portal's Notification Center when its customer is a portal one:
 * { pushed: true } | { duplicate: true } | { queued: true, error } (the portal was down: LAS's
 * outbox pushes it later, portal-outbox.mjs) | { skipped: reason } | { error }. Never throws.
 * `notice` is { type, source_key, subject?, summary?, body?, application_ref?, sanction_no?,
 * drawdown_no?, doc_kind?, doc_id?, attachment?, sent_by? }, a list of them (one email, several
 * notices: each invoice it carries), or a function of the email's result giving either; a list
 * answers { notices: [each one's outcome] }. `copy` is what the email gives every notice of it
 * (its body as sent and a summary: withCopy).
 */
export async function pushPortalNotice(mail, notice, copy = mail?.portalCopy) {
  try {
    const given = typeof notice === "function" ? await notice(mail) : notice;
    const list = [].concat(given || []).filter(Boolean);
    if (!list.length) return { skipped: "nothing to tell the portal" };
    // PORTAL-<id> on the partner, else the id of its customer request (portal-customer-id.mjs); "" skips.
    const portalId = await portalIdOfPartner({ partner: mail?.partner, externalId: mail?.externalId });
    if (!portalId) {
      console.debug(`PORTAL_NOTIFICATION_SKIPPED partner=${mail?.partner || ""}: not a portal customer`);
      return { skipped: "not a portal customer" };
    }
    const sentAt = new Date().toISOString();
    const one = async (n, i) => {
      try {
        const summary = n.summary || copy?.summary;
        // The PDFs as emailed, so the portal keeps the very copy the customer was sent.
        const files = portalFiles(pdfsOfNotice(copy?.pdfs, n, i, list.length));
        const body = Object.fromEntries(
          Object.entries({
            portal_id: portalId,
            source_key: portalSourceKey(n.source_key),
            type: n.type,
            subject: String(n.subject || mail.subject || "").slice(0, 300),
            summary: summary && String(summary).slice(0, 1000),
            body: n.body ?? copy?.body,
            // Only the customer's own address: a fallback address (SAP has none) is LAS's, not theirs.
            sent_to: mail.toFromSap === false ? "" : [].concat(mail.to || []).join(", "),
            application_ref: n.application_ref,
            sanction_no: n.sanction_no,
            drawdown_no: n.drawdown_no,
            doc_kind: n.doc_kind,
            doc_id: n.doc_id,
            refund: n.refund,
            attachment: n.attachment ?? mail.attachment,
            sent_at: sentAt,
            sent_by: n.sent_by,
            attachments: files.length ? files : undefined,
            // A refund's record for the portal's Refund screen (refundNotice): an object, sent as it is.
            refund: n.refund,
          }).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== ""),
        );
        // Invoice and closure notices are kept in SAP (T033/T034) too, with the PDFs as emailed; a SAP failure is logged, the push goes.
        await storeNotice(body, { customerId: portalId, partner: mail?.partner, sent: !mail?.emailFailed });
        let timer;
        const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer from the portal within ${PORTAL_WAIT / 1000}s`)), PORTAL_WAIT)));
        const answer = await Promise.race([notifyPortal(body), late]).finally(() => clearTimeout(timer));
        if (answer?.queued) return { queued: true, error: answer.error };
        if (answer?.skipped) return { skipped: answer.skipped };
        return answer?.duplicate ? { duplicate: true } : { pushed: true };
      } catch (e) {
        console.error(`PORTAL_NOTIFICATION_FAILED ${mail?.externalId || ""} ${n?.source_key || ""}: ${e.message}`);
        return { error: e.message };
      }
    };
    // The notices of one email side by side: an approval waits on one portal round trip at most.
    const outcomes = await Promise.all(list.map((n, i) => one(n, i)));
    return Array.isArray(given) ? { notices: outcomes } : outcomes[0];
  } catch (e) {
    console.error(`PORTAL_NOTIFICATION_FAILED ${mail?.externalId || ""}: ${e.message}`);
    return { error: e.message };
  }
}

/* A receipt's excess refunded (human, 2026-11-17): the customer told, with the Refund Details PDF.
   `refund`: refundPdf's fields (amounts in rupees). */
export async function mailRefund({ refund }, { bp }) {
  const today = localStamp().date;
  const to = await recipient(bp, refund.customerNo);
  const m = { ...refund, date: refund.date || today, customerName: refund.customerName || to.name };
  const receipts = m.receipts?.length ? m.receipts : [m];
  const several = receipts.length > 1;
  const nos = receipts.map((x) => x.receiptNo).filter(Boolean).join(", ");
  const { html, text } = approvalEmail({
    title: `Refund of ${money(m.refundAmount, m.currency || "INR")} from ${several ? `${receipts.length} receipts` : `receipt ${nos}`}`,
    customerName: m.customerName,
    intro: `The excess amount of your ${several ? "receipts" : "receipt"}, over the dues payable on your loan, is being refunded to you. Its details are below.`,
    rows: [
      [several ? "Receipt Nos." : "Receipt No.", nos],
      ...(several ? [] : [["Receipt date", longDate(receipts[0].receiptDate)]]),
      ["Sanction No.", [...new Set(receipts.map((x) => x.sanctionNo).filter(Boolean))].join(", ")],
      ["Refund amount", money(m.refundAmount, m.currency || "INR")],
      ["Refund date", longDate(m.date)],
    ],
    memoName: "Refund Details",
    closing: "The amount will be credited to the bank account registered with us. Please allow up to three working days for it to reflect.",
    date: today,
  });
  const subject = `Refund from ${several ? `${receipts.length} receipts` : `receipt ${nos}`} – Refund Details attached`;
  const details = pdf(refundPdf(m), refundFileName(m));
  // The refund is already in SAP: a mailbox that fails must not hide it from a portal customer (customerMail, emailFailed).
  let sent = {};
  let emailFailed;
  try {
    sent = await sendMail({
      to: to.email,
      subject,
      html,
      text,
      attachments: [logo, details],
    });
  } catch (e) {
    emailFailed = e.message || String(e);
  }
  return withCopy(
    {
      ...sent,
      to: to.email || sent.to,
      toFromSap: emailFailed ? false : to.fromSap,
      attachment: refundFileName(m),
      subject,
      partner: to.partner,
      externalId: to.externalId,
      ...(emailFailed && { emailFailed }),
    },
    html,
    `Refund of ${money(m.refundAmount, m.currency || "INR")} from ${several ? `${receipts.length} receipts` : `receipt ${nos}`}. The Refund Details are attached.`,
    [details],
  );
}

/* The Notification Center's notice of a refund email: keyed by the company code and the refunded
   receipts, so the same refund told again is the portal's duplicate. With the refund request's id
   (RF-xxxxxxxx, human 2026-11-20) it is the portal's type "refund": the record its Refund screen lists
   (customer_refunds.py) goes with it, so the refund and its Refund Details PDF show there and not only
   as an email. Without an id it stays a plain email notice, as before. */
export function refundNotice(refund, sentBy, requestId) {
  const receipts = refund?.receipts?.length ? refund.receipts : [refund || {}];
  const nos = receipts.map((x) => String(x.receiptNo ?? "").trim()).filter(Boolean);
  if (!nos.length) return null;
  const sanctions = [...new Set(receipts.map((x) => String(x.sanctionNo ?? "").trim()).filter(Boolean))];
  const drawdowns = [...new Set(receipts.map((x) => String(x.disbursementNo ?? "").trim()).filter(Boolean))];
  const cc = String(refund.companyCode ?? "").trim();
  // The refund request's id (RF-xxxx, refund-requests.controller.mjs): one approved refund, one notice, one portal record, whatever
  // else it shares with another refund (the same receipt part-refunded twice on a day). Without it (an older caller) the notice is
  // the plain email it was, keyed by receipts and date.
  const ref = String(refund.requestId ?? requestId ?? "").trim();
  return {
    type: ref ? "refund" : "email",
    source_key: portalSourceKey(ref ? `refund:${cc}-${ref}` : `refund:${cc}-${nos.join("-")}:${refund.date || ""}`),
    ...(sanctions.length === 1 && { sanction_no: sanctions[0] }),
    ...(drawdowns.length === 1 && { drawdown_no: drawdowns[0] }),
    ...(ref && {
      application_ref: ref,
      // The Refund screen's record (portal customer_refund): the receipts' own figures; SAP's FI document and who approved never go.
      refund: {
        ref,
        amount: refund.refundAmount,
        currency: refund.currency || "INR",
        date: refund.date,
        approved_at: refund.approvedAt || new Date().toISOString(),
        sanction_nos: sanctions,
        drawdown_nos: drawdowns,
        receipts: receipts.map((x) => ({
          receiptNo: x.receiptNo,
          receiptDate: x.receiptDate,
          utrNo: x.utrNo,
          sanctionNo: x.sanctionNo,
          disbursementNo: x.disbursementNo,
          receiptAmount: x.receiptAmount,
          keptForDues: x.keptForDues,
          refundAmount: x.refundAmount,
        })),
      },
    }),
    ...(sentBy && { sent_by: sentBy }),
  };
}

/* The two documents of a loan closure, as the maker previewed them and the checker approved them
   (src/pages/closure/closureDocuments.js, one builder for the screens and here): the model, and each
   document's name and bytes. */
export function closureDocuments(p, closure) {
  const m = closureDocumentModel(p, closure);
  return {
    model: m,
    documents: [
      { key: "letter", title: "Loan Closure Letter", name: closureLetterFileName(m), bytes: closureLetterPdf(m) },
      { key: "certificate", title: "No Dues Certificate", name: noDuesFileName(m), bytes: noDuesCertificatePdf(m) },
    ],
  };
}

/* A loan closed (human, 2026-11-17): the customer told, with the Loan Closure Letter and the No Dues
   Certificate attached. `documents` is closureDocuments(p, closure).documents. */
export async function mailClosure({ p, documents, closure }, { bp }) {
  const today = localStamp().date;
  const to = await recipient(bp, p.partner);
  const securities = closureDocumentModel(p, closure).securities;
  const units = (n) => (n == null ? "" : new Intl.NumberFormat("en-IN").format(Number(n)));
  const sanctionNo = String(p.sanctionNo ?? "").replace(/^0+(?=\d)/, "");
  const { html, text } = approvalEmail({
    title: `Your Loan Facility ${sanctionNo} Is Closed`,
    customerName: p.partnerDesc || to.name,
    intro: "Your loan against securities facility has been closed. The securities pledged against it are released to you.",
    rows: [
      ["Sanction No.", sanctionNo],
      ["Closed On", longDate(today)],
    ],
    table: { heading: "Securities Unpledged", columns: ["Security", "ISIN", "Quantity"], rows: securities.map((s) => [s.name, s.isin || "-", units(s.quantity)]) },
    memoName: "closure documents",
    closing: "The Loan Closure Letter and the No Dues Certificate are attached. Please keep them for your records.",
    date: today,
  });
  const sent = await sendMail({
    to: to.email,
    subject: `Facility ${sanctionNo} Closed – Loan Closure Letter and No Dues Certificate Attached`,
    html,
    text,
    attachments: [logo, ...documents.map((d) => pdf(d.bytes, d.name))],
  });
  // With the email's copy (its content and the two PDFs as sent), so the portal's Notification Center keeps what the customer was sent.
  return withCopy(
    { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: documents.map((d) => d.name).join(", "), subject: `Facility ${sanctionNo} Closed – Loan Closure Letter and No Dues Certificate Attached` },
    html,
    `Your loan facility ${sanctionNo} is closed. The Loan Closure Letter and the No Dues Certificate are attached.`,
    documents.map((d) => pdf(d.bytes, d.name)),
  );
}

/* The Notification Center's notice of the closure email (2026-11-23): type "closure", keyed by the closure so the same closure told again
   is the portal's duplicate, with the Loan Closure Letter and No Dues Certificate as emailed. `ref` is the id the portal's Loan Closure
   screen lists it under (portal-closure-store.mjs closureRefOf: the customer's request, else the maker's own closure). */
export function closureDocumentsNotice(p, closure, sentBy) {
  const { ref } = closureRefOf(closure);
  const sanctionNo = String(p?.sanctionNo ?? "").replace(/^0+(?=\d)/, "");
  const cc = String(closure?.companyCode ?? p?.companyCode ?? "").trim();
  if (!sanctionNo || !closure?.closureNo) return null;
  return {
    type: "closure",
    // closure:<company code>-<closure request id> (the application_ref below: the customer's request, else CLS-<cc>-<closure no.>): the id the Loan Closure screen finds it by.
    source_key: portalSourceKey(`closure:${cc}-${ref}`),
    sanction_no: sanctionNo,
    application_ref: ref.slice(0, 40),
    ...(sentBy && { sent_by: sentBy }),
  };
}

/*
 * Runs one notice for an approval that already went through: { sent, to, mode, previewUrl }
 * or { sent: false, error }. Never throws, and gives up after `ms`. With `notice` (see
 * pushPortalNotice), an email that went to a portal customer is also pushed to the portal, in
 * whichever mail mode: the outcome is the result's `portal`.
 */
export async function customerMail(send, ms = 30000, notice) {
  let m;
  try {
    let timer;
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer from the mailbox within ${ms / 1000}s`)), ms)));
    m = await Promise.race([send(), late]).finally(() => clearTimeout(timer));
    if (m.previewUrl) console.log(`CUSTOMER_MAIL_SENT to=${m.to} preview=${m.previewUrl}`);
  } catch (e) {
    console.error(`CUSTOMER_MAIL_FAILED: ${e.message}`);
    return { sent: false, error: e.message, mode: mailMode() };
  }
  // An email that failed after the approval went through (emailFailed, mailRefund): the portal is still told, without the email's
  // body (it was never sent), so the customer finds the approved record and its PDF there.
  if (m?.emailFailed) {
    console.error(`CUSTOMER_MAIL_FAILED: ${m.emailFailed}`);
    const failed = { sent: false, error: m.emailFailed, mode: mailMode() };
    if (notice !== undefined) failed.portal = await pushPortalNotice(m, notice, m.portalCopy && { ...m.portalCopy, body: undefined });
    return failed;
  }
  const result = { sent: true, ...m };
  if (notice !== undefined) result.portal = await pushPortalNotice(result, notice, m?.portalCopy);
  return result;
}

/* What happened to the email, in one sentence for the approval's result (its preview link,
   on the temporary mailbox, is the result's email.previewUrl). */
export function mailNote(m, memoName) {
  if (!m.sent) return `The customer was not emailed: ${m.error}`;
  const where = m.toFromSap ? m.to : `${m.to} (SAP has no email for this customer)`;
  if (m.mode === "temporary") return `The approval email with the ${memoName} was caught by the temporary mailbox (meant for ${where}); nothing was delivered.`;
  return `The customer was emailed the ${memoName} at ${where}.`;
}
