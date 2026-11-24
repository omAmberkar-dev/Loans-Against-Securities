/*
 * The supporting documents of a customer request (Request customer account, step 3): what may be
 * uploaded, and the input checks. Shared by the server (integrations/sap/customer-documents.mjs,
 * controllers/customer-document.controller.mjs) and the screens (vendorRequest/StepAddressBank.jsx,
 * CustomerDocuments.jsx), so both refuse the same things in the same words.
 *
 * The document types are SAP's: those of DMS category C67 "Customer Documents" in ZFS_T_018
 * (read through ZFS_SD_DMSCATEGORY, integrations/sap/document-types.mjs), never a list of LAS's
 * own. Every one is optional (human, 2026-10-28), even one SAP marks IsRequired, except the
 * mandatory ones, which a request cannot be sent without: the customer type's identity card
 * (2026-11-17: an Individual's Aadhaar card, an Organization's PAN card; identityCardFor) and any
 * other type lasDocTypes.defaults.MandatoryDocTypes names. The file rules are the form's (vendor-request-rules.mjs): PDF,
 * JPG or PNG, up to 5 MB each.
 * A type, as the server hands it to the screens: { code, label, hint, required, max }.
 */
import { documentProblem, isOrganization } from "./vendor-request-rules.mjs";

/* The identity document each customer type must attach (2026-11-17, replacing "PAN card and Aadhaar
   card for every customer, an Organization without the Aadhaar card"): an Individual the Aadhaar card
   (SAP's C67 D02), an Organization the PAN card (D01). The other is optional. Any further type SAP's
   lasDocTypes.defaults.MandatoryDocTypes names stays mandatory for both. No customer type chosen yet:
   neither (the form asks for the type first). */
export const PAN_CARD = "D01";
export const AADHAAR_CARD = "D02";
const IDENTITY_CARDS = [PAN_CARD, AADHAAR_CARD];
export const identityCardFor = (values) => {
  const type = String(values?.vendorType ?? "").trim();
  return type === "Individual" ? AADHAAR_CARD : isOrganization(values) ? PAN_CARD : "";
};
/* The mandatory type codes for these form values: SAP's other mandatory ones and the customer type's card. */
export const mandatoryCodesFor = (codes, values) => {
  const card = identityCardFor(values);
  return [...(codes || []).filter((c) => !IDENTITY_CARDS.includes(c)), ...(card ? [card] : [])];
};
/* SAP's types with `required` as it holds for these form values (mandatoryCodesFor). */
export const typesFor = (types, values) =>
  types &&
  types.map((t) => {
    if (!IDENTITY_CARDS.includes(t.code)) return t;
    const required = t.code === identityCardFor(values);
    return t.required === required ? t : { ...t, required };
  });

/* The mandatory types a request's documents leave without a file: the types themselves (the
   screen names them by label). `documents`: { [code]: entries } as the screen's draft holds
   them (an entry marked `remove` is no file), or { [code]: [{ name, size }] } as submitted. */
export const missingMandatory = (types, documents) =>
  (types || []).filter((t) => t.required && !(documents?.[t.code] || []).some((e) => e && !e.remove));
/* "Attach the PAN card and the Aadhaar card before sending the request." */
export const mandatoryMessage = (missing) => {
  const names = missing.map((t) => `the ${t.label || t.code}`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `Attach ${list} before sending the request: ${missing.length > 1 ? "they are" : "it is"} mandatory.`;
};

/* How many files a type takes: "Other supporting documents" (D06) up to 3, every other type 1
   (human, 2026-10-28: as the form's slots took them). */
export const MULTI_FILE_TYPES = { D06: 30 };
export const maxFiles = (code) => MULTI_FILE_TYPES[code] || 1;

/* A type's name as listed; a code SAP no longer lists (a type deleted after its upload) shows as is. */
export const typeLabel = (types, code) => (types || []).find((t) => t.code === code)?.label || code || "Document";

/* The MIME type LAS stores a file under, from its extension, never from what the browser says:
   only these three can be uploaded, so nothing that runs in a browser is ever stored. */
const MIME_TYPES = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
export const mimeTypeOf = (name) => MIME_TYPES[String(name || "").toLowerCase().split(".").pop()] || "";

/* The types a browser shows without running anything: only these open inline (View). A link row
   with any other type (written by something other than LAS) is always a download. */
export const INLINE_TYPES = new Set(["application/pdf", "image/png", "image/jpeg"]);
export function viewMode(disposition, mimeType) {
  const inline = disposition === "inline" && INLINE_TYPES.has(mimeType);
  return { inline, mimeType: inline ? mimeType : "application/octet-stream" };
}

/* The upload routes' body cap: 5 MB as base64 is about 6.7 MB, plus the JSON around it. Every
   other route keeps the 3 MB of http/request.mjs. */
export const UPLOAD_BODY_LIMIT = 8 * 1024 * 1024;

/* The file's own name: a browser may send "C:\fakepath\x.pdf"; T017 FILE_NAME holds 200. */
export const baseName = (name) => String(name || "").split(/[\\/]/).pop().trim().slice(0, 200);

/* Standard base64 → base64url WITH its "=" padding. Without the padding the SAP gateway drops
   the last 1–2 bytes silently (L-707); Node's own "base64url" encoding omits it, so it is never
   used for what goes to SAP. */
export const toSapBase64 = (b64) => String(b64).replace(/\+/g, "-").replace(/\//g, "_");
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
export const base64Bytes = (b64) => {
  const s = String(b64);
  return Math.floor((s.length * 3) / 4) - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0);
};

/* The customer request's id (T009 REQUEST_ID, 10): LAS's are "CR" and 8 hex digits, SAP may number
   its own. Letters and digits only, so it can never break out of an OData key literal. */
export const requestIdProblem = (id) => (/^[A-Za-z0-9]{1,10}$/.test(String(id || "")) ? "" : "Enter a valid customer request id.");
/* A DMS number as the link table holds it: digits only, for the same reason. */
export const docNumberProblem = (n) => (/^\d{1,25}$/.test(String(n || "")) ? "" : "Enter a valid document number.");

/* A file sent for upload: { fileName, size, content (standard base64) }. */
export function documentFileProblem({ fileName, content, size }) {
  const name = baseName(fileName);
  if (!name) return "The file has no file name.";
  const problem = documentProblem({ name, size: Number(size) });
  if (problem) return problem;
  const b64 = String(content || "");
  if (!b64 || b64.length % 4 !== 0 || !BASE64.test(b64)) return `${name} could not be read. Pick it again.`;
  if (base64Bytes(b64) !== Number(size)) return `${name}: the file's size does not match what was sent. Pick it again.`;
  return "";
}

/* Once the request is approved (or was approved, then reversed: it has a business partner) or
   rejected, its documents are locked: they can be viewed and downloaded, not changed. */
export const documentsLocked = (request) =>
  request?.status === "Approved" || request?.status === "Rejected" || Boolean(request?.sapCustomer);
export const LOCKED_MESSAGE = "Documents are locked once the customer request is approved or rejected. They can be viewed and downloaded.";
