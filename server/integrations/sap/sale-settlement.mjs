/*
 * A Sold sale's settlement and its proceeds' receipt (docs/SALE-OF-SECURITIES.md).
 *
 * Since 2026-11-19 (human: "remove those 2 buttons Receipt and Settle from that pop up ... a button
 * saying Upload Receipt which would take me to the collections page with the populated details"):
 *   1 TPI sells (05 Sold); Update from TPI copies its figures and its payment (UTR) onto the sale.
 *     No receipt is made from it any more.
 *   2 The maker opens the sale and chooses Upload Receipt: Create Receipt opens with TPI's payment
 *     filled in (purpose 04 Asset Sold, the sale's number on the row). On submit the receipt's number
 *     goes on the sale (T019 ReceiptSrNo): checkSaleReceipt before SAP saves the receipt,
 *     linkSaleReceipt after.
 *   3 The receipt checker approves it as any receipt; that approval settles the sale with TPI's
 *     figures (settleSoldSale; customer.mjs), then allocates the proceeds. Should the settlement
 *     fail, the approval stands and the next Update from TPI settles it (settleApprovedSales).
 *
 * settleSoldSale(s, input, services, by): for each line, once: a TRM sale deal, TransactionType 200,
 * of SoldQty at SaleRate on the settlement date against the T003 line's purchase deal (human,
 * 2026-11-18), its number on the sale line's SaleTransaction (T020) and on the T003 line (SaleCoCode,
 * SalePrdType, SaleTransaction, SaleQuantity, SalesCollateral); its T003 line's Quantity less the
 * shares that left the pledge (TPI's transferred quantity, else the approved one), its MaxLoanAmount
 * worked out again (Quantity × CollateralValue × LtvPct ÷ 100); a line with nothing left is kept at
 * quantity 0 (never deleted). The sale line then gets the sale's details and 06, so a retry never
 * takes a line's shares twice. Then the sanction's T001 totals from what T003 holds now, and the
 * request 06 Settled.
 *   input     { companyCode, saleReqNo, settlementDate?, contractNote?, receiptSrNo?, lines?: [{ lineNum,
 *             soldQty, saleRate, charges }] }: figures not given are TPI's (on the line since Sold);
 *             no settlement date is the line's, else today
 *   services  { sale, lasSanction, secDeal }
 */
import { DomainError, localStamp } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { COLLATERAL_CURRENCY, collateralLinePath, readCollateralLines, updateLasSanction } from "./loan-sanction.mjs";
import { createCollateralSaleDeal } from "./security-deal.mjs";
import { SALE_STATUS, readSaleRequest, readSaleRequests, updateSaleLine, updateSaleRequest } from "./sale-request.mjs";
/* portal-events.mjs is loaded when a sale settles, not here: it imports customer.mjs, which imports this file. */
const announceSale = (...a) =>
  import("../portal-events.mjs").then(
    (m) => m.announceSale(...a),
    (e) => console.error(`PORTAL_EVENT_FAILED sale settled: ${e.message}`),
  );

const text = (v) => String(v ?? "").trim();
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (v) => (ISO.test(text(v)) && !/^0+$/.test(text(v).replace(/-/g, "")) ? text(v) : "");
/* A receipt's number as T019 ReceiptSrNo holds it: 8 digits. "" for none. */
const receiptNo8 = (v) => {
  const d = text(v).replace(/\D/g, "");
  return /[1-9]/.test(d) ? d.padStart(8, "0").slice(-8) : "";
};
/* Receipt states that count as the proceeds having arrived (an approved receipt, allocated or not). */
const APPROVED = ["Approved", "Allocated"];
/* Receipt states that still hold the sale: one being decided or settled. A rejected one frees it. */
const LIVE = ["Pending", "Reversed", ...APPROVED];

/* The receipt of `receipts` (the workspace's) a sale names, or null. */
const receiptOfSale = (receipts, sale) =>
  receiptNo8(sale.receiptSrNo)
    ? (receipts || []).find((r) => r.companyCode === sale.companyCode && receiptNo8(r.srNo) === receiptNo8(sale.receiptSrNo)) || null
    : null;

/*
 * Before SAP saves a receipt for sale `saleReqNo`: the sale is Sold and holds no live receipt (one
 * rejected may be replaced). Throws a DomainError naming why not.
 */
export async function checkSaleReceipt(s, service, companyCode, saleReqNo) {
  const sale = await readSaleRequest(service, companyCode, saleReqNo);
  if (!sale) throw new DomainError(`SAP holds no sale request ${unpad(saleReqNo)} in company code ${companyCode}.`, 404);
  if (sale.status !== SALE_STATUS.sold) throw new DomainError(`Sale request ${unpad(saleReqNo)} is ${sale.statusText}: a receipt is uploaded for a Sold sale only.`, 409);
  const held = receiptOfSale(s.receipts, sale);
  if (held && LIVE.includes(held.status))
    throw new DomainError(`Sale request ${unpad(saleReqNo)} already has receipt ${unpad(held.srNo)} (${held.status}).`, 409);
  return sale;
}

/* After SAP saved it: the receipt's number on the sale (T019 ReceiptSrNo). */
export const linkSaleReceipt = (service, companyCode, saleReqNo, srNo, by) =>
  updateSaleRequest(service, companyCode, saleReqNo, { ReceiptSrNo: receiptNo8(srNo) }, by);

/*
 * The checker's approval of receipt `receipt` (the workspace's, purpose 04): the Sold sale that names
 * it settled with TPI's figures, its settlement date TPI's, else the receipt's. undefined when no
 * Sold sale names it; { status: "S", saleReqNo, message } or { status: "E", saleReqNo?, message }:
 * a failure never undoes the approval.
 */
export async function settleSaleOfReceipt(s, receipt, services, by) {
  let sale;
  try {
    sale = (await readSaleRequests(services.sale, receipt.companyCode)).find(
      (x) => x.status === SALE_STATUS.sold && receiptNo8(x.receiptSrNo) && receiptNo8(x.receiptSrNo) === receiptNo8(receipt.srNo),
    );
    if (!sale) return undefined;
    const r = await settleSoldSale(s, { companyCode: sale.companyCode, saleReqNo: sale.saleReqNo, fallbackDate: receipt.date }, services, by);
    return { status: "S", saleReqNo: sale.saleReqNo, message: r.message };
  } catch (e) {
    return { status: "E", ...(sale && { saleReqNo: sale.saleReqNo }), message: e.message };
  }
}

/* Update from TPI: every Sold sale whose receipt a checker has approved, settled (a settlement the
   approval could not finish). Each outcome in words, into `changed`. */
export async function settleApprovedSales(s, sales, services, by, changed) {
  for (const sale of sales.filter((x) => x.status === SALE_STATUS.sold)) {
    const r = receiptOfSale(s.receipts, sale);
    if (!r || !APPROVED.includes(r.status)) continue;
    try {
      await settleSoldSale(s, { companyCode: sale.companyCode, saleReqNo: sale.saleReqNo, fallbackDate: r.date }, services, by);
      changed.push(`${unpad(sale.saleReqNo)} → Settled (receipt ${unpad(r.srNo)} approved)`);
    } catch (e) {
      changed.push(`${unpad(sale.saleReqNo)}: not settled yet (${e.message})`);
    }
  }
}

export async function settleSoldSale(s, input, services, by) {
  const companyCode = text(input?.companyCode),
    saleReqNo = text(input?.saleReqNo);
  const sale = await readSaleRequest(services.sale, companyCode, saleReqNo);
  if (!sale) throw new DomainError(`SAP holds no sale request ${saleReqNo}.`, 404);
  if (sale.status !== SALE_STATUS.sold) throw new DomainError(`Sale request ${saleReqNo} is ${sale.statusText}: only a Sold sale is settled.`, 409);
  const lines = sale.lines.filter((l) => l.approvedQty > 0);
  const settlementDate =
    realDate(input?.settlementDate) || lines.map((l) => realDate(l.settlementDate)).find(Boolean) || realDate(input?.fallbackDate) || localStamp().date;
  const given = new Map((Array.isArray(input?.lines) ? input.lines : []).map((l) => [unpad(l.lineNum), l]));

  // The sanction as the workspace reads it (its T001 header), and its T003 lines as SAP holds them now.
  const p = s.proposals.find((x) => x.companyCode === companyCode && unpad(x.sapSrNo) === unpad(sale.srNo));
  if (!p) throw new DomainError(`SAP holds no LAS sanction with Request Id ${unpad(sale.srNo)} in company code ${companyCode}.`, 404);
  const lasSanction = services.lasSanction;
  const onSap = await readCollateralLines(p, lasSanction);
  const done = [];
  const taken = new Set(); // T003 lines already matched to a sale line
  for (const l of lines) {
    if (l.status === SALE_STATUS.settled) continue; // settled by an earlier try: its shares are off T003 already
    const g = given.get(unpad(l.lineNum)) || {};
    const leftPledge = l.transferredQty || l.approvedQty;
    // The figures given, else TPI's (copied onto the line when it was Sold).
    const soldQty = Number(g.soldQty ?? (l.soldQty || leftPledge));
    const saleRate = Number(g.saleRate ?? l.saleRate);
    const charges = Number(g.charges ?? l.charges) || 0;
    if (!(soldQty > 0) || soldQty > leftPledge) throw new DomainError(`Line ${unpad(l.lineNum)} (${l.security}): sold units between 1 and ${leftPledge}.`, 422);
    if (!(saleRate > 0)) throw new DomainError(`Line ${unpad(l.lineNum)} (${l.security}): TPI gave no sale rate per share.`, 422);
    // The T003 line by its number; else (a sale raised on an older pledge, whose line TPI numbered
    // itself, 00000001, not as T003) the one T003 line of that security not taken by another sale line.
    let c = onSap.get(`L${unpad(l.collLineNo)}`);
    if (!c) {
      const same = [...onSap.values()].filter((x) => unpad(x.Security) === unpad(l.security) && !taken.has(text(x.LineNum)) && !lines.some((o) => unpad(o.collLineNo) === unpad(x.LineNum)));
      const fits = same.length > 1 ? same.filter((x) => (Number(x.Quantity) || 0) >= leftPledge) : same;
      if (fits.length === 1) c = fits[0];
      else
        throw new DomainError(
          same.length
            ? `Sanction ${p.sanctionNo || unpad(sale.srNo)} has ${same.length} collateral lines of ${l.security} in SAP (${same.map((x) => unpad(x.LineNum)).join(", ")}) and none numbered ${unpad(l.collLineNo)}, so LAS cannot tell which one was sold.`
            : `SAP holds no collateral line ${unpad(l.collLineNo)} (${l.security}) on sanction ${p.sanctionNo || unpad(sale.srNo)}.${done.length ? ` Done: ${done.join("; ")}.` : ""}`,
          same.length ? 409 : 404,
        );
    }
    taken.add(text(c.LineNum));
    const doneTail = done.length ? ` Done: ${done.join("; ")}.` : "";
    // The TRM sale deal (TransactionType 200) of the sold shares, against the line's purchase deal, made once: its
    // number goes on the sale line straight away, so a retry finds it there and never posts a second.
    let saleTxn = l.saleTransaction;
    // The deal's company code and product type for T003 (as a purchase's on PurCoCode / PurPrdType); a deal made by
    // an earlier try is SAP's on the purchase's.
    let saleCo = p.companyCode,
      salePrd = text(c.PurPrdType);
    if (!saleTxn) {
      const purchaseTxn = text(c.PurTransaction);
      if (!purchaseTxn) throw new DomainError(`Collateral line ${unpad(c.LineNum)} (${l.security}) has no purchase deal in SAP, so no sale deal can be posted against it.${doneTail}`, 409);
      const fl = (p.collateralLines || []).find((x) => x.transaction === purchaseTxn) || { securityClass: text(c.Security), quantity: soldQty, unitValue: saleRate, value: 0 };
      const deal = await createCollateralSaleDeal(p, fl, purchaseTxn, { units: soldQty, price: saleRate, date: settlementDate }, services.secDeal);
      saleTxn = deal.number;
      saleCo = deal.companyCode || saleCo;
      salePrd = deal.productType || salePrd;
      try {
        await updateSaleLine(services.sale, companyCode, saleReqNo, l.lineNum, { SaleTransaction: saleTxn });
      } catch (e) {
        throw new DomainError(
          `SAP made sale deal ${saleTxn} for line ${unpad(l.lineNum)} (${l.security}), but did not record it on the sale line: ${e.message} Put ${saleTxn} in the line's SaleTransaction in SAP before settling again, or a second deal will be made.${doneTail}`,
          e.status || 502,
        );
      }
    }
    const before = Number(c.Quantity) || 0;
    const qty = Math.round((before - leftPledge) * 1000) / 1000;
    if (qty < 0) throw new DomainError(`T003 line ${unpad(c.LineNum)} holds ${before} units, fewer than the ${leftPledge} sold.`, 409);
    const path = collateralLinePath(p.companyCode, p.sapSrNo, c);
    const read = await sapRequest(lasSanction, "GET", path);
    const etag = read.body?.["@odata.etag"] || "*";
    // A line with nothing left stays, at quantity 0 (human, 2026-11-17: "keep the qunatity 0 only dont delete it").
    const r = await sapRequest(
      lasSanction,
      "PATCH",
      path,
      "",
      {
        Quantity: qty,
        MaxLoanAmount: Math.round(qty * (Number(c.CollateralValue) || 0) * (Number(c.LtvPct) || 0)) / 100,
        Currency: COLLATERAL_CURRENCY,
        // The sale on the T003 line (human, 2026-11-18): the deal (as Pur* holds the purchase), the units sold and their value.
        SaleCoCode: saleCo,
        SalePrdType: salePrd,
        SaleTransaction: saleTxn,
        SaleQuantity: soldQty,
        SalesCollateral: Math.round(soldQty * saleRate * 100) / 100,
      },
      { "if-match": etag },
    );
    if (r.status < 200 || r.status > 299)
      throw new DomainError(
        `SAP did not reduce collateral line ${unpad(c.LineNum)} (${l.security}): ${odataErrorMessage(r.body, `HTTP ${r.status}.`)}${doneTail} Settle again to finish.`,
        r.status === 412 ? 409 : 502,
      );
    const gross = Math.round(soldQty * saleRate * 100) / 100;
    await updateSaleLine(services.sale, companyCode, saleReqNo, l.lineNum, {
      SoldQty: soldQty,
      SaleRate: saleRate,
      GrossAmount: gross,
      Charges: charges,
      NetAmount: Math.round((gross - charges) * 100) / 100,
      ContractNote: (text(input?.contractNote) || l.contractNote).slice(0, 40),
      SettlementDate: settlementDate,
      SaleTransaction: saleTxn,
      Status: SALE_STATUS.settled,
    });
    done.push(`${l.security} ${before} → ${qty} (sale deal ${saleTxn})`);
  }

  // The sanction's totals from what T003 holds now (as an approved addition updates them).
  const now = [...(await readCollateralLines(p, lasSanction)).values()];
  const value = Math.round(now.reduce((t, c) => t + (Number(c.Quantity) || 0) * (Number(c.CollateralValue) || 0), 0) * 100) / 100;
  const maxLoan = Math.round(now.reduce((t, c) => t + (Number(c.MaxLoanAmount) || 0), 0) * 100) / 100;
  try {
    await updateLasSanction({ ...p, collateralValue: value, maxLoanAmount: maxLoan, ltvPercent: value ? Math.round((maxLoan / value) * 10000) / 100 : 0 }, lasSanction);
  } catch (e) {
    throw new DomainError(`The collateral lines are updated (${done.join("; ") || "already"}), but SAP did not update the sanction's totals: ${e.message} Settle again to finish.`, e.status || 502);
  }
  const receipt = text(input?.receiptSrNo).replace(/\D/g, "");
  if (receipt.length > 8) throw new DomainError("The receipt number has at most 8 digits.", 422);
  await updateSaleRequest(services.sale, companyCode, saleReqNo, { Status: SALE_STATUS.settled, ...(receipt && { ReceiptSrNo: receipt.padStart(8, "0") }) }, by);
  // The customer told on the portal (portal-events.mjs; in the background, never throws), however it was settled.
  void announceSale("settled", sale, by);
  return {
    done,
    value,
    maxLoan,
    message: `Sale request ${unpad(saleReqNo)} settled. SAP collateral updated: ${done.join("; ") || "already done"}; sanction collateral value ${value.toFixed(2)}, max loan ${maxLoan.toFixed(2)}.`,
  };
}
