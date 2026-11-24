/*
 * Stands in for server/integrations/vendor-checks.mjs in the frontend build: the verification
 * services' keys stay on the LAS backend, which runs each check (POST /api/vendor-request/checks)
 * before this tab saves the request in SAP.
 */
import { backend } from "./backend.js";

// What the checks read: the form's values and the verification ids, never the documents.
const checked = (check, body, values = body.values) =>
  backend("/vendor-request/checks", {
    check,
    body: {
      values,
      verificationId: body.verificationId,
      phoneVerificationId: body.phoneVerificationId,
      // Only the PAN and its proof of each key individual: no Aadhaar or address goes to the backend.
      keyIndividuals: (Array.isArray(body.keyIndividuals) ? body.keyIndividuals : []).map((r) => ({ pan: r?.pan, proof: r?.proof })),
    },
  });
export const checkNewRequest = (body) => checked("new", body);
export const checkChangedEmail = (body, values) => checked("email", body, values);
export const checkChangedPhone = (body, values) => checked("phone", body, values);
// The key individuals' proofs of verification, checked by the backend that signed them: { keyIndividuals: { verified } }.
export const checkKeyIndividualProofs = (body) => checked("keys", body);
