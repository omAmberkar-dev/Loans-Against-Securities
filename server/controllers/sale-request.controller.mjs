/*
 * Sale of Securities (docs/SALE-OF-SECURITIES.md): the SAP routes the frontend runs (routes/sap-routes.mjs).
 * The sale request lives in SAP (T019/T020, integrations/sap/sale-request.mjs); the change of account
 * holder goes to TPI's database through the backend (integrations/tpi-transfer-db.mjs, whose browser
 * stand-in calls POST /api/svc/tpi-transfer, which first checks each line is Pledged in TPI).
 *
 *   GET  /api/sap/sale-requests?companyCode=      every request with its lines, and TPI's transfer of it
 *   POST /api/sap/sale-request                    maker: { sale } → SAP, status 01 Raised
 *   POST /api/sap/sale-request/approve            checker: { companyCode, saleReqNo, lines: [{ lineNum,
 *                                                 approvedQty }] } → SAP 02 → TPI transfer → SAP 03
 *   POST /api/sap/sale-request/reject             checker: { companyCode, saleReqNo, remarks } → SAP 07
 *   POST /api/sap/sale-request/sync               TPI's outcomes copied to SAP: the transfer's 04 / 07,
 *                                                 the sale order's 05 Sold (with its figures) / 07
 *   -- Collateral Sale (human, 2026-11-17), after the Collateral Invocation above is Transferred (04):
 *   POST /api/sap/sale-request/initiate-sale      maker: { companyCode, saleReqNo, remarks } → 09 Sale Raised
 *   POST /api/sap/sale-request/approve-sale       checker: → TPI sale order (every transferred share) → 10
 *   POST /api/sap/sale-request/reject-sale        checker: { remarks } → back to 04, the maker may initiate again
 *                                                 TPI is the broker (human, 2026-11-17): with its Sold it
 *                                                 gives the proceeds' UTR, and the sync makes the receipt
 *                                                 (T007, purpose 04, sanction level, Pending for the
 *                                                 receipt checker) and writes its number to ReceiptSrNo
 *   POST /api/sap/sale-request/settle             checker: { companyCode, saleReqNo, contractNote,
 *                                                 settlementDate, receiptSrNo, lines: [{ lineNum, soldQty,
 *                                                 saleRate, charges }] } on a Sold (05) request (TPI's
 *                                                 figures by default): the shares that left the pledge taken
 *                                                 off SAP's T003 lines, the sanction's T001 totals worked
 *                                                 out again, 06 Settled
 *
 * Testing rule (human, 2026-11-17): a sale may be raised as soon as the facility is Action Required, as the
 * Action button (the business's rule is 3 end-of-day days in a row).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { sapLasSanctionService, sapService } from "../integrations/sap/customer.mjs";
import { COLLATERAL_CURRENCY, collateralLinePath, readCollateralLines, updateLasSanction } from "../integrations/sap/loan-sanction.mjs";
import { odataErrorMessage, sapRequest } from "../integrations/sap/client.mjs";
import { createCollateralSaleDeal } from "../integrations/sap/security-deal.mjs";
import { LAS_RECEIPT_SET, buildReceiptPayload, productTypeOf, readReceiptRows } from "../integrations/sap/receipt.mjs";
import { REJECTED_STATUS } from "../integrations/sap/loan-sanction.mjs";
import { UTR_TYPES } from "../services/receipts.mjs";
import { normalizeUtr, utrProblem } from "../services/utr-rules.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import {
  SALE_STATUS,
  buildSaleRequestPayload,
  createSaleRequest,
  readSaleRequest,
  readSaleRequests,
  updateSaleLine,
  updateSaleRequest,
} from "../integrations/sap/sale-request.mjs";
import { insertSaleOrderDb, insertTransferDb, readSaleOrdersDb, readTransfersDb } from "../integrations/tpi-transfer-db.mjs";
import { SALE_ORDER_STATUS, buildSaleOrder, orderLineOf, saleOrderOf } from "../integrations/tpi-sale.mjs";
import { buildTransferRequest, transferOf } from "../integrations/tpi-transfer.mjs";
import { readPledging } from "../integrations/tpi-pledging.mjs";
import { keyOfRecord, pledgingKey } from "../../src/utils/pledging.js";
import { DomainError, permissions } from "../services/index.mjs";
import { announceSale } from "../integrations/portal-events.mjs";

const text = (v) => String(v ?? "").trim();
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");
const allowed = (key, user, words) => {
  if (!permissions[key].includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}: ${words}`, 403);
};
const service = () => sapService("lasSale");

/* Who the shares move to (config/sale-of-securities.json). */
function holderFor(companyCode) {
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(fileURLToPath(new URL("../../config/sale-of-securities.json", import.meta.url)), "utf8"));
  } catch {
    // Not there: said below.
  }
  const holder = { name: text(cfg.newAccountHolder), demat: text(cfg.targetDemat?.[companyCode]) };
  if (!holder.name || !holder.demat)
    throw new DomainError(
      `The new account holder is not set for company code ${companyCode}: fill newAccountHolder and targetDemat in config/sale-of-securities.json.`,
      503,
    );
  return holder;
}

/* TPI's transfers, or the reason they could not be read (the list still shows SAP's requests). */
const transfersOrError = (companyCode) =>
  readTransfersDb({ companyCode }).then(
    (list) => ({ list }),
    (e) => ({ error: e.message }),
  );

/* TPI's sale orders, or the reason they could not be read. */
const ordersOrError = (companyCode) =>
  readSaleOrdersDb({ companyCode }).then(
    (list) => ({ list }),
    (e) => ({ error: e.message }),
  );

export async function getSaleRequests({ res, url, user }) {
  allowed("collateralMonitorView", user, "you cannot see sale requests.");
  const companyCode = text(url.searchParams.get("companyCode"));
  if (!companyCode) throw new DomainError("Select the company code.");
  const [sales, tpi, orders] = await Promise.all([readSaleRequests(service(), companyCode), transfersOrError(companyCode), ordersOrError(companyCode)]);
  return sendJson(res, 200, {
    requests: sales.map((s) => ({
      ...s,
      tpi: tpi.list ? transferOf(tpi.list, companyCode, s.saleReqNo) : null,
      order: orders.list ? saleOrderOf(orders.list, companyCode, s.saleReqNo) : null,
    })),
    tpiError: [tpi.error && `transfers: ${tpi.error}`, orders.error && `sale orders: ${orders.error}`].filter(Boolean).join("; "),
  });
}

export async function postSaleRequest({ req, res, user }) {
  allowed("saleRaise", user, "only a maker raises a sale of securities.");
  const b = await readJsonBody(req);
  const sale = b?.sale && typeof b.sale === "object" ? b.sale : null;
  if (!sale) throw new DomainError("Send the sale request (sale: { ... }).");
  // One open sale per sanction: a request not yet finished (01 .. 05, 09, 10) blocks another.
  const open = (await readSaleRequests(service(), text(sale.companyCode))).find(
    (s) => unpad(s.srNo) === unpad(sale.srNo) && ["01", "02", "03", "04", "05", "09", "10"].includes(s.status),
  );
  if (open) throw new DomainError(`Sanction ${sale.sanctionNo || sale.srNo} already has an open sale request (${open.saleReqNo}, ${open.statusText}).`, 409);
  const saved = await createSaleRequest(service(), buildSaleRequestPayload(sale, user.username));
  // The customer is told their collateral sale is initiated (portal-events.mjs): in the background, never part of this answer.
  void announceSale("initiated", { ...sale, saleReqNo: saved.saleReqNo }, user.username);
  return sendJson(res, 200, { ok: true, request: saved, message: `Sale request ${saved.saleReqNo} sent to the checker.` });
}

/* TPI's pledging lines of the sanction, by LineNo: for the customer's demat on each line. */
async function pledgedLines(companyCode, srNo) {
  const list = await readPledging({ fresh: true });
  const key = pledgingKey(companyCode, srNo);
  return (list?.records || []).filter((r) => keyOfRecord(r) === key).flatMap((r) => r.lines || []);
}

export async function postSaleApprove({ req, res, user }) {
  allowed("saleApprove", user, "only a checker approves a sale of securities.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode),
    saleReqNo = text(b?.saleReqNo);
  let sale = await readSaleRequest(service(), companyCode, saleReqNo);
  if (!sale) throw new DomainError(`SAP holds no sale request ${saleReqNo}.`, 404);
  if (sale.createdBy && sale.createdBy === user.username) throw new DomainError("Maker and checker must be different users: you raised this sale.", 403);

  // 1 SAP: the approved quantities and status 02 (skipped when an earlier try got this far).
  if (sale.status === SALE_STATUS.raised) {
    const asked = new Map((Array.isArray(b?.lines) ? b.lines : []).map((l) => [unpad(l.lineNum), Number(l.approvedQty)]));
    for (const l of sale.lines) {
      const q = asked.has(unpad(l.lineNum)) ? asked.get(unpad(l.lineNum)) : l.proposedQty;
      if (!(q >= 0) || q > l.pledgedQty) throw new DomainError(`Line ${unpad(l.lineNum)} (${l.security}): approve between 0 and ${l.pledgedQty} shares.`, 422);
      await updateSaleLine(service(), companyCode, saleReqNo, l.lineNum, { ApprovedQty: q, Status: SALE_STATUS.approved });
    }
    await updateSaleRequest(service(), companyCode, saleReqNo, { Status: SALE_STATUS.approved }, user.username);
    sale = await readSaleRequest(service(), companyCode, saleReqNo);
  } else if (sale.status !== SALE_STATUS.approved) {
    throw new DomainError(`Sale request ${saleReqNo} is ${sale.statusText}, not awaiting approval.`, 409);
  }

  // 2 TPI: the change of account holder (a retry finds a transfer already made instead of a second one).
  const holder = holderFor(companyCode);
  const pledged = await pledgedLines(companyCode, sale.srNo);
  // The customer's demat on the pledged line: by LineNo, else (TPI without LineNo) by security.
  const dematOf = (l) =>
    (pledged.find((p) => text(p.lineNo) && unpad(p.lineNo) === unpad(l.collLineNo)) || pledged.find((p) => unpad(p.security) === unpad(l.security)))?.dematNumber || "";
  const body = buildTransferRequest(sale, { holder, dematOf });
  let record;
  try {
    record = await insertTransferDb(body);
  } catch (e) {
    if (e.status !== 409) throw new DomainError(`Approved in SAP, but TPI did not take the change of account holder: ${e.message} Approve again to retry.`, e.status || 502);
    record = transferOf(await readTransfersDb({ companyCode }), companyCode, saleReqNo);
    if (!record) throw e;
  }

  // 3 SAP: Transfer Initiated, with the new holder.
  for (const l of sale.lines.filter((x) => x.approvedQty > 0))
    await updateSaleLine(service(), companyCode, saleReqNo, l.lineNum, { Status: SALE_STATUS.transferInitiated });
  await updateSaleRequest(
    service(),
    companyCode,
    saleReqNo,
    { Status: SALE_STATUS.transferInitiated, TargetDemat: holder.demat, TpiRef: text(record?.tpiRef) || `TPI-${saleReqNo}` },
    user.username,
  );
  void announceSale("approved", sale, user.username);
  return sendJson(res, 200, { ok: true, message: `Sale request ${saleReqNo} approved and sent to TPI for the change of account holder (Transfer Initiated).` });
}

export async function postSaleReject({ req, res, user }) {
  allowed("saleApprove", user, "only a checker rejects a sale of securities.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode),
    saleReqNo = text(b?.saleReqNo),
    remarks = text(b?.remarks);
  if (remarks.length < 10) throw new DomainError("Give the reason for rejecting, at least 10 characters.");
  const sale = await readSaleRequest(service(), companyCode, saleReqNo);
  if (!sale) throw new DomainError(`SAP holds no sale request ${saleReqNo}.`, 404);
  if (sale.createdBy && sale.createdBy === user.username) throw new DomainError("Maker and checker must be different users: you raised this sale.", 403);
  if (sale.status !== SALE_STATUS.raised) throw new DomainError(`Sale request ${saleReqNo} is ${sale.statusText}: only a Raised request can be rejected.`, 409);
  await updateSaleRequest(service(), companyCode, saleReqNo, { Status: SALE_STATUS.rejected, Remarks: remarks.slice(0, 255) }, user.username);
  void announceSale("rejected", sale, user.username);
  return sendJson(res, 200, { ok: true, message: `Sale request ${saleReqNo} rejected.` });
}

/* TPI's outcome copied to SAP: every Transfer Initiated request whose TPI record is now 04 or 07. */
export async function postSaleSync({ req, res, user }) {
  allowed("collateralMonitorView", user, "you cannot update sale requests.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode);
  if (!companyCode) throw new DomainError("Select the company code.");
  const [sales, list, orders] = await Promise.all([readSaleRequests(service(), companyCode), readTransfersDb({ companyCode }), readSaleOrdersDb({ companyCode })]);
  const changed = [];
  for (const s of sales.filter((x) => x.status === SALE_STATUS.transferInitiated)) {
    const t = transferOf(list, companyCode, s.saleReqNo);
    if (!t || !["04", "07"].includes(t.status)) continue;
    for (const l of s.lines.filter((x) => x.approvedQty > 0)) {
      // By LineNo; else by security (an older pledge: TPI numbers its line itself, not as T003).
      const tl = t.lines.find((x) => unpad(x.lineNo) === unpad(l.collLineNo)) || t.lines.find((x) => unpad(x.security) === unpad(l.security));
      await updateSaleLine(service(), companyCode, s.saleReqNo, l.lineNum, {
        Status: tl?.status === "04" ? SALE_STATUS.transferred : tl?.status === "07" ? SALE_STATUS.rejected : l.status,
        ...(tl?.transferredQuantity != null && { TransferredQty: tl.transferredQuantity }),
      });
    }
    await updateSaleRequest(
      service(),
      companyCode,
      s.saleReqNo,
      t.status === "04"
        ? { Status: SALE_STATUS.transferred, TpiRef: t.tpiRef || s.tpiRef }
        : { Status: SALE_STATUS.rejected, Remarks: `TPI: ${t.rejectReason || "transfer rejected"}`.slice(0, 255) },
      user.username,
    );
    changed.push(`${s.saleReqNo} → ${t.status === "04" ? "Transferred" : "Rejected"}`);
  }
  // The Collateral Sale: TPI's 05 Sold (its figures onto each line) or 07 (back to Transferred, to initiate again).
  for (const s of sales.filter((x) => x.status === SALE_STATUS.saleInitiated)) {
    const o = saleOrderOf(orders, companyCode, s.saleReqNo);
    if (!o || ![SALE_ORDER_STATUS.sold, SALE_ORDER_STATUS.rejected].includes(o.status)) continue;
    const sold = o.status === SALE_ORDER_STATUS.sold;
    for (const l of s.lines.filter((x) => x.approvedQty > 0)) {
      const ol = orderLineOf(o, l);
      await updateSaleLine(
        service(),
        companyCode,
        s.saleReqNo,
        l.lineNum,
        sold
          ? {
              Status: SALE_STATUS.sold,
              ...(ol?.soldQuantity != null && { SoldQty: ol.soldQuantity }),
              ...(ol?.saleRate != null && { SaleRate: ol.saleRate }),
              ...(ol?.grossAmount != null && { GrossAmount: ol.grossAmount }),
              ...(ol?.charges != null && { Charges: ol.charges }),
              ...(ol?.netAmount != null && { NetAmount: ol.netAmount }),
              ...(o.contractNote && { ContractNote: o.contractNote.slice(0, 40) }),
              ...(o.settlementDate && { SettlementDate: o.settlementDate }),
            }
          : { Status: SALE_STATUS.transferred },
      );
    }
    await updateSaleRequest(
      service(),
      companyCode,
      s.saleReqNo,
      sold
        ? { Status: SALE_STATUS.sold }
        : { Status: SALE_STATUS.transferred, Remarks: `TPI: sale rejected: ${o.rejectReason || "no reason given"}`.slice(0, 255) },
      user.username,
    );
    changed.push(`${s.saleReqNo} → ${sold ? "Sold" : "Sale Rejected (back to Transferred)"}`);
    if (sold) await receiptInto(s, o, changed);
  }
  // A Sold sale whose receipt was not made by an earlier sync (TPI's UTR missing then, or SAP failed).
  for (const s of sales.filter((x) => x.status === SALE_STATUS.sold && !/[1-9]/.test(x.receiptSrNo))) {
    const o = saleOrderOf(orders, companyCode, s.saleReqNo);
    if (o?.status === SALE_ORDER_STATUS.sold) await receiptInto(s, o, changed);
  }
  return sendJson(res, 200, { ok: true, changed, message: changed.length ? `Updated from TPI: ${changed.join(", ")}.` : "Nothing new from TPI." });
}

/* The proceeds' receipt made and written to the sale's ReceiptSrNo; a failure is reported in `changed`
   (the sale stays Sold; the next sync tries again). */
async function receiptInto(sale, order, changed) {
  try {
    const srNo = await proceedsReceipt(sale, order);
    await updateSaleRequest(service(), sale.companyCode, sale.saleReqNo, { ReceiptSrNo: srNo.replace(/\D/g, "").padStart(8, "0").slice(-8) }, "TPI");
    changed.push(`${sale.saleReqNo}: proceeds' receipt ${unpad(srNo)} (Pending, for the receipt checker)`);
  } catch (e) {
    changed.push(`${sale.saleReqNo}: no receipt yet (${e.message})`);
  }
}

/*
 * The receipt of a Sold sale's net proceeds (human, 2026-11-17: TPI is the broker, and "when the sale is
 * done the TPI responds with the update and in LAS i will get the response with the reciept"): T007,
 * the sanction's (no disbursement: allocation spreads it over the sanction's dues), purpose 04 Asset
 * Sold, TPI's UTR and payment date, created by "TPI" and Pending, so a receipt checker approves it as any
 * receipt. One UTR, one receipt: a receipt SAP already holds with that UTR (not rejected) is the one.
 * Returns its SrNo.
 */
async function proceedsReceipt(sale, order) {
  const utrType = text(order.utrType),
    utrNo = normalizeUtr(order.utrNo);
  if (!utrNo) throw new DomainError("TPI has not given the payment's UTR.", 422);
  if (!UTR_TYPES.some((t) => t.value === utrType)) throw new DomainError(`TPI's UTR type "${utrType}" is not one LAS knows (${UTR_TYPES.map((t) => t.value).join(", ")}).`, 422);
  const bad = utrProblem(utrType, utrNo);
  if (bad) throw new DomainError(`TPI's UTR ${utrNo}: ${bad}`, 422);
  const amount = Math.round(order.lines.filter((l) => l.status === SALE_ORDER_STATUS.sold).reduce((t, l) => t + (Number(l.netAmount) || 0), 0) * 100) / 100;
  if (!(amount > 0)) throw new DomainError("TPI's sold lines have no net amount.", 422);
  const receipts = sapService("lasReceipt");
  const held = (await readReceiptRows(receipts)).find(
    (r) => text(r.CompanyCode) === sale.companyCode && normalizeUtr(r.UtrNo) === utrNo && text(r.Zstatus) !== REJECTED_STATUS,
  );
  if (held) return text(held.SrNo);
  const s = await loadWorkspace();
  const p = s.proposals.find((x) => x.companyCode === sale.companyCode && unpad(x.sapSrNo) === unpad(sale.srNo));
  if (!p?.sanctionNo) throw new DomainError(`SAP holds no LAS sanction with Request Id ${unpad(sale.srNo)}.`, 404);
  const body = buildReceiptPayload(
    {
      companyCode: sale.companyCode,
      customerCode: p.partner,
      sanctionNo: String(p.sanctionNo),
      date: order.paymentDate || order.settlementDate || new Date().toISOString().slice(0, 10),
      utrType,
      utrNo,
      purpose: "04",
      amount,
      createdBy: "TPI",
    },
    { productType: productTypeOf(receipts), currency: p.currency || "INR" },
  );
  const res = await sapRequest(receipts, "POST", LAS_RECEIPT_SET, "", body);
  const srNo = text(res.body?.SrNo);
  if ((res.status === 201 || res.status === 200) && srNo) return srNo;
  throw new DomainError(`SAP did not save the receipt (UTR ${utrNo}): ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/* A sale request in the state asked, else a DomainError. */
async function saleIn(companyCode, saleReqNo, status, words) {
  const sale = await readSaleRequest(service(), companyCode, saleReqNo);
  if (!sale) throw new DomainError(`SAP holds no sale request ${saleReqNo}.`, 404);
  if (sale.status !== status) throw new DomainError(`Sale request ${saleReqNo} is ${sale.statusText}: ${words}`, 409);
  return sale;
}

/* Maker: the Collateral Sale of a Transferred request (all its transferred shares) goes to the checker. */
export async function postSaleInitiate({ req, res, user }) {
  allowed("saleRaise", user, "only a maker initiates the sale of invoked collateral.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode),
    saleReqNo = text(b?.saleReqNo);
  await saleIn(companyCode, saleReqNo, SALE_STATUS.transferred, "only a Transferred request (ownership transfer complete) is put up for sale.");
  const remarks = text(b?.remarks);
  await updateSaleRequest(service(), companyCode, saleReqNo, { Status: SALE_STATUS.saleRaised, Remarks: remarks.slice(0, 255) }, user.username);
  return sendJson(res, 200, { ok: true, message: `Sale of sale request ${saleReqNo} sent to the checker (Sale Raised).` });
}

/* Checker: the sale order to TPI (every transferred share), then SAP 10 Sale Initiated. A retry finds the
   order already in TPI instead of sending a second. */
export async function postSaleApproveOrder({ req, res, user }) {
  allowed("saleApprove", user, "only a checker approves the sale of invoked collateral.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode),
    saleReqNo = text(b?.saleReqNo);
  const sale = await saleIn(companyCode, saleReqNo, SALE_STATUS.saleRaised, "not awaiting the sale's approval.");
  // The maker who initiated the sale is the request's last changer (09 is stamped by them).
  if (sale.changedBy && sale.changedBy === user.username) throw new DomainError("Maker and checker must be different users: you initiated this sale.", 403);
  const transfer = transferOf(await readTransfersDb({ companyCode }), companyCode, saleReqNo);
  // Each line by the number TPI gave it in the transfer (TPI's own pledging line).
  const lineNoOf = (l) =>
    (transfer?.lines?.find((x) => unpad(x.lineNo) === unpad(l.collLineNo)) || transfer?.lines?.find((x) => unpad(x.security) === unpad(l.security)))?.lineNo || l.collLineNo;
  const body = buildSaleOrder(sale, { lineNoOf });
  try {
    await insertSaleOrderDb(body);
  } catch (e) {
    if (e.status !== 409) throw new DomainError(`TPI did not take the sale order: ${e.message} Approve again to retry.`, e.status || 502);
    const open = saleOrderOf(await readSaleOrdersDb({ companyCode }), companyCode, saleReqNo);
    if (open?.status !== SALE_ORDER_STATUS.initiated) throw e;
  }
  for (const l of sale.lines.filter((x) => (x.transferredQty || x.approvedQty) > 0))
    await updateSaleLine(service(), companyCode, saleReqNo, l.lineNum, { Status: SALE_STATUS.saleInitiated });
  await updateSaleRequest(service(), companyCode, saleReqNo, { Status: SALE_STATUS.saleInitiated }, user.username);
  return sendJson(res, 200, { ok: true, message: `Sale of sale request ${saleReqNo} approved and sent to TPI (Sale Initiated).` });
}

/* Checker: the sale is not approved; the request goes back to Transferred, for the maker to initiate again. */
export async function postSaleRejectOrder({ req, res, user }) {
  allowed("saleApprove", user, "only a checker rejects the sale of invoked collateral.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode),
    saleReqNo = text(b?.saleReqNo),
    remarks = text(b?.remarks);
  if (remarks.length < 10) throw new DomainError("Give the reason for rejecting, at least 10 characters.");
  const sale = await saleIn(companyCode, saleReqNo, SALE_STATUS.saleRaised, "not awaiting the sale's approval.");
  if (sale.changedBy && sale.changedBy === user.username) throw new DomainError("Maker and checker must be different users: you initiated this sale.", 403);
  await updateSaleRequest(service(), companyCode, saleReqNo, { Status: SALE_STATUS.transferred, Remarks: `Sale rejected: ${remarks}`.slice(0, 255) }, user.username);
  return sendJson(res, 200, { ok: true, message: `Sale of sale request ${saleReqNo} rejected; it is back with the maker (Transferred).` });
}

/*
 * Settle a sold sale (human, 2026-11-17: "after settling we have to update the T003 table"). For each
 * line, once: a TRM sale deal, TransactionType 200, of SoldQty at SaleRate on the settlement date against
 * the T003 line's purchase deal (human, 2026-11-18), its number on the sale line's SaleTransaction (T020)
 * and on the T003 line (SaleCoCode, SalePrdType, SaleTransaction, SaleQuantity, SalesCollateral); its T003 line's Quantity less the shares that left the pledge (TPI's transferred quantity,
 * else the approved one), its MaxLoanAmount worked out again (Quantity × CollateralValue × LtvPct ÷ 100);
 * a line with nothing left is kept at quantity 0 (never deleted). The sale line then gets the sale's details and 06, so a retry never
 * takes a line's shares twice. Then the sanction's T001 totals from what T003 holds now, and the request
 * 06 Settled. ReceiptSrNo (the proceeds' receipt in T007): empty, or the number the checker types
 * (human, 2026-11-17: "keep that reciept column empty or fill the count from UI if needed").
 */
export async function postSaleSettle({ req, res, user }) {
  allowed("saleApprove", user, "only a checker settles a sale of securities.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode),
    saleReqNo = text(b?.saleReqNo);
  const sale = await readSaleRequest(service(), companyCode, saleReqNo);
  if (!sale) throw new DomainError(`SAP holds no sale request ${saleReqNo}.`, 404);
  if (sale.status !== SALE_STATUS.sold) throw new DomainError(`Sale request ${saleReqNo} is ${sale.statusText}: only a Sold sale is settled.`, 409);
  const settlementDate = /^\d{4}-\d{2}-\d{2}$/.test(text(b?.settlementDate)) ? text(b.settlementDate) : "";
  if (!settlementDate) throw new DomainError("Enter the settlement date.");
  const given = new Map((Array.isArray(b?.lines) ? b.lines : []).map((l) => [unpad(l.lineNum), l]));
  const lines = sale.lines.filter((l) => l.approvedQty > 0);

  // The sanction as the workspace reads it (its T001 header), and its T003 lines as SAP holds them now.
  const s = await loadWorkspace();
  const p = s.proposals.find((x) => x.companyCode === companyCode && unpad(x.sapSrNo) === unpad(sale.srNo));
  if (!p) throw new DomainError(`SAP holds no LAS sanction with Request Id ${unpad(sale.srNo)} in company code ${companyCode}.`, 404);
  const lasSanction = sapLasSanctionService();
  const onSap = await readCollateralLines(p, lasSanction);
  const done = [];
  const taken = new Set(); // T003 lines already matched to a sale line
  for (const l of lines) {
    if (l.status === SALE_STATUS.settled) continue; // settled by an earlier try: its shares are off T003 already
    const g = given.get(unpad(l.lineNum)) || {};
    const leftPledge = l.transferredQty || l.approvedQty;
    // The checker's figures, else TPI's (copied onto the line when it was Sold).
    const soldQty = Number(g.soldQty ?? (l.soldQty || leftPledge));
    const saleRate = Number(g.saleRate ?? l.saleRate);
    const charges = Number(g.charges ?? l.charges) || 0;
    if (!(soldQty > 0) || soldQty > leftPledge) throw new DomainError(`Line ${unpad(l.lineNum)} (${l.security}): sold units between 1 and ${leftPledge}.`, 422);
    if (!(saleRate > 0)) throw new DomainError(`Line ${unpad(l.lineNum)} (${l.security}): enter the sale rate per share.`, 422);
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
      const deal = await createCollateralSaleDeal(p, fl, purchaseTxn, { units: soldQty, price: saleRate, date: settlementDate }, sapService("trmSecDeal"));
      saleTxn = deal.number;
      saleCo = deal.companyCode || saleCo;
      salePrd = deal.productType || salePrd;
      try {
        await updateSaleLine(service(), companyCode, saleReqNo, l.lineNum, { SaleTransaction: saleTxn });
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
        `SAP did not reduce collateral line ${unpad(c.LineNum)} (${l.security}): ${odataErrorMessage(r.body, `HTTP ${r.status}.`)}${done.length ? ` Done: ${done.join("; ")}.` : ""} Settle again to finish.`,
        r.status === 412 ? 409 : 502,
      );
    const gross = Math.round(soldQty * saleRate * 100) / 100;
    await updateSaleLine(service(), companyCode, saleReqNo, l.lineNum, {
      SoldQty: soldQty,
      SaleRate: saleRate,
      GrossAmount: gross,
      Charges: charges,
      NetAmount: Math.round((gross - charges) * 100) / 100,
      ContractNote: (text(b?.contractNote) || l.contractNote).slice(0, 40),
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
  const receipt = text(b?.receiptSrNo).replace(/\D/g, "");
  if (receipt.length > 8) throw new DomainError("The receipt number has at most 8 digits.", 422);
  await updateSaleRequest(
    service(),
    companyCode,
    saleReqNo,
    { Status: SALE_STATUS.settled, ...(receipt && { ReceiptSrNo: receipt.padStart(8, "0") }) },
    user.username,
  );
  void announceSale("settled", sale, user.username);
  return sendJson(res, 200, {
    ok: true,
    message: `Sale request ${saleReqNo} settled. SAP collateral updated: ${done.join("; ") || "already done"}; sanction collateral value ${value.toFixed(2)}, max loan ${maxLoan.toFixed(2)}.`,
  });
}
