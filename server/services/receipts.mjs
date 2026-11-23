/*
 * Collections: the receipt workflow's codes and the checks a submitted receipt must pass.
 *
 * The workflow (human, 2026-10-12): the maker submits receipts (several at once, each its
 * own record); a checker approves or rejects each; the maker then allocates an approved
 * receipt, with no second approval. The receipts are SAP's rows of ZFS_LAS_WEB_T007
 * (ZAPI_FS_LAS_WEB_T007_O4, server/integrations/sap/receipt.mjs, 2026-10-14): submission
 * POSTs them, the checker's decision PATCHes their status, and the workspace reads them
 * back. Allocation runs in SAP (action `allocate`, L-775).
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
import { normalizeUtr, utrProblem } from "./utr-rules.mjs";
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
/* 04 Asset Sold stays for one receipt only: a sale's proceeds uploaded from the sale (saleReqNo on the row). */
export const SALE_PROCEEDS_PURPOSE = "04";
/* Asset Sold/Repo Sale, Full prepayment and Partial Prepayment (2026-11-23): their receipts are used on the Prepayment
   screen only, never allocated from Allocations. Kept equal to src/pages/collections/receiptCodes.js. */
export const PREPAYMENT_ONLY_PURPOSES = ["04", "06", "09"];
export const RECEIPT_STATUS = { awaiting: "Pending", approved: "Approved", rejected: "Rejected", returned: "Reversed", allocated: "Allocated" };
/* One submission's size: a sanity bound, not a SAP limit. */
export const MAX_RECEIPTS_PER_SUBMISSION = 50;
/* SAP's limits (ZFS_LAS_WEB_T007): UtrNo is 22 characters. Amount is Edm.Decimal of
   precision 21 (since 2026-10-15; a 13-character string before), so SAP is not the limit:
   LAS keeps amounts exact in paise, which a JavaScript number does up to about
   ₹90,07,19,92,54,740, so 9999999999999.99 at most. */
export const MAX_UTR_LENGTH = 22;
export const MAX_RECEIPT_AMOUNT = 9999999999999.99;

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

const optional = (v) => (typeof v === "string" ? v.trim() : "");

/*
 * One submitted entry → the receipt record to store, or a DomainError saying what is
 * wrong with it. `seen` holds the UTR numbers earlier entries of the same submission use.
 *
 * Sanction is required (human, 2026-11-11: a receipt is accepted only against the
 * sanction's invoiced dues, integrations/sap/receipt.mjs); Disbursement stays optional.
 * Both are checked against the LAS records they will be allocated on: a sanction with no
 * LAS application cannot be allocated, and a disbursement must be an approved drawdown of
 * that sanction. (Until 2026-11-11 the sanction was optional too; receipts stored then
 * without one have no proposalId and cannot be allocated, receiptAllocate says so.)
 */
export function buildReceipt(s, u, row, batchId, seen) {
  const companyCode = required(row?.companyCode, "Company Code");
  const customer = required(row?.customer, "Customer");
  const sanctionNo = required(row?.sanctionNo, "Sanction");
  const disbursementId = optional(row?.disbursement);
  // A sale's proceeds, uploaded from the sale (human, 2026-11-19: Upload Receipt): always 04 Asset Sold,
  // which no other receipt may take any more.
  const saleReqNo = optional(row?.saleReqNo);
  if (saleReqNo && row.purpose !== SALE_PROCEEDS_PURPOSE)
    throw new DomainError(`A sale's proceeds are recorded as Purpose of Collection ${SALE_PROCEEDS_PURPOSE} (Asset Sold).`);
  const purpose = saleReqNo ? SALE_PROCEEDS_PURPOSE : oneOf(PURPOSE_OPTIONS, row.purpose, "Purpose of Collection");
  const utrType = oneOf(UTR_TYPES, row.utrType, "UTR Type");
  const utrNo = normalizeUtr(required(row.utrNo, "UTR No."));
  // The UTR's format by its type (human, 2026-11-11; utr-rules.mjs), within SAP's 22.
  const utrBad = utrProblem(utrType, utrNo);
  if (utrBad) throw new DomainError(utrBad);
  if (utrNo.length > MAX_UTR_LENGTH) throw new DomainError(`UTR No. may have at most ${MAX_UTR_LENGTH} characters.`);
  const when = isoDate(row.date);
  // A future Receipt Date is accepted (human, 2026-10-13): e.g. a post-dated cheque.
  const amount = round(number(row.amount, 0.01));
  if (amount > MAX_RECEIPT_AMOUNT) throw new DomainError(`Receipt Amount may be at most ${MAX_RECEIPT_AMOUNT.toLocaleString("en-IN")}.`);
  if (disbursementId && !sanctionNo) throw new DomainError("A Disbursement needs its Sanction.");

  let p = null,
    d = null;
  if (sanctionNo) {
    p = s.proposals.find((x) => x.companyCode === companyCode && String(x.sanctionNo ?? "") === sanctionNo);
    if (!p)
      throw new DomainError(
        `Sanction ${sanctionNo} in company code ${companyCode} has no LAS application, so a receipt on it cannot be allocated.`,
      );
    if (p.stage === 99 || p.returned) throw new DomainError(`Sanction ${sanctionNo} is not an approved sanction.`);
    if (unpadded(p.partner) !== unpadded(customer))
      throw new DomainError(`Sanction ${sanctionNo} does not belong to customer ${customer}.`);
  }
  if (disbursementId) {
    d = s.requests.find(
      (r) =>
        r.type === "Drawdown" &&
        r.proposalId === p.id &&
        (r.id === disbursementId || (r.sapSrNo && `${p.companyCode}/${r.sapSrNo}` === disbursementId)),
    );
    if (!d) throw new DomainError(`Disbursement ${disbursementId} is not a drawdown of sanction ${sanctionNo}.`);
    if (d.status !== "Approved") throw new DomainError(`Disbursement ${disbursementId} has not been approved.`);
  }
  // With no sanction, the customer is still one LAS holds in the company (the screen
  // offers only those); its name comes from that application.
  const named = p || s.proposals.find((x) => x.companyCode === companyCode && unpadded(x.partner) === unpadded(customer));
  if (!named) throw new DomainError(`Customer ${customer} has no LAS application in company code ${companyCode}.`);

  // One UTR, one receipt: a rejected receipt's UTR may be entered again.
  const key = utrNo.toUpperCase();
  if (seen.has(key) || s.receipts.some((r) => r.status !== RECEIPT_STATUS.rejected && String(r.utrNo || r.reference || "").toUpperCase() === key))
    throw new DomainError(`UTR No. ${utrNo} has already been recorded.`);
  seen.add(key);

  return {
    id: id("RCT"),
    batchId,
    proposalId: p ? p.id : null,
    companyCode,
    customerCode: customer,
    customerName: named.partnerDesc || "",
    sanctionNo,
    disbursementId: d ? d.id : "",
    // SAP's DisbursementNo: the drawdown's TRM deal, which its approval made (receipt.mjs).
    disbursementNo: d ? d.sapInstrument?.number || d.sapSrNo || d.id : "",
    disbursementDeal: d?.sapInstrument?.number || "",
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
