/*
 * Sale of Securities requests in SAP (docs/SALE-OF-SECURITIES.md; docs/abap/ZFS_LAS_WEB_T019-sale-request.md):
 * ZAPI_FS_LAS_WEB_T019_O4 (OData V4, service "lasSale" in config/sap-services.json), $metadata read from DS4
 * on 2026-11-16:
 *
 *   LasSale       key CompanyCode (4), SaleReqNo (8, SAP's: ZFS_LAS13, Computed). SrNo (8), CustomerNo (10)
 *                 and CompanyCode Immutable. SanctionNo (13), CustomerName (80), Reason (2), SanctionAmount,
 *                 MaxLoanNow, Shortfall, OsAmount (Decimal), Currency (3), Status (2), TargetDemat (16),
 *                 TpiRef (40), ReceiptSrNo (8), Remarks (255); CreatedBy/Date/Time, ChangedBy/Date/Time
 *                 written by LAS (the maker, then the checker); LocalCreatedBy/At, LocalLastChangedBy and
 *                 LastChangedAt SAP's. ETag LastChangedAt.
 *   LasSaleLine   key CompanyCode, SaleReqNo, LineNum (8, given by LAS: 00000001, …). CollLineNo (8, T003's
 *                 line_no = TPI's LineNo), Security (13), Isin (20); PledgedQty, ProposedQty, ApprovedQty,
 *                 TransferredQty, SoldQty, Price, LtvPct, SaleRate, GrossAmount, Charges, NetAmount
 *                 (Decimal), Currency, SaleTransaction (13), ContractNote (40), SettlementDate, Status (2).
 *                 ETag LocalLastChangedAt.
 *   _Lines        the request's lines: created with it in one deep POST, deleted with it.
 *
 * Pure builders and the calls; the workflow (who raises, who approves, TPI's transfer) is not here.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const SALE_SET = "LasSale";
export const SALE_LINE_SET = "LasSaleLine";
/* ZDO_LAS_SALE_STATUS. 01..04 the Collateral Invocation (the change of account holder), 09/10/05/06 the
   Collateral Sale (human, 2026-11-17): the maker initiates the sale of a Transferred request (09), the
   checker approves it and LAS sends TPI the sale order (10), TPI sells (05 Sold), the checker settles (06).
   09 and 10 are new values of the domain (docs/abap/ZFS_LAS_WEB_T019-sale-request.md). */
export const SALE_STATUS = {
  raised: "01",
  approved: "02",
  transferInitiated: "03",
  transferred: "04",
  sold: "05",
  settled: "06",
  rejected: "07",
  cancelled: "08",
  saleRaised: "09",
  saleInitiated: "10",
};
export const SALE_STATUS_TEXT = {
  "01": "Raised",
  "02": "Approved",
  "03": "Transfer Initiated",
  "04": "Transferred",
  "05": "Sold",
  "06": "Settled",
  "07": "Rejected",
  "08": "Cancelled",
  "09": "Sale Raised",
  "10": "Sale Initiated",
};
/* ZDO_LAS_SALE_REASON. */
export const SALE_REASON = { ltvThreeDays: "01", other: "02" };

const text = (v) => String(v ?? "").trim();
const quote = (v) => text(v).replace(/'/g, "''");
const num8 = (v) => text(v).replace(/\D/g, "").padStart(8, "0").slice(-8);
const money = (v) => (v == null || v === "" ? 0 : Math.round(Number(v) * 100) / 100);
const qty = (v) => (v == null || v === "" ? 0 : Math.round(Number(v) * 1000) / 1000);
/* SAP's stamps as the other LAS tables take them: the date and time in UTC. */
const stamp = (at = new Date()) => ({ date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 19) });

export const salePath = (companyCode, saleReqNo) => `${SALE_SET}(CompanyCode='${quote(companyCode)}',SaleReqNo='${quote(num8(saleReqNo))}')`;
export const saleLinePath = (companyCode, saleReqNo, lineNum) =>
  `${SALE_LINE_SET}(CompanyCode='${quote(companyCode)}',SaleReqNo='${quote(num8(saleReqNo))}',LineNum='${quote(num8(lineNum))}')`;

/*
 * The deep create body of a new request (status 01 Raised), by the maker `by`. `sale`: { companyCode, srNo,
 * sanctionNo, customerNo, customerName, reason, sanctionAmount, maxLoanNow, shortfall, osAmount, currency,
 * lines: [{ collLineNo, security, isin, pledgedQty, proposedQty, price, ltvPct }] }. Refused (422) when a
 * required value is missing, so nothing half-made reaches SAP.
 */
export function buildSaleRequestPayload(sale, by, at = new Date()) {
  const problems = [];
  if (!text(sale.companyCode)) problems.push("company code");
  if (!text(sale.srNo)) problems.push("the sanction's Request Id");
  if (!text(sale.customerNo)) problems.push("customer");
  if (!text(by)) problems.push("the maker");
  const lines = Array.isArray(sale.lines) ? sale.lines : [];
  if (!lines.length) problems.push("at least one pledged line to sell");
  lines.forEach((l, i) => {
    if (!text(l.collLineNo)) problems.push(`line ${i + 1}: the pledged line's number`);
    if (!text(l.security)) problems.push(`line ${i + 1}: security`);
    if (!(qty(l.proposedQty) > 0)) problems.push(`line ${i + 1}: quantity to sell`);
    if (qty(l.proposedQty) > qty(l.pledgedQty)) problems.push(`line ${i + 1}: more than is pledged`);
  });
  if (problems.length) throw new DomainError(`The sale request cannot be saved in SAP. Missing or wrong: ${problems.join("; ")}.`, 422);
  const t = stamp(at);
  const currency = text(sale.currency) || "INR";
  return {
    CompanyCode: text(sale.companyCode),
    SrNo: num8(sale.srNo),
    SanctionNo: text(sale.sanctionNo),
    CustomerNo: text(sale.customerNo).replace(/\D/g, "").padStart(10, "0"),
    CustomerName: text(sale.customerName).slice(0, 80),
    Reason: text(sale.reason) || SALE_REASON.ltvThreeDays,
    SanctionAmount: money(sale.sanctionAmount),
    MaxLoanNow: money(sale.maxLoanNow),
    Shortfall: money(sale.shortfall),
    OsAmount: money(sale.osAmount),
    Currency: currency,
    Status: SALE_STATUS.raised,
    CreatedBy: text(by).slice(0, 12),
    CreatedDate: t.date,
    CreatedTime: t.time,
    _Lines: lines.map((l, i) => ({
      LineNum: num8(i + 1),
      CollLineNo: num8(l.collLineNo),
      Security: text(l.security),
      Isin: text(l.isin).toUpperCase(),
      PledgedQty: qty(l.pledgedQty),
      ProposedQty: qty(l.proposedQty),
      Price: money(l.price),
      LtvPct: Number(l.ltvPct) || 0,
      Currency: currency,
      Status: SALE_STATUS.raised,
    })),
  };
}

/* A request as SAP answers it (with _Lines) → LAS's. */
export function saleFromSap(row) {
  const lines = (row?._Lines || []).map((l) => ({
    lineNum: text(l.LineNum),
    collLineNo: text(l.CollLineNo),
    security: text(l.Security),
    isin: text(l.Isin),
    pledgedQty: Number(l.PledgedQty) || 0,
    proposedQty: Number(l.ProposedQty) || 0,
    approvedQty: Number(l.ApprovedQty) || 0,
    transferredQty: Number(l.TransferredQty) || 0,
    soldQty: Number(l.SoldQty) || 0,
    price: Number(l.Price) || 0,
    ltvPct: Number(l.LtvPct) || 0,
    saleRate: Number(l.SaleRate) || 0,
    grossAmount: Number(l.GrossAmount) || 0,
    charges: Number(l.Charges) || 0,
    netAmount: Number(l.NetAmount) || 0,
    contractNote: String(l.ContractNote ?? "").trim(),
    settlementDate: String(l.SettlementDate ?? "").trim(),
    saleTransaction: text(l.SaleTransaction),
    status: text(l.Status),
    etag: l["@odata.etag"] || "",
  }));
  return {
    id: `${text(row.CompanyCode)}/${text(row.SaleReqNo)}`,
    companyCode: text(row.CompanyCode),
    saleReqNo: text(row.SaleReqNo),
    srNo: text(row.SrNo),
    sanctionNo: text(row.SanctionNo),
    customerNo: text(row.CustomerNo),
    customerName: text(row.CustomerName),
    reason: text(row.Reason),
    sanctionAmount: Number(row.SanctionAmount) || 0,
    maxLoanNow: Number(row.MaxLoanNow) || 0,
    shortfall: Number(row.Shortfall) || 0,
    osAmount: Number(row.OsAmount) || 0,
    currency: text(row.Currency),
    status: text(row.Status),
    statusText: SALE_STATUS_TEXT[text(row.Status)] || text(row.Status),
    targetDemat: text(row.TargetDemat),
    tpiRef: text(row.TpiRef),
    receiptSrNo: text(row.ReceiptSrNo),
    remarks: text(row.Remarks),
    createdBy: text(row.CreatedBy),
    createdOn: text(row.CreatedDate),
    changedBy: text(row.ChangedBy),
    changedOn: text(row.ChangedDate),
    etag: row["@odata.etag"] || "",
    lines,
  };
}

/* Every request of a company code, with its lines. */
export async function readSaleRequests(service, companyCode) {
  const filter = `$filter=${encodeURIComponent(`CompanyCode eq '${quote(companyCode)}'`)}&$expand=_Lines&$orderby=SaleReqNo desc`;
  const res = await sapRequest(service, "GET", SALE_SET, filter);
  if (res.status !== 200) throw new DomainError(`SAP could not read the sale requests: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return (res.body?.value || []).map(saleFromSap);
}

/* One request, with its lines; null when SAP holds none. */
export async function readSaleRequest(service, companyCode, saleReqNo) {
  const res = await sapRequest(service, "GET", salePath(companyCode, saleReqNo), "$expand=_Lines");
  if (res.status === 404) return null;
  if (res.status !== 200) throw new DomainError(`SAP could not read sale request ${saleReqNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return saleFromSap(res.body);
}

/* The request and its lines in one deep POST; SAP numbers it. Resolves with the saved request. */
export async function createSaleRequest(service, payload) {
  const res = await sapRequest(service, "POST", SALE_SET, "", payload);
  if (res.status !== 201 && res.status !== 200)
    throw new DomainError(`SAP did not save the sale request: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  const no = text(res.body?.SaleReqNo);
  if (!no) throw new DomainError("SAP saved the sale request but gave no Sale Request No.", 502);
  return (await readSaleRequest(service, payload.CompanyCode, no)) || saleFromSap(res.body);
}

/*
 * Changes the request's own fields (`fields` in SAP's names, e.g. { Status, TpiRef }), stamped as changed
 * by `by`. Read first for its ETag: a request changed meanwhile is refused (409), never overwritten.
 */
export async function updateSaleRequest(service, companyCode, saleReqNo, fields, by, at = new Date()) {
  const path = salePath(companyCode, saleReqNo);
  const read = await sapRequest(service, "GET", path);
  if (read.status !== 200) throw new DomainError(`SAP did not return sale request ${saleReqNo}: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, read.status === 502 ? 503 : 502);
  const t = stamp(at);
  const res = await sapRequest(service, "PATCH", path, "", { ...fields, ChangedBy: text(by).slice(0, 12), ChangedDate: t.date, ChangedTime: t.time }, {
    "if-match": read.body?.["@odata.etag"] || "*",
  });
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP did not update sale request ${saleReqNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 412 ? 409 : 502);
}

/* Changes one line's fields (SAP's names, e.g. { ApprovedQty, Status }), after reading its ETag. */
export async function updateSaleLine(service, companyCode, saleReqNo, lineNum, fields) {
  const path = saleLinePath(companyCode, saleReqNo, lineNum);
  const read = await sapRequest(service, "GET", path);
  if (read.status !== 200) throw new DomainError(`SAP did not return line ${lineNum} of sale request ${saleReqNo}: ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, read.status === 502 ? 503 : 502);
  // An amount (CURR) goes with its currency: SAP refuses "Charges" etc. without "Currency" in the same PATCH.
  const amounts = ["Price", "SaleRate", "GrossAmount", "Charges", "NetAmount"].some((k) => k in fields);
  const body = amounts && !fields.Currency ? { ...fields, Currency: text(read.body?.Currency) || "INR" } : fields;
  const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": read.body?.["@odata.etag"] || "*" });
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP did not update line ${lineNum} of sale request ${saleReqNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 412 ? 409 : 502);
}
