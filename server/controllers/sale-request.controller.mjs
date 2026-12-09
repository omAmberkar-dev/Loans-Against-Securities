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
 *                                                 gives the proceeds' UTR. Since 2026-11-19 no receipt is
 *                                                 made from it: the maker uploads it from the sale (Upload
 *                                                 Receipt → Create Receipt, filled in), and the receipt
 *                                                 checker's approval settles the sale (sap/sale-settlement.mjs).
 *                                                 The sync settles a Sold sale whose receipt is approved but
 *                                                 whose settlement did not finish then.
 *   POST /api/sap/sale-request/settle             checker, by hand (no longer on the screen): { companyCode,
 *                                                 saleReqNo, contractNote, settlementDate, receiptSrNo, lines:
 *                                                 [{ lineNum, soldQty, saleRate, charges }] } on a Sold (05)
 *                                                 request: T003 lines reduced, T001 totals, 06 Settled
 *
 * Testing rule (human, 2026-11-17): a sale may be raised as soon as the facility is Action Required, as the
 * Action button (the business's rule is 3 end-of-day days in a row).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { sapLasSanctionService, sapService } from "../integrations/sap/customer.mjs";
import { settleApprovedSales, settleSoldSale } from "../integrations/sap/sale-settlement.mjs";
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
import { insertSaleOrderDb, readSaleOrdersDb, readTransfersDb } from "../integrations/tpi-transfer-db.mjs";
import { insertCheckedTransfer } from "./tpi-transfer.controller.mjs";
import { SALE_ORDER_STATUS, buildSaleOrder, orderLineOf, saleOrderOf } from "../integrations/tpi-sale.mjs";
import { buildTransferRequest, transferOf } from "../integrations/tpi-transfer.mjs";
import { readPledging } from "../integrations/tpi-pledging.mjs";
import { keyOfRecord, pledgingKey } from "../../src/utils/pledging.js";
import { DomainError, permissions } from "../services/index.mjs";
import { announceSale } from "../integrations/portal-events.mjs";
import { closeOpenRound, logPushback, PUSHBACK_TYPES } from "../integrations/sap/pushback-log.mjs";
import { openRound, withdrawReturn } from "../integrations/sap/returns.mjs";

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
    record = await insertCheckedTransfer(body);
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
  }
  // No receipt is made from TPI's payment (human, 2026-11-19): the maker uploads it from the sale
  // (Upload Receipt). A Sold sale whose uploaded receipt a checker approved but whose settlement did not
  // finish then is settled here (sap/sale-settlement.mjs).
  const soldNow = (await readSaleRequests(service(), companyCode)).filter((x) => x.status === SALE_STATUS.sold);
  if (soldNow.length) await settleApprovedSales(await loadWorkspace(), soldNow, settlementServices(), user.username, changed);
  return sendJson(res, 200, { ok: true, changed, message: changed.length ? `Updated from TPI: ${changed.join(", ")}.` : "Nothing new from TPI." });
}

/* The SAP services a settlement writes to (sap/sale-settlement.mjs). */
const settlementServices = () => ({ sale: service(), lasSanction: sapLasSanctionService(), secDeal: sapService("trmSecDeal") });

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
  // A sale the checker pushed back is answered: its open round closes (03). The sale is with the checker either way.
  await closeOpenRound(PUSHBACK_TYPES.sale, `${companyCode}/${saleReqNo}`).catch((e) => console.error(`PUSHBACK_CLOSE_FAILED SALE ${companyCode}/${saleReqNo}: ${e.message}`));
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
  // Back to the maker is a pushback: logged first in SAP's return tables (SALE), withdrawn if the status write fails.
  const saleKey = `${companyCode}/${saleReqNo}`;
  await logPushback(PUSHBACK_TYPES.sale, saleKey, { from: "CHECKER", to: "MAKER", by: user.username, remark: remarks });
  try {
    await updateSaleRequest(service(), companyCode, saleReqNo, { Status: SALE_STATUS.transferred, Remarks: `Sale rejected: ${remarks}`.slice(0, 255) }, user.username);
  } catch (e) {
    const open = await openRound(sapService("lasReturn"), PUSHBACK_TYPES.sale, saleKey).catch(() => null);
    if (open) await withdrawReturn(sapService("lasReturn"), PUSHBACK_TYPES.sale, saleKey, open.round_no).catch(() => {});
    throw e;
  }
  return sendJson(res, 200, { ok: true, message: `Sale of sale request ${saleReqNo} rejected; it is back with the maker (Transferred).` });
}

/*
 * Settle a sold sale by hand (sap/sale-settlement.mjs settleSoldSale). Since 2026-11-19 the screen no
 * longer offers it: the receipt checker's approval of the sale's uploaded receipt settles it with TPI's
 * figures. Kept for a settlement with corrected figures, checker only.
 */
export async function postSaleSettle({ req, res, user }) {
  allowed("saleApprove", user, "only a checker settles a sale of securities.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode),
    saleReqNo = text(b?.saleReqNo);
  const settlementDate = /^\d{4}-\d{2}-\d{2}$/.test(text(b?.settlementDate)) ? text(b.settlementDate) : "";
  if (!settlementDate) throw new DomainError("Enter the settlement date.");
  const r = await settleSoldSale(await loadWorkspace(), { ...b, companyCode, saleReqNo, settlementDate }, settlementServices(), user.username);
  return sendJson(res, 200, { ok: true, message: r.message });
}
