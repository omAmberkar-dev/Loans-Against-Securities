/*
 * Request customer account emails. The email logic is the vendor app's (its
 * backend/app/notifications.py): the shared-services email API, POST /api/email/send with
 * { to, subject, template_name, params, cc }, and the same templates and params. The template
 * bodies live in the shared service and still carry the vendor app's wording; what LAS writes
 * (the subjects and the free-text params) is customer onboarding wording. Recipients come from
 * config.mjs (the vendor app reads them from its Configure Emails groups). Nothing here is
 * logged but the template and the failure's reason: never the params, which carry customer details.
 *
 * With SMTP set up in .env (integrations/mailer.mjs), the Send request and Approve emails are
 * LAS's own instead (services/customer-emails.mjs), to the customer, the maker and the checker.
 */
import { notifyCheckerEmails, notifyCustomerFallbackEmail, notifyMakerEmails, sharedServicesUrl } from "../config.mjs";
import { customerEmail } from "../services/customer-emails.mjs";
import { sendMail, smtpConfigured } from "./mailer.mjs";

/* vendor_registration_maker_approved: the maker sent a registration for approval → the checker group. */
const TEMPLATE_MAKER_APPROVED = "vendor_registration_maker_approved";

/* vendor_registration_submitted: the registration was submitted successfully → the customer. */
const TEMPLATE_SUBMITTED = "vendor_registration_submitted";
/* vendor_account_activated: the vendor app's approval notice to its Maker and Checker groups (its
   POST /notifications/vendor-created). The closest existing notice to "the request was approved". */
const TEMPLATE_APPROVED_NOTICE = "vendor_account_activated";

/* vendor_registration_rejected: the registration was rejected → the customer, with the reason. */
const TEMPLATE_REJECTED = "vendor_registration_rejected";

/* The vendor app waits 15 s; the shared service sends through SMTP and can be slower on a cold
   start, so a slow send is given longer rather than reported as unreachable. */
const EMAIL_TIMEOUT_MS = 30000;

export class NotificationError extends Error {}

async function sendEmail(template, to, subject, params, bcc = []) {
  if (!to.length) throw new NotificationError(`No recipients configured for the '${template}' email.`);
  const [primary, ...cc] = to;
  const body = { to: primary, subject, template_name: template, params, ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}) };
  let response;
  try {
    response = await fetch(`${sharedServicesUrl()}/api/email/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });
  } catch (e) {
    // Say why: a timeout and a refused connection need different fixes.
    const why = e?.name === "TimeoutError" ? `no answer within ${EMAIL_TIMEOUT_MS / 1000}s` : e?.cause?.code || e?.cause?.message || e?.message || "network error";
    throw new NotificationError(`Could not reach the email service for the '${template}' email (${why}).`);
  }
  const result = await response.json().catch(() => undefined);
  if (!response.ok)
    throw new NotificationError(
      `The email service rejected the '${template}' email (${response.status}): ${String(result?.detail ?? result?.message ?? "").slice(0, 300)}`,
    );
  if (result?.success === false)
    throw new NotificationError(`The email service could not send the '${template}' email: ${result.error || result.message}`);
}

/* The maker sent a customer request for approval → tells the checker it awaits review.
   `approved_by` is the maker's username (the template's name for the actor, as in the vendor app). */
export async function notifyRequestSent({ requestId, customerName, customerEmail: email, customerType, sentBy, reviewUrl }) {
  if (smtpConfigured()) {
    const failures = await sendOwnEmails(
      "submitted",
      { requestId, customerName, customerType, makerName: sentBy, submittedAt: new Date().toISOString(), reviewUrl },
      email,
      requestId,
    );
    if (failures.length) throw new NotificationError(failures.join(" "));
    return;
  }
  return sendEmail(TEMPLATE_MAKER_APPROVED, notifyCheckerEmails, `Customer onboarding request awaiting your approval: ${customerName}`, {
    vendor_name: customerName,
    approved_by: sentBy,
    approved_at: new Date().toISOString(),
    request_id: requestId,
    review_url: reviewUrl,
  });
}

/* The checker approved the request → the customer, at their own registered email, gets
   vendor_registration_submitted. Its params are vendor_name, submitted_by, submitted_at,
   request_id and review_url (read from the email service); the customer has no portal, so the
   link is the LAS address the checker's email carries too. */
export const notifyCustomerApproved = ({ requestId, customerName, customerEmail, submittedBy, reviewUrl }) =>
  sendEmail(
    TEMPLATE_SUBMITTED,
    [String(customerEmail || "").trim().toLowerCase() || notifyCustomerFallbackEmail],
    `Your customer onboarding request has been approved: ${customerName}`,
    {
      vendor_name: customerName,
      submitted_by: submittedBy,
      submitted_at: new Date().toISOString(),
      request_id: requestId,
      review_url: reviewUrl,
    },
  );

/* The checker approved the request → the maker is told it was approved: the vendor app's
   "vendor created" notice (vendor_account_activated, params vendor_name, vendor_id,
   activated_by, activated_at, vendor_url), with the subject saying it is the customer request
   that was approved. LAS creates no SAP vendor here, so vendor_id carries the request id. */
export const notifyMakerApproved = ({ requestId, customerName, approvedBy, reviewUrl }) =>
  sendEmail(TEMPLATE_APPROVED_NOTICE, notifyMakerEmails, `Customer onboarding request approved: ${customerName}`, {
    vendor_name: customerName,
    vendor_id: requestId,
    activated_by: approvedBy,
    activated_at: new Date().toISOString(),
    vendor_url: reviewUrl,
  });

/* LAS's own Customer Creation emails (services/customer-emails.mjs), sent through SMTP when it is
   set up in .env (integrations/mailer.mjs): one for the customer, one for the maker group and one
   for the checker group, each tried even if another fails. Returns the failures' messages. */
const customerAddress = (email) => String(email || "").trim().toLowerCase() || notifyCustomerFallbackEmail;
async function sendOwnEmails(event, details, customerEmailAddress, requestId) {
  const failures = [];
  for (const [role, to] of [
    ["customer", [customerAddress(customerEmailAddress)]],
    ["maker", notifyMakerEmails],
    ["checker", notifyCheckerEmails],
  ]) {
    try {
      await sendMail(to, customerEmail(event, role, details));
    } catch (e) {
      failures.push(e.message);
      console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${requestId}: ${e.message}`);
    }
  }
  return failures;
}

/* The approval emails, each tried even if another fails; returns the failures' messages. */
export async function notifyRequestApproved({ request, approvedBy, reviewUrl }) {
  if (smtpConfigured())
    return sendOwnEmails(
      "approved",
      {
        requestId: request.id,
        customerName: request.name,
        customerType: request.type,
        makerName: request.createdBy,
        submittedAt: request.createdAt,
        checkerName: approvedBy,
        sapCustomer: request.sapCustomer,
      },
      request.email,
      request.id,
    );
  const failures = [];
  for (const send of [
    () =>
      notifyCustomerApproved({
        requestId: request.id,
        customerName: request.name,
        customerEmail: request.email,
        submittedBy: request.createdBy,
        reviewUrl,
      }),
    () => notifyMakerApproved({ requestId: request.id, customerName: request.name, approvedBy, reviewUrl }),
  ]) {
    try {
      await send();
    } catch (e) {
      failures.push(e.message);
      console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${request.id}: ${e.message}`);
    }
  }
  return failures;
}

/* The checker rejected the request → the customer, at their own registered email. With SMTP set up,
   LAS's own rejection email in the LAS Central layout (customer-emails.mjs, 2026-11-17), to the
   customer with the reason, and the maker group told it was rejected (only logged if that fails).
   Without SMTP, the vendor app's rejection notice (vendor_registration_rejected: vendor_name,
   rejection_reason, next_steps, support_email) as before. The support address is the checker's,
   as the vendor app uses its checker group when no support group is set. A failure of the
   customer's email is thrown for the caller to report. */
export async function notifyRequestRejected({ request, reason, rejectedBy = "" }) {
  if (smtpConfigured()) {
    const details = {
      requestId: request.id,
      customerName: request.name,
      customerType: request.type,
      makerName: request.createdBy,
      submittedAt: request.createdAt,
      checkerName: rejectedBy,
      reason,
      supportEmail: notifyCheckerEmails[0] || "",
    };
    await sendMail([customerAddress(request.email)], customerEmail("rejected", "customer", details));
    if (notifyMakerEmails.length)
      await sendMail(notifyMakerEmails, customerEmail("rejected", "maker", details)).catch((e) =>
        console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${request.id}: ${e.message}`),
      );
    return;
  }
  return sendEmail(
    TEMPLATE_REJECTED,
    [customerAddress(request.email)],
    `Update on your customer onboarding request: ${request.name}`,
    {
      vendor_name: request.name,
      rejection_reason: reason,
      next_steps:
        "If you have any questions about this decision, or would like to submit a fresh customer onboarding request, please contact us at the support email address below.",
      support_email: notifyCheckerEmails[0] || "",
    },
  );
}
