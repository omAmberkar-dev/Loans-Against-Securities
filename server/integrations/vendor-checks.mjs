/*
 * The checks a customer request must pass before it is saved in SAP, each with a service only the
 * LAS backend holds the key of: the verified email (shared services), the phone verified on
 * WhatsApp (the portal's API), the PAN and an Individual's Aadhaar (the verification service), and, when entered, the Udyam registration number and the bank account.
 *
 *   checkNewRequest(body)             a new request: all four
 *   checkChangedEmail(body, values)   a correction whose email changed
 *   checkChangedPhone(body, values)   a correction whose phone changed
 *
 * The request is saved by the frontend, which alone calls SAP (human, 2026-11-13: "this also calls
 * SAP, should be relay if it calls SAP"; vendor-submit.controller.mjs). Its version of this module
 * (src/local-api/browser/vendor-checks.js) asks the backend to run these (POST
 * /api/vendor-request/checks); here, on the server, they are function calls.
 */
import * as outside from "./shared-services.mjs";
import * as phoneCheck from "./phone-verification.mjs";
import { callVerification } from "./identity-verification.mjs";
import { DomainError } from "../services/index.mjs";
import { emailVerificationProblem, phoneVerificationProblem } from "../services/vendor-request.mjs";
import { aadhaarBirthMismatch, joinPhone, udyamApplies } from "../services/vendor-request-rules.mjs";
import { verificationRequest, verificationResult } from "../services/identity-verification.mjs";
import { readProof } from "../services/key-proof.mjs";
import { normalizePan } from "../services/key-individuals-rules.mjs";

/* The key individuals whose PAN carries a valid proof of verification (services/key-proof.mjs): { keyIndividuals: {
   verified: { "<PAN>": "<time it was verified>" } } }. A row with no proof, or a proof of another PAN, is simply not in
   the map: whether it is still verified from an earlier save is the SAP save's to say. Only { pan, proof } are read,
   never an Aadhaar or an address. */
export function checkKeyIndividualProofs(body) {
  const verified = {};
  for (const row of Array.isArray(body?.keyIndividuals) ? body.keyIndividuals : []) {
    const pan = normalizePan(row?.pan);
    if (!pan || !row?.proof) continue;
    const proof = readProof(row.proof, { check: "PAN", value: pan });
    if (proof.ok) verified[pan] = proof.at;
  }
  return { keyIndividuals: { verified } };
}

/* A PAN, GSTIN, Aadhaar, Demat, Udyam or bank account number checked with the verification service
   (services/identity-verification.mjs): the screen's result, verified or not. `context`: the form's
   other values a UDYAM or BANK check compares with the record (the PAN; the IFSC, holder name and PAN). */
export async function verifyNumber(type, value, context = {}) {
  const { type: key, number, body } = verificationRequest(type, value);
  return verificationResult(key, number, await callVerification(key, body), context);
}

/* Throws unless `verificationId` is a verified WhatsApp verification of the request's phone. */
export async function assertPhoneVerified(verificationId, values) {
  const id = typeof verificationId === "string" ? verificationId.trim() : "";
  if (!id) throw new DomainError("Verify the phone number on WhatsApp before submitting.", 403);
  const phone = joinPhone(values.vendorPhoneCode, String(values.vendorPhone ?? "").replace(/\s/g, ""));
  const problem = phoneVerificationProblem(await phoneCheck.phoneVerificationStatus(id), phoneCheck.phoneSentTo(id), phone);
  if (problem) throw new DomainError(problem.message, problem.status);
}

/* A correction's changed email: verified again before SAP's row is touched. */
export async function checkChangedEmail(body, values) {
  const verificationId = typeof body.verificationId === "string" ? body.verificationId.trim() : "";
  if (!verificationId) throw new DomainError("Verify the new email address before resubmitting.", 403);
  const problem = emailVerificationProblem(await outside.verificationStatus(verificationId), values.vendorEmail);
  if (problem) throw new DomainError(problem.message, problem.status);
}

/* A correction's changed phone: verified on WhatsApp again. */
export const checkChangedPhone = (body, values) => assertPhoneVerified(body.phoneVerificationId, values);

/* A new request: its email and phone verified; its PAN (mandatory) verifies, as does an
   Individual's Aadhaar, with the date of birth on its record when one is entered (human, 2026-10-16
   and 2026-11-02; the date of birth optional since 2026-11-17):
   checked again here, so a request cannot be sent with numbers the screen did not verify. */
export async function checkNewRequest(body) {
  const verificationId = body.verificationId;
  if (typeof verificationId !== "string" || !verificationId.trim()) throw new DomainError("Verify your email address before submitting.", 403);
  const problem = emailVerificationProblem(await outside.verificationStatus(verificationId.trim()), body.values.vendorEmail);
  if (problem) throw new DomainError(problem.message, problem.status);
  // The phone number too, on WhatsApp (human, 2026-11-04): onboarding goes on only once it is verified.
  await assertPhoneVerified(body.phoneVerificationId, body.values);
  const pan = await verifyNumber("PAN", body.values.pan);
  if (!pan.verified) throw new DomainError(`The PAN could not be verified: ${pan.message}`, 422);
  // An Organization's GSTIN (mandatory) verifies too (human, 2026-11-15).
  if (body.values.vendorType === "Organization") {
    const gstin = await verifyNumber("GSTIN", body.values.gstin);
    if (!gstin.verified) throw new DomainError(`The GSTIN could not be verified: ${gstin.message}`, 422);
  }
  if (body.values.vendorType === "Individual") {
    const aadhaar = await verifyNumber("AADHAAR", body.values.aadhaar);
    if (!aadhaar.verified) throw new DomainError(`The Aadhaar number could not be verified: ${aadhaar.message}`, 422);
    // The date of birth is optional (2026-11-17): compared with the record only when one is given.
    const mismatch = String(body.values.dateOfBirth ?? "").trim() ? aadhaarBirthMismatch(body.values.dateOfBirth, aadhaar.fill?.birthDate) : "";
    if (mismatch) throw new DomainError(`${mismatch}.`, 422);
  }
  /* A Udyam registration number and a bank account number stay as optional as they were (the bank
     details are asked for again at a drawdown), but one that is entered must verify (human,
     2026-11-23); a blank one is never checked. The Udyam number counts only while the MSME status is Registered. */
  const udyam = String(body.values.udyamNumber ?? "").trim();
  if (udyamApplies(body.values.msmeStatus) && udyam) {
    const result = await verifyNumber("UDYAM", udyam, { pan: body.values.pan });
    if (!result.verified) throw new DomainError(`The Udyam registration number could not be verified: ${result.message}`, 422);
  }
  if (String(body.values.accountNumber ?? "").trim()) {
    const { ifsc, accountHolderName, pan } = body.values;
    const result = await verifyNumber("BANK", body.values.accountNumber, { ifsc, accountHolderName, pan });
    if (!result.verified) throw new DomainError(`The bank account could not be verified: ${result.message}`, 422);
  }
}
