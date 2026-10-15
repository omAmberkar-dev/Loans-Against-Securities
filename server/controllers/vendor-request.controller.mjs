/*
 * The Request customer account screen (Customer onboarding → New customer). It collects a
 * customer's details. The email-verification, GSTIN and PIN-code endpoints relay to outside
 * services; submit validates the request and saves it as a Pending request for the checker.
 * The lookups (email verification, GSTIN, PIN code) need only a signed-in user, since they
 * write nothing; only Send request (submit) is limited to a role that may create a customer.
 */
import { inTransaction, readWorkspace } from "../db/workspace.repository.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import * as outside from "../integrations/shared-services.mjs";
import { notifyRequestSent } from "../integrations/notifications.mjs";
import { customerStore } from "../config.mjs";
import { UNSUPPORTED } from "../integrations/sap/customer-requests.mjs";
import { createInSap } from "./customer-request-sap.controller.mjs";
import { DomainError, command, permissions } from "../services/index.mjs";
import { assertValidRequest, emailVerificationProblem } from "../services/vendor-request.mjs";
import { EMAIL_PATTERN, GSTIN_PATTERN, PIN_PATTERN } from "../services/vendor-request-rules.mjs";

const allowed = (user) => {
  if (!permissions.customerCreate.includes(user.role))
    throw new DomainError(
      `You are signed in as ${user.role}, and only a maker can send a customer request. If this browser has another tab signed in as a different role, sign in again as maker.`,
      403,
    );
};

/* The verification service's answer, passed straight back (status, body, Retry-After). A
   failure carries the service's message as `error`, which is what the screen shows. */
function relay(res, answer) {
  if (!answer)
    return sendJson(res, 503, { error: "Email verification is unavailable right now. Please try again shortly." });
  const { status, body } = answer;
  const retry = answer.headers.get("Retry-After");
  return sendJson(
    res,
    status,
    status >= 400 ? { ...body, error: body.message || body.error || "Email verification failed." } : body,
    retry ? { "Retry-After": retry } : {},
  );
}

/* POST /api/vendor-request/email-verification/send — emails a 6-digit code and a link. */
export async function sendEmailVerification({ req, res }) {
  const { email } = await readJsonBody(req);
  if (typeof email !== "string" || !EMAIL_PATTERN.test(email.trim()))
    throw new DomainError("Enter a valid email address.");
  return relay(res, await outside.sendVerification(email.trim().toLowerCase()));
}

/* POST /api/vendor-request/email-verification/verify-otp */
export async function verifyEmailOtp({ req, res }) {
  const { verification_id: id, otp } = await readJsonBody(req);
  if (typeof id !== "string" || !id.trim() || typeof otp !== "string")
    throw new DomainError("verification_id and otp are required.");
  return relay(res, await outside.verifyOtp(id.trim(), otp.trim()));
}

/* GET /api/vendor-request/email-verification/status?id= — polled while a code is pending
   (the link in the email may be opened on another device). */
export async function emailVerificationStatus({ res, url }) {
  const id = url.searchParams.get("id");
  if (!id?.trim()) throw new DomainError("A verification id is required.");
  return relay(res, await outside.verificationStatus(id.trim()));
}

/* GET /api/vendor-request/gstin?gstin= — the registered details of a GSTIN. */
export async function lookupGstin({ res, url }) {
  const gstin = (url.searchParams.get("gstin") || "").trim().toUpperCase();
  if (!GSTIN_PATTERN.test(gstin)) throw new DomainError("Enter a valid 15-character GSTIN before verifying.");
  const answer = await outside.verifyGstin(gstin);
  const body = answer?.body;
  if (!(answer && answer.status < 300 && body?.success && body?.valid && body?.data))
    throw new DomainError(body?.message || body?.error || "GSTIN could not be verified.", answer ? 422 : 502);
  return sendJson(res, 200, body);
}

/* GET /api/vendor-request/pincode?pin= — { found, city, district }. A PIN code resolves to one
   district, which stands for both city and district (the directory has no separate city). */
export async function lookupPincode({ res, url }) {
  const pin = (url.searchParams.get("pin") || "").trim();
  if (!PIN_PATTERN.test(pin)) throw new DomainError("Enter a valid 6-digit PIN code.");
  const answer = await outside.lookupPincode(pin);
  const entry = Array.isArray(answer?.body) ? answer.body[0] : null;
  if (!(answer && answer.status < 300 && entry)) throw new DomainError("PIN code lookup failed.", 502);
  const district =
    entry.Status === "Success"
      ? String(entry.PostOffice?.find((o) => o?.District)?.District || "").trim()
      : "";
  return sendJson(res, 200, district ? { found: true, city: district, district } : { found: false });
}

/* POST /api/vendor-request/submit (the maker's Send request) — checks the request, and that its
   email was verified, then saves it as a Pending request for the checker (customerRequestSubmit). */
export async function submitVendorRequest({ req, res, user }) {
  allowed(user);
  const body = await readJsonBody(req);
  assertValidRequest(body);
  /* A body naming `requestId` is the maker's correction of a returned request: the same request
     is updated, not a new one made. Its email was verified when it was first sent, so it needs
     no new verification unless the maker changed it. */
  const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
  // SAP keeps no returned state, so there is nothing to correct and resubmit while it is the store.
  if (customerStore === "sap" && requestId) throw new DomainError(UNSUPPORTED, 501);
  const existing = requestId && customerStore !== "sap" ? readWorkspace().customerRequests?.find((r) => r.id === requestId) : undefined;
  if (requestId && !existing) throw new DomainError("Record not found.", 404);
  const sameEmail =
    existing && String(body.values.vendorEmail).trim().toLowerCase() === existing.email;
  if (!sameEmail) {
    const verificationId = body.verificationId;
    if (typeof verificationId !== "string" || !verificationId.trim())
      throw new DomainError("Verify your email address before submitting.", 403);
    const problem = emailVerificationProblem(
      await outside.verificationStatus(verificationId.trim()),
      body.values.vendorEmail,
    );
    if (problem) throw new DomainError(problem.message, problem.status);
  }
  const { values, documents } = body;
  // SAP is the store: the request exists only if SAP says it was saved (an error here is the maker's to see and retry).
  const { id } =
    customerStore === "sap"
      ? await createInSap(values, user)
      : inTransaction((s) =>
          requestId
            ? command(s, user, "customerRequestResubmit", { id: requestId, values, documents })
            : command(s, user, "customerRequestSubmit", { values, documents }),
        );
  const customerName = String(values.vendorLegalName).trim();
  /* The request is saved, so an email failure never fails it (as the vendor app does for its
     emails): it is reported beside the success, and logged without the customer's details. */
  /* Only the checker is emailed here. The customer's email waits for the checker's approval. */
  let notificationError = "";
  try {
    await notifyRequestSent({
      requestId: id,
      customerName,
      sentBy: user.username,
      reviewUrl: `http://${req.headers.host}/#customers`,
    });
  } catch (e) {
    notificationError = e.message;
    console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${id}: ${e.message}`);
  }
  return sendJson(res, 201, {
    requestId: id,
    vendorName: customerName,
    submittedAt: new Date().toISOString(),
    status: "Pending",
    ...(requestId && { resubmitted: true }),
    ...(notificationError && { notificationError }),
  });
}
