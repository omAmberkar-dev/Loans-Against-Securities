/*
 * LAS's own Customer Creation emails (human, 2026-10-19), in the layout of the LAS approval
 * email: the Fourth Signal mark and "LAS Central" with the date, a red rule, a heading, the
 * greeting, a details table and a green note. Two events, each with a version for the customer,
 * the maker and the checker:
 *
 *   submitted   the maker sent the request to the checker for approval
 *   approved    the checker approved it and the customer was created in SAP
 *   rejected    the checker rejected it (the customer and the maker; 2026-11-17)
 *
 * and, in the same layout, the email-verification code (verificationCodeEmail, 2026-11-17), so every
 * customer-facing email LAS sends looks and reads the same.
 *
 * Pure: customerEmail() returns { subject, html, text }; integrations/mailer.mjs sends it, with
 * the logo attached inline as cid:las-logo.
 */
export const LOGO_CID = "las-logo";

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const dateOf = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/* What each email says. `d`: the request's details (see customerEmail). */
const CONTENT = {
  submitted: {
    customer: (d) => ({
      subject: `Your customer onboarding request ${d.requestId} has been received`,
      title: "Your customer onboarding request has been received",
      greeting: d.customerName,
      body: "Thank you for choosing us. Your customer onboarding request has been submitted and is now being reviewed by our team. We will write to you again as soon as it has been approved.",
      note: "No action is needed from you at this stage.",
    }),
    maker: (d) => ({
      subject: `Customer request ${d.requestId} sent for approval: ${d.customerName}`,
      title: `Customer request ${d.requestId} sent for approval`,
      greeting: d.makerName,
      body: "The customer onboarding request below has been sent to the checker for approval.",
      note: "You will be emailed when the checker has approved it and the customer has been created.",
    }),
    checker: (d) => ({
      subject: `Action required: customer request ${d.requestId} awaits your approval`,
      title: `Customer request ${d.requestId} awaits your approval`,
      greeting: "Checker",
      body: `A new customer onboarding request has been submitted by ${d.makerName} and needs your review.`,
      note: "Review the request in LAS Central under Customer onboarding, then approve, return or reject it.",
      action: d.reviewUrl && { label: "Review request", url: d.reviewUrl },
    }),
  },
  approved: {
    customer: (d) => ({
      subject: `Your customer account has been created: ${d.customerName}`,
      title: "Your customer account has been created",
      greeting: d.customerName,
      body: "We are pleased to inform you that your customer onboarding is complete and your customer account has been created. Its details are below.",
      note: "Our team will be in touch about the next steps for your loan against securities facility.",
    }),
    maker: (d) => ({
      subject: `Customer created successfully: ${d.customerName}`,
      title: "Customer created successfully",
      greeting: d.makerName,
      body: `The customer onboarding request you submitted has been approved by ${d.checkerName}, and the customer has been created in SAP.`,
      note: "The customer has been emailed that their account has been created.",
    }),
    checker: (d) => ({
      subject: `Customer created successfully: ${d.customerName}`,
      title: "Customer created successfully",
      greeting: d.checkerName,
      body: "You approved the customer onboarding request below, and the customer has been created in SAP.",
      note: "The customer and the maker have been emailed.",
    }),
  },
  /* The checker rejected the request (2026-11-17: LAS's own template in place of the shared
     service's vendor_registration_rejected, so the customer reads customer wording). */
  rejected: {
    customer: (d) => ({
      subject: `Update on your customer onboarding request: ${d.customerName}`,
      title: "Update on your customer onboarding request",
      greeting: d.customerName,
      body: "Thank you for your interest. After reviewing your customer onboarding request, we are unable to approve it at this time. The reason is given below.",
      note: d.supportEmail
        ? `If you have any questions about this decision, or would like to submit a fresh request, please write to us at ${d.supportEmail}.`
        : "If you have any questions about this decision, or would like to submit a fresh request, please contact your relationship manager.",
    }),
    maker: (d) => ({
      subject: `Customer request ${d.requestId} rejected: ${d.customerName}`,
      title: `Customer request ${d.requestId} rejected`,
      greeting: d.makerName || "Maker",
      body: `The customer onboarding request below was rejected by ${d.checkerName}. The customer has been emailed the reason.`,
      note: "No further action is needed on this request.",
    }),
  },
};

/* The details table: the same rows for everyone, those with no value left out. */
const rows = (event, d) =>
  [
    ["Request No.", d.requestId],
    ["Customer name", d.customerName],
    ["Customer type", d.customerType],
    ["Submitted by", d.makerName],
    ["Submitted on", d.submittedAt && dateOf(d.submittedAt)],
    ...(event === "approved"
      ? [
          ["Customer No.", d.sapCustomer],
          ["Approved by", d.checkerName],
          ["Approved on", dateOf(d.at)],
        ]
      : []),
    ...(event === "rejected" ? [["Reason", d.reason]] : []),
    ["Status", { approved: "Approved · Customer created", rejected: "Rejected" }[event] || "Pending approval"],
  ].filter(([, v]) => v);

function html(c, table, at) {
  const cell = "padding:14px 18px;border-top:1px solid #e5e7eb;font-size:15px;";
  const tableRows = table
    .map(
      ([k, v], i) =>
        `<tr><td style="${cell}${i ? "" : "border-top:0;"}color:#6b7280;width:42%;">${esc(k)}</td><td style="${cell}${i ? "" : "border-top:0;"}color:#111827;font-weight:700;">${esc(v)}</td></tr>`,
    )
    .join("");
  const action = c.action
    ? `<tr><td style="padding:8px 32px 0;"><a href="${esc(c.action.url)}" style="display:inline-block;background:#c8102e;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:11px 22px;border-radius:6px;">${esc(c.action.label)}</a></td></tr>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(c.title)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border:1px solid #e5e7eb;">
  <tr><td style="padding:18px 32px;border-bottom:3px solid #c8102e;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:middle;"><img src="cid:${LOGO_CID}" alt="" height="40" style="height:40px;vertical-align:middle;border:0;"><span style="font-size:22px;font-weight:700;color:#111827;vertical-align:middle;padding-left:14px;">LAS Central</span></td>
      <td align="right" style="vertical-align:middle;font-size:14px;color:#6b7280;white-space:nowrap;">${esc(dateOf(at))}</td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:32px 32px 0;">
    <h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;color:#111827;">${esc(c.title)}</h1>
    <p style="margin:0 0 14px;font-size:16px;line-height:1.6;">Dear ${esc(c.greeting)},</p>
    <p style="margin:0 0 22px;font-size:16px;line-height:1.6;">${esc(c.body)}</p>
  </td></tr>
  ${
    // A verification code: shown large, on its own, above the details (verificationCodeEmail).
    c.code
      ? `<tr><td style="padding:0 32px 22px;"><div style="border:1px solid #e5e7eb;background:#f9fafb;text-align:center;padding:20px 18px;"><div style="font-size:13px;color:#6b7280;letter-spacing:.04em;text-transform:uppercase;padding-bottom:8px;">Verification code</div><div style="font-size:34px;font-weight:700;letter-spacing:10px;color:#111827;font-family:'Courier New',Courier,monospace;">${esc(c.code)}</div></div></td></tr>`
      : ""
  }
  ${
    tableRows
      ? `<tr><td style="padding:0 32px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;">${tableRows}</table>
  </td></tr>`
      : ""
  }
  <tr><td style="padding:22px 32px 0;">
    <div style="background:#eef6f1;border-left:4px solid #1e7b47;padding:16px 18px;font-size:15px;line-height:1.5;color:#1f2937;">${esc(c.note)}</div>
  </td></tr>
  ${action}
  <tr><td style="padding:28px 32px 24px;font-size:15px;line-height:1.6;">Regards,<br><strong>LAS Central</strong> · Fourth Signal</td></tr>
  <tr><td style="padding:14px 32px;background:#f9fafb;border-top:1px solid #e5e7eb;font-size:12px;color:#9ca3af;">This is an automated message from LAS Central. Please do not reply to this email.</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/*
 * One email: `event` "submitted" | "approved" | "rejected", `role` "customer" | "maker" | "checker" (a
 * rejection: customer and maker; its details also carry `reason` and `supportEmail`), and the
 * request's details { requestId, customerName, customerType, makerName, submittedAt,
 * checkerName, sapCustomer, reviewUrl, at }.
 */
export function customerEmail(event, role, details) {
  const d = { at: new Date().toISOString(), ...details };
  const c = CONTENT[event][role](d);
  const table = rows(event, d);
  const text = [c.title, "", `Dear ${c.greeting},`, "", c.body, "", ...table.map(([k, v]) => `${k}: ${v}`), "", c.note, ...(c.action ? ["", `${c.action.label}: ${c.action.url}`] : []), "", "Regards,", "LAS Central · Fourth Signal"].join("\n");
  return { subject: c.subject, html: html(c, table, d.at), text };
}

/*
 * A loan application the checker returned to the maker for correction, in the same layout:
 * { requestId, customerName, returnedBy, reason, reviewUrl, at }. Pure, like customerEmail().
 */
export function applicationReturnedEmail({ requestId, customerName, returnedBy, reason, reviewUrl, at = new Date().toISOString() }) {
  const c = {
    title: `Application ${requestId} returned for correction`,
    greeting: "Maker",
    body: `The loan application below was returned for correction by ${returnedBy}. Correct it and resubmit it for approval.`,
    note: `Remarks: ${reason}`,
    action: reviewUrl && { label: "Open applications", url: reviewUrl },
  };
  const table = [
    ["Application No.", requestId],
    ["Customer name", customerName],
    ["Returned by", returnedBy],
    ["Status", "Returned for correction"],
  ].filter(([, v]) => v);
  const text = [c.title, "", `Dear ${c.greeting},`, "", c.body, "", ...table.map(([k, v]) => `${k}: ${v}`), "", c.note, ...(c.action ? ["", `${c.action.label}: ${c.action.url}`] : []), "", "Regards,", "LAS Central · Fourth Signal"].join("\n");
  return { subject: `Application ${requestId} returned for correction: ${customerName}`, html: html(c, table, at), text };
}

/*
 * The email-verification code a customer is sent while their customer onboarding request is filled
 * in (2026-11-17: LAS's own template, in the same layout, in place of the shared service's), with
 * the code shown large: { code, minutes, at }. Pure, like customerEmail(). The code is never logged.
 */
export function verificationCodeEmail({ code, minutes = 10, at = new Date().toISOString() }) {
  const c = {
    title: "Verify your email address",
    greeting: "Customer",
    body: "Use the verification code below to confirm your email address for your customer onboarding request with LAS Central.",
    code: String(code),
    note: `This code expires in ${minutes} minutes and can be used once. If you did not ask for it, you can ignore this email: nothing changes until the code is entered.`,
  };
  const text = [c.title, "", `Dear ${c.greeting},`, "", c.body, "", `Verification code: ${c.code}`, "", c.note, "", "Regards,", "LAS Central · Fourth Signal"].join("\n");
  return { subject: `${c.code} is your LAS Central verification code`, html: html(c, [], at), text };
}
