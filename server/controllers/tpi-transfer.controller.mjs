/*
 * TPI's change of account holder (Sale of Securities; docs/TPI-OWNERSHIP-TRANSFER.md), the backend's: TPI's
 * database is reached with credentials only the backend holds (integrations/tpi-transfer-db.mjs), so the
 * frontend calls these, as it calls /api/svc/tpi-pledging. No SAP call here.
 *
 *   GET  /api/svc/tpi-transfer?companyCode=   every transfer, as TPI's list (tpi-transfer.mjs shape)
 *   POST /api/svc/tpi-transfer { transfer }   checker: one transfer (buildTransferRequest's body), after
 *                                             checking each line against TPI's pledging list: Pledged (02),
 *                                             with at least the quantity asked
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { insertSaleOrderDb, insertTransferDb, pledgingLinesDb, readSaleOrdersDb, readTransfersDb } from "../integrations/tpi-transfer-db.mjs";
import { readPledging } from "../integrations/tpi-pledging.mjs";
import { keyOfRecord, pledgingKey } from "../../src/utils/pledging.js";
import { DomainError, permissions } from "../services/index.mjs";

const text = (v) => String(v ?? "").trim();
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");

export async function getTpiTransfers({ res, url, user }) {
  if (!permissions.collateralMonitorView.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see collateral transfers.`, 403);
  return sendJson(res, 200, await readTransfersDb({ companyCode: text(url.searchParams.get("companyCode")) }));
}

/* Each line must be Pledged (02) in TPI's pledging list with at least the quantity to transfer. */
export function pledgedProblems(list, t) {
  const key = pledgingKey(t.CompanyCode, t.SanctionNo);
  const lines = (list?.records || []).filter((r) => keyOfRecord(r) === key).flatMap((r) => r.lines || []);
  return (t.Collateral || []).flatMap((c) => {
    // By LineNo; a TPI line without one (TPI's list stopped sending it, 2026-11-17) by its security.
    const held = lines.filter(
      (l) => text(l.status) === "02" && (text(l.lineNo) ? unpad(l.lineNo) === unpad(c.LineNo) : unpad(l.security) === unpad(c.Security)),
    );
    if (!held.length) return [`line ${c.LineNo} (${c.Security}) is not Pledged in TPI`];
    const qty = held.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
    return Number(c.TransferQuantity) > qty ? [`line ${c.LineNo} has ${qty} pledged, less than the ${c.TransferQuantity} to transfer`] : [];
  });
}

/*
 * Each line's LineNo as TPI's pledging table numbers it: T003's number when TPI holds that line (pledged since
 * 2026-11-16), else TPI's Pledged (02) line of the same security (an older pledge, TPI's own 00000001, ...),
 * one TPI line per transfer line. Refused when a line has no such TPI line, or several to choose from.
 */
export function withTpiLineNos(t, tpiLines) {
  const pledged = tpiLines.filter((l) => l.status === "02");
  const taken = new Set();
  const problems = [];
  const Collateral = (t.Collateral || []).map((c) => {
    let hit = pledged.find((l) => unpad(l.lineNo) === unpad(c.LineNo));
    if (!hit) {
      const same = pledged.filter((l) => !taken.has(l.lineNo) && unpad(l.security) === unpad(c.Security) && !t.Collateral.some((o) => unpad(o.LineNo) === unpad(l.lineNo)));
      if (same.length === 1) hit = same[0];
      else problems.push(same.length ? `line ${c.LineNo} (${c.Security}): TPI has ${same.length} pledged lines of that security (${same.map((l) => l.lineNo).join(", ")}) and none numbered ${c.LineNo}` : `line ${c.LineNo} (${c.Security}) is not Pledged in TPI`);
    }
    if (!hit) return c;
    taken.add(hit.lineNo);
    return { ...c, LineNo: hit.lineNo };
  });
  return { transfer: { ...t, Collateral }, problems };
}

export async function postTpiTransfer({ req, res, user }) {
  if (!permissions.saleApprove.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, and only a checker sends a sale for the change of account holder.`, 403);
  const b = await readJsonBody(req);
  const sent = b?.transfer && typeof b.transfer === "object" ? b.transfer : null;
  if (!sent) throw new DomainError("Send the transfer (transfer: { ... }).");
  const { transfer: t, problems: unmatched } = withTpiLineNos(sent, await pledgingLinesDb(sent.CompanyCode, sent.SanctionNo));
  const problems = unmatched.length ? unmatched : pledgedProblems(await readPledging({ fresh: true }), t);
  if (problems.length) throw new DomainError(`The change of account holder was not sent to TPI: ${problems.join("; ")}.`, 409);
  const record = await insertTransferDb(t);
  return sendJson(res, 200, { ok: true, record, message: `Sale Request ${text(t.SaleReqNo)} sent to TPI for the change of account holder (Transfer Initiated).` });
}

/*
 * The Collateral Sale's orders (tpi-sale.mjs), the backend's as the transfers are:
 *   GET  /api/svc/tpi-sale?companyCode=   every order, as TPI's list
 *   POST /api/svc/tpi-sale { order }      checker: one order (buildSaleOrder's body), status 03
 */
export async function getTpiSales({ res, url, user }) {
  if (!permissions.collateralMonitorView.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see collateral sales.`, 403);
  return sendJson(res, 200, await readSaleOrdersDb({ companyCode: text(url.searchParams.get("companyCode")) }));
}

export async function postTpiSale({ req, res, user }) {
  if (!permissions.saleApprove.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, and only a checker sends a sale to TPI.`, 403);
  const b = await readJsonBody(req);
  const order = b?.order && typeof b.order === "object" ? b.order : null;
  if (!order) throw new DomainError("Send the sale order (order: { ... }).");
  const record = await insertSaleOrderDb(order);
  return sendJson(res, 200, { ok: true, record, message: `Sale Request ${text(order.SaleReqNo)} sent to TPI for sale (Sale Initiated).` });
}
