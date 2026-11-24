/*
 * The Request customer account screen (Customer onboarding → New customer). It collects a
 * customer's details. The email-verification, identity-verification and PIN-code endpoints relay to outside
 * services; submit validates the request and saves it as a Pending request for the checker.
 * The lookups (email, PAN / GSTIN / Aadhaar, PIN code) need only a signed-in user, since they
 * write nothing; only Send request (submit) is limited to a role that may create a customer.
 */
import { appUrlFor, readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import * as outside from "../integrations/shared-services.mjs";
import * as phoneCheck from "../integrations/phone-verification.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { EMAIL_PATTERN, PIN_PATTERN } from "../services/vendor-request-rules.mjs";
import { signProof } from "../services/key-proof.mjs";
import { normalizePan } from "../services/key-individuals-rules.mjs";
import { checkChangedEmail, checkChangedPhone, checkKeyIndividualProofs, checkNewRequest, verifyNumber } from "../integrations/vendor-checks.mjs";

/* Send request is the frontend's (it saves the request in SAP): vendor-submit.controller.mjs,
   kept here under its old name for the server's own callers. */
export { submitVendorRequest } from "./vendor-submit.controller.mjs";
export { verifyNumber };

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

/* POST /api/verification { type: "PAN" | "GSTIN" | "AADHAAR" | "DEMAT" | "UDYAM" | "BANK", value, context? }
   — the Verify button beside each of those fields (DEMAT: the value is the Demat ID, UDYAM the Udyam
   number, BANK the account number; services/identity-verification.mjs, dematResult, recordResult).
   `context`: the form's other values a UDYAM or BANK check compares with the record on the server
   ({ pan }; { ifsc, accountHolderName, pan }). 200 whether verified or not; 502 if the service did
   not answer. */
export async function verifyIdentity({ req, res }) {
  const { type, value, context } = await readJsonBody(req);
  const answer = await verifyNumber(type, value, context && typeof context === "object" ? context : {});
  /* A verified PAN comes with the backend's signed proof (services/key-proof.mjs): a key individual's row carries it
     back, and the request's checks accept the row as verified only with it. No secret set: no proof, the check itself
     is unchanged. */
  if (String(type).toUpperCase() === "PAN" && answer?.verified) {
    try {
      return sendJson(res, 200, { ...answer, proof: signProof({ check: "PAN", value: normalizePan(value) }) });
    } catch (e) {
      console.error(`KEY_PROOF_NOT_SIGNED: ${e.message}`);
    }
  }
  return sendJson(res, 200, answer);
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

/* POST /api/vendor-request/checks { check: "new" | "email" | "phone", body }: the checks a customer
   request must pass before the frontend saves it in SAP (integrations/vendor-checks.mjs), with the
   verification services' keys only this server holds. 200 { ok: true }, or the check's refusal. */
const CHECKS = { new: (b) => checkNewRequest(b), email: (b) => checkChangedEmail(b, b.values || {}), phone: (b) => checkChangedPhone(b, b.values || {}), keys: (b) => checkKeyIndividualProofs(b) };
export async function postVendorChecks({ req, res, user }) {
  allowed(user);
  const { check, body } = await readJsonBody(req);
  const run = Object.hasOwn(CHECKS, check) ? CHECKS[check] : null;
  if (!run || !body || typeof body !== "object" || !body.values || typeof body.values !== "object") throw new DomainError("Unknown check.");
  const result = await run(body);
  // A check may answer with more than ok (keys: the key individuals that verified).
  return sendJson(res, 200, { ok: true, ...(result && typeof result === "object" ? result : {}) });
}
