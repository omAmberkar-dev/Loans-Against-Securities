/*
 * Which fields of a Customer Onboarding portal application the LAS maker may fill in, and which must be complete before it goes on
 * (2026-11-18). The portal enforces the same lists (supplier-portal-backend, las_integration.py: EDIT_LOCKED, MAKER_REQUIRED).
 *
 *   Locked   what the customer entered and what is verified: never editable here, even when it is empty (the verified ones).
 *            Customer name, customer type and year established are the customer's identity; PAN, GSTIN, MSME, CIN, Udyam,
 *            registration and Aadhaar numbers are the verified Registration & Compliance fields.
 *   Filled   a field the customer already entered: read-only, however it reads.
 *   Empty    a field the customer left blank: the maker may fill it in, when it is one of the form's fillable fields.
 *   Required none (human, 2026-11-20): the Demat and Bank details were required before submit and approve, and are now
 *            optional there; the Demat details are asked for before a sanction and the Bank details before a drawdown.
 */

export const LOCKED_FIELDS = [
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
];

export const DEMAT_REQUIRED = ["demat_id", "dp_id", "bo_id", "depository"];
export const BANK_REQUIRED = ["account_holder_name", "bank_name", "branch_name", "bank_account_no", "ifsc_code"];
/* Optional at onboarding (human, 2026-11-20): Demat details are asked for before a sanction, Bank details before a drawdown
   (customer-readiness-rules.mjs). DEMAT_REQUIRED / BANK_REQUIRED stay the lists of those fields. */
export const MAKER_REQUIRED = [];

export const REQUIRED_LABELS = {
  demat_id: "Demat ID",
  dp_id: "DP ID",
  bo_id: "BO ID",
  depository: "Depository",
  account_holder_name: "Account Holder",
  bank_name: "Bank",
  branch_name: "Branch",
  bank_account_no: "Account No",
  ifsc_code: "IFSC",
};

/* A value the customer or the maker has entered: not missing, not blank. */
export const isFilled = (value) => value !== undefined && value !== null && String(value).trim() !== "";

/* The Demat and Bank fields still empty in these details, in form order. */
export const missingRequired = (details = {}) => MAKER_REQUIRED.filter((key) => !isFilled(details[key]));

/* The maker may fill this field: it is not locked, and the portal takes it from the maker (its editable list). */
export const isFillable = (key) => !LOCKED_FIELDS.includes(key);
