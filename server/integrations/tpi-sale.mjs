/*
 * The Collateral Sale's order to TPI (human, 2026-11-17: once the ownership transfer is complete the maker
 * initiates the sale, the checker approves it, and LAS sends it to TPI, who has the broker sell the shares;
 * "the sale part is handled by tpi"). Pure mapping, shared by the backend (tpi-transfer-db.mjs, which writes
 * TPI's tables collateral_sale / collateral_sale_line) and the frontend (sale-request.controller.mjs).
 * docs/TPI-PROMPT-COLLATERAL-SALE.md is TPI's side.
 *
 * Record, in TPI's JSON names (as the transfer's): { CompanyCode, SanctionNo, SaleReqNo, Attempt, CustomerNo,
 *   CustomerName, DematNumber (the lender's demat the shares are in), Status, StatusDesc, BrokerRef,
 *   ContractNote, SettlementDate, RejectReason, CreatedAt, UpdatedAt, Collateral: [{ Id, LineNo, Security,
 *   ISIN, SaleQuantity, SoldQuantity, SaleRate, GrossAmount, Charges, NetAmount, Status, StatusDesc, SoldAt,
 *   RejectReason }] }
 * Status: 03 Sale Initiated (LAS's order, with TPI), 05 Sold, 07 Sale Rejected (the record's: its lines').
 * A rejected order leaves the shares with the lender; the maker may initiate again: a new Attempt.
 */
import { DomainError } from "../services/errors.mjs";

export const SALE_ORDER_STATUS = { initiated: "03", sold: "05", rejected: "07" };
export const SALE_ORDER_TEXT = { "03": "Sale Initiated", "05": "Sold", "07": "Sale Rejected" };
const text = (v) => String(v ?? "").trim();
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const num8 = (v) => text(v).replace(/\D/g, "").padStart(8, "0").slice(-8);

/*
 * The order for a Transferred sale request as SAP holds it (sale-request.mjs saleFromSap): every line with
 * the shares TPI moved (its transferred quantity, else the approved one) is sold, all of it (human,
 * 2026-11-17). `lineNoOf(line)`: the line's number in TPI (the transfer's, which is TPI's own pledging line).
 * Refused (422) when a value TPI needs is missing.
 */
export function buildSaleOrder(sale, { attempt = 1, lineNoOf = (l) => l.collLineNo } = {}) {
  const problems = [];
  if (!text(sale.companyCode)) problems.push("company code");
  if (!text(sale.srNo)) problems.push("the sanction's Request Id");
  if (!text(sale.saleReqNo)) problems.push("Sale Request No.");
  if (!text(sale.customerNo)) problems.push("customer");
  if (!text(sale.targetDemat)) problems.push("the lender's demat (Target Demat of the transfer)");
  const lines = (sale.lines || []).filter((l) => (num(l.transferredQty) || num(l.approvedQty) || 0) > 0);
  if (!lines.length) problems.push("a transferred line with a quantity");
  if (problems.length) throw new DomainError(`The sale cannot be sent to TPI. Missing: ${problems.join(", ")}.`, 422);
  return {
    CompanyCode: text(sale.companyCode),
    SanctionNo: num8(sale.srNo),
    SaleReqNo: num8(sale.saleReqNo),
    Attempt: Number(attempt) || 1,
    CustomerNo: text(sale.customerNo).replace(/\D/g, "").padStart(10, "0"),
    CustomerName: text(sale.customerName),
    DematNumber: text(sale.targetDemat),
    Collateral: lines.map((l) => ({
      LineNo: num8(lineNoOf(l)),
      Security: text(l.security),
      ISIN: text(l.isin).toUpperCase(),
      SaleQuantity: num(l.transferredQty) || num(l.approvedQty),
    })),
  };
}

/* One TPI record → LAS's. */
export const saleOrderFromTpi = (r) => ({
  companyCode: text(r?.CompanyCode),
  sanctionNo: text(r?.SanctionNo),
  saleReqNo: text(r?.SaleReqNo),
  attempt: Number(r?.Attempt) || 1,
  status: text(r?.Status),
  statusDesc: text(r?.StatusDesc),
  brokerRef: text(r?.BrokerRef),
  contractNote: text(r?.ContractNote),
  settlementDate: text(r?.SettlementDate).slice(0, 10),
  utrType: text(r?.UtrType).toUpperCase(),
  utrNo: text(r?.UtrNo).toUpperCase(),
  paymentDate: text(r?.PaymentDate).slice(0, 10),
  rejectReason: text(r?.RejectReason),
  updatedAt: text(r?.UpdatedAt),
  lines: (Array.isArray(r?.Collateral) ? r.Collateral : []).map((l) => ({
    id: l?.Id ?? null,
    lineNo: text(l?.LineNo),
    security: text(l?.Security),
    saleQuantity: num(l?.SaleQuantity),
    soldQuantity: num(l?.SoldQuantity),
    saleRate: num(l?.SaleRate),
    grossAmount: num(l?.GrossAmount),
    charges: num(l?.Charges),
    netAmount: num(l?.NetAmount),
    status: text(l?.Status),
    statusDesc: text(l?.StatusDesc),
    soldAt: text(l?.SoldAt),
    rejectReason: text(l?.RejectReason),
  })),
});

/* The latest order (highest Attempt) of one sale request in TPI's list, or null. */
export const saleOrderOf = (list, companyCode, saleReqNo) =>
  (list?.records || [])
    .filter((r) => r.companyCode === text(companyCode) && num8(r.saleReqNo) === num8(saleReqNo))
    .sort((a, b) => b.attempt - a.attempt)[0] || null;

/* The order line of a sale line: by LineNo, else by security (an older pledge TPI numbered itself). */
export const orderLineOf = (order, line) =>
  order?.lines?.find((x) => text(x.lineNo).replace(/^0+(?=\d)/, "") === text(line.collLineNo).replace(/^0+(?=\d)/, "")) ||
  order?.lines?.find((x) => text(x.security).replace(/^0+(?=\d)/, "") === text(line.security).replace(/^0+(?=\d)/, "")) ||
  null;
