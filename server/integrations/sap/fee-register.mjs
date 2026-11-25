/*
 * The Fee/Charges register: SAP custom table ZFS_LAS_WEB_T005 through the OData V4
 * service ZAPI_FS_LAS_WEB_T005_O4 (entity set ZC_FS_LAS_WEB_T005; service "lasFee" in
 * config/sap-services.json). Contract from its $metadata, read 2026-10-14:
 *
 *   key       SrNo (8, Immutable, not Computed: the caller's)
 *   fields    SanctionNo (13), TransactionNo (13), FlowType (4), Amount (Decimal, with
 *             Currency), FeesDate (Date), Direction (1, +/- sign), Currency (3),
 *             BelongsTo (10), Remark (255)
 *   stamps    CreatedBy/Date/Time, ChangedBy/Date/Time (written by LAS, in UTC)
 *   ETag      LocalLastChangedAt
 *
 * LAS keeps no data of its own, and neither ZFS_LAS_WEB_T001 nor LasDrawdown has a fee
 * field, so the maker's Fee/Charges live here between the maker's save and the checker's
 * Approve (human, 2026-10-14):
 *
 *   maker's save    one row per fee: SrNo the request's own number (the Sanction Request
 *                   No. of the application, the Drawdown Request ID of the drawdown,
 *                   generated when the maker clicks Create; one number range, so they never
 *                   clash), BelongsTo "SANCTION" or "DRAWDOWN", Direction "-", Currency
 *                   "INR", TransactionNo blank (not posted yet)
 *   checker's Approve  the fee is posted to the TRM deal (fees.mjs, AdditionalFlow); then
 *                   the row gets SanctionNo and TransactionNo (the facility, or the
 *                   drawdown's deal): a row with a TransactionNo has been posted
 *
 * SrNo is the table's only key, so it holds one fee per sanction or drawdown: a second
 * fee needs a second key field (a line number) in T005.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const FEE_SET = "ZC_FS_LAS_WEB_T005";
export const BELONGS_TO = { sanction: "SANCTION", drawdown: "DRAWDOWN" };
const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
export const feeRowPath = (srNo) => `${FEE_SET}(SrNo='${quote(srNo)}')`;
const utcStamp = (at = new Date()) => ({ date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 19) });
const sapUser = (u) => String(u?.username || "").slice(0, 12);

/* T005 holds one fee per request: its only key is the request's number. */
export const ONE_FEE =
  "SAP's fee table (ZFS_LAS_WEB_T005) holds one Fee/Charge per sanction or drawdown: its only key is the request's number. Enter one Fee/Charge, or ask SAP to add a line number to T005's key.";
export function checkOneFee(fees) {
  if (Array.isArray(fees) && fees.length > 1) throw new DomainError(ONE_FEE);
}

/* A fee as the maker entered it → its T005 row. */
export function buildFeeRow({ srNo, belongsTo, sanctionNo = "", fee, user, currency = "INR" }, at = new Date()) {
  const stamp = utcStamp(at);
  return {
    SrNo: text(srNo),
    SanctionNo: text(sanctionNo),
    TransactionNo: "",
    FlowType: text(fee.flowType),
    Amount: Number(fee.amount),
    FeesDate: fee.date,
    Direction: "-",
    Currency: currency,
    BelongsTo: belongsTo,
    Remark: "",
    CreatedBy: sapUser(user),
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
  };
}

/* The maker's fee, saved: one POST. Throws SAP's own error. */
export async function createFeeRow(service, row) {
  const res = await sapRequest(service, "POST", FEE_SET, "", row);
  if (res.status === 201 || res.status === 200) return { srNo: text(res.body?.SrNo) || row.SrNo };
  throw new DomainError(
    res.status === 502
      ? `SAP could not be reached, so the Fee/Charge was not confirmed. ${odataErrorMessage(res.body)}`
      : `SAP did not save the Fee/Charge (ZFS_LAS_WEB_T005): ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
    res.status === 502 ? 503 : 502,
  );
}

/*
 * The maker's edit of a pending sanction or drawdown (human, 2026-10-29): its one T005 row
 * brought to the fee the edit saved. A fee added is POSTed, one changed is PATCHed (If-Match
 * its ETag), one removed is DELETEd; an unchanged fee is not sent. A fee already posted to a
 * deal (TransactionNo) is never changed here. Returns what was done ("" when nothing).
 */
export async function updateFeeRow(service, { srNo, belongsTo, sanctionNo = "", before, after, user }) {
  const path = feeRowPath(srNo);
  const refused = (what, res) =>
    new DomainError(
      res.status === 502
        ? `SAP could not be reached, so the Fee/Charge was not ${what}. ${odataErrorMessage(res.body)}`
        : `SAP did not ${what === "saved" ? "save" : what === "removed" ? "remove" : "change"} the Fee/Charge (ZFS_LAS_WEB_T005): ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
      res.status === 502 ? 503 : 502,
    );
  if (before?.posted) throw new DomainError(`Fee/Charge ${srNo} is already posted to its deal, so it cannot be changed.`);
  if (!before && !after) return "";
  if (!before) {
    await createFeeRow(service, buildFeeRow({ srNo, belongsTo, sanctionNo, fee: after, user }));
    return "fee added";
  }
  const read = await sapRequest(service, "GET", path);
  if (read.status === 404) {
    if (!after) return "";
    await createFeeRow(service, buildFeeRow({ srNo, belongsTo, sanctionNo, fee: after, user }));
    return "fee added";
  }
  if (read.status !== 200) throw refused(after ? "changed" : "removed", read);
  const etag = { "if-match": read.body?.["@odata.etag"] || "*" };
  if (!after) {
    const res = await sapRequest(service, "DELETE", path, "", undefined, etag);
    if (res.status !== 204 && res.status !== 200) throw refused("removed", res);
    return "fee removed";
  }
  if (text(before.flowType) === text(after.flowType) && Number(before.amount) === Number(after.amount) && before.date === after.date) return "";
  const stamp = utcStamp();
  const res = await sapRequest(
    service,
    "PATCH",
    path,
    "",
    // SAP wants Currency with Amount (its own row's, else INR, as buildFeeRow writes it).
    { FlowType: text(after.flowType), Amount: Number(after.amount), Currency: text(read.body?.Currency) || "INR", FeesDate: after.date, ChangedBy: sapUser(user), ChangedDate: stamp.date, ChangedTime: stamp.time },
    etag,
  );
  if (res.status < 200 || res.status > 299) throw refused("changed", res);
  return "fee changed";
}

/* Every row, in SAP's shape. */
export const readFeeRows = (service) => readAll(service, FEE_SET, "", "fee list");

/* One T005 row → the fee as the request carries it. */
export const feeFromSap = (row) => ({
  srNo: text(row.SrNo),
  belongsTo: text(row.BelongsTo),
  flowType: text(row.FlowType),
  amount: Number(row.Amount) || 0,
  date: row.FeesDate || "",
  sanctionNo: text(row.SanctionNo),
  transactionNo: text(row.TransactionNo),
  // Posted to the TRM deal once SAP's row names the deal.
  posted: !!text(row.TransactionNo),
});

/* The fee posted to its TRM deal: the row gets the Sanction No and the deal. */
export async function markFeePosted(service, srNo, { sanctionNo, transactionNo }, user) {
  const path = feeRowPath(srNo);
  const read = await sapRequest(service, "GET", path);
  if (read.status !== 200) throw new DomainError(`SAP did not return Fee/Charge ${srNo} (ZFS_LAS_WEB_T005): ${odataErrorMessage(read.body, `HTTP ${read.status}.`)}`, read.status === 502 ? 503 : 502);
  const stamp = utcStamp();
  const res = await sapRequest(
    service,
    "PATCH",
    path,
    "",
    { SanctionNo: text(sanctionNo), TransactionNo: text(transactionNo), ChangedBy: sapUser(user), ChangedDate: stamp.date, ChangedTime: stamp.time },
    { "if-match": read.body?.["@odata.etag"] || "*" },
  );
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP did not update Fee/Charge ${srNo} (ZFS_LAS_WEB_T005) with deal ${transactionNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}
