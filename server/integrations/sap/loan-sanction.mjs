/*
 * The loan application's SAP record: one row of ZFS_LAS_WEB_T001 per application,
 * through the managed RAP OData V4 service ZFS_SD_LASSANCTION (service "lasSanction" in
 * config/sap-services.json). Contract from its $metadata, read on 2026-10-01:
 *
 *   key       CompanyCode (4), SrNo (8, read-only: SAP draws it from number range ZFS_LAS01)
 *   fields    Status (2), ProposalDate, CustomerCode (10), CustomerName (255),
 *             CustomerType (20), PenalInterest (Decimal 10,7), LoanType (3),
 *             RequestedAmount, StartDate, EndDate, CollateralType (3), Security (13),
 *             Quantity, Currency (3), CollateralValue, LtvPct (Decimal 10,7),
 *             MaxLoanAmount, SanctionNo (13)
 *   read-only CreatedBy/Time/Date, ChangedBy/Time/Date (SAP stamps them on save),
 *             LocalLastChangedAt (the ETag)
 *
 * PATCH and DELETE need If-Match with the row's @odata.etag, which this gateway sends in
 * the GET body, not as a header. RequestedAmount, Quantity, CollateralValue and
 * MaxLoanAmount are amounts bound to Currency: SAP refuses one sent without Currency, so
 * every write carries it. Amounts and percentages are JSON numbers.
 *
 * When LAS writes (human, 2026-10-01; live mode only):
 *   - POST when the application is saved; SAP's SrNo is stored on it (sapSrNo). A refused
 *     POST refuses the save.
 *   - PATCH after every stage change, rejection, return and resubmission, with the current values. SanctionNo
 *     is the facility number the checker's approval set.
 *   - DELETE when a maker deletes an application before approval (stage 10 or 20).
 *   - Status is "01" (pending) on create; the checker's decision sets "02" approved (with
 *     the SanctionNo SAP generated for the facility), "03" rejected (SAP removes rejected
 *     rows after a month) or "04" returned to the maker, which the maker's resubmission
 *     sets back to "01" (human, 2026-10-05).
 *   - The header keeps the totals (collateral value, max loan, blended LTV). Its own
 *     CollateralType / Security / Quantity stay blank: every collateral line is a row of
 *     ZFS_LAS_WEB_T003, the child entity LasSanctionCollateral (key CompanyCode, SrNo,
 *     Security), created through LasSanction(...)/_Collateral after the header (human,
 *     2026-10-01). Deep insert (the lines inline in the header POST) is refused on this
 *     gateway ("Virus scan profile /IWBEP/V4/ODATA_UPLOAD is not active", L-696), so the
 *     lines go one POST each. A line's amounts must travel with Currency (L-697); SAP
 *     ignores the value and shows the header's. A refused line deletes the header again
 *     (the lines cascade), so the save is refused whole. Deleting the header deletes its
 *     lines.
 */
import { LAS_STATUS } from "../../../src/utils/lasStatus.js";
import { AGREEMENT_STAGE } from "../../../src/utils/sanctionAgreement.js";
import { DomainError, command, localStamp } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";
import { alphaIn } from "./alpha.mjs";

export const LAS_SANCTION_SET = "LasSanction";
// ZDE_LAS_STATUS, one list for every LAS table (src/utils/lasStatus.js): pending on create;
// after the checker's decision approved, rejected, or reversed (returned to the maker).
export const CREATE_STATUS = LAS_STATUS.pending;
export const APPROVED_STATUS = LAS_STATUS.approved;
export const REJECTED_STATUS = LAS_STATUS.rejected;
export const RETURNED_STATUS = LAS_STATUS.reversed;
/* The row's status for the application as it stands: pending (01) until the checker
   decides, and pending again once the maker resubmits a returned one. */
export const lasSanctionStatus = (p) =>
  p.stage === 99
    ? REJECTED_STATUS
    : p.returned
      ? RETURNED_STATUS
      : // Approved by the checker but waiting for the agreement and the pledge: still 01 (sanctionAgreement.js).
        p.stage === AGREEMENT_STAGE
        ? CREATE_STATUS
        : p.approvedBy
          ? APPROVED_STATUS
          : CREATE_STATUS;

/*
 * The T001 field of the sanction's agreement stage (lasSanction defaults.StageProperty, "SancStage"
 * once SAP has it: docs/abap/ZFS_LAS_WEB_T001-T015-sanction-agreement.md), or "" while SAP has none.
 * Set, it switches the checker's Approve to the agreement flow (sanction-agreement.mjs).
 */
export const stagePropertyOf = (service) => String(service?.defaults?.StageProperty ?? "").trim();
/* The agreement flow's other T001 fields, sent with the stage. */
export const STAGE_FIELDS = { checkerApprovedBy: "CheckerApprovedBy", checkerApprovedOn: "CheckerApprovedOn", agreementSignedOn: "AgreementSignedOn", pledgedOn: "PledgedOn" };
/* The stage and its fields of application `p`, for a T001 write: {} while SAP has no stage field. */
export function stagePayload(p, stageProperty) {
  if (!stageProperty) return {};
  const out = { [stageProperty]: String(p.sancStage ?? "").trim() };
  for (const [k, field] of Object.entries(STAGE_FIELDS)) if (p[k]) out[field] = k === "checkerApprovedBy" ? String(p[k]).slice(0, 12) : p[k];
  return out;
}

/*
 * The checker's remarks on a decision: the rejection's reason (Status 03) or the reason for
 * returning it to the maker (04); none otherwise, so a resubmission clears them.
 * ZFS_LAS_WEB_T001 has no field for them yet ($metadata read 2026-10-15): the service's
 * defaults.RemarksProperty names SAP's field once it has one (as LasDrawdown's
 * StatusProperty); until then the decision's Status is kept and the remarks are not.
 */
export const lasSanctionRemarks = (p) => (p.stage === 99 ? p.rejectionReason : p.returned ? p.returnReason : "");
export const remarksPropertyOf = (service) => String(service?.defaults?.RemarksProperty ?? "").trim();

const quote = (v) => String(v ?? "").replace(/'/g, "''");
export const lasSanctionPath = (companyCode, srNo) =>
  `${LAS_SANCTION_SET}(CompanyCode='${quote(companyCode)}',SrNo='${quote(srNo)}')`;
/* One collateral line of ZFS_LAS_WEB_T003. Since 2026-11-12 the table is keyed CompanyCode +
   SrNo + line_no, which the service names LineNum (number range ZFS_LAS12), so one security can be pledged on a sanction more than
   once (human: "same collateral can be pledged for the same sanction again"). `line` is a line
   ({ lineNo, securityClass }, or SAP's { LineNum, Security }) or a security: a line SAP numbered is
   addressed by its LineNum, else (the service before its change) by its Security. */
const lineNoOf = (line) => String((typeof line === "object" && (line?.lineNo ?? line?.LineNum ?? line?.LineNo)) || "").trim();
const securityOf = (line) => String(typeof line === "object" ? (line?.securityClass ?? line?.securityId ?? line?.Security ?? "") : (line ?? "")).trim();
export const collateralLinePath = (companyCode, srNo, line) =>
  lineNoOf(line)
    ? `LasSanctionCollateral(CompanyCode='${quote(companyCode)}',SrNo='${quote(srNo)}',LineNum='${quote(lineNoOf(line))}')`
    : `LasSanctionCollateral(CompanyCode='${quote(companyCode)}',SrNo='${quote(srNo)}',Security='${quote(securityOf(line))}')`;
/* A line's identity on both sides (SAP's row, LAS's line): its LineNum, else its Security. */
export const lineKey = (line) => (lineNoOf(line) ? `L${lineNoOf(line).replace(/^0+(?=\d)/, "")}` : `S${securityOf(line)}`);

/*
 * The saved LAS application (as proposalCreate builds it) → the row's changeable values;
 * on create also CompanyCode. Status is lasSanctionStatus. Dates are only sent when set:
 * SAP has no use for an empty Edm.Date string.
 */
export function buildLasSanctionPayload(p, { create, remarksProperty = "", stageProperty = "" }) {
  return {
    ...(create ? { CompanyCode: p.companyCode } : {}),
    Status: lasSanctionStatus(p),
    // The agreement stage, once SAP has its field (stagePropertyOf): never on create (blank then).
    ...(create ? {} : stagePayload(p, stageProperty)),
    // The checker's remarks, once SAP has a field for them (remarksPropertyOf).
    ...(remarksProperty && { [remarksProperty]: String(lasSanctionRemarks(p) || "").slice(0, 255) }),
    ...(p.proposalDate ? { ProposalDate: p.proposalDate } : {}),
    // A business partner number (BU_PARTNER, 10): sent in SAP's ALPHA form.
    CustomerCode: alphaIn(p.partner || "", 10),
    CustomerName: String(p.partnerDesc || "").slice(0, 255),
    CustomerType: String(p.customerType || "").slice(0, 20),
    PenalInterest: p.penalCharges ?? 0,
    LoanType: p.loanType || "",
    RequestedAmount: p.requested,
    ...(p.startDate ? { StartDate: p.startDate } : {}),
    ...(p.endDate ? { EndDate: p.endDate } : {}),
    CollateralType: "",
    Security: "",
    Quantity: 0,
    Currency: p.currency || "INR",
    CollateralValue: p.collateralValue ?? 0,
    LtvPct: p.ltvPercent ?? 0,
    MaxLoanAmount: p.maxLoanAmount ?? 0,
    SanctionNo: p.sanctionNo || "",
  };
}

const unreachable = (what, body, after) =>
  new DomainError(`SAP could not be reached, so the ${what} was not confirmed. ${odataErrorMessage(body)} ${after}`, 503);

/*
 * One stored collateral line → its LasSanctionCollateral row (ZFS_LAS_WEB_T003), from
 * the line proposalCreate stored (loan-application.mjs collateralLinesFromMaster), which
 * is what the form showed:
 *   Security        the collateral master's SecurityClass (the technical key, not a name)
 *   Quantity        the units typed on the line
 *   CollateralValue the value of one unit, as typed
 *   LtvPct          the security's LTV from the collateral master, in percent (50 = 50%)
 *   MaxLoanAmount   Quantity × CollateralValue × LtvPct ÷ 100
 *   Currency        the application's currency; $metadata marks it Computed (SAP shows the
 *                   header's), but SAP refuses amounts sent without it (L-697)
 * Not sent: CompanyCode and SrNo ($metadata: Computed — SAP takes them from the header the
 * line is created under), the audit fields (Computed), and the Sale* / Pur* fields: a
 * line has no deal yet when it is saved. The Pur* fields are written at the checker's
 * Approve (recordSecurityDeals below); the Sale* ones stay blank (LAS posts no sale).
 * A line stored before the quantity × value rule carries only its total (value).
 */
/* A collateral line's Currency: always INR (human, 2026-10-16: "hardcode it"). */
export const COLLATERAL_CURRENCY = "INR";

export function buildCollateralLinePayload(l) {
  const payload = {
    Security: l.securityClass,
    Quantity: l.quantity,
    CollateralValue: l.unitValue ?? l.value,
    LtvPct: l.ltvPercent,
    MaxLoanAmount: l.maxLoanAmount,
    Currency: COLLATERAL_CURRENCY,
  };
  // Never send a row that contradicts its own figures (e.g. 12 × 400 at 50% with 200).
  if (l.unitValue != null) {
    const expected = Math.round(Math.round(l.quantity * l.unitValue * 100) / 100 * l.ltvPercent) / 100;
    if (payload.MaxLoanAmount !== expected)
      throw new DomainError(
        `Collateral line ${l.securityClass}: max loan ${payload.MaxLoanAmount} does not equal quantity × collateral value × LTV ÷ 100 (${expected}). Nothing was sent to SAP.`,
      );
  }
  return payload;
}

/* The header POST, then one POST per collateral line. Never retried: SAP numbers the
   row, so a blind repost after a timeout could create a second one. A refused line
   removes the header again, lines included. Returns { srNo, companyCode, lines, lineNos }:
   lineNos is SAP's LineNum for each line, in order ("" where SAP's answer did not carry one),
   which TPI's pledging needs. */
export async function createLasSanction(p, service) {
  const header = await createLasSanctionHeader(p, service);
  const path = lasSanctionPath(header.companyCode, header.srNo) + "/_Collateral";
  const lineNos = [];
  for (const [i, l] of (p.collateralLines || []).entries()) {
    const res = await sapRequest(service, "POST", path, "", buildCollateralLinePayload(l));
    if (res.status === 201 || res.status === 200) {
      lineNos.push(String(res.body?.LineNum ?? res.body?.LineNo ?? "").trim());
      {
      lineNos.push(lineNoOf(res.body || {}));
      continue;
    }
    }
    const reason =
      res.status === 502
        ? `SAP could not be reached. ${odataErrorMessage(res.body)}`
        : odataErrorMessage(res.body, `HTTP ${res.status}.`);
    let undone = "";
    try {
      await deleteLasSanction({ companyCode: header.companyCode, sapSrNo: header.srNo }, service);
      undone = `The application row ${header.srNo} was removed from SAP again.`;
    } catch (e) {
      undone = `Removing the application row ${header.srNo} from SAP failed too (${e.message}); delete it in SAP.`;
    }
    throw new DomainError(`SAP did not save collateral line ${i + 1} (security class ${l.securityClass}): ${reason} ${undone}`, res.status === 502 ? 503 : 502);
  }
  return { ...header, lines: (p.collateralLines || []).length, lineNos };
}

async function createLasSanctionHeader(p, service) {
  const res = await sapRequest(service, "POST", LAS_SANCTION_SET, "", buildLasSanctionPayload(p, { create: true, remarksProperty: remarksPropertyOf(service) }));
  if (res.status === 502)
    throw unreachable("loan application", res.body, `SAP may still have saved it: check LasSanction for company code ${p.companyCode} before saving again.`);
  if (res.status !== 201 && res.status !== 200)
    throw new DomainError(`SAP did not save the loan application: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  const srNo = String(res.body?.SrNo ?? "").trim();
  if (!srNo)
    throw new DomainError(`SAP answered HTTP ${res.status} without a serial number (SrNo). Check LasSanction for company code ${p.companyCode} before saving again.`, 502);
  return { srNo, companyCode: String(res.body.CompanyCode || p.companyCode) };
}

/* The row's current ETag, or null when SAP has no such row (404). */
async function etagOf(service, path) {
  const res = await sapRequest(service, "GET", path);
  if (res.status === 404) return null;
  if (res.status === 502) throw unreachable("SAP row", res.body, "");
  if (res.status !== 200)
    throw new DomainError(`SAP refused to read the loan application row: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  const etag = res.body?.["@odata.etag"];
  if (!etag) throw new DomainError("SAP returned the loan application row without an ETag, so it cannot be changed safely.", 502);
  return etag;
}

/* The current values of a saved application → its row. */
export async function updateLasSanction(p, service) {
  const path = lasSanctionPath(p.companyCode, p.sapSrNo);
  const etag = await etagOf(service, path);
  if (!etag) throw new DomainError(`SAP has no row for serial number ${p.sapSrNo} in company code ${p.companyCode}.`, 404);
  const res = await sapRequest(
    service,
    "PATCH",
    path,
    "",
    buildLasSanctionPayload(p, { create: false, remarksProperty: remarksPropertyOf(service), stageProperty: stagePropertyOf(service) }),
    { "if-match": etag },
  );
  if (res.status === 502) throw unreachable("change", res.body, "");
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP did not accept the change: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/*
 * Only the given T001 fields of a saved application (the agreement stage's moves: sanction-agreement.mjs),
 * with a fresh ETag. `fields` are SAP's names. 404 when SAP has no such row.
 */
export async function patchLasSanction(companyCode, srNo, fields, service) {
  const path = lasSanctionPath(companyCode, srNo);
  const etag = await etagOf(service, path);
  if (!etag) throw new DomainError(`SAP has no row for serial number ${srNo} in company code ${companyCode}.`, 404);
  const res = await sapRequest(service, "PATCH", path, "", fields, { "if-match": etag });
  if (res.status === 502) throw unreachable("change", res.body, "");
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP did not accept the change of application ${srNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/*
 * The checker's Approve: a collateral line's purchase security deal (transaction type
 * 100) on its T003 row, as soon as SAP has made the deal (human, 2026-10-06):
 *   PurCoCode       the deal's CompanyCode
 *   PurPrdType      the deal's ProductType
 *   PurTransaction  the deal's FinancialTransaction (SAP's number, never typed)
 *   Quantity        the deal's NumberOfUnits
 * All four are writable on LasSanctionCollateral ($metadata, 2026-10-06); Currency travels
 * with Quantity. A deal kept from
 * an Approve before this carried only its number: the rest is what it was made from.
 * The PATCH sets the same values again when repeated, so a retry is safe; a 412 (the
 * line changed since its ETag was read) is retried once with a fresh ETag.
 */
export const buildPurchaseDealPayload = (p, l, deal) => ({
  PurCoCode: deal.companyCode || p.companyCode,
  PurPrdType: deal.productType || l.productType,
  PurTransaction: deal.number,
  Quantity: deal.quantity ?? l.quantity,
  // SAP refuses Quantity without it: "Together with property 'Quantity' also property
  // 'Currency' needs to be provided" (DS4, 2026-10-06), as on a line's create (L-697).
  Currency: COLLATERAL_CURRENCY,
});
export async function recordSecurityDeal(p, l, deal, service) {
  const path = collateralLinePath(p.companyCode, p.sapSrNo, l);
  const body = buildPurchaseDealPayload(p, l, deal);
  for (let attempt = 1; ; attempt++) {
    const etag = await etagOf(service, path);
    if (!etag)
      throw new DomainError(`SAP has no collateral line ${l.securityClass} under serial number ${p.sapSrNo} in company code ${p.companyCode}.`, 404);
    const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": etag });
    if (res.status >= 200 && res.status <= 299) return;
    if (res.status === 412 && attempt === 1) continue;
    if (res.status === 502) throw unreachable("collateral line", res.body, "");
    throw new DomainError(odataErrorMessage(res.body, `HTTP ${res.status}.`), 502);
  }
}
/*
 * The checker's Approve, once SAP has made the facility: every collateral line gets the
 * Sanction No and Currency INR (human, 2026-10-16). Only while the collateral entity has
 * SanctionNo (lasSanction.defaults.CollateralSanctionNo true): SAP refuses a PATCH naming a
 * property it does not have, and $metadata of 2026-10-16 has none on LasSanctionCollateral.
 * Repeating it writes the same values. Returns the number of lines written.
 */
export const collateralSanctionOn = (service) => service?.defaults?.CollateralSanctionNo === true;
export async function recordCollateralSanction(p, sanctionNo, service) {
  if (!collateralSanctionOn(service)) return 0;
  let written = 0;
  for (const l of p.collateralLines || []) {
    const path = collateralLinePath(p.companyCode, p.sapSrNo, l);
    const body = { SanctionNo: sanctionNo, Currency: COLLATERAL_CURRENCY };
    for (let attempt = 1; ; attempt++) {
      const etag = await etagOf(service, path);
      if (!etag) throw new DomainError(`SAP has no collateral line ${l.securityClass} under serial number ${p.sapSrNo} in company code ${p.companyCode}.`, 404);
      const res = await sapRequest(service, "PATCH", path, "", body, { "if-match": etag });
      if (res.status >= 200 && res.status <= 299) break;
      if (res.status === 412 && attempt === 1) continue;
      if (res.status === 502) throw unreachable("collateral line", res.body, "");
      throw new DomainError(`Collateral line ${l.securityClass}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
    }
    written++;
  }
  return written;
}

/*
 * The maker's edit of a pending application (human, 2026-10-29): its collateral lines in
 * ZFS_LAS_WEB_T003 brought to what the edit saved, line by line under the same header, so
 * the application keeps its Request Id A line by Security: new ones POSTed under
 * the header, changed ones PATCHed (If-Match their ETag; Security is the key and is not
 * sent), dropped ones DELETEd. Nothing is sent when the lines did not change. Stops at the
 * first refusal and says what was already written, so the edit can simply be saved again.
 */
export async function updateApplicationLines(before, after, service) {
  const old = new Map((before.collateralLines || []).map((l) => [String(l.securityClass), l]));
  const now = new Map((after.collateralLines || []).map((l) => [String(l.securityClass), l]));
  const done = [];
  const base = lasSanctionPath(after.companyCode, after.sapSrNo);
  const fail = (what, res) => {
    const reason = res.status === 502 ? `SAP could not be reached. ${odataErrorMessage(res.body)}` : odataErrorMessage(res.body, `HTTP ${res.status}.`);
    throw new DomainError(
      `SAP did not ${what}: ${reason}${done.length ? ` Already saved: ${done.join("; ")}.` : ""} Save the edit again to finish it.`,
      res.status === 502 ? 503 : 502,
    );
  };
  const same = (a, b) =>
    a.quantity === b.quantity && (a.unitValue ?? a.value) === (b.unitValue ?? b.value) && a.ltvPercent === b.ltvPercent && a.maxLoanAmount === b.maxLoanAmount;
  for (const [security, l] of now) {
    const o = old.get(security);
    if (o && same(o, l)) continue;
    if (!o) {
      const res = await sapRequest(service, "POST", base + "/_Collateral", "", buildCollateralLinePayload(l));
      if (res.status !== 201 && res.status !== 200) fail(`add collateral line ${security}`, res);
      done.push(`line ${security} added`);
      continue;
    }
    const path = collateralLinePath(after.companyCode, after.sapSrNo, o);
    const etag = await etagOf(service, path);
    const { Security, ...changes } = buildCollateralLinePayload(l);
    const res = await sapRequest(service, "PATCH", path, "", changes, { "if-match": etag || "*" });
    if (res.status < 200 || res.status > 299) fail(`change collateral line ${security}`, res);
    done.push(`line ${security} changed`);
  }
  for (const security of old.keys()) {
    if (now.has(security)) continue;
    const path = collateralLinePath(after.companyCode, after.sapSrNo, old.get(security));
    const etag = await etagOf(service, path);
    if (!etag) continue; // SAP has it no longer: removed already
    const res = await sapRequest(service, "DELETE", path, "", undefined, { "if-match": etag });
    if (res.status !== 204 && res.status !== 200) fail(`remove collateral line ${security}`, res);
    done.push(`line ${security} removed`);
  }
  return done;
}

/* The application's collateral lines as SAP holds them, by lineKey (LineNo, else Security): a
   line whose PurTransaction is filled already has its deal, and never gets a second. */
export async function readCollateralLines(p, service) {
  const res = await sapRequest(service, "GET", lasSanctionPath(p.companyCode, p.sapSrNo), "$expand=_Collateral");
  if (res.status === 502) throw unreachable("collateral lines", res.body, "");
  if (res.status !== 200)
    throw new DomainError(`SAP refused to read the collateral lines: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  return new Map((res.body?._Collateral || []).map((c) => [lineKey(c), c]));
}

/* Removes the row. A row SAP no longer has counts as removed. */
export async function deleteLasSanction(p, service) {
  const path = lasSanctionPath(p.companyCode, p.sapSrNo);
  const etag = await etagOf(service, path);
  if (!etag) return { alreadyGone: true };
  const res = await sapRequest(service, "DELETE", path, "", undefined, { "if-match": etag });
  if (res.status === 502)
    throw unreachable("deletion", res.body, "Refresh the sanctions list to see whether SAP removed it before trying again.");
  if (res.status !== 204 && res.status !== 200)
    throw new DomainError(`SAP did not delete the loan application: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  return { alreadyGone: false };
}

/*
 * One T003 line (LasSanctionCollateral, as a row's _Collateral gives it) as a customer reads it
 * (human, 2026-11-16: the portal shows what the maker filled in). `securityOf(securityClass)` is the
 * collateral master's entry ({ longName, isin }) when known. Value = quantity × unit value.
 */
export function collateralLineOf(c, securityOf = () => undefined) {
  const securityClass = String(c?.Security ?? "").trim();
  const m = securityOf(securityClass);
  const num = (v) => (v == null || v === "" ? null : Number(v));
  const quantity = num(c?.Quantity),
    unitValue = num(c?.CollateralValue);
  return {
    lineNo: String(c?.LineNum ?? c?.LineNo ?? "").trim(),
    security: m?.longName || m?.shortName || securityClass,
    securityClass,
    isin: m?.isin || "",
    quantity,
    unitValue,
    value: quantity == null || unitValue == null ? null : Math.round(quantity * unitValue * 100) / 100,
    ltvPct: num(c?.LtvPct),
    maxLoanAmount: num(c?.MaxLoanAmount),
    currency: String(c?.Currency ?? "").trim() || COLLATERAL_CURRENCY,
  };
}

/* Every row, in SAP's own shape. */
export const readLasSanctionRows = (service) =>
  readAll(service, LAS_SANCTION_SET, "$expand=_Collateral", "loan application list");

/* A failed SAP write names itself, so the command controller records
   SAP_LAS_SANCTION_FAILED for it (LAS's own validation errors carry no audit). */
const audited = async (fn) => {
  try {
    return await fn();
  } catch (error) {
    console.error(`SAP_LAS_SANCTION_FAILED: ${error.message}`);
    throw Object.assign(error, { audit: "SAP_LAS_SANCTION_FAILED" });
  }
};

/* Saves in flight, by the request as sent, so a double click cannot number two rows. */
const inFlight = new Set();

/*
 * proposalCreate's SAP half in live mode, run by prepareCommand before the transaction
 * opens. The application is first built on a throwaway copy, so every LAS check passes
 * before SAP numbers a row, and the row is made from what LAS will save, never from the
 * request. Returns { srNo, companyCode }.
 */
export async function createApplicationSanction(s, u, b, pre, service) {
  const draft = structuredClone(s);
  const { id } = command(draft, u, "proposalCreate", b, pre);
  const p = draft.proposals.find((x) => x.id === id);
  if (!p.companyCode) throw new DomainError("Select a company code: SAP keys the loan application by it.");
  const claim = `${u.username}|${JSON.stringify(b)}`;
  if (inFlight.has(claim)) throw new DomainError("This application is already being saved in SAP. Wait for it to finish.", 409);
  inFlight.add(claim);
  try {
    return await audited(() => createLasSanction(p, service));
  } finally {
    inFlight.delete(claim);
  }
}

/*
 * proposalDelete's SAP half: the deletion is validated on a throwaway copy
 * first, then SAP's row goes. An application saved without a row (before this
 * integration) has nothing to remove.
 */
export async function deleteApplicationSanction(s, u, b, service) {
  command(structuredClone(s), u, "proposalDelete", b);
  const p = s.proposals.find((x) => x.id === b.id);
  if (!p?.sapSrNo) return undefined;
  const { alreadyGone } = await audited(() => deleteLasSanction(p, service));
  return { srNo: p.sapSrNo, companyCode: p.companyCode, alreadyGone };
}

/*
 * A saved application → SAP, after a stage change or a rejection committed. LAS is the
 * system of record for the stage, so this runs after the commit: a failure leaves SAP's
 * row behind, never an approval half-saved. Returns undefined when there is nothing to
 * sync (no row), else { srNo }.
 */
export async function syncApplicationSanction(p, service) {
  if (!service || !p?.sapSrNo) return undefined;
  await updateLasSanction(p, service);
  return { srNo: p.sapSrNo };
}

/*
 * SAP stamps CreatedDate/Time and ChangedDate/Time in UTC: on DS4 they equal
 * LocalLastChangedAt, which carries "Z" (read 2026-10-06), so 06:37 there is 12:07 IST.
 * Shown in local time. A row never changed has ChangedDate null and ChangedTime
 * "00:00:00": no change, not midnight.
 */
export function sapStamp(d, t) {
  if (!d) return { date: "", time: "" };
  const at = new Date(`${d}T${t || "00:00:00"}Z`);
  return Number.isNaN(at.getTime()) ? { date: d, time: t || "" } : localStamp(at);
}

/*
 * Who made the row's last change. SAP's CreatedBy / ChangedBy are always the technical
 * user LAS calls it with (FS_DEV), so the LAS users are shown where LAS knows them: the
 * maker who raised the application, and the checker whose decision set the row's Status.
 */
const DECIDED_BY = { [APPROVED_STATUS]: "approvedBy", [REJECTED_STATUS]: "rejectedBy", [RETURNED_STATUS]: "returnedBy" };

/*
 * The Sanctions tab in live mode: SAP's rows, shaped like the sample SanctionSet records,
 * joined to the LAS application that owns each row (by company code and SrNo) for what
 * the row does not hold (LAN, term, rate, utilisation). Approved, rejected and reversed rows
 * (Status 02, 03, 04): pending ones (01) are on the Applications tab. Newest first.
 */
export function sanctionRecords(rows, s, utilisation) {
  const byKey = new Map(s.proposals.filter((p) => p.sapSrNo).map((p) => [`${p.companyCode}/${p.sapSrNo}`, p]));
  return rows
    .filter((r) => [APPROVED_STATUS, REJECTED_STATUS, RETURNED_STATUS].includes(r.Status))
    .map((r) => {
      const p = byKey.get(`${r.CompanyCode}/${r.SrNo}`);
      // A line added after approval counts once the checker approves it (sap-workspace.mjs).
      const all = Array.isArray(r._Collateral) ? r._Collateral : [];
      const dealt = (c) => !!String(c.PurTransaction ?? "").trim();
      const pending = r.Status === APPROVED_STATUS && all.some(dealt) ? all.filter((c) => !dealt(c)) : [];
      const collateral = pending.length ? all.filter(dealt) : all;
      const limit = Number(r.RequestedAmount) || 0,
        utilized = p ? utilisation(p) : null,
        created = sapStamp(r.CreatedDate, r.CreatedTime),
        changed = sapStamp(r.ChangedDate, r.ChangedTime);
      return {
        id: `${r.CompanyCode}/${r.SrNo}`,
        CompanyCode: r.CompanyCode,
        SrNo: r.SrNo,
        SanctionNumber: r.SanctionNo || "",
        ApplicationId: p?.id || "",
        LAN: p?.lan || "",
        BusinessPartner: r.CustomerCode || "",
        BusinessPartnerDescription: r.CustomerName || "",
        CustomerType: r.CustomerType || "",
        ProductType: p?.productType || "",
        ProductCategory: p?.productCategory || "",
        SanctionName: p?.sanctionName || "",
        ProposalDate: r.ProposalDate || "",
        StartDate: r.StartDate || "",
        EndDate: r.EndDate || "",
        LimitAmount: limit,
        LimitCurrency: r.Currency || "",
        Currency: r.Currency || "",
        PenalCharges: r.PenalInterest ?? null,
        LoanType: r.LoanType || "",
        Term: p?.tenure ?? null,
        InterestPercentage: p?.rate ?? null,
        CollateralType: r.CollateralType || "",
        SecurityNumber: r.Security || "",
        Quantity: r.Quantity ?? null,
        // The collateral lines, ZFS_LAS_WEB_T003 (LasSanctionCollateral).
        PendingCollateralLines: pending.map((c) => ({ LineNum: String(c.LineNum ?? "").trim(), Security: c.Security, Quantity: c.Quantity ?? null, CollateralValue: c.CollateralValue ?? null, LtvPct: c.LtvPct ?? null, MaxLoanAmount: c.MaxLoanAmount ?? null })),
        CollateralLines: collateral.map((c) => ({
          // T003's line number: TPI's LineNo, so a security pledged twice stays two lines (2026-11-16).
          LineNum: String(c.LineNum ?? "").trim(),
          Security: c.Security,
          // The purchase security deal the checker's Approve recorded on the line.
          Transaction: String(c.PurTransaction ?? "").trim(),
          Quantity: c.Quantity ?? null,
          CollateralValue: c.CollateralValue ?? null,
          LtvPct: c.LtvPct ?? null,
          MaxLoanAmount: c.MaxLoanAmount ?? null,
        })),
        CollateralValue: r.CollateralValue ?? null,
        LtvPct: r.LtvPct ?? null,
        MaxLoanAmount: r.MaxLoanAmount ?? null,
        Status: r.Status || "",
        // The checker's remarks on a rejection or return, when SAP keeps them (lasSanctionRemarks).
        Remarks: (r.Status === REJECTED_STATUS ? p?.rejectionReason : r.Status === RETURNED_STATUS ? p?.returnReason : "") || "",
        CreatedBy: p?.createdBy || r.CreatedBy || "",
        CreatedOn: created.date,
        CreatedAt: created.time,
        ChangedBy: changed.date ? p?.[DECIDED_BY[r.Status]] || r.ChangedBy || "" : "",
        ChangedOn: changed.date,
        ChangedAt: changed.time,
        ApprovedBy: p?.approvedBy || "",
        ApprovedOn: p?.approvedOn || null,
        ApprovedAt: p?.approvedTime || null,
        UtilizedAmount: utilized,
        AvailableAmount: utilized == null ? null : limit - utilized,
      };
    })
    .sort(
      (a, b) =>
        b.CreatedOn.localeCompare(a.CreatedOn) ||
        b.CreatedAt.localeCompare(a.CreatedAt) ||
        b.SrNo.localeCompare(a.SrNo),
    );
}
