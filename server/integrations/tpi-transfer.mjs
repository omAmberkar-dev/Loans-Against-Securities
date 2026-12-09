/*
 * TPI's change of account holder (Sale of Securities, shares; docs/TPI-OWNERSHIP-TRANSFER.md, the contract
 * LAS asked TPI for on 2026-11-17): the HTTP mapping only, as tpi-pledging.mjs is for pledging.
 *
 *   URL    the OWNERSHIP_TRANSFER row of the TPI group in SAP's URL master (ZFS_LAS_WEB_URLM), with PLEDGING, once TPI gives it.
 *          Until then every call is a 503 saying so.
 *   POST   <url>  buildTransferRequest's body: one record per sale request (CompanyCode + SaleReqNo), its
 *          pledged lines by LineNo. 201 with the record. Errors { error, fields }, as pledging.
 *   GET    <url>  every record: { record_count, truncated, checked_at, records: [{ CompanyCode, SanctionNo,
 *          SaleReqNo, CustomerNo, CustomerName, NewAccountHolder, TargetDemat, Status, StatusDesc, TpiRef,
 *          RejectReason, CreatedAt, UpdatedAt, Collateral: [{ Id, LineNo, Security, ISIN, DematNumber,
 *          TransferQuantity, TransferredQuantity, Status, StatusDesc, TransferredAt, RejectReason }] }] }
 *   status 03 Transfer Initiated, 04 Transferred, 07 Transfer Rejected (the record's: its lines').
 */
import { DomainError } from "../services/errors.mjs";
import { serviceUrl } from "./identity-verification.mjs";

export const TPI_TRANSFER = "OWNERSHIP_TRANSFER";
export const TRANSFER_STATUS = { initiated: "03", transferred: "04", rejected: "07" };
const text = (v) => String(v ?? "").trim();
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
/* TPI's reason in an error answer ({ error, fields }), as tpi-pledging.mjs reads it (that module is the
   backend's alone in the frontend build, so it is not imported here). */
const tpiError = (body) => text([body?.error, body?.error?.message, body?.message].find((v) => typeof v === "string" && v.trim()));
const num8 = (v) => text(v).replace(/\D/g, "").padStart(8, "0").slice(-8);

/* The URL; a DomainError (503) while TPI has not given it. */
export function transferUrl() {
  try {
    return serviceUrl(TPI_TRANSFER);
  } catch (e) {
    throw new DomainError(`TPI's change of account holder API is not set up (${TPI_TRANSFER} in the TPI group of SAP's URL master (ZFS_LAS_WEB_URLM)). ${e.message}`, 503);
  }
}

/*
 * The POST body for a sale request as SAP holds it (sale-request.mjs saleFromSap, approved): every line with
 * its approved quantity. `holder`: { name, demat } of the lender, the new account holder; `dematOf(line)`:
 * the customer's demat the shares leave. Refused (422) when a value TPI requires is missing.
 */
export function buildTransferRequest(sale, { holder = {}, dematOf = () => "" } = {}) {
  const problems = [];
  if (!text(sale.companyCode)) problems.push("company code");
  if (!text(sale.srNo)) problems.push("the sanction's Request Id");
  if (!text(sale.saleReqNo)) problems.push("Sale Request No.");
  if (!text(sale.customerNo)) problems.push("customer");
  if (!text(holder.name)) problems.push("the new account holder's name");
  if (!text(holder.demat)) problems.push("the new account holder's demat");
  const lines = (sale.lines || []).filter((l) => (num(l.approvedQty) || 0) > 0);
  if (!lines.length) problems.push("an approved line with a quantity");
  if (problems.length) throw new DomainError(`The change of account holder cannot be sent to TPI. Missing: ${problems.join(", ")}.`, 422);
  return {
    CompanyCode: text(sale.companyCode),
    // As pledging: SanctionNo carries the sanction's Request Id (SrNo).
    SanctionNo: num8(sale.srNo),
    SaleReqNo: num8(sale.saleReqNo),
    CustomerNo: text(sale.customerNo).replace(/\D/g, "").padStart(10, "0"),
    CustomerName: text(sale.customerName),
    NewAccountHolder: text(holder.name),
    TargetDemat: text(holder.demat),
    Collateral: lines.map((l) => ({
      LineNo: num8(l.collLineNo),
      Security: text(l.security),
      ISIN: text(l.isin).toUpperCase(),
      DematNumber: text(dematOf(l)),
      TransferQuantity: num(l.approvedQty),
    })),
  };
}

/* One TPI record → LAS's. */
export const transferFromTpi = (r) => ({
  companyCode: text(r?.CompanyCode),
  sanctionNo: text(r?.SanctionNo),
  saleReqNo: text(r?.SaleReqNo),
  customerNo: text(r?.CustomerNo),
  status: text(r?.Status),
  statusDesc: text(r?.StatusDesc),
  tpiRef: text(r?.TpiRef),
  rejectReason: text(r?.RejectReason),
  updatedAt: text(r?.UpdatedAt),
  lines: (Array.isArray(r?.Collateral) ? r.Collateral : []).map((l) => ({
    id: l?.Id ?? null,
    lineNo: text(l?.LineNo),
    security: text(l?.Security),
    transferQuantity: num(l?.TransferQuantity),
    transferredQuantity: num(l?.TransferredQuantity),
    status: text(l?.Status),
    statusDesc: text(l?.StatusDesc),
    transferredAt: text(l?.TransferredAt),
    rejectReason: text(l?.RejectReason),
  })),
});

/* The record of one sale request in TPI's list, or null. */
export const transferOf = (list, companyCode, saleReqNo) =>
  (list?.records || []).find((r) => r.companyCode === text(companyCode) && num8(r.saleReqNo) === num8(saleReqNo)) || null;

async function call(url, method, body, timeout) {
  let r;
  try {
    r = await fetch(url, {
      method,
      headers: { Accept: "application/json", ...(body !== undefined && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const why = e?.name === "TimeoutError" ? `no answer in ${Math.round(timeout / 1000)} s` : e?.cause?.code || e?.message || "no connection";
    throw Object.assign(new DomainError(`TPI's change of account holder API could not be reached (${why}).`, 503), { unanswered: true });
  }
  return { status: r.status, body: await r.json().catch(() => undefined) };
}

/* Every transfer TPI holds, mapped. */
export async function readTransfers({ timeout = 15000 } = {}) {
  const r = await call(transferUrl(), "GET", undefined, timeout);
  if (r.status !== 200) {
    const why = tpiError(r.body);
    throw new DomainError(`TPI refused the transfer list (HTTP ${r.status})${why ? `: ${why}` : "."}`, 502);
  }
  if (!Array.isArray(r.body?.records)) throw new DomainError("TPI answered the transfer list in a shape LAS does not recognise (no records list).", 502);
  return { records: r.body.records.map(transferFromTpi), truncated: r.body.truncated === true, checkedAt: text(r.body.checked_at) };
}

/* POST one transfer: { status, answer }. No answer in time: the outcome is not known (read the list before
   sending again: TPI refuses a second transfer of the same SaleReqNo). */
export async function postTransfer(body, { timeout = 20000 } = {}) {
  let r;
  try {
    r = await call(transferUrl(), "POST", body, timeout);
  } catch (e) {
    if (e.unanswered) e.message += " TPI may or may not have taken it: LAS reads TPI's list before sending again.";
    throw e;
  }
  if (r.status < 200 || r.status >= 300) {
    const why = tpiError(r.body);
    const e = new DomainError(`TPI refused the change of account holder (HTTP ${r.status})${why ? `: ${why}` : "."}`, r.status >= 500 ? 502 : r.status === 409 ? 409 : 422);
    if (r.body?.fields && typeof r.body.fields === "object") e.fields = r.body.fields;
    throw e;
  }
  return { status: r.status, answer: r.body ?? null };
}
