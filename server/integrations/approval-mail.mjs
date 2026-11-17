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
 */
import { productOfLoanType } from "../../src/utils/productTypes.js";
import { readFileSync } from "node:fs";
import { notifyCustomerFallbackEmail } from "../config.mjs";
import { localStamp } from "../services/index.mjs";
import { mailMode, sendMail } from "./mailer.mjs";
import { readCustomerDetails } from "./sap/bp-details.mjs";
import { readAll } from "./sap/security-class.mjs";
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

/* The customer's email in SAP, else the configured fallback. A failed read throws. */
async function recipient(bp, partner) {
  const c = await readCustomerDetails(bp, partner);
  return { email: c.email || notifyCustomerFallbackEmail, name: c.name, fromSap: !!c.email };
}

const pdf = (bytes, filename) => ({ filename, content: Buffer.from(bytes), contentType: "application/pdf" });
const logo = { filename: "las-logo.png", content: LOGO, contentType: "image/png", cid: "las-logo" };

/* The sanction approved: its Sanction Memo with SAP's Sanction No. `p` is the application. */
export async function mailSanctionApproved({ p, sanctionNo, productName = "" }, { bp, master }) {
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
  const sent = await sendMail({
    to: to.email,
    subject: `Sanction ${sanctionNo} approved – Sanction Memo attached`,
    html,
    text,
    attachments: [logo, pdf(sanctionMemoPdf(memo), memoFileName(memo))],
  });
  return { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: memoFileName(memo) };
}

/* The drawdown approved: its Drawdown Memo with SAP's deal number. `r` is the request, `p` its application. */
export async function mailDrawdownApproved({ r, p, dealNo }, { bp, master }) {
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
  const sent = await sendMail({
    to: to.email,
    subject: `Drawdown ${dealNo} approved – Drawdown Memo attached`,
    html,
    text,
    attachments: [logo, pdf(drawdownMemoPdf(memo), drawdownMemoFileName(memo))],
  });
  return { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: drawdownMemoFileName(memo) };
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
    invoices.set(`F|${f.id}`, { kind: "Fee", month: String(f.dueDate).slice(0, 7), flowType: f.flowType, dueDate: f.dueDate, invoiceNo: f.invoiceNo || "", lines: [line(f)] });
  // Each GST flow on the fee of its due date (the first such fee), else an invoice of its own.
  for (const f of flows.filter((x) => GST_FLOWS.has(x.flowType))) {
    const fee = [...invoices.values()].find((i) => i.kind === "Fee" && i.dueDate === f.dueDate);
    if (fee) fee.lines.push(line(f));
    else invoices.set(`F|${f.id}`, { kind: "Fee", month: String(f.dueDate).slice(0, 7), flowType: f.flowType, dueDate: f.dueDate, invoiceNo: f.invoiceNo || "", lines: [line(f)] });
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
  const sent = await sendMail({
    to: to.email,
    subject: `Invoice${invoices.length === 1 ? "" : "s"} for drawdown ${posting.deal} – PDF attached`,
    html,
    text,
    attachments: [logo, ...attachments],
  });
  return { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: attachments.map((a) => a.filename).join(", ") };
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
  const sent = await sendMail({
    to: to.email,
    subject: `Refund from ${several ? `${receipts.length} receipts` : `receipt ${nos}`} – Refund Details attached`,
    html,
    text,
    attachments: [logo, pdf(refundPdf(m), refundFileName(m))],
  });
  return { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: refundFileName(m) };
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
  return { ...sent, to: to.email || sent.to, toFromSap: to.fromSap, attachment: documents.map((d) => d.name).join(", ") };
}

/*
 * Runs one notice for an approval that already went through: { sent, to, mode, previewUrl }
 * or { sent: false, error }. Never throws, and gives up after `ms`.
 */
export async function customerMail(send, ms = 30000) {
  try {
    let timer;
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer from the mailbox within ${ms / 1000}s`)), ms)));
    const m = await Promise.race([send(), late]).finally(() => clearTimeout(timer));
    if (m.previewUrl) console.log(`CUSTOMER_MAIL_SENT to=${m.to} preview=${m.previewUrl}`);
    return { sent: true, ...m };
  } catch (e) {
    console.error(`CUSTOMER_MAIL_FAILED: ${e.message}`);
    return { sent: false, error: e.message, mode: mailMode() };
  }
}

/* What happened to the email, in one sentence for the approval's result (its preview link,
   on the temporary mailbox, is the result's email.previewUrl). */
export function mailNote(m, memoName) {
  if (!m.sent) return `The customer was not emailed: ${m.error}`;
  const where = m.toFromSap ? m.to : `${m.to} (SAP has no email for this customer)`;
  if (m.mode === "temporary") return `The approval email with the ${memoName} was caught by the temporary mailbox (meant for ${where}); nothing was delivered.`;
  return `The customer was emailed the ${memoName} at ${where}.`;
}
