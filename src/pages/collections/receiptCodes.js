/*
 * The receipt workflow's codes (human, 2026-10-12). Each list is technical code → the
 * description the user reads; the code is what is stored and sent, always as a string
 * ("01", never 1). server/services/receipts.mjs holds the same lists, and
 * tests/receipts.test.mjs checks the two agree.
 */
export const UTR_TYPES = [
  { value: "R", label: "RTGS" },
  { value: "N", label: "NEFT" },
  { value: "C", label: "Cheque" },
  { value: "F", label: "Fund Transfer (Internal Transfers - Same Bank)" },
  { value: "A", label: "ACH-ECS-Bank Mandate" },
  { value: "I", label: "IMPS" },
  { value: "O", label: "Other Online modes" },
  { value: "T", label: "Control Bank (Within TCL)" },
];
export const COLLECTION_PURPOSES = [
  { value: "01", label: "FD Liquidation" },
  { value: "02", label: "FD Creation" },
  { value: "03", label: "From Escrow A/c" },
  { value: "04", label: "Asset Sold/Repo Sale" },
  { value: "05", label: "Settlement" },
  { value: "06", label: "Full prepayment" },
  { value: "07", label: "Balance Transfer" },
  { value: "08", label: "Overdue" },
  // Human, 2026-11-12: a part of the principal paid before it is due (e.g. a margin shortfall
  // topped up in cash). VERIFY REQUIRED: SAP's Zpurpose domain must allow "09".
  { value: "09", label: "Partial Prepayment" },
];
/* What a new or corrected receipt may take (human, 2026-11-12: "remove from dropdown of Purpose
   of Collection 1-4 ... others keep it as it is"): every purpose but 01 FD Liquidation, 02 FD
   Creation, 03 From Escrow A/c and 04 Asset Sold/Repo Sale. Those stay in the list above so a
   receipt already saved with one is still named. */
export const RETIRED_PURPOSES = ["01", "02", "03", "04"];
export const PURPOSE_OPTIONS = COLLECTION_PURPOSES.filter((o) => !RETIRED_PURPOSES.includes(o.value));
/* Asset Sold/Repo Sale, Full prepayment and Partial Prepayment (2026-11-23): their receipts are used on the Prepayment
   screen only, never allocated from Allocations. Kept equal to server/services/receipts.mjs. */
export const PREPAYMENT_ONLY_PURPOSES = ["04", "06", "09"];

/* The description of a stored code; a code the list does not have is shown as it is. */
const describe = (list, code) => list.find((o) => o.value === code)?.label ?? (code || "—");
export const utrTypeLabel = (code) => describe(UTR_TYPES, code);
export const purposeLabel = (code) => describe(COLLECTION_PURPOSES, code);

/* LAS's receipt statuses (server/services/receipts.mjs) as the screens word them. */
export const RECEIPT_STATUS = { awaiting: "Pending", approved: "Approved", rejected: "Rejected", returned: "Reversed", allocated: "Allocated" };
export const statusLabel = (status) =>
  status === RECEIPT_STATUS.awaiting ? "Awaiting approval" : status === RECEIPT_STATUS.returned ? "Returned to maker" : status;
