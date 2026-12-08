/*
 * Which of a customer's details a change request may change (human, 2026-12-07). Configuration, kept apart from the
 * onboarding locks (portal-application-rules.mjs LOCKED_FIELDS) so either can change without the other. Customer Central
 * keeps the same list (CHANGE_REQUEST_LOCKED_FIELDS on its side); edit both together. Plain data: safe in the frontend.
 *
 * Keys are the change request's field keys (the screen's names, as T045 FieldKey / change-requests.mjs FIELD map them).
 */
export const CHANGE_REQUEST_LOCKED_FIELDS = [
  // The customer's key identifications.
  "vendor_legal_name",
  "vendor_type",
  "year_established",
  "pan",
  "gstin",
  "msme_status",
  "cin",
  "udyam_number",
  "registration_number",
  "aadhaar_no",
  // The registered address (human, 2026-12-07: "Keep address locked").
  "street",
  "region",
  "postal_code",
];

export const isLockedForChange = (key) => CHANGE_REQUEST_LOCKED_FIELDS.includes(String(key ?? "").trim());
/* The locked fields among a request's changed fields. */
export const lockedIn = (fields = []) => fields.filter(isLockedForChange);
