/*
 * A customer's loan application from the Customer Onboarding portal (human, 2026-11-16, final:
 * "Pass the application from the portal to the LAS maker as it is, with status 01-Pending, which
 * means it is stored in SAP in the maker stage"). The portal keeps no loan applications:
 *
 *   create   one ZFS_LAS_WEB_T001 row (LasSanction, loan-sanction.mjs createLasSanction) for the
 *            customer's SAP business partner (PORTAL-<portalId>, portal-customer.mjs), Status 01:
 *            a maker-stage application in the maker's normal Applications list. What the customer
 *            cannot give (loan type, penal interest, collateral lines in T003) is left empty for
 *            the maker to complete before sending it to the checker as usual. Then where it came
 *            from, and what the customer wrote (purpose, securities as given, remarks), is kept in
 *            LAS's origin store (workspace/portal-loan-origin-store.mjs): SAP has no field for it.
 *   list     the customer's own applications: the rows in the origin store for that portal id, with
 *            SAP's current Status and SanctionNo.
 *
 * In relay mode these SAP calls go through the job relay as the technical user, in the portal's
 * scope (sap/client.mjs runPortalLoanWrite / runPortalRead: only T001 / T003 rows may be written).
 * One open application (Status 01 or 04) per customer from the portal.
 */
import { DEFAULT_PENAL_INTEREST } from "../../src/utils/penalInterest.js";
import { DEFAULT_COMPANY_CODE } from "../../src/utils/companyCode.js";
import { LAS_STATUS, lasStatusLabel, statusText } from "../../src/utils/lasStatus.js";
import { ownProduct } from "../../src/utils/productTypes.js";
import { DomainError, localStamp } from "../services/index.mjs";
import { originKey, readOrigins, recordOrigin } from "../workspace/portal-loan-origin-store.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { sapRequest } from "./sap/client.mjs";
import { sapPortalPath } from "../config.mjs";
import { sapService } from "./sap/customer.mjs";
import { readOriginsFromSap } from "./sap/loan-origin.mjs";
import { lasSancService } from "./sap/lookups.mjs";
import { readCollateralMaster } from "./sap/security-class.mjs";
import { collateralLineOf, createLasSanction, lasSanctionPath, remarksPropertyOf, sapStamp } from "./sap/loan-sanction.mjs";

const text = (v) => String(v ?? "").trim();
/* An application still open: pending with the maker or checker, or returned for correction. */
export const OPEN = [LAS_STATUS.pending, LAS_STATUS.reversed];
/* The company code a portal application is raised in: LAS's default, unless PORTAL_LOAN_COMPANY_CODE says otherwise. */
export const portalCompanyCode = () => text(process.env.PORTAL_LOAN_COMPANY_CODE) || DEFAULT_COMPANY_CODE;

/* A refusal the customer may read as it is (400, 409, 422); anything else becomes a plain 503. */
const refuse = (message, status = 400) => Object.assign(new DomainError(message, status), { customerSafe: true });

/* YYYY-MM-DD plus whole months, the day kept or, past the month's end, its last day. */
export function addMonths(iso, months) {
  const [y, m, d] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/* The portal's body → the application, or a 400 that says what is wrong. */
export function checkedApplication(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw refuse("The application is missing.");
  const portalId = text(b.portalId);
  if (!/^\d{1,10}$/.test(portalId)) throw refuse("portalId must be the portal's customer id (a number).");
  const requestedAmount = typeof b.requestedAmount === "number" ? b.requestedAmount : NaN;
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0 || requestedAmount > 1e13)
    throw refuse("Enter the loan amount you need (more than zero).");
  if (Math.abs(Math.round(requestedAmount * 100) - requestedAmount * 100) > 1e-6) throw refuse("The loan amount can have at most two decimals.");
  const currency = text(b.currency || "INR").toUpperCase();
  if (currency !== "INR") throw refuse("Loans are given in INR only.");
  const tenureMonths = b.tenureMonths ?? null;
  if (tenureMonths !== null && !(Number.isInteger(tenureMonths) && tenureMonths >= 1 && tenureMonths <= 360))
    throw refuse("The tenure must be a whole number of months from 1 to 360.");
  const startDate = b.startDate == null || b.startDate === "" ? null : text(b.startDate);
  if (startDate !== null && !validDate(startDate)) throw refuse("The start date must be a date (YYYY-MM-DD).");
  const words = (name, label, max) => {
    const v = b[name] ?? "";
    if (typeof v !== "string") throw refuse(`${label} must be text.`);
    if (v.length > max) throw refuse(`${label} can be at most ${max} characters.`);
    return v.trim();
  };
  const purpose = words("purpose", "The purpose", 1000);
  const remarks = words("remarks", "The remarks", 2000);
  const collateral = b.collateral ?? [];
  if (!Array.isArray(collateral)) throw refuse("The securities offered must be a list.");
  if (collateral.length > 100 || JSON.stringify(collateral).length > 50000) throw refuse("Too many securities in one application.");
  return { portalId, requestedAmount, currency, tenureMonths, startDate, purpose, collateral, remarks };
}

/* The partner's name and type as SAP holds them (API_BUSINESS_PARTNER), or blanks when it cannot say. */
export async function partnerOf(partner) {
  try {
    const res = await sapRequest(sapService("bp"), "GET", `A_BusinessPartner('${partner.padStart(10, "0")}')`, "$select=BusinessPartnerFullName,OrganizationBPName1,BusinessPartnerCategory&$format=json");
    const d = res.status === 200 ? res.body?.d || {} : {};
    return { name: text(d.BusinessPartnerFullName) || text(d.OrganizationBPName1), type: { 1: "Individual", 2: "Organization" }[text(d.BusinessPartnerCategory)] || "" };
  } catch {
    return { name: "", type: "" };
  }
}

/* One T001 row by its key, or null when SAP no longer holds it (a maker deleted it; SAP clears rejected ones). */
export async function readRow(service, key) {
  const [companyCode, srNo] = [key.slice(0, key.indexOf("-")), key.slice(key.indexOf("-") + 1)];
  const res = await sapRequest(service, "GET", lasSanctionPath(companyCode, srNo), "$expand=_Collateral");
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`SAP could not read loan application ${key} (HTTP ${res.status}).`);
  return res.body?.d || res.body || {};
}

/* The portal customer's applications in the origin store, with their T001 rows: [{ key, origin, row }], newest first. */
export async function ownApplications(portalId, service) {
  const mine = Object.entries(readOrigins()).filter(([, o]) => text(o?.portalId) === portalId);
  const rows = await Promise.all(mine.map(([key]) => readRow(service, key)));
  return mine
    .map(([key, origin], i) => ({ key, origin, row: rows[i] }))
    .filter((a) => a.row)
    .sort((a, b) => text(b.origin.submittedAt).localeCompare(text(a.origin.submittedAt)) || b.key.localeCompare(a.key));
}

/* What the portal shows of one application. */
export function appOf(key, origin, row, remarksProperty = "", securityOf = () => undefined) {
  const status = text(row.Status) || LAS_STATUS.pending;
  const label = lasStatusLabel(status);
  const decided = [LAS_STATUS.rejected, LAS_STATUS.reversed].includes(status);
  // Returned to the customer for correction (portal-loan-pushback.mjs): SAP's status is unchanged; the origin holds the state.
  const back = origin.pushback;
  const withCustomer = back?.status === "Returned to Customer";
  return {
    id: key,
    status,
    statusLabel: label,
    statusText: withCustomer ? back.status : statusText(label),
    requestedAmount: origin.requestedAmount ?? (Number(row.RequestedAmount) || 0),
    // The T001 row's current limit: what the maker or checker set (the row's RequestedAmount is the limit LAS shows as the sanction's),
    // as against requestedAmount above, which is the customer's original ask.
    sanctionedAmount: Number(row.RequestedAmount) || 0,
    currency: text(row.Currency) || "INR",
    tenureMonths: origin.tenureMonths ?? null,
    startDate: text(row.StartDate) || null,
    endDate: text(row.EndDate) || null,
    purpose: origin.purpose || "",
    collateral: origin.collateral ?? [],
    // The lines as priced when the customer applied on LAS's own form (none from the first form).
    lines: origin.lines ?? [],
    remarks: origin.remarks || "",
    submittedAt: origin.submittedAt || "",
    sanctionNo: status === LAS_STATUS.approved ? text(row.SanctionNo) : "",
    decisionRemark: decided && remarksProperty ? text(row[remarksProperty]) : "",
    // A return (04 Reversed): the checker's reason and the day SAP set it, as the workspace's proposal holds them (sap-workspace.mjs
    // returnReason, returnedOn). The portal shows them under the application.
    ...(status === LAS_STATUS.reversed && { returnReason: remarksProperty ? text(row[remarksProperty]) : "", returnedOn: sapStamp(row.ChangedDate, row.ChangedTime).date || null }),
    // What the LAS maker filled in (human, 2026-11-16: "keep both systems in sync both ways").
    loanType: { code: text(row.LoanType), label: text(row.LoanType) ? ownProduct(row.LoanType)?.label || text(row.LoanType) : "" },
    penalInterest: row.PenalInterest == null || row.PenalInterest === "" ? null : Number(row.PenalInterest),
    lasCollateral: (Array.isArray(row._Collateral) ? row._Collateral : []).map((c) => collateralLineOf(c, securityOf)),
    // What the customer is asked to correct, and when: only while it is with them, never LAS's user names.
    ...(back && { pushback: { status: back.status, round: back.round, ...(withCustomer && { returnedAt: back.returnedAt, remarks: back.remarks, items: back.items || [] }) } }),
  };
}

/* Two submissions of one customer at once must not both pass the open-application check. */
const inFlight = new Set();

/* POST (the first portal form's body): the T001 row, then its origin. Returns the App. The portal now
   sends LAS's own New loan application instead (portal-las-forms.mjs createPortalSanction, POST
   /api/customer-portal/sanctions); this stays for any caller of the first form. */
export async function createPortalLoanApplication(body) {
  const a = checkedApplication(body);
  if (inFlight.has(a.portalId)) throw refuse("Your loan application is already being submitted.", 409);
  inFlight.add(a.portalId);
  try {
    const partner = await findSapCustomerForApplication(a.portalId);
    if (!partner) throw refuse("Your customer account is not set up for loans yet. Please try again once your onboarding is approved.", 422);
    const service = sapService("lasSanction");
    const open = (await ownApplications(a.portalId, service)).find((x) => OPEN.includes(text(x.row.Status)));
    if (open) throw refuse("You already have a loan application in progress. You can apply again once it is decided.", 409);
    const bp = await partnerOf(partner);
    const today = localStamp().date;
    const p = {
      companyCode: portalCompanyCode(),
      stage: 10,
      proposalDate: today,
      partner,
      partnerDesc: bp.name,
      customerType: bp.type,
      penalCharges: DEFAULT_PENAL_INTEREST,
      loanType: "",
      requested: a.requestedAmount,
      startDate: a.startDate || "",
      endDate: a.startDate && a.tenureMonths ? addMonths(a.startDate, a.tenureMonths) : "",
      currency: a.currency,
      collateralLines: [],
    };
    const { companyCode, srNo } = await createLasSanction(p, service);
    const key = originKey(companyCode, srNo);
    const origin = {
      portalId: a.portalId,
      submittedAt: new Date().toISOString(),
      purpose: a.purpose,
      collateral: a.collateral,
      remarks: a.remarks,
      requestedAmount: a.requestedAmount,
      tenureMonths: a.tenureMonths,
    };
    try {
      await recordOrigin(key, origin);
    } catch (e) {
      // The row is in SAP and in the maker's queue all the same; only "Applied through Portal" and the customer's words are lost.
      console.error(`PORTAL_LOAN_ORIGIN_NOT_SAVED las=${key} portal=${a.portalId}: the application is in SAP (Status 01, maker's queue) but its portal origin was not recorded: ${e.message} Origin: ${JSON.stringify(origin)}`);
    }
    console.log(`PORTAL_LOAN_APPLICATION_CREATED las=${key} portal=${a.portalId} partner=${partner}`);
    return appOf(key, origin, { Status: LAS_STATUS.pending, Currency: p.currency, StartDate: p.startDate, EndDate: p.endDate, RequestedAmount: p.requested });
  } finally {
    inFlight.delete(a.portalId);
  }
}

/* GET: the customer's applications, newest first. */
export async function listPortalLoanApplications(portalId) {
  if (!Object.values(readOrigins()).some((o) => text(o?.portalId) === portalId)) return [];
  const service = sapService("lasSanction");
  const remarksProperty = remarksPropertyOf(service);
  const mine = await ownApplications(portalId, service);
  const securityOf = await securityNames(mine);
  return mine.map(({ key, origin, row }) => appOf(key, origin, row, remarksProperty, securityOf));
}

/* The collateral master's names and ISINs, only when a maker has added lines; without it a line is
   named by its security class (the master is not needed to show the application). */
async function securityNames(apps) {
  if (!apps.some((a) => a.row._Collateral?.length)) return () => undefined;
  try {
    const master = await readCollateralMaster(null, sapService("trmSecClass"), lasSancService(), Promise.resolve([]));
    const byClass = new Map(master.map((m) => [text(m.securityClass), m]));
    return (k) => byClass.get(k);
  } catch (e) {
    console.error(`CUSTOMER_PORTAL_SECURITY_NAMES_FAILED: ${e.message}`);
    return () => undefined;
  }
}

/* For LAS's own screens: every origin, by the workspace's application id (<companyCode>/<SrNo>). */
export async function portalLoanOrigins() {
  // With PORTAL_PATH_SAP=on the origins are T050/T051 in SAP; otherwise the file.
  const origins = sapPortalPath() ? await readOriginsFromSap(sapService("lasReq")) : readOrigins();
  return Object.fromEntries(Object.entries(origins).map(([key, o]) => [key.replace("-", "/"), o]));
}
