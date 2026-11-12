/*
 * Request customer account: the checks a submitted request must pass before it is saved as a
 * Pending request for the checker (commands/customers.mjs, customerRequestSubmit).
 */
import { DomainError } from "./errors.mjs";
import { id } from "./validation.mjs";
import { maxFiles } from "./customer-document-rules.mjs";
import {
  MSME_STATUSES,
  RELATIONSHIP_MANAGERS,
  VENDOR_TYPES,
  documentProblem,
  validateVendorRequest,
} from "./vendor-request-rules.mjs";

const VERIFY_FIRST = "Verify your email address before submitting.";

/*
 * Whether the verification service's answer proves `email` was verified: { status, message }
 * for the reason it does not, or null when it does. The service is the source of truth, so the
 * server checks this whatever the browser claims. `answer` is shared-services.mjs's result.
 */
export function emailVerificationProblem(answer, email) {
  if (!answer) return { status: 503, message: "Email verification is unavailable right now. Please try again shortly." };
  if (answer.status === 400 || answer.status === 404) return { status: 403, message: VERIFY_FIRST };
  if (answer.status < 200 || answer.status > 299)
    return { status: 502, message: "Email verification could not be confirmed. Please try again." };
  const verified = String(answer.body?.email ?? "").trim().toLowerCase();
  if (answer.body?.status !== "verified" || verified !== String(email ?? "").trim().toLowerCase())
    return { status: 403, message: VERIFY_FIRST };
  return null;
}

/* Why `phone` (E.164) does not count as verified, or null: the portal's status answer for the
   verification must be "verified", and the code must have been sent to this very number by
   LAS (`sentPhone`, integrations/phone-verification.mjs), since the answer does not name it. */
const VERIFY_PHONE_FIRST = "Verify the phone number on WhatsApp before submitting.";
export function phoneVerificationProblem(answer, sentPhone, phone) {
  if (!answer) return { status: 503, message: "Phone verification is unavailable right now. Please try again shortly." };
  if (answer.status === 400 || answer.status === 404) return { status: 403, message: VERIFY_PHONE_FIRST };
  if (answer.status < 200 || answer.status > 299)
    return { status: 502, message: "Phone verification could not be confirmed. Please try again." };
  if (answer.body?.status !== "verified" || !sentPhone || sentPhone !== phone) return { status: 403, message: VERIFY_PHONE_FIRST };
  return null;
}

/* The submit body may still name attached files ({ [SAP document type]: [{ name, size }] }); the
   files themselves go to SAP DMS on their own once the request is saved
   (controllers/customer-document.controller.mjs). Each type must look like one of SAP's codes
   (e.g. D01), within its file count, and each file one the screen would take. */
function assertValidDocuments(documents) {
  if (documents == null) return;
  if (typeof documents !== "object" || Array.isArray(documents)) throw new DomainError("Invalid documents.");
  for (const [code, files] of Object.entries(documents)) {
    if (!/^[A-Z0-9]{3}$/.test(code)) throw new DomainError(`Unknown document type: ${code}.`);
    if (!Array.isArray(files) || files.length > maxFiles(code))
      throw new DomainError(`Document type ${code}: attach at most ${maxFiles(code)} file(s).`);
    for (const file of files) {
      const problem = documentProblem(file ?? {});
      if (problem) throw new DomainError(`Document type ${code}: ${problem}`);
    }
  }
}

/* Throws a 400 DomainError naming the first thing wrong with the request. `required`: the
   document type codes the request must name a file of (lasDocTypes MandatoryDocTypes, human
   2026-11-11), checked after the form's own fields. */
export function assertValidRequest({ values, documents }, { required = [] } = {}) {
  if (!values || typeof values !== "object") throw new DomainError("Request body must contain the form values.");
  // Each refusal names its form field, so the screen can take the user to it.
  const [first] = Object.entries(validateVendorRequest(values));
  if (first) throw new DomainError(first[1], 400, { field: first[0] });
  if (!VENDOR_TYPES.includes(values.vendorType)) throw new DomainError("Customer type is not a recognised value.", 400, { field: "vendorType" });
  if (!MSME_STATUSES.includes(values.msmeStatus)) throw new DomainError("MSME status is not a recognised value.", 400, { field: "msmeStatus" });
  if (values.assignedRm && !RELATIONSHIP_MANAGERS.includes(values.assignedRm))
    throw new DomainError("Relationship manager is not a recognised value.", 400, { field: "assignedRm" });
  if (!values.accurateDeclaration || !values.termsDeclaration)
    throw new DomainError("Confirm both declarations to submit this request.", 400, { field: values.accurateDeclaration ? "termsDeclaration" : "accurateDeclaration" });
  assertValidDocuments(documents);
  const missing = required.filter((code) => !(documents?.[code] || []).length);
  if (missing.length)
    throw new DomainError(`Attach the mandatory documents (${missing.join(", ")}) before sending the request.`, 400, { field: "documents" });
}
