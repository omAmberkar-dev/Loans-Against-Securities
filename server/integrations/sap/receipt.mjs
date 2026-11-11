/*
 * Customer receipts: one row of ZFS_LAS_WEB_T007 per receipt, through the managed RAP
 * OData V4 service ZAPI_FS_LAS_WEB_T007_O4 (entity LasWebReceipt; service "lasReceipt" in
 * config/sap-services.json). Contract from its $metadata, read 2026-10-14:
 *
 *   key       CompanyCode (4), CustomerNo (10), ProductType (3), SanctionNo (13),
 *             CollateralID (13), DisbursementNo (13), ZrecDate (Edm.Date), SrNo (8). All
 *             but SrNo are the caller's and Immutable. SrNo is SAP's: early numbering from
 *             number range ZFS_LAS03 interval 01 (2026-10-14), one interval with no
 *             sub-object, so it is unique across company codes and is the Receipt No.
 *   fields    UtrType (1), UtrNo (22), Zpurpose (2), Amount, Currency (3), Zstatus (2, the
 *             same ZDE_LAS_STATUS as LasSanction), Remark (255, "for rejection / reversal")
 *   stamps    CreatedBy/Date/Time and ChangedBy/Date/Time are writable and SAP fills none of
 *             them, so LAS writes the maker and the checker (the LAS user names, which the
 *             four-eyes rule compares) in UTC, as SAP's own stamps are (sapStamp).
 *   ETag      LocalLastChangedAt: PATCH and DELETE need If-Match, read from the GET body.
 *   allocation ZbAmt (Edm.Decimal: what remains of the receipt once allocation
 *             began) and ZaFull (nothing remains), written by the checker's allocation
 *             (allocation.mjs); a receipt never allocated has neither, so all of it remains
 *   posting   DocumentNo (10): the FI accounting document the checker's Approve posted
 *             (accounting-document.mjs), written with Zstatus 02
 *   unused    AccType, ZallcNo, Flow, FlowDesc, Zupd, ZcancFlag, ZcancApp, ZrefundAmt,
 *             ZrefundFlag, ZwriteOff: refunds and cancellations, none of which LAS sends yet.
 *
 * Amount, ZbAmt and ZrefundAmt are Edm.Decimal (precision 21) since 2026-10-15; they were
 * 13-character TB_RFHA strings before. They are sent as JSON numbers, rounded to the
 * paisa: SAP refuses a string there ("Property 'Amount' … has invalid value '1.00'").
 * SanctionNo, CollateralID and DisbursementNo are T_RFHA (conversion exit ALPHA), and
 * CustomerNo is BU_PARTNER: ALPHA too, so SAP may answer them without the leading zeros
 * LAS sent; they are compared unpadded.
 *
 * Mapping (human, 2026-10-14):
 *   ProductType     the service's defaults.ProductType, "LAS" (the facility's product type)
 *   SanctionNo      the facility number, blank when the receipt names none
 *   CollateralID    blank: a receipt names no collateral
 *   DisbursementNo  the drawdown's TRM deal (Interest Rate Instrument), blank when none
 *   Zstatus         01 pending on create; the checker's decision sets 02 (+ DocumentNo) or
 *                   03 (+ Remark)
 *
 * When LAS writes: one POST per receipt at the maker's submission, all or nothing (a
 * refused row deletes the rows already made); one PATCH at the checker's decision.
 */
import { DomainError, command } from "../../services/index.mjs";
import { MAX_RECEIPT_AMOUNT, RECEIPT_STATUS } from "../../services/receipts.mjs";
import { needsInvoice, noInvoicedDueMessage, openInvoicedDue } from "../../../src/utils/invoicedDues.js";
import { postReceiptDocument } from "./accounting-document.mjs";
import { readDealFlows } from "./flow-posting.mjs";
import { flowPayment, readCompanyDues } from "./allocation.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { APPROVED_STATUS, CREATE_STATUS, REJECTED_STATUS, RETURNED_STATUS, sapStamp } from "./loan-sanction.mjs";
import { readAll } from "./security-class.mjs";

export const LAS_RECEIPT_SET = "LasWebReceipt";
/* SAP's bound action that allocates the receipt to its dues (ZBP_FS_LAS_WEB_T007, L-775),
   as of its AllocationDate: it writes T008, T007 and the history T013 in one LUW and answers
   the receipt with ZallcNo / ZbAmt / ZaFull (allocation.mjs allocateReceipts). */
export const ALLOCATE_ACTION = "com.sap.gateway.srvd_a2x.zapi_fs_las_web_t007_o4.v0001.allocate";
/* SAP's receipt status → LAS's. Looked up when called: loan-sanction.mjs is part of an
   import cycle, so its codes are not initialised yet when this module loads. */
const statusOf = (code) =>
  ({
    [CREATE_STATUS]: RECEIPT_STATUS.awaiting,
    [APPROVED_STATUS]: RECEIPT_STATUS.approved,
    [REJECTED_STATUS]: RECEIPT_STATUS.rejected,
    [RETURNED_STATUS]: RECEIPT_STATUS.returned,
  })[code];

const quote = (v) => String(v ?? "").replace(/'/g, "''");
const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");

export const productTypeOf = (service) => text(service?.defaults?.ProductType) || "LAS";

/* The row's full key, as SAP answered it. */
export const receiptKeyOf = (row) => ({
  CompanyCode: text(row.CompanyCode),
  CustomerNo: text(row.CustomerNo),
  ProductType: text(row.ProductType),
  SanctionNo: text(row.SanctionNo),
  CollateralID: text(row.CollateralID),
  DisbursementNo: text(row.DisbursementNo),
  ZrecDate: text(row.ZrecDate),
  SrNo: text(row.SrNo),
});
/* ZrecDate is Edm.Date: a key literal without quotes. */
export const receiptPath = (k) =>
  `${LAS_RECEIPT_SET}(CompanyCode='${quote(k.CompanyCode)}',CustomerNo='${quote(k.CustomerNo)}',ProductType='${quote(k.ProductType)}',` +
  `SanctionNo='${quote(k.SanctionNo)}',CollateralID='${quote(k.CollateralID)}',DisbursementNo='${quote(k.DisbursementNo)}',` +
  `ZrecDate=${k.ZrecDate},SrNo='${quote(k.SrNo)}')`;

/* Now, as SAP's stamps are kept: UTC date and time. */
function utcStamp(at = new Date()) {
  const iso = at.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
}
/* A LAS user name as SAP's ERNAM/AENAM hold it (12 characters). */
const sapUser = (username) => String(username || "").slice(0, 12);

/* What remains of a receipt to allocate, in paise (exact): ZbAmt once allocation began,
   nothing once ZaFull, else the whole Amount. */
export function receiptRemaining(row) {
  if (row.ZaFull === true) return 0;
  const left = Math.round(Number(text(row.ZbAmt) || 0) * 100);
  return left > 0 ? left : Math.round(Number(text(row.Amount) || 0) * 100);
}

/* A receipt as receiptSubmit built it → its create body. */
export function buildReceiptPayload(r, { productType = "LAS", currency = "INR" } = {}, at = new Date()) {
  // Edm.Decimal: a JSON number, to the paisa.
  const amount = Math.round(Number(r.amount) * 100) / 100;
  if (!(amount <= MAX_RECEIPT_AMOUNT))
    throw new DomainError(`Receipt amount ${r.amount} is above the largest receipt LAS sends to SAP (${MAX_RECEIPT_AMOUNT}).`);
  const stamp = utcStamp(at);
  return {
    CompanyCode: r.companyCode,
    CustomerNo: r.customerCode,
    ProductType: productType,
    SanctionNo: r.sanctionNo || "",
    CollateralID: "",
    DisbursementNo: r.disbursementDeal || "",
    ZrecDate: r.date,
    UtrType: r.utrType,
    UtrNo: r.utrNo,
    Zpurpose: r.purpose,
    Amount: amount,
    Currency: currency,
    Zstatus: CREATE_STATUS,
    CreatedBy: sapUser(r.createdBy),
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
  };
}

/*
 * One LasWebReceipt row → the receipt the rules and screens work on, joined to the LAS
 * application of its sanction and the drawdown of its TRM deal. Who made and decided it
 * are the LAS users LAS wrote; SAP upper-cases them, LAS user names are lower case.
 */
export function receiptFromSap(row, { proposals = [], requests = [], customers = [] } = {}) {
  const key = receiptKeyOf(row);
  const decided = statusOf(text(row.Zstatus)) || text(row.Zstatus) || RECEIPT_STATUS.awaiting;
  // An approved receipt with nothing left to allocate (ZaFull) is allocated.
  const status = decided === RECEIPT_STATUS.approved && row.ZaFull === true ? RECEIPT_STATUS.allocated : decided;
  const remaining = decided === RECEIPT_STATUS.approved ? receiptRemaining(row) / 100 : 0;
  const p = key.SanctionNo
    ? proposals.find((x) => x.companyCode === key.CompanyCode && x.sanctionNo && unpadded(x.sanctionNo) === unpadded(key.SanctionNo))
    : undefined;
  const d = key.DisbursementNo
    ? requests.find((x) => x.type === "Drawdown" && x.sapInstrument?.number && unpadded(x.sapInstrument.number) === unpadded(key.DisbursementNo))
    : undefined;
  const named =
    p ||
    proposals.find((x) => x.companyCode === key.CompanyCode && unpadded(x.partner) === unpadded(key.CustomerNo));
  const created = sapStamp(row.CreatedDate, row.CreatedTime),
    changed = sapStamp(row.ChangedDate, row.ChangedTime);
  const decidedBy = text(row.ChangedBy).toLowerCase();
  return {
    id: `${key.CompanyCode}/${key.SrNo}`,
    sapKey: key,
    srNo: key.SrNo,
    proposalId: p?.id || null,
    companyCode: key.CompanyCode,
    customerCode: key.CustomerNo,
    customerName: named?.partnerDesc || customers.find((c) => unpadded(c.sapCustomer) === unpadded(key.CustomerNo))?.name || "",
    sanctionNo: key.SanctionNo,
    disbursementId: d?.id || "",
    disbursementNo: key.DisbursementNo,
    productType: key.ProductType,
    purpose: text(row.Zpurpose),
    utrType: text(row.UtrType),
    utrNo: text(row.UtrNo),
    reference: text(row.UtrNo),
    // The FI accounting document the approval posted; SAP may answer it zero-filled.
    documentNo: /[1-9]/.test(text(row.DocumentNo)) ? text(row.DocumentNo) : "",
    amount: Number(row.Amount) || 0,
    // ZbAmt as SAP holds it: the balance the Prepayment screen lists (0 when initial).
    balance: Number(row.ZbAmt) || 0,
    currency: text(row.Currency) || "INR",
    tds: 0,
    principal: false,
    date: key.ZrecDate,
    status,
    createdBy: text(row.CreatedBy).toLowerCase(),
    createdOn: created.date,
    ...(decided === RECEIPT_STATUS.approved && { approvedBy: decidedBy, approvedOn: changed.date }),
    ...(status === RECEIPT_STATUS.rejected && { rejectedBy: decidedBy, rejectedOn: changed.date, reason: text(row.Remark) }),
    ...(status === RECEIPT_STATUS.returned && { returnedBy: decidedBy, returnedOn: changed.date, reason: text(row.Remark) }),
    // Cancelled or written off: never allocated (the prototype's get_master_data).
    cancelled: row.ZcancFlag === true || !!text(row.ZcancApp),
    writtenOff: !!text(row.ZwriteOff),
    // Its allocations are the T008 flows that name it (sap-workspace.mjs).
    allocations: [],
    remaining,
    unallocated: remaining,
  };
}

/* Every row, in SAP's own shape. */
export const readReceiptRows = (service) => readAll(service, LAS_RECEIPT_SET, "", "receipt list");

const sapFailed = (message, status) => Object.assign(new DomainError(message, status), { audit: "SAP_RECEIPT_FAILED" });

/* Removes a row SAP made; one it no longer has counts as removed. */
async function deleteReceiptRow(service, key) {
  const path = receiptPath(key);
  const read = await sapRequest(service, "GET", path);
  if (read.status === 404) return;
  const etag = read.body?.["@odata.etag"];
  if (read.status !== 200 || !etag) throw new Error(odataErrorMessage(read.body, `HTTP ${read.status}.`));
  const res = await sapRequest(service, "DELETE", path, "", undefined, { "if-match": etag });
  if (res.status !== 204 && res.status !== 200) throw new Error(odataErrorMessage(res.body, `HTTP ${res.status}.`));
}

/*
 * Receipts against invoiced dues (src/utils/invoicedDues.js, human, 2026-11-11): each receipt
 * whose purpose needs an invoice must find, on its disbursement's TRM deal (or, with none
 * chosen, on any approved drawdown of its sanction), a flow SAP has invoiced that approved
 * receipts have not fully paid. SAP's flows (TreasuryFlow, service trmFlowPost) say what is
 * invoiced; its dues (T008, service lasAllocation) what is paid. Every receipt that fails is
 * named together; a deal SAP cannot read refuses the submission rather than letting it through.
 * `receipts` are the records receiptSubmit / receiptResubmit built and `requests` the
 * workspace's; `numbered` prefixes each problem "Receipt n: ", as a submission's are.
 */
export async function checkInvoicedDues({ receipts, requests, numbered = true }, { flows, allocation } = {}) {
  const pending = receipts.map((r, i) => ({ r, i })).filter(({ r }) => needsInvoice(r.purpose));
  if (!pending.length) return;
  if (!flows || !allocation)
    throw new DomainError("SAP's cashflow or dues service is not configured, so LAS cannot confirm the dues are invoiced. No receipt was submitted.", 503);
  const dealsOf = (r) => {
    const own = unpadded(r.disbursementDeal || r.disbursementNo);
    if (own) return [own];
    return requests
      .filter((x) => x.type === "Drawdown" && x.proposalId && x.proposalId === r.proposalId && x.status === "Approved")
      .map((x) => unpadded(x.sapInstrument?.number))
      .filter(Boolean);
  };
  const flowReads = new Map(),
    dueReads = new Map();
  const flowsOf = (companyCode, deal) => {
    const k = `${companyCode}|${deal}`;
    if (!flowReads.has(k)) flowReads.set(k, readDealFlows(flows, { companyCode, deal }));
    return flowReads.get(k);
  };
  const duesOf = (companyCode) => {
    if (!dueReads.has(companyCode)) dueReads.set(companyCode, readCompanyDues(allocation, companyCode));
    return dueReads.get(companyCode);
  };
  const problems = [];
  for (const { r, i } of pending) {
    const label = numbered ? `Receipt ${i + 1}: ` : "";
    const disbursement = r.disbursementId || r.disbursementNo || "";
    const deals = dealsOf(r);
    let open = false;
    for (const deal of deals) {
      const [dealFlows, dues] = await Promise.all([flowsOf(r.companyCode, deal), duesOf(r.companyCode)]);
      if (dealFlows.some((f) => openInvoicedDue({ ...f, ...flowPayment(f, dues) }))) {
        open = true;
        break;
      }
    }
    if (!open) problems.push(`${label}${noInvoicedDueMessage(r.sanctionNo, disbursement)}`);
  }
  if (problems.length) throw new DomainError(problems.join("\n"));
}

/* Submissions being sent to SAP, by what was asked, so a double click cannot make two sets. */
const inFlight = new Set();

/*
 * receiptSubmit's SAP half, run by prepareCommand before the command: the submission is
 * first checked whole on a throwaway copy (every row, every problem named), then each
 * receipt is POSTed. SAP numbers each row, so nothing is retried blindly; a refused row
 * deletes the ones already made, so SAP keeps all of the submission or none of it.
 * Before any POST, each receipt that needs one must have an invoiced due outstanding
 * (checkInvoicedDues, read through `dues`: { flows, allocation }).
 * Returns [{ companyCode, srNo }] in the order submitted.
 */
export async function createReceiptRows(s, u, b, service, dues) {
  const draft = structuredClone(s);
  const { id } = command(draft, u, "receiptSubmit", b);
  const ids = String(id).split(", ");
  const receipts = ids.map((x) => draft.receipts.find((r) => r.id === x));
  // SAP keys a disbursement by its TRM deal; an approved drawdown always has one in SAP.
  const noDeal = receipts.findIndex((r) => r.disbursementId && !r.disbursementDeal);
  if (noDeal >= 0)
    throw new DomainError(`Receipt ${noDeal + 1}: Disbursement ${receipts[noDeal].disbursementId} has no TRM deal in SAP, so SAP cannot record a receipt on it.`);
  await checkInvoicedDues({ receipts, requests: draft.requests }, dues);
  const claim = `${u.username}|${JSON.stringify(b)}`;
  if (inFlight.has(claim)) throw new DomainError("These receipts are already being sent to SAP. Wait for it to finish.", 409);
  inFlight.add(claim);
  const made = [];
  try {
    for (const [i, r] of receipts.entries()) {
      const p = r.proposalId ? draft.proposals.find((x) => x.id === r.proposalId) : undefined;
      const body = buildReceiptPayload(r, { productType: productTypeOf(service), currency: p?.currency || "INR" });
      const res = await sapRequest(service, "POST", LAS_RECEIPT_SET, "", body);
      const srNo = text(res.body?.SrNo);
      if ((res.status === 201 || res.status === 200) && srNo) {
        made.push(receiptKeyOf({ ...body, ...res.body }));
        continue;
      }
      const reason =
        res.status === 502
          ? `SAP could not be reached. ${odataErrorMessage(res.body)} SAP may still have saved it: check LasWebReceipt for UTR ${r.utrNo} before submitting again.`
          : res.status === 201 || res.status === 200
            ? `SAP answered HTTP ${res.status} without a receipt number (SrNo); check LasWebReceipt for UTR ${r.utrNo}.`
            : odataErrorMessage(res.body, `HTTP ${res.status}.`);
      let undone = "";
      if (made.length) {
        const left = [];
        for (const k of made)
          await deleteReceiptRow(service, k).catch((e) => left.push(`${k.SrNo} (${e.message})`));
        undone = left.length
          ? ` Removing the receipts SAP had already saved failed for ${left.join(", ")}: delete them in SAP.`
          : ` The ${made.length} receipt${made.length === 1 ? "" : "s"} SAP had already saved (${made.map((k) => k.SrNo).join(", ")}) ${made.length === 1 ? "was" : "were"} removed again.`;
      }
      throw sapFailed(`Nothing was submitted. SAP did not save receipt ${i + 1} (UTR ${r.utrNo}): ${reason}${undone}`, res.status === 502 ? 503 : 502);
    }
    return made.map((k) => ({ companyCode: k.CompanyCode, srNo: k.SrNo }));
  } finally {
    inFlight.delete(claim);
  }
}

/*
 * The checker's Approve or Reject, run by prepareCommand before the command: the decision
 * is first run on a throwaway copy (checker role, four eyes, still pending, a reason for a
 * rejection), then the row gets Zstatus 02 or 03, the rejection's reason as Remark, and
 * the checker as ChangedBy, with the row's ETag. A 412 (changed since read) is retried
 * once. Returns { srNo, companyCode, status } and, on an approval, document.
 *
 * Approve posts the receipt's FI accounting document first (accounting-document.mjs), from
 * the row as SAP holds it once it is read as still pending, and writes its number to the
 * row's DocumentNo with Zstatus 02 in the same PATCH: SAP never holds an approved receipt
 * without its document. The two are separate SAP transactions. A document posted whose
 * receipt update then fails stays posted (only Reverse undoes it); the error names it, and
 * approving again finds it by its reference rather than posting a second. A pending row
 * that already names a DocumentNo keeps that document.
 */
/* Decisions being sent to SAP, by receipt, so a double click cannot send two (the second
   is refused at once instead of reaching SAP and failing on the ETag). */
const deciding = new Set();
export async function decideReceiptRow(s, u, action, b, service, accounting) {
  const draft = structuredClone(s);
  command(draft, u, action, b);
  if (deciding.has(b.id)) throw new DomainError(`Receipt ${b.id} is already being decided in SAP. Wait for it to finish.`, 409);
  deciding.add(b.id);
  try {
    return await writeDecision(s, u, action, b, service, draft, accounting);
  } finally {
    deciding.delete(b.id);
  }
}
async function writeDecision(s, u, action, b, service, draft, accounting) {
  const r = s.receipts.find((x) => x.id === b.id);
  const decided = draft.receipts.find((x) => x.id === b.id);
  const status = action === "receiptApprove" ? APPROVED_STATUS : action === "receiptReject" ? REJECTED_STATUS : RETURNED_STATUS;
  const stamp = utcStamp();
  const body = {
    Zstatus: status,
    ...(status !== APPROVED_STATUS && { Remark: String(decided.reason || "").slice(0, 255) }),
    ChangedBy: sapUser(u.username),
    ChangedDate: stamp.date,
    ChangedTime: stamp.time,
  };
  const path = receiptPath(r.sapKey);
  let document;
  // Once a document is posted, every failure names it: it is not undone.
  const posted = () =>
    document
      ? ` Accounting document ${document.number}${document.fiscalYear ? ` (fiscal year ${document.fiscalYear})` : ""} is posted in SAP and was not reversed; ` +
        `approving the receipt again records that document instead of posting another.`
      : "";
  for (let attempt = 1; ; attempt++) {
    const read = await sapRequest(service, "GET", path);
    if (read.status === 502) throw sapFailed(`SAP could not be reached, so the decision on receipt ${r.srNo} was not recorded. ${odataErrorMessage(read.body)}${posted()}`, 503);
    if (read.status === 404) throw sapFailed(`SAP has no receipt ${r.srNo} in company code ${r.companyCode}, so the decision was not saved.${posted()}`, 404);
    const etag = read.body?.["@odata.etag"];
    if (read.status !== 200 || !etag) throw sapFailed(`SAP did not return receipt ${r.srNo} with an ETag, so its status cannot be changed safely.${posted()}`, 502);
    if (text(read.body.Zstatus) !== CREATE_STATUS) throw new DomainError(`Receipt ${r.srNo} has already been decided in SAP. Refresh the list.${posted()}`);
    if (status === APPROVED_STATUS) {
      const held = text(read.body.DocumentNo);
      if (!document && /[1-9]/.test(held)) document = { number: held, fiscalYear: "", companyCode: r.companyCode, reused: true };
      document ??= await postReceiptDocument(accounting, receiptFromSap(read.body));
      body.DocumentNo = document.number;
    }

    const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": etag });
    if (res.status >= 200 && res.status <= 299) return { srNo: r.srNo, companyCode: r.companyCode, status, ...(document && { document }) };
    if (res.status === 412 && attempt === 1) continue;
    if (res.status === 502)
      throw sapFailed(`SAP could not be reached, so the decision on receipt ${r.srNo} was not confirmed. ${odataErrorMessage(res.body)} Refresh the list to see whether SAP applied it before deciding again.${posted()}`, 503);
    throw sapFailed(
      document
        ? `Receipt ${r.srNo} was not approved: its accounting document was posted, but SAP did not record the receipt's approval: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}${posted()}`
        : `SAP did not record the decision on receipt ${r.srNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
      502,
    );
  }
}

/* The maker's correction may change the purpose, so the corrected receipt is checked against
   the invoiced dues as a new one is. One stored before the sanction was required (no
   sanction) predates the rule and is not checked. */
export async function resubmitReceiptRow(s, u, b, service, dues) {
  const draft = structuredClone(s);
  command(draft, u, "receiptResubmit", b);
  const r = draft.receipts.find((x) => x.id === b.id);
  if (text(r.sanctionNo)) await checkInvoicedDues({ receipts: [r], requests: draft.requests, numbered: false }, dues);
  if (deciding.has(b.id)) throw new DomainError(`Receipt ${r.srNo} is already being decided in SAP. Wait for it to finish.`, 409);
  deciding.add(b.id);
  try {
    const path = receiptPath(r.sapKey);
    for (let attempt = 1; ; attempt++) {
      const read = await sapRequest(service, "GET", path);
      if (read.status === 502) throw sapFailed(`SAP could not be reached, so receipt ${r.srNo} was not resubmitted. ${odataErrorMessage(read.body)}`, 503);
      if (read.status === 404) throw sapFailed(`SAP has no receipt ${r.srNo} in company code ${r.companyCode}.`, 404);
      const etag = read.body?.["@odata.etag"];
      if (read.status !== 200 || !etag) throw sapFailed(`SAP did not return receipt ${r.srNo} with an ETag, so it cannot be resubmitted safely.`, 502);
      if (text(read.body.Zstatus) !== RETURNED_STATUS) throw new DomainError(`Receipt ${r.srNo} is no longer returned by the checker. Refresh the list.`, 409);
      const stamp = utcStamp();
      const body = {
        Zstatus: CREATE_STATUS,
        Zpurpose: r.purpose,
        UtrType: r.utrType,
        UtrNo: r.utrNo,
        Amount: Math.round(Number(r.amount) * 100) / 100,
        ChangedBy: sapUser(u.username),
        ChangedDate: stamp.date,
        ChangedTime: stamp.time,
      };
      const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": etag });
      if (res.status >= 200 && res.status <= 299) return { srNo: r.srNo, companyCode: r.companyCode, status: CREATE_STATUS };
      if (res.status === 412 && attempt === 1) continue;
      if (res.status === 502) throw sapFailed(`SAP could not confirm the resubmission of receipt ${r.srNo}. Refresh the queue to see whether SAP applied it.`, 503);
      throw sapFailed(`SAP did not resubmit receipt ${r.srNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
    }
  } finally {
    deciding.delete(b.id);
  }
}
