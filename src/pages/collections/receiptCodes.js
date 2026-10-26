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
];

/* The description of a stored code; a code the list does not have is shown as it is. */
const describe = (list, code) => list.find((o) => o.value === code)?.label ?? (code || "—");
export const utrTypeLabel = (code) => describe(UTR_TYPES, code);
export const purposeLabel = (code) => describe(COLLECTION_PURPOSES, code);

/* LAS's receipt statuses (server/services/receipts.mjs) as the screens word them. */
export const RECEIPT_STATUS = { awaiting: "Pending", approved: "Approved", rejected: "Rejected", returned: "Reversed", allocated: "Allocated" };
export const statusLabel = (status) =>
  status === RECEIPT_STATUS.awaiting ? "Awaiting approval" : status === RECEIPT_STATUS.returned ? "Returned to maker" : status;
