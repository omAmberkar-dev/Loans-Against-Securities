/*
 * The customer's collateral shortfall notice (human, 2026-11-03): the user's text, word for word,
 * with every placeholder filled from the monitor's figures (collateral-monitor.mjs), in the LAS
 * email look (the logo inline as cid:las-logo, a 600px card, a plain-text copy beside the HTML),
 * as approval-mail.mjs and customer-emails.mjs lay theirs out. The Initial notice, each Reminder
 * and an Escalation carry the same text with that day's figures.
 *
 *   amounts          ₹ with Indian grouping and two decimals (₹12,34,567.80)
 *   valuation date   DD-MM-YYYY
 *   company name and contact details   config/collateral-monitoring.json email: never made up
 *
 * Pure. A field missing or not a figure is never sent: shortfallEmailMissing() names each one,
 * and shortfallEmail() refuses (422) while any is.
 */
import { DomainError } from "./errors.mjs";

export const SHORTFALL_SUBJECT = "Action Required: Collateral Shortfall in Your Loan Account";

const text = (v) => String(v ?? "").trim();
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/* ₹12,34,567.80 */
export const inr = (v) => `₹${new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v))}`;
/* "2026-11-03" → "03-11-2026" */
const ddmmyyyy = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(text(iso)) ? text(iso).split("-").reverse().join("-") : "");
const figure = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0;

/* The placeholders, as the text names them. */
const FIELDS = [
  ["customerName", "Customer Name", text],
  ["customerNo", "Customer Number", text],
  ["sanctionNo", "Sanction Number", text],
  ["outstanding", "Outstanding Loan Amount", (v) => (figure(v) ? inr(v) : "")],
  ["eligibleValue", "Current Eligible Collateral Value", (v) => (figure(v) ? inr(v) : "")],
  ["shortfall", "Collateral Shortfall", (v) => (figure(v) && Number(v) > 0 ? inr(v) : "")],
  ["valuationDate", "Valuation Date", ddmmyyyy],
  ["companyName", "Company Name", text],
  ["contactDetails", "Contact Details", text],
];

/* The placeholders `d` cannot fill: [] when the notice can be sent. */
export const shortfallEmailMissing = (d) => FIELDS.filter(([k, , shown]) => !shown(d?.[k])).map(([, label]) => label);

const ACTIONS = [
  ["Pledge Additional Securities", "Provide additional eligible securities to cover the collateral shortfall."],
  ["Repay the Outstanding Amount", "Make a repayment towards your loan account to reduce the outstanding exposure and restore the required collateral coverage."],
  [
    "Authorize Sale of Pledged Securities",
    "Provide the necessary authorization for the sale of eligible pledged securities, subject to the applicable terms, conditions and approval requirements.",
  ],
];

/*
 * The notice: { subject, html, text }. `d`: { customerName, customerNo, sanctionNo, outstanding,
 * eligibleValue, shortfall (rupees), valuationDate (ISO), companyName, contactDetails }.
 */
export function shortfallEmail(d) {
  const missing = shortfallEmailMissing(d);
  if (missing.length) throw Object.assign(new DomainError(`The shortfall notice cannot be sent: ${missing.join(", ")} missing.`, 422), { missing });
  const v = Object.fromEntries(FIELDS.map(([k, , shown]) => [k, shown(d[k])]));
  const intro = [
    "We wish to inform you that, following our periodic valuation of the securities pledged against your Loans Against Securities (LAS) facility, the current market value of your pledged securities has declined. As a result, the eligible collateral value is currently insufficient to adequately cover the outstanding loan exposure in your account.",
  ];
  const details = [
    ["Customer Name", v.customerName],
    ["Customer Number", v.customerNo],
    ["Sanction Number", v.sanctionNo],
    ["Outstanding Loan Amount", v.outstanding],
    ["Current Eligible Collateral Value", v.eligibleValue],
    ["Collateral Shortfall", v.shortfall],
    ["Valuation Date", v.valuationDate],
  ];
  const ask = "To regularize your loan account and restore the required collateral coverage, we request you to take one of the following actions:";
  const after = [
    "We request you to take the necessary action within the applicable timeframe communicated under your loan agreement.",
    "Please note that continued collateral insufficiency may result in further action in accordance with the terms and conditions of your loan agreement.",
    "For assistance or clarification, please contact our LAS support team.",
  ];
  const plain = [
    `Dear ${v.customerName},`,
    "",
    ...intro,
    "",
    "Loan Account Details",
    ...details.map(([k, x]) => `${k}: ${x}`),
    "",
    "Action Required",
    ask,
    ...ACTIONS.map(([t, x], i) => `${i + 1}. ${t} — ${x}`),
    "",
    ...after.flatMap((p) => [p, ""]),
    "Regards,",
    "Loans Against Securities Team",
    v.companyName,
    v.contactDetails,
  ].join("\n");
  const cell = "padding:10px 14px;font-size:14px;";
  const rows = details
    .map(
      ([k, x], i) =>
        `      <tr><td style="${cell}width:46%;color:#6b7280;${i ? "border-top:1px solid #eef0f3;" : ""}">${esc(k)}</td><td style="${cell}font-weight:bold;color:#111827;${i ? "border-top:1px solid #eef0f3;" : ""}">${esc(x)}</td></tr>`,
    )
    .join("\n");
  const p = (x) => `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;">${esc(x)}</p>`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(SHORTFALL_SUBJECT)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2933;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;">
  <tr><td style="padding:18px 28px;border-bottom:3px solid #c8202a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="40" style="vertical-align:middle;"><img src="cid:las-logo" width="26" height="41" alt="LAS Central" style="display:block;border:0;"></td>
      <td style="vertical-align:middle;font-size:18px;font-weight:bold;color:#111827;">LAS Central</td>
      <td align="right" style="vertical-align:middle;font-size:12px;color:#6b7280;">${esc(v.valuationDate)}</td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:28px 28px 6px;">
    <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#111827;">${esc(SHORTFALL_SUBJECT)}</h1>
    ${p(`Dear ${v.customerName},`)}
    ${intro.map(p).join("\n    ")}
  </td></tr>
  <tr><td style="padding:4px 28px 8px;">
    <h2 style="margin:0 0 10px;font-size:15px;color:#111827;">Loan Account Details</h2>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e5e7eb;border-radius:6px;">
${rows}
    </table>
  </td></tr>
  <tr><td style="padding:16px 28px 4px;">
    <h2 style="margin:0 0 10px;font-size:15px;color:#111827;">Action Required</h2>
    ${p(ask)}
    <ol style="margin:0 0 16px;padding-left:22px;font-size:14px;line-height:1.6;">
${ACTIONS.map(([t, x]) => `      <li style="margin:0 0 8px;"><b>${esc(t)}</b> — ${esc(x)}</li>`).join("\n")}
    </ol>
    ${after.map(p).join("\n    ")}
    <p style="margin:0 0 24px;font-size:14px;line-height:1.6;">Regards,<br><b>Loans Against Securities Team</b><br>${esc(v.companyName)}<br>${esc(v.contactDetails).replace(/\r?\n/g, "<br>")}</p>
  </td></tr>
  <tr><td style="padding:14px 28px;background:#f9fafb;border-top:1px solid #e5e7eb;border-radius:0 0 8px 8px;font-size:11px;line-height:1.5;color:#6b7280;">
    This is an automated message from LAS Central.
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { subject: SHORTFALL_SUBJECT, html, text: plain };
}
