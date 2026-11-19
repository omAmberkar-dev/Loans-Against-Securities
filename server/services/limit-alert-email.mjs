/*
 * Limit monitoring's EOD alert e-mail (human, 2026-11-04), in the shortfall notice's style
 * (shortfall-email.mjs): the facility whose Updated Max Loan Amount stayed below its Outstanding
 * (since 2026-11-19; the Sanctioned Amount before) at three consecutive end-of-day checks, with each
 * day's figure and the Current LTV. { subject, html, text }; a field it cannot fill is refused (422),
 * never sent blank.
 *
 *   d   { customerName, customerNo, sanctionNo, facilityId, outstanding, sanctionAmount?, currentLtv?,
 *       window: [{ date, updatedMaxLoan, currentLtv? }] (the EOD days, oldest first), companyName,
 *       contactDetails }
 *
 * `actions` (human, 2026-11-11): [{ label, url }], the report's three options as links into LAS
 * (Do Prepayment, Pledge Extra Collateral, Authority to Sell), shown as buttons; none, none shown.
 *
 * `sameDay` (human, 2026-11-11: "as soon as the user executes the Limit Report, trigger the email
 * for that day"): the report run's own alert, one day's figure, worded for that day.
 */
import { DomainError } from "./errors.mjs";
import { inr } from "./shortfall-email.mjs";

const text = (v) => String(v ?? "").trim();
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const figure = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0;
const isoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(text(v));
/* "2026-11-02" → "Monday 02-11-2026": each day is named, as the alert's days are not always Mon–Wed. */
export const dayLabel = (iso) =>
  `${new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })} ${iso.split("-").reverse().join("-")}`;

/* How many EOD days the alert stands on: the report run's 1; an EOD alert's own consecutiveDays,
   as configured when it was raised (human, 2026-11-11: 1 for testing), else the original 3. */
const daysOf = (d) => (d.sameDay ? 1 : Math.max(1, Math.floor(Number(d.consecutiveDays)) || 3));
const WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const count = (n) => WORDS[n] || String(n);

export const limitAlertSubject = (facilityId) => `Action Required: Collateral Value Monitoring Alert – Facility ${text(facilityId)}`;

/* What `d` cannot fill: [] when the alert can be sent. */
export function limitAlertMissing(d = {}) {
  const missing = [];
  if (!text(d.customerName)) missing.push("Customer Name");
  if (!text(d.sanctionNo)) missing.push("Sanction Number");
  if (!text(d.facilityId)) missing.push("Facility ID");
  // The rule's figure since 2026-11-19: the Outstanding against the Updated Max Loan Amount.
  if (!figure(d.outstanding)) missing.push("Outstanding Amount");
  const w = Array.isArray(d.window) ? d.window : [];
  const days = daysOf(d);
  if (w.length < days || w.some((x) => !isoDate(x.date) || !figure(x.updatedMaxLoan)))
    missing.push(d.sameDay ? "today's Updated Max Loan Amount" : days === 1 ? "the EOD Updated Max Loan Amount" : `the ${count(days)} EOD Updated Max Loan Amounts`);
  if (!text(d.companyName)) missing.push("Company Name");
  if (!text(d.contactDetails)) missing.push("Contact Details");
  return missing;
}

export function limitAlertEmail(d) {
  const missing = limitAlertMissing(d);
  if (missing.length) throw Object.assign(new DomainError(`The limit monitoring alert cannot be sent: ${missing.join(", ")} missing.`, 422), { missing });
  const subject = limitAlertSubject(d.facilityId);
  const intro = d.sameDay
    ? `This is to notify you that, as of the Limit Monitoring Report run on ${d.window[d.window.length - 1].date.split("-").reverse().join("-")}, the outstanding balance on your facility is above the updated maximum loan amount its pledged securities support.`
    : daysOf(d) === 1
      ? `This is to notify you that the outstanding balance on your facility was above the updated maximum loan amount at the End-of-Day monitoring cycle of ${d.window[d.window.length - 1].date.split("-").reverse().join("-")}.`
      : `This is to notify you that the outstanding balance on your facility has remained above the updated maximum loan amount for ${count(daysOf(d))} consecutive End-of-Day monitoring cycles.`;
  const last = d.window[d.window.length - 1];
  const ltv = Number.isFinite(Number(d.currentLtv ?? last.currentLtv)) && (d.currentLtv ?? last.currentLtv) !== null ? Number(d.currentLtv ?? last.currentLtv) : null;
  const details = [
    ["Customer Name", text(d.customerName)],
    ...(text(d.customerNo) ? [["Customer Number", text(d.customerNo)]] : []),
    ["Sanction Number", text(d.sanctionNo)],
    ["Facility ID", text(d.facilityId)],
    ...(figure(d.sanctionAmount) ? [["Sanctioned Amount", inr(d.sanctionAmount)]] : []),
    ["Outstanding Amount", inr(d.outstanding)],
    ...(ltv !== null ? [["Current LTV", `${ltv.toFixed(2)}%`]] : []),
    ...d.window.map((x) => [`${dayLabel(x.date)} ${d.sameDay ? "" : "EOD "}Updated Max Loan Amount`, inr(x.updatedMaxLoan)]),
  ];
  const ask = "Please review the collateral coverage and take the necessary corrective action in accordance with the applicable process.";
  const actions = (Array.isArray(d.actions) ? d.actions : []).filter((a) => text(a?.label) && /^https?:\/\//.test(text(a?.url)));
  const plain = [
    `Dear ${text(d.customerName)},`,
    "",
    intro,
    "",
    "Facility Details",
    ...details.map(([k, x]) => `${k}: ${x}`),
    "",
    ask,
    ...(actions.length ? ["", "Take action:", ...actions.map((a) => `${text(a.label)}: ${text(a.url)}`)] : []),
    "",
    "Regards,",
    "LAS Monitoring System",
    text(d.companyName),
    text(d.contactDetails),
  ].join("\n");
  const cell = "padding:10px 14px;font-size:14px;";
  const rows = details
    .map(
      ([k, x], i) =>
        `      <tr><td style="${cell}width:52%;color:#6b7280;${i ? "border-top:1px solid #eef0f3;" : ""}">${esc(k)}</td><td style="${cell}font-weight:bold;color:#111827;${i ? "border-top:1px solid #eef0f3;" : ""}">${esc(x)}</td></tr>`,
    )
    .join("\n");
  const p = (x) => `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;">${esc(x)}</p>`;
  const lastDay = last.date.split("-").reverse().join("-");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2933;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;">
  <tr><td style="padding:18px 28px;border-bottom:3px solid #c8202a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="40" style="vertical-align:middle;"><img src="cid:las-logo" width="26" height="41" alt="LAS Central" style="display:block;border:0;"></td>
      <td style="vertical-align:middle;font-size:18px;font-weight:bold;color:#111827;">LAS Central</td>
      <td align="right" style="vertical-align:middle;font-size:12px;color:#6b7280;">${esc(lastDay)}</td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:28px 28px 6px;">
    <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#111827;">${esc(subject)}</h1>
    ${p(`Dear ${text(d.customerName)},`)}
    ${p(intro)}
  </td></tr>
  <tr><td style="padding:4px 28px 8px;">
    <h2 style="margin:0 0 10px;font-size:15px;color:#111827;">Facility Details</h2>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e5e7eb;border-radius:6px;">
${rows}
    </table>
  </td></tr>
  <tr><td style="padding:16px 28px 4px;">
    ${p(ask)}${
      actions.length
        ? `
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;"><tr>
${actions
  .map(
    (a) =>
      `      <td style="padding:0 8px 8px 0;"><a href="${esc(text(a.url))}" style="display:inline-block;padding:10px 16px;background:#1f4fd1;color:#ffffff;font-size:13px;font-weight:bold;text-decoration:none;border-radius:6px;">${esc(text(a.label))}</a></td>`,
  )
  .join("\n")}
    </tr></table>`
        : ""
    }
    <p style="margin:0 0 24px;font-size:14px;line-height:1.6;">Regards,<br><b>LAS Monitoring System</b><br>${esc(text(d.companyName))}<br>${esc(text(d.contactDetails)).replace(/\r?\n/g, "<br>")}</p>
  </td></tr>
  <tr><td style="padding:14px 28px;background:#f9fafb;border-top:1px solid #e5e7eb;border-radius:0 0 8px 8px;font-size:11px;line-height:1.5;color:#6b7280;">
    This is an automated message from LAS Central.
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { subject, html, text: plain };
}
