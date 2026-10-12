/*
 * Collections: the receipt workflow's codes and the checks a submitted receipt must pass.
 *
 * The workflow (human, 2026-10-12): the maker submits receipts (several at once, each its
 * own record); a checker approves or rejects each; the maker then allocates an approved
 * receipt, with no second approval. The receipts live in the LAS workspace
 * (s.receipts): no SAP receipt service exists on DS4 (the Gateway's V2 catalog, read
 * 2026-10-12, has none), so nothing here is posted to SAP — VERIFY REQUIRED once SAP
 * names one.
 *
 * Statuses (LAS's own, not SAP codes):
 *   Pending    awaiting the checker (the status a legacy receipt already carried)
 *   Approved   the checker approved; the maker may allocate it
 *   Rejected   the checker rejected it, with a reason
 *   Allocated  the maker allocated it (ledger.mjs allocate); any surplus stays on
 *              r.unallocated
 *
 * UTR Type and Purpose of Collection are the business's own lists, given on 2026-10-12.
 * The technical codes are strings and are what is stored and sent ("01", never 1);
 * src/pages/collections/receiptCodes.js holds the same lists for the screens and
 * tests/receipts.test.mjs checks the two agree.
 */
import { DomainError } from "./errors.mjs";
import { date as isoDate, id, number, round, today } from "./validation.mjs";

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
export const RECEIPT_STATUS = { awaiting: "Pending", approved: "Approved", rejected: "Rejected", allocated: "Allocated" };
/* One submission's size: a sanity bound, not a SAP limit. */
export const MAX_RECEIPTS_PER_SUBMISSION = 50;

/* A SAP number as its own screens show it, without the leading zeros ALPHA conversion adds. */
const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");

const required = (v, label) => {
  if (typeof v !== "string" || !v.trim()) throw new DomainError(`${label} is required.`);
  return v.trim();
};
/* The code exactly as listed: "1" is not "01", and a description is not a code. */
const oneOf = (list, v, label) => {
  const code = required(typeof v === "string" ? v : "", label);
  if (!list.some((o) => o.value === code)) throw new DomainError(`${label} "${code}" is not one of the listed values.`);
  return code;
};

/*
 * One submitted entry → the receipt record to store, or a DomainError saying what is
 * wrong with it. `seen` holds the UTR numbers earlier entries of the same submission use.
 * The sanction, its customer and the disbursement are checked against the LAS records
 * they must be allocated on: a sanction with no LAS application cannot be allocated.
 */
export function buildReceipt(s, u, row, batchId, seen) {
  const companyCode = required(row?.companyCode, "Company Code");
  const customer = required(row?.customer, "Customer");
  const sanctionNo = required(row?.sanctionNo, "Sanction");
  const disbursementId = required(row?.disbursement, "Disbursement");
  const purpose = oneOf(COLLECTION_PURPOSES, row.purpose, "Purpose of Collection");
  const utrType = oneOf(UTR_TYPES, row.utrType, "UTR Type");
  const utrNo = required(row.utrNo, "UTR No.");
  const when = isoDate(row.date);
  if (when > today()) throw new DomainError("Receipt Date cannot be in the future.");
  const amount = round(number(row.amount, 0.01));

  const p = s.proposals.find((x) => x.companyCode === companyCode && String(x.sanctionNo ?? "") === sanctionNo);
  if (!p)
    throw new DomainError(
      `Sanction ${sanctionNo} in company code ${companyCode} has no LAS application, so a receipt on it cannot be allocated.`,
    );
  if (p.stage === 99 || p.returned) throw new DomainError(`Sanction ${sanctionNo} is not an approved sanction.`);
  if (unpadded(p.partner) !== unpadded(customer))
    throw new DomainError(`Sanction ${sanctionNo} does not belong to customer ${customer}.`);
  const d = s.requests.find(
    (r) =>
      r.type === "Drawdown" &&
      r.proposalId === p.id &&
      (r.id === disbursementId || (r.sapSrNo && `${p.companyCode}/${r.sapSrNo}` === disbursementId)),
  );
  if (!d) throw new DomainError(`Disbursement ${disbursementId} is not a drawdown of sanction ${sanctionNo}.`);
  if (d.status !== "Approved") throw new DomainError(`Disbursement ${disbursementId} has not been approved.`);

  // One UTR, one receipt: a rejected receipt's UTR may be entered again.
  const key = utrNo.toUpperCase();
  if (seen.has(key) || s.receipts.some((r) => r.status !== RECEIPT_STATUS.rejected && String(r.utrNo || r.reference || "").toUpperCase() === key))
    throw new DomainError(`UTR No. ${utrNo} has already been recorded.`);
  seen.add(key);

  return {
    id: id("RCT"),
    batchId,
    proposalId: p.id,
    companyCode,
    customerCode: customer,
    customerName: p.partnerDesc || "",
    sanctionNo,
    disbursementId: d.id,
    disbursementNo: d.sapSrNo || d.id,
    purpose,
    utrType,
    utrNo,
    // The legacy "Bank reference" column: the UTR.
    reference: utrNo,
    amount,
    tds: 0,
    principal: false,
    date: when,
    status: RECEIPT_STATUS.awaiting,
    createdBy: u.username,
    createdOn: today(),
    allocations: [],
    unallocated: 0,
  };
}
