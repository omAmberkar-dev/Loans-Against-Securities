/*
 * The Request customer account screen (Customer onboarding → New customer). It collects a
 * customer's details. The email-verification, identity-verification and PIN-code endpoints relay to outside
 * services; submit validates the request and saves it as a Pending request for the checker.
 * The lookups (email, PAN / GSTIN / Aadhaar, PIN code) need only a signed-in user, since they
 * write nothing; only Send request (submit) is limited to a role that may create a customer.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import * as outside from "../integrations/shared-services.mjs";
import * as phoneCheck from "../integrations/phone-verification.mjs";
import { notifyRequestSent } from "../integrations/notifications.mjs";
import { createInSap, resubmitInSap } from "./customer-request-sap.controller.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { assertValidRequest, emailVerificationProblem, phoneVerificationProblem } from "../services/vendor-request.mjs";
import { EMAIL_PATTERN, PIN_PATTERN, aadhaarBirthMismatch, joinPhone } from "../services/vendor-request-rules.mjs";
import { verificationRequest, verificationResult } from "../services/identity-verification.mjs";
import { callVerification } from "../integrations/identity-verification.mjs";
import { optionalSapService } from "../integrations/sap/customer.mjs";
import { mandatoryDocTypes } from "../integrations/sap/document-types.mjs";

/* The document types a request must name a file of (lasDocTypes MandatoryDocTypes: PAN card and
   Aadhaar card, human 2026-11-11). SAP not set up: none here, and SAP's save refuses the request. */
const requiredDocuments = () => {
  try {
    return mandatoryDocTypes(optionalSapService("lasDocTypes"));
  } catch {
    return [];
  }
};

const allowed = (user) => {
  if (!permissions.customerCreate.includes(user.role))
    throw new DomainError(
      `You are signed in as ${user.role}, and only a maker can send a customer request. If this browser has another tab signed in as a different role, sign in again as maker.`,
      403,
    );
};

/* The verification service's answer, passed straight back (status, body, Retry-After). A
   failure carries the service's message as `error`, which is what the screen shows. `what`:
   "Email" or "Phone", for the messages of a service that did not answer. */
function relay(res, answer, what = "Email") {
  if (!answer)
    return sendJson(res, 503, { error: `${what} verification is unavailable right now. Please try again shortly.` });
  const { status, body } = answer;
  const retry = answer.headers.get("Retry-After");
  return sendJson(
    res,
    status,
    status >= 400 ? { ...body, error: body.message || body.error || `${what} verification failed.` } : body,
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

/* WhatsApp phone verification: the Customer Onboarding portal's API, relayed
   (integrations/phone-verification.mjs). The phone is sent whole, E.164: "+919876543210". */
const E164 = /^\+[1-9]\d{7,14}$/;

/* POST /api/vendor-request/phone-verification/send { phone } — a 6-digit code over WhatsApp. */
export async function sendPhoneVerification({ req, res }) {
  const { phone } = await readJsonBody(req);
  const number = String(phone ?? "").replace(/[\s-]/g, "");
  if (!E164.test(number)) throw new DomainError("Enter a valid phone number with its country code.");
  return relay(res, await phoneCheck.sendPhoneCode(number), "Phone");
}

/* POST /api/vendor-request/phone-verification/verify-otp { verification_id, otp } */
export async function verifyPhoneOtp({ req, res }) {
  const { verification_id: id, otp } = await readJsonBody(req);
  if (typeof id !== "string" || !id.trim() || typeof otp !== "string")
    throw new DomainError("verification_id and otp are required.");
  return relay(res, await phoneCheck.verifyPhoneCode(id.trim(), otp.trim()), "Phone");
}

/* GET /api/vendor-request/phone-verification/status?id= */
export async function phoneVerificationStatus({ res, url }) {
  const id = url.searchParams.get("id");
  if (!id?.trim()) throw new DomainError("A verification id is required.");
  return relay(res, await phoneCheck.phoneVerificationStatus(id.trim()), "Phone");
}

/* Throws unless `verificationId` is a verified WhatsApp verification of the request's phone. */
async function assertPhoneVerified(verificationId, values) {
  const id = typeof verificationId === "string" ? verificationId.trim() : "";
  if (!id) throw new DomainError("Verify the phone number on WhatsApp before submitting.", 403);
  const phone = joinPhone(values.vendorPhoneCode, String(values.vendorPhone ?? "").replace(/\s/g, ""));
  const problem = phoneVerificationProblem(await phoneCheck.phoneVerificationStatus(id), phoneCheck.phoneSentTo(id), phone);
  if (problem) throw new DomainError(problem.message, problem.status);
}

/* A PAN, GSTIN or Aadhaar number checked with the verification service
   (services/identity-verification.mjs): the screen's result, verified or not. */
export async function verifyNumber(type, value) {
  const { type: key, number, body } = verificationRequest(type, value);
  return verificationResult(key, number, await callVerification(key, body));
}

/* POST /api/verification { type: "PAN" | "GSTIN" | "AADHAAR" | "DEMAT", value } — the Verify button
   beside each of those fields (DEMAT: the value is the PAN; services/identity-verification.mjs,
   dematResult). 200 whether verified or not; 502 if the service did not answer. */
export async function verifyIdentity({ req, res }) {
  const { type, value } = await readJsonBody(req);
  return sendJson(res, 200, await verifyNumber(type, value));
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
  assertValidRequest(body, { required: requiredDocuments() });
  /* A body naming `requestId` is the maker's correction of a returned request: the same request
     is updated, not a new one made. Its email was verified when it was first sent, so it needs
     no new verification unless the maker changed it. */
  const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
  /* A correction: SAP's own row is updated (Status 01 again) and the checker is emailed. Its
     email was verified when it was first sent; a changed email needs verifying again. */
  if (requestId) {
    const { values } = body;
    // A changed email must be verified before SAP's row is touched; an unchanged one was verified already.
    const verifyNewEmail = async () => {
      const verificationId = typeof body.verificationId === "string" ? body.verificationId.trim() : "";
      if (!verificationId) throw new DomainError("Verify the new email address before resubmitting.", 403);
      const problem = emailVerificationProblem(await outside.verificationStatus(verificationId), values.vendorEmail);
      if (problem) throw new DomainError(problem.message, problem.status);
    };
    // A changed phone number must be verified on WhatsApp again; an unchanged one was verified already.
    const verifyNewPhone = () => assertPhoneVerified(body.phoneVerificationId, values);
    const request = await resubmitInSap(requestId, values, user, verifyNewEmail, verifyNewPhone);
    let notificationError = "";
    try {
      await notifyRequestSent({ requestId, customerName: request.name, sentBy: user.username, reviewUrl: `http://${req.headers.host}/#customers` });
    } catch (e) {
      notificationError = e.message;
      console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${requestId}: ${e.message}`);
    }
    return sendJson(res, 200, {
      requestId,
      message: `Successfully resubmitted — Customer RAQ No. ${requestId}`,
      vendorName: request.name,
      submittedAt: new Date().toISOString(),
      status: "Pending",
      resubmitted: true,
      ...(notificationError && { notificationError }),
    });
  }
  {
    const verificationId = body.verificationId;
    if (typeof verificationId !== "string" || !verificationId.trim())
      throw new DomainError("Verify your email address before submitting.", 403);
    const problem = emailVerificationProblem(
      await outside.verificationStatus(verificationId.trim()),
      body.values.vendorEmail,
    );
    if (problem) throw new DomainError(problem.message, problem.status);
    // The phone number too, on WhatsApp (human, 2026-11-04): onboarding goes on only once it is verified.
    await assertPhoneVerified(body.phoneVerificationId, body.values);
  }
  /* The PAN is mandatory, so it must verify (human, 2026-10-16): checked again here, so a
     request cannot be sent with a PAN the screen did not verify. GSTIN and Aadhaar are
     optional; their checks only help fill the form, and do not block it. */
  {
    const pan = await verifyNumber("PAN", body.values.pan);
    if (!pan.verified) throw new DomainError(`The PAN could not be verified: ${pan.message}`, 422);
  }
  /* An Individual's Aadhaar must verify, and the date of birth match its record (human,
     2026-11-02): checked again here as the PAN is, so the screen cannot be bypassed. */
  if (body.values.vendorType === "Individual") {
    const aadhaar = await verifyNumber("AADHAAR", body.values.aadhaar);
    if (!aadhaar.verified) throw new DomainError(`The Aadhaar number could not be verified: ${aadhaar.message}`, 422);
    const mismatch = aadhaarBirthMismatch(body.values.dateOfBirth, aadhaar.fill?.birthDate);
    if (mismatch) throw new DomainError(`${mismatch}.`, 422);
  }
  const { values, documents } = body;
  // SAP is the store: the request exists only if SAP says it was saved (an error here is the maker's to see and retry).
  const { id } = await createInSap(values, user);
  const customerName = String(values.vendorLegalName).trim();
  /* The request is saved, so an email failure never fails it (as the vendor app does for its
     emails): it is reported beside the success, and logged without the customer's details. */
  /* Only the checker is emailed here. The customer's email waits for the checker's approval. */
  let notificationError = "";
  try {
    await notifyRequestSent({
      requestId: id,
      customerName,
      customerEmail: values.vendorEmail,
      customerType: values.vendorType,
      sentBy: user.username,
      reviewUrl: `http://${req.headers.host}/#customers`,
    });
  } catch (e) {
    notificationError = e.message;
    console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${id}: ${e.message}`);
  }
  return sendJson(res, 201, {
    requestId: id,
    // SAP's number for the request (RequestID, numbered by SAP on create); the SAP customer
    // number comes only with the checker's approval.
    message: `Successfully created — Customer RAQ No. ${id}`,
    vendorName: customerName,
    submittedAt: new Date().toISOString(),
    status: "Pending",
    ...(requestId && { resubmitted: true }),
    ...(notificationError && { notificationError }),
  });
}
