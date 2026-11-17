/*
 * A drawdown request's SAP record: one row of LasDrawdown per request, through the
 * OData V4 service ZFS_SD_LASDRAWDOWN (service "lasDrawdown" in config/sap-services.json).
 * Contract from its $metadata, read on 2026-10-08:
 *
 *   key       CompanyCode (4, Immutable), SrNo (8, Computed: SAP numbers the row)
 *   required  CompanyCode (InsertRestrictions)
 *   fields    TransactionNo (13), ProductType (3), BusinessPartner (10), StartDate,
 *             EndDate (Edm.Date), DrawdownAmount (Decimal, with Currency), Currency (3),
 *             InterestCategory (1, digits), InterestRate (Decimal 10,7),
 *             InterestCalculationMethod (1), InterestFrequency (10), SanctionNo (13),
 *             MonthEnd (2)
 *   computed  CreatedBy/Time/Date, ChangedBy/Time/Date, LocalLastChangedAt
 *   status — added on 2026-10-08 morning and REMOVED again the same afternoon (metadata
 *   2026-10-08 11:58 UTC: "Property 'status' is invalid"). Whether LAS sends one, and
 *   under which name, is the service's defaults.StatusProperty in config/sap-services.json
 *   (empty: none sent). When it exists it is "LAS Web: Application
 *   Status", the same data element as LasSanction's Status: 01 pending, 02 approved,
 *   03 rejected (04 returned is never set on a drawdown)
 *   no actions, no navigation; no value lists for the codes
 *
 * The keys (human, 2026-10-08): InterestCategory 1 Fixed / 2 Variable;
 * InterestCalculationMethod 3 ACT/365, 4 ACT/366, 6 ACT/ACTY; InterestFrequency 01 Monthly,
 * 02 Quarterly, 03 Semi-Annually, 04 Annually, 05 End of Term; MonthEnd 01 yes / 02 no.
 * LAS stores the values ("Monthly"); SAP is passed the keys ("01"). SAP's columns could
 * not hold the values anyway (InterestCalculationMethod is 1 character).
 *
 * When LAS writes (live mode only): one POST when the maker raises the request (with
 * status 01 if StatusProperty is set); SAP's SrNo is kept on the request (sapSrNo). A
 * refused POST refuses the request. The checker's Approve PATCHes TransactionNo (the TRM
 * deal) and, if StatusProperty is set, status 02; a Reject PATCHes status 03 when there is
 * a status to set, and nothing otherwise. A refused PATCH refuses the decision. TransactionNo is not sent: it is
 * not LAS data.
 */
import { lanOf, ownProduct, productByKey } from "../../../src/utils/productTypes.js";
import { DomainError, command } from "../../services/index.mjs";
import {
  CALC_METHODS,
  DRAWDOWN_FREQUENCIES,
  INTEREST_CATEGORIES,
  MONTH_END,
  REPAYMENT_FREQUENCIES,
  REPAYMENT_TYPES,
  keyOf,
} from "../../services/commands/loans.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { APPROVED_STATUS, CREATE_STATUS, REJECTED_STATUS, RETURNED_STATUS, sapStamp } from "./loan-sanction.mjs";
import { readBusinessPartners } from "./lookups.mjs";
import { readAll } from "./security-class.mjs";

const quote = (v) => String(v ?? "").replace(/'/g, "''");
const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");

export const LAS_DRAWDOWN_SET = "LasDrawdown";

/* The service's status property, if it has one (config: defaults.StatusProperty). */
export const statusPropertyOf = (service) => String(service?.defaults?.StatusProperty ?? "").trim();
/* The service's remarks property (config: defaults.RemarksProperty; "Remark" since
   2026-10-19): the checker's Reject reason, written with the status. */
export const remarksPropertyOf = (service) => String(service?.defaults?.RemarksProperty ?? "").trim();
/* The service's Principal Repayment Type property (config: defaults.RepaymentTypeProperty):
   PrincipleRepaymentType, String 2, keys 01-04 (added to LasDrawdown 2026-11-06). Empty
   means it is not sent, as SAP refuses a property it does not know. */
export const repaymentTypePropertyOf = (service) => String(service?.defaults?.RepaymentTypeProperty ?? "").trim();
/* Its Principal Repayment Frequency property (config: defaults.RepaymentFreqProperty):
   PrincipleRepaymentFreq, String 2, keys 01-04 (added 2026-11-09); blank for Bullet and User
   Defined. Empty config means it is not sent. */
export const repaymentFreqPropertyOf = (service) => String(service?.defaults?.RepaymentFreqProperty ?? "").trim();

/* The request as LAS saves it (amount and terms already checked; terms stored as their
   values) → the create body, each coded term passed as its key. */
export function buildLasDrawdownPayload(p, r, statusProperty = "", repaymentTypeProperty = "", repaymentFreqProperty = "") {
  const t = r.terms;
  return {
    CompanyCode: p.companyCode,
    ProductType: t.productType || "",
    // The BP number exactly as SAP's business partner list gave it, never "BP – Name".
    BusinessPartner: p.partner,
    // The facility the drawdown draws on: its number is the Sanction No.
    SanctionNo: p.sanctionNo,
    StartDate: t.startDate,
    EndDate: t.endDate,
    // A plain number; SAP refuses an amount sent without its currency.
    DrawdownAmount: r.amount,
    Currency: p.currency || "INR",
    InterestCategory: keyOf(INTEREST_CATEGORIES, t.interestCategory),
    // A portal request may arrive without a rate (the maker sets it at Verify & forward): 0 until then.
    InterestRate: t.rate ?? 0,
    InterestCalculationMethod: keyOf(CALC_METHODS, t.interestCalc),
    InterestFrequency: keyOf(DRAWDOWN_FREQUENCIES, t.frequency),
    MonthEnd: keyOf(MONTH_END, t.monthEnd),
    ...(repaymentTypeProperty && { [repaymentTypeProperty]: keyOf(REPAYMENT_TYPES, t.repaymentType) }),
    // Always sent, blank when the type has none, so a resubmit that drops it clears it.
    ...(repaymentFreqProperty && { [repaymentFreqProperty]: keyOf(REPAYMENT_FREQUENCIES, t.repaymentFreq) || "" }),
    // Pending, as a new application's row in T001 is, when the service has a status.
    ...(statusProperty && { [statusProperty]: CREATE_STATUS }),
  };
}

/* SAP's status codes → the status LAS shows; anything else is shown as SAP holds it.
   Looked up when called: loan-sanction.mjs and this module import each other. */
const statusText = (code) =>
  ({ [CREATE_STATUS]: "Pending", [APPROVED_STATUS]: "Approved", [REJECTED_STATUS]: "Rejected", [RETURNED_STATUS]: "Returned" })[code];
export const drawdownRowPath = (companyCode, srNo) =>
  `${LAS_DRAWDOWN_SET}(CompanyCode='${quote(companyCode)}',SrNo='${quote(srNo)}')`;

/*
 * The checker's decision on a drawdown, in live mode, run by prepareCommand before the
 * transaction opens: the decision is first run on a throwaway copy (checker role, four
 * eyes, drawing power), then its LasDrawdown row gets status 02 or 03, with the row's
 * ETag. A refusal refuses the decision; a request with no SAP row needs nothing here.
 * Returns { srNo, companyCode, status } or undefined.
 */
export async function decideDrawdownRow(s, u, b, service, transactionNo = "") {
  const r = s.requests.find((x) => x.id === b.id);
  if (r?.type !== "Drawdown" || !r.sapSrNo) return undefined;
  command(structuredClone(s), u, "requestDecide", b);
  const p = s.proposals.find((x) => x.id === r.proposalId);
  const status = b.decision === "Approve" ? APPROVED_STATUS : b.decision === "Reject" ? REJECTED_STATUS : RETURNED_STATUS;
  const statusProperty = statusPropertyOf(service),
    remarksProperty = remarksPropertyOf(service);
  // An approval records the drawdown's TRM deal; a status only where the service has one;
  // a rejection its reason, with that status.
  const body = {
    ...(statusProperty && { [statusProperty]: status }),
    ...(statusProperty && remarksProperty && b.decision !== "Approve" && { [remarksProperty]: String(b.reason ?? "").trim().slice(0, 255) }),
    ...(transactionNo && { TransactionNo: transactionNo }),
  };
  // Nothing SAP's row can hold changes (a Reject while the service has no status).
  if (!Object.keys(body).length) return { srNo: r.sapSrNo, companyCode: p.companyCode, status: "" };
  const path = drawdownRowPath(p.companyCode, r.sapSrNo);
  const sapFailed = (message, code) => Object.assign(new DomainError(message, code), { audit: "SAP_LAS_DRAWDOWN_FAILED" });
  for (let attempt = 1; ; attempt++) {
    const read = await sapRequest(service, "GET", path);
    if (read.status === 502) throw sapFailed(`SAP could not be reached, so the decision was not recorded on drawdown ${r.sapSrNo}. ${odataErrorMessage(read.body)}`, 503);
    if (read.status === 404) throw sapFailed(`SAP has no drawdown ${r.sapSrNo} in company code ${p.companyCode}, so the decision was not saved.`, 404);
    const etag = read.body?.["@odata.etag"];
    if (read.status !== 200 || !etag)
      throw sapFailed(`SAP did not return drawdown ${r.sapSrNo} with an ETag, so its status cannot be changed safely.`, 502);
    const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": etag });
    if (res.status >= 200 && res.status <= 299) return { srNo: r.sapSrNo, companyCode: p.companyCode, status: statusProperty ? status : "" };
    // The row changed since its ETag was read: read it and write once more.
    if (res.status === 412 && attempt === 1) continue;
    if (res.status === 502)
      throw sapFailed(`SAP could not be reached, so the decision was not confirmed on drawdown ${r.sapSrNo}. ${odataErrorMessage(res.body)} Refresh the queue to see whether SAP applied it before deciding again.`, 503);
    throw sapFailed(`SAP did not record the decision on drawdown ${r.sapSrNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  }
}

/*
 * A maker's save of a drawdown onto its SAME SAP row (never POSTed as a duplicate), with its ETag:
 *   drawdownResubmit  a drawdown the checker returned (Status 04): Status 01 again, the pushback remark cleared
 *   drawdownEdit      a drawdown still waiting for the checker (Status 01, 2026-11-17): stays 01, remark kept
 * The row must still be in that status in SAP: a checker's decision in between makes the save fail (409)
 * instead of overwriting it.
 */
const SAVES = {
  drawdownResubmit: { from: RETURNED_STATUS, verb: "resubmitted", noun: "resubmission", clearRemark: true, moved: "is no longer returned by the checker" },
  drawdownEdit: { from: CREATE_STATUS, verb: "updated", noun: "update", clearRemark: false, moved: "is no longer waiting for the checker's approval" },
};
export async function saveDrawdownRow(action, s, u, b, service, scheduleService) {
  const how = SAVES[action];
  if (!how) throw new DomainError(`Unknown drawdown save: ${action}.`);
  const draft = structuredClone(s);
  command(draft, u, action, b);
  const r = draft.requests.find((x) => x.id === b.id),
    p = draft.proposals.find((x) => x.id === r.proposalId),
    statusProperty = statusPropertyOf(service);
  if (!statusProperty) throw new DomainError(`Drawdown ${how.noun} is unavailable: SAP's LasDrawdown service has no status field.`);
  if (r.schedule?.length && !scheduleService)
    throw new DomainError('A User Defined schedule cannot be saved: SAP service "lasRepaySch" (ZFS_SD_LASREPAYSCH) is not configured.', 503);
  const path = drawdownRowPath(p.companyCode, r.sapSrNo);
  let scheduleReplaced = false;
  const failed = (message, code) => Object.assign(new DomainError(message, code), { audit: "SAP_LAS_DRAWDOWN_FAILED" });
  for (let attempt = 1; ; attempt++) {
    const read = await sapRequest(service, "GET", path);
    if (read.status === 502) throw failed(`SAP could not be reached, so drawdown ${r.sapSrNo} was not ${how.verb}. ${odataErrorMessage(read.body)}`, 503);
    if (read.status === 404) throw failed(`SAP has no drawdown ${r.sapSrNo} in company code ${p.companyCode}.`, 404);
    const etag = read.body?.["@odata.etag"];
    if (read.status !== 200 || !etag) throw failed(`SAP did not return drawdown ${r.sapSrNo} with an ETag, so it cannot be ${how.verb} safely.`, 502);
    if (String(read.body[statusProperty] ?? "") !== how.from)
      throw new DomainError(`Drawdown ${r.sapSrNo} ${how.moved}. Refresh the list.`, 409);
    // The schedule first, while the row is still in its status: a save that fails after this
    // only has to be sent again, and replaces it again.
    if (scheduleService && !scheduleReplaced) {
      await replaceSchedule(scheduleService, p.companyCode, r.sapSrNo, r.schedule || []);
      scheduleReplaced = true;
    }
    const body = buildLasDrawdownPayload(p, r, statusProperty, repaymentTypePropertyOf(service), repaymentFreqPropertyOf(service));
    delete body.CompanyCode;
    // Pending again after a pushback: the checker's remark is answered, so it no longer stands on the row.
    const remarksProperty = remarksPropertyOf(service);
    if (remarksProperty && how.clearRemark) body[remarksProperty] = "";
    const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": etag });
    if (res.status >= 200 && res.status <= 299) return { srNo: r.sapSrNo, companyCode: p.companyCode, status: CREATE_STATUS };
    if (res.status === 412 && attempt === 1) continue;
    if (res.status === 502) throw failed(`SAP could not confirm the ${how.noun} of drawdown ${r.sapSrNo}. Refresh the queue to see whether SAP applied it.`, 503);
    throw failed(`SAP did not save the ${how.noun} of drawdown ${r.sapSrNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  }
}
/* Reopens the same SAP row for its maker (drawdownResubmit). */
export const resubmitDrawdownRow = (s, u, b, service, scheduleService) => saveDrawdownRow("drawdownResubmit", s, u, b, service, scheduleService);
/* The maker's edit of a pending drawdown (drawdownEdit): the same row, still Status 01. */
export const editDrawdownRow = (s, u, b, service, scheduleService) => saveDrawdownRow("drawdownEdit", s, u, b, service, scheduleService);

/*
 * A User Defined drawdown's repayment schedule in SAP: ZFS_LAS_WEB_T018 through
 * ZFS_SD_LASREPAYSCH (service "lasRepaySch"), entity LasRepaySchedule, keyed by the drawdown's
 * CompanyCode and SrNo plus Seq (NUMC 8: sent zero-padded, which SAP accepts, and answered
 * without the zeros, so a row is addressed with the Seq SAP gave). The log fields are SAP's
 * (SetLogStamps). The checker's Approve has SAP read these rows itself (irate.mjs ScheduleSrNo).
 */
export const REPAY_SCHEDULE_SET = "LasRepaySchedule";
const scheduleFailed = (message, code = 502) => Object.assign(new DomainError(message, code), { audit: "SAP_LAS_REPAY_SCHEDULE_FAILED" });
const scheduleRowPath = (row) =>
  `${REPAY_SCHEDULE_SET}(CompanyCode='${quote(row.CompanyCode)}',SrNo='${quote(row.SrNo)}',Seq='${quote(row.Seq)}')`;

/* The schedule as LAS checked it ([{ seq, dueDate, principal, outBefore, outAfter }]) → its rows. */
export const buildScheduleRows = (companyCode, srNo, rows, currency = "INR") =>
  rows.map((x) => ({
    CompanyCode: companyCode,
    SrNo: srNo,
    Seq: String(x.seq).padStart(8, "0"),
    DueDate: x.dueDate,
    PrincipalAmount: x.principal,
    OutstandingBefore: x.outBefore,
    OutstandingAfter: x.outAfter,
    Currency: currency,
  }));

/* SAP's rows of one drawdown, in Seq order. */
export async function readScheduleRows(service, companyCode, srNo) {
  const filter = encodeURIComponent(`CompanyCode eq '${quote(companyCode)}' and SrNo eq '${quote(srNo)}'`);
  const res = await sapRequest(service, "GET", REPAY_SCHEDULE_SET, `$filter=${filter}`);
  if (res.status !== 200)
    throw scheduleFailed(`SAP did not return the repayment schedule of drawdown ${srNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return (res.body?.value || []).sort((a, b) => Number(a.Seq) - Number(b.Seq));
}

/* Removes every schedule row of one drawdown (none is fine), each with its ETag. */
export async function deleteSchedule(service, companyCode, srNo) {
  for (const row of await readScheduleRows(service, companyCode, srNo)) {
    const res = await sapRequest(service, "DELETE", scheduleRowPath(row), "", undefined, { "if-match": row["@odata.etag"] || "*" });
    if (res.status !== 204 && res.status !== 200 && res.status !== 404)
      throw scheduleFailed(`SAP did not remove instalment ${Number(row.Seq)} of drawdown ${srNo}'s repayment schedule: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`);
  }
}

/*
 * Writes a drawdown's schedule, one POST per instalment. All or nothing: if SAP refuses one,
 * the rows already written are removed again and the refusal says what is left. Returns the
 * number of rows written.
 */
export async function writeSchedule(service, companyCode, srNo, rows) {
  const body = buildScheduleRows(companyCode, srNo, rows);
  for (const [i, row] of body.entries()) {
    const res = await sapRequest(service, "POST", REPAY_SCHEDULE_SET, "", row);
    if (res.status === 201 || res.status === 200) continue;
    const why = res.status === 502 ? `SAP could not be reached. ${odataErrorMessage(res.body)}` : odataErrorMessage(res.body, `HTTP ${res.status}.`);
    const undone = i
      ? await deleteSchedule(service, companyCode, srNo).then(
          () => "",
          (e) => ` Removing the ${i} instalment(s) already saved failed too (${e.message}): remove drawdown ${srNo}'s rows in ZFS_LAS_WEB_T018 before saving again.`,
        )
      : "";
    throw scheduleFailed(`SAP did not save instalment ${i + 1} of the repayment schedule: ${why}${undone}`, res.status === 502 ? 503 : 502);
  }
  return body.length;
}

/* A resubmit's schedule: the drawdown's old rows go, its new ones (if any) are written. */
export async function replaceSchedule(service, companyCode, srNo, rows) {
  await deleteSchedule(service, companyCode, srNo);
  return rows?.length ? writeSchedule(service, companyCode, srNo, rows) : 0;
}

/* SAP's schedule rows → the drawdown record's schedule, as the popup and approval view show it. */
export const scheduleFromSap = (rows) =>
  rows.map((x) => ({
    seq: Number(x.Seq) || 0,
    dueDate: x.DueDate || "",
    principal: x.PrincipalAmount ?? null,
    outBefore: x.OutstandingBefore ?? null,
    outAfter: x.OutstandingAfter ?? null,
  }));

/* Removes a drawdown's own row (undoing a create whose schedule SAP refused), with its ETag. */
export async function deleteDrawdownRow(service, companyCode, srNo) {
  const path = drawdownRowPath(companyCode, srNo);
  const read = await sapRequest(service, "GET", path);
  if (read.status === 404) return;
  if (read.status !== 200) throw new DomainError(`SAP did not return drawdown ${srNo}: HTTP ${read.status}.`);
  const res = await sapRequest(service, "DELETE", path, "", undefined, { "if-match": read.body?.["@odata.etag"] || "*" });
  if (res.status !== 204 && res.status !== 200) throw new DomainError(`SAP did not delete drawdown ${srNo}: HTTP ${res.status}.`);
}

/* Requests being sent to SAP, by what was asked, so a double click cannot number two rows. */
const inFlight = new Set();

/*
 * drawdownRequest's SAP half in live mode, run by prepareCommand before the transaction
 * opens. The request is first built on a throwaway copy, so every LAS check (the
 * sanction, the dates, the terms, the drawing power) passes before SAP numbers a row,
 * and the row is made from what LAS will save, never from the browser. Never retried:
 * SAP numbers the row, so a blind repost could make two. Returns { srNo, companyCode }.
 */
export async function createDrawdownRow(s, u, b, service, scheduleService) {
  const draft = structuredClone(s);
  const { id } = command(draft, u, "drawdownRequest", b);
  const r = draft.requests.find((x) => x.id === id);
  const p = draft.proposals.find((x) => x.id === r.proposalId);
  const missing = [
    !p.companyCode && "SAP company code",
    !p.partner && "SAP business partner",
    !p.sanctionNo && "Sanction No (SAP facility)",
  ].filter(Boolean);
  if (missing.length)
    throw new DomainError(`${p.sanctionNo ? `Facility ${p.sanctionNo}` : `Application ${p.id}`} has no ${missing.join(", ")}, so SAP cannot record a drawdown on it.`);
  if (r.schedule?.length && !scheduleService)
    throw new DomainError('A User Defined schedule cannot be saved: SAP service "lasRepaySch" (ZFS_SD_LASREPAYSCH) is not configured. Nothing was saved.', 503);
  const claim = `${u.username}|${JSON.stringify(b)}`;
  if (inFlight.has(claim)) throw new DomainError("This drawdown is already being sent to SAP. Wait for it to finish.", 409);
  inFlight.add(claim);
  try {
    const res = await sapRequest(service, "POST", LAS_DRAWDOWN_SET, "", buildLasDrawdownPayload(p, r, statusPropertyOf(service), repaymentTypePropertyOf(service), repaymentFreqPropertyOf(service)));
    if (res.status === 502)
      throw new DomainError(
        `SAP could not be reached, so the drawdown was not confirmed. ${odataErrorMessage(res.body)} SAP may still have saved it: check LasDrawdown for company code ${p.companyCode} before submitting again.`,
        503,
      );
    if (res.status !== 201 && res.status !== 200)
      throw new DomainError(`SAP did not save the drawdown: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
    const srNo = String(res.body?.SrNo ?? "").trim();
    if (!srNo)
      throw new DomainError(`SAP answered HTTP ${res.status} without a serial number (SrNo). Check LasDrawdown for company code ${p.companyCode} before submitting again.`, 502);
    const companyCode = String(res.body.CompanyCode || p.companyCode);
    // A User Defined drawdown's schedule (T018), under the SrNo SAP just gave. Saved with the
    // drawdown or not at all: a refusal removes the drawdown row again.
    let scheduleRows = 0;
    if (r.schedule?.length) {
      try {
        scheduleRows = await writeSchedule(scheduleService, companyCode, srNo, r.schedule);
      } catch (e) {
        const undone = await deleteDrawdownRow(service, companyCode, srNo).then(
          () => "The drawdown was not saved either. Nothing was saved.",
          (x) => `Removing drawdown ${srNo}, which SAP had already saved, failed too (${x.message}): remove it in LasDrawdown before saving again.`,
        );
        throw Object.assign(new DomainError(`${e.message} ${undone}`, e.status || 502), { audit: "SAP_LAS_REPAY_SCHEDULE_FAILED" });
      }
    }
    return { srNo, companyCode, ...(scheduleRows && { scheduleRows }) };
  } finally {
    inFlight.delete(claim);
  }
}

/*
 * The checker's drawdowns, from SAP (live mode): every LasDrawdown row, its coded terms
 * shown as their values, its facility from the Facility service (limit, term) and its
 * business partner's name from businessPartnerSet. Each row is joined to the LAS request
 * SAP's SrNo belongs to, only so the checker's decision (requestDecide) has something to
 * act on; a row raised outside LAS has none and cannot be decided here. SAP holds no
 * utilisation, so Utilised and Available are LAS's figures for the facility (utilisation).
 * A facility or partner list SAP cannot give leaves those fields empty, never invented.
 */
/* A list SAP could not give: logged, and its fields left empty rather than invented. */
const missing = (what) => (e) => {
  console.error(`Drawdowns: the ${what} could not be read from SAP: ${e.message}`);
  return [];
};
export async function readDrawdowns(s, { drawdown, facility, partners, repaySchedule }, { utilisation, available }) {
  const rows = s.sapRows?.drawdowns ?? await readAll(drawdown, LAS_DRAWDOWN_SET, "", "drawdown list");
  // The row's status code under the service's status property (none while it has none).
  const statusProperty = statusPropertyOf(drawdown);
  const rowStatus = (d) => String((statusProperty ? d[statusProperty] : d.status) ?? "").trim();
  const repaymentTypeProperty = repaymentTypePropertyOf(drawdown),
    repaymentFreqProperty = repaymentFreqPropertyOf(drawdown);
  const sanctions = [...new Map(rows.filter((r) => r.SanctionNo).map((r) => [`${r.CompanyCode}/${r.SanctionNo}`, r])).values()];
  const filter = sanctions
    .map((r) => `(CompanyCode eq '${quote(r.CompanyCode)}' and FinancialTransaction eq '${quote(r.SanctionNo)}')`)
    .join(" or ");
  const [facilities, bps, scheduleRows] = await Promise.all([
    filter
      ? readAll(facility, "Facility", `$filter=${encodeURIComponent(filter)}`, "facility list").catch(missing("facility list"))
      : [],
    s.sapRows?.partners ?? readBusinessPartners(partners).catch(missing("business partner list")),
    // The User Defined schedules (ZFS_LAS_WEB_T018), when the service is configured.
    repaySchedule ? readAll(repaySchedule, REPAY_SCHEDULE_SET, "", "repayment schedules").catch(missing("repayment schedules")) : [],
  ]);
  const scheduleOf = new Map();
  for (const x of [...scheduleRows].sort((a, b) => Number(a.Seq) - Number(b.Seq))) {
    const key = `${x.CompanyCode}/${unpadded(x.SrNo)}`;
    if (!scheduleOf.has(key)) scheduleOf.set(key, []);
    scheduleOf.get(key).push(x);
  }
  const facilityOf = new Map(facilities.map((f) => [`${f.CompanyCode}/${f.FinancialTransaction}`, f]));
  const nameOf = new Map(bps.map((b) => [unpadded(b.partner), b.name]));
  const requestOf = new Map(
    s.requests
      .filter((r) => r.type === "Drawdown" && r.sapSrNo)
      .map((r) => [`${s.proposals.find((p) => p.id === r.proposalId)?.companyCode}/${r.sapSrNo}`, r]),
  );
  return rows
    .map((d) => {
      const key = `${d.CompanyCode}/${d.SrNo}`,
        r = requestOf.get(key),
        p = r && s.proposals.find((x) => x.id === r.proposalId),
        f = facilityOf.get(`${d.CompanyCode}/${d.SanctionNo}`),
        created = sapStamp(d.CreatedDate, d.CreatedTime);
      /* Its Product Type (src/utils/productTypes.js): the one picked on the drawdown (human,
         2026-11-12; LAS's record of it), else one a sanction raised with a product code (20A /
         20B / 20C) carries; none for an LAS sanction. The LAN follows it (the Sanction No.
         when there is none). */
      const sanction = p || s.proposals.find((x) => x.companyCode === d.CompanyCode && x.sanctionNo && unpadded(x.sanctionNo) === unpadded(d.SanctionNo));
      const product = productByKey(r?.terms?.drawdownProduct) || ownProduct(sanction?.loanType);
      const used = p ? utilisation(p) : null;
      return {
        id: key,
        source: "sap",
        companyCode: d.CompanyCode,
        srNo: d.SrNo,
        transactionNo: d.TransactionNo || "",
        productType: d.ProductType || "",
        businessPartner: d.BusinessPartner || "",
        bpName: nameOf.get(unpadded(d.BusinessPartner)) || "",
        sanctionNo: d.SanctionNo || "",
        // The Product Type, and the Loan Account Number it gives (human, 2026-11-12): the
        // Sanction No. for a Term Loan or a Regular line, the drawdown's own TRM deal for a
        // Tranche (none until approval makes it).
        productTypeName: product?.label || "",
        // The Product Type's key (TERM_LOAN …), so Edit & Resubmit opens with it picked.
        drawdownProduct: product?.key || "",
        lan: lanOf(product, unpadded(d.SanctionNo), unpadded(d.TransactionNo)),
        startDate: d.StartDate || "",
        endDate: d.EndDate || "",
        amount: d.DrawdownAmount ?? null,
        currency: d.Currency || "",
        interestCategory: INTEREST_CATEGORIES[d.InterestCategory] || d.InterestCategory || "",
        rate: d.InterestRate ?? null,
        interestCalc: CALC_METHODS[d.InterestCalculationMethod] || d.InterestCalculationMethod || "",
        frequency: DRAWDOWN_FREQUENCIES[d.InterestFrequency] || d.InterestFrequency || "",
        monthEnd: MONTH_END[d.MonthEnd] || d.MonthEnd || "",
        // SAP's field once it has one; until then what LAS holds on the request, if anything.
        repaymentType: (repaymentTypeProperty && (REPAYMENT_TYPES[d[repaymentTypeProperty]] || d[repaymentTypeProperty])) || r?.terms?.repaymentType || "",
        repaymentFreq: (repaymentFreqProperty && (REPAYMENT_FREQUENCIES[d[repaymentFreqProperty]] || d[repaymentFreqProperty])) || r?.terms?.repaymentFreq || "",
        // A User Defined drawdown's instalments, as SAP holds them (T018); [] for the rest.
        schedule: scheduleFromSap(scheduleOf.get(`${d.CompanyCode}/${unpadded(d.SrNo)}`) || []),
        createdOn: created.date,
        createdAt: created.time,
        // The LAS side: who raised it in LAS, and the checker's decision on it.
        requestId: r?.id || "",
        proposalId: r?.proposalId || "",
        maker: r?.createdBy || "",
        // The LAS request's status (sap-workspace.mjs reads it off this same row: SAP's Status, and
        // Approved once the row has its TRM deal). A row LAS did not match goes by SAP's Status
        // (the service's StatusProperty): this read `d.status`, which SAP never sends, so such a
        // row showed "Not in LAS" whatever SAP held (2026-11-04).
        status: r?.status || statusText(d[statusPropertyOf(drawdown)]) || "Not in LAS",
        checker: r?.approvedBy || "",
        reason: r?.reason || "",
        // The maker's Fee/Charges (ZFS_LAS_WEB_T005), posted on the deal at the checker's Approve.
        fees: r?.fees || [],
        facility: {
          limit: f ? Number(f.CreditLineAmount) : null,
          startDate: f?.StartTerm || "",
          endDate: f?.EndTerm || "",
          utilised: used,
          available: p ? available(p, r) : null,
        },
      };
    })
    .sort((a, b) => b.createdOn.localeCompare(a.createdOn) || b.createdAt.localeCompare(a.createdAt) || b.srNo.localeCompare(a.srNo));
}
