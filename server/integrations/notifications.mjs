/*
 * Request customer account emails. The email logic is the vendor app's (its
 * backend/app/notifications.py): the shared-services email API, POST /api/email/send with
 * { to, subject, template_name, params, cc }, and the same templates and params, so the wording
 * the templates produce is unchanged. Recipients come from config.mjs (the vendor app reads
 * them from its Configure Emails groups). Nothing here is logged but the template and the
 * failure's reason: never the params, which carry customer details.
 */
import { notifyCheckerEmails, notifyCustomerFallbackEmail, notifyMakerEmails, sharedServicesUrl } from "../config.mjs";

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

async function sendEmail(template, to, subject, params) {
  if (!to.length) throw new NotificationError(`No recipients configured for the '${template}' email.`);
  const [primary, ...cc] = to;
  const body = { to: primary, subject, template_name: template, params, ...(cc.length ? { cc } : {}) };
  let response;
  try {
    response = await fetch(`${sharedServicesUrl}/api/email/send`, {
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
export const notifyRequestSent = ({ requestId, customerName, sentBy, reviewUrl }) =>
  sendEmail(TEMPLATE_MAKER_APPROVED, notifyCheckerEmails, `Vendor registration awaiting review: ${customerName}`, {
    vendor_name: customerName,
    approved_by: sentBy,
    approved_at: new Date().toISOString(),
    request_id: requestId,
    review_url: reviewUrl,
  });

/* The checker approved the request → the customer, at their own registered email, gets
   vendor_registration_submitted. Its params are vendor_name, submitted_by, submitted_at,
   request_id and review_url (read from the email service); the customer has no portal, so the
   link is the LAS address the checker's email carries too. */
export const notifyCustomerApproved = ({ requestId, customerName, customerEmail, submittedBy, reviewUrl }) =>
  sendEmail(
    TEMPLATE_SUBMITTED,
    [String(customerEmail || "").trim().toLowerCase() || notifyCustomerFallbackEmail],
    `Registration submitted successfully: ${customerName}`,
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
  sendEmail(TEMPLATE_APPROVED_NOTICE, notifyMakerEmails, `Customer request approved: ${customerName}`, {
    vendor_name: customerName,
    vendor_id: requestId,
    activated_by: approvedBy,
    activated_at: new Date().toISOString(),
    vendor_url: reviewUrl,
  });

/* Both approval emails, each tried even if the other fails; returns the failures' messages. */
export async function notifyRequestApproved({ request, approvedBy, reviewUrl }) {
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

/* The checker rejected the request → the customer, at their own registered email, gets the vendor
   app's rejection notice (vendor_registration_rejected: vendor_name, rejection_reason, next_steps,
   support_email) with the checker's reason. The support address is the checker's, as the vendor
   app uses its checker group when no support group is set. */
export const notifyRequestRejected = ({ request, reason }) =>
  sendEmail(
    TEMPLATE_REJECTED,
    [String(request.email || "").trim().toLowerCase() || notifyCustomerFallbackEmail],
    `Update on your vendor registration: ${request.name}`,
    {
      vendor_name: request.name,
      rejection_reason: reason,
      next_steps: "",
      support_email: notifyCheckerEmails[0] || "",
    },
  );
