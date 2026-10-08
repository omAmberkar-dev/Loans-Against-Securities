/*
 * The only module the Loan & Drawdowns UI talks to for data. Facilities come read-only
 * from the Sanctions feed (the source the Sanction screen itself uses). A drawdown made
 * here is a real LAS drawdown request for the checker (requestDrawdown); the register's
 * other rows are still mocked in loanMock.js.
 */
import { getDrawdownProductTypes, getSanctions, runCommand } from "../../api/endpoints.js";
import { INTEREST_CATEGORIES } from "./drawdownCodes.js";
import { DUMMY_UTILISED, dummyDrawdowns } from "./loanMock.js";

/* Approved sanctions (Status 02; the sample rows carry it too) as workbench facilities. */
export async function loadFacilities() {
  const { records } = await getSanctions();
  const facilities = records
    .filter((r) => !r.Status || r.Status === "02")
    .map((r) => ({
      id: r.id || r.SanctionNumber || r.SrNo,
      // The LAS application the sanction belongs to: what a drawdown request is raised on.
      applicationId: r.ApplicationId || "",
      coCode: r.CompanyCode || "",
      txnNo: r.TransactionNumber || r.SanctionNumber || r.SrNo || "",
      bp: r.BusinessPartner || "",
      bpName: r.BusinessPartnerDescription || "",
      startDate: String(r.StartDate || "").slice(0, 10),
      endDate: String(r.EndDate || "").slice(0, 10),
      limit: Number(r.LimitAmount) || 0,
      currency: r.LimitCurrency || r.Currency || "INR",
      utilised: r.UtilizedAmount ?? DUMMY_UTILISED,
    }));
  return { facilities, drawdowns: dummyDrawdowns(facilities) };
}

/*
 * SAP's loan product types (ZFS_SD_TRMMASTER ProductType, category 550): ProductType is
 * the value kept, ProductTypeName its description. Fetched once and shared by the popup
 * and the List of Drawdowns; a failed fetch is forgotten, so the next call retries.
 */
let productTypes;
export function loadProductTypes() {
  productTypes ??= getDrawdownProductTypes()
    .then((r) => r.records.map((p) => ({ value: p.code, description: p.name })))
    .catch((e) => {
      productTypes = undefined;
      throw e;
    });
  return productTypes;
}

/*
 * Create Drawdown: the drawdownRequest command, which checks the sanction, the dates, the
 * terms and the drawing power, creates the drawdown's LasDrawdown row in SAP (live mode,
 * server/integrations/sap/drawdown.mjs), and puts the request in the checker's Approval
 * queue. The terms travel as SAP's codes. Returns the register row, numbered with SAP's
 * Drawdown No.
 */
export async function createDrawdown(facility, form) {
  if (!facility.applicationId)
    throw new Error(`Facility ${facility.txnNo} has no LAS application, so no drawdown can be requested on it.`);
  const r = await runCommand("drawdownRequest", {
    proposalId: facility.applicationId,
    productType: form.productType,
    startDate: form.startDate,
    endDate: form.endDate,
    amount: form.amount,
    interestCategory: form.interestCategory,
    rate: form.rate,
    frequency: form.frequency,
    interestCalc: form.calcMethod,
    monthEnd: form.monthEnd,
    // Fee/Charges rows (flow type code, plain amount, date); none is an empty list.
    fees: form.fees || [],
  });
  return {
    // SAP's Drawdown No (LasDrawdown SrNo, live mode), else LAS's request id.
    txnNo: r.srNo || r.id,
    message: r.message || "",
    facilityId: facility.id,
    facilityNo: facility.txnNo,
    bp: facility.bp,
    bpName: facility.bpName,
    productType: form.productType,
    productDesc: form.productDesc,
    startDate: form.startDate,
    endDate: form.endDate,
    amount: form.amount,
    currency: form.currency,
    interestCategory: INTEREST_CATEGORIES.find((o) => o.value === form.interestCategory)?.label || form.interestCategory,
    status: "Pending",
  };
}
