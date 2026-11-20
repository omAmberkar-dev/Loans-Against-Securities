/*
 * The only module the Loan & Drawdowns UI talks to for data. Facilities come read-only
 * from the Sanctions feed (the source the Sanction screen itself uses). A drawdown made
 * here is a real LAS drawdown request for the checker (drawdownRequest). The register
 * (List of Drawdowns) is GET /api/sap/drawdowns, the list the checker's queue reads: SAP's
 * LasDrawdown rows. No number is made up
 * here: the Drawdown Request ID is SAP's SrNo and the Drawdown No the TRM deal SAP makes on approval (TransactionNo).
 */
import { getDrawdownProductTypes, getSanctions, runCommand } from "../../api/endpoints.js";
import { unpadded } from "../../forms/workflowForms.js";
import { drawdownProductTypeOf } from "../../utils/productTypes.js";

/* Approved sanctions (Status 02; the sample rows carry it too) as workbench facilities. */
export async function loadFacilities(workspace) {
  const { records } = await getSanctions(workspace);
  const facilities = records
    .filter((r) => !r.Status || r.Status === "02")
    .map((r) => ({
      id: r.id || r.SanctionNumber || r.SrNo,
      // The LAS application the sanction belongs to: what a drawdown request is raised on.
      applicationId: r.ApplicationId || "",
      coCode: r.CompanyCode || "",
      // SAP's facility number (the Sanction No): never the application's serial number or
      // a deal number in its place. "" when SAP has not given the facility one.
      facilityNo: r.SanctionNumber || "",
      bp: r.BusinessPartner || "",
      bpName: r.BusinessPartnerDescription || "",
      startDate: String(r.StartDate || "").slice(0, 10),
      endDate: String(r.EndDate || "").slice(0, 10),
      limit: Number(r.LimitAmount) || 0,
      currency: r.LimitCurrency || r.Currency || "INR",
      // A facility whose SAP row carries no utilisation (a non-LAS row) is shown as unused.
      utilised: r.UtilizedAmount ?? 0,
      // SAP's LoanType on the sanction: its Product Type (src/utils/productTypes.js).
      loanType: r.LoanType || "",
    }));
  return { facilities };
}

/*
 * GET /api/sap/drawdowns records → the List of Drawdowns' rows, each number the record's
 * own: drawdownNo is SAP's SrNo,
 * transactionNo the TRM deal SAP makes on approval, requestId the LAS request the row
 * belongs to (none for a row raised outside LAS). `record` is what the drawdown's detail
 * view (DrawdownApproval.jsx) shows.
 */
export const drawdownRows = (records) =>
  records.map((d) => ({
    id: d.id,
    drawdownNo: d.srNo || "",
    requestId: d.requestId || "",
    transactionNo: d.transactionNo || "",
    facilityNo: d.sanctionNo || "",
    // The sanction's Product Type and the Loan Account Number it gives (server drawdown.mjs).
    loanProduct: d.productTypeName || "",
    lan: d.lan || "",
    companyCode: d.companyCode || "",
    bp: unpadded(String(d.businessPartner || "")),
    bpName: d.bpName || "",
    productType: d.productType || "",
    startDate: d.startDate || "",
    endDate: d.endDate || "",
    amount: d.amount,
    currency: d.currency || "",
    interestCategory: d.interestCategory || "",
    status: d.status || "",
    record: d,
  }));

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
 * queue. The terms travel as SAP's codes. Returns SAP's Drawdown Request ID (srNo; live mode only,
 * and the server refuses a create SAP answers without one), the LAS request's id and the
 * server's message. The register re-reads the list rather than making a row up.
 */
export async function createDrawdown(facility, form) {
  if (!facility.applicationId)
    throw new Error(`Facility ${facility.facilityNo || facility.id} has no LAS application, so no drawdown can be requested on it.`);
  const r = await runCommand("drawdownRequest", {
    proposalId: facility.applicationId,
    // SAP's TRM product type by the Product Type picked: 23A / 23E / 23F (human, 2026-11-13).
    productType: drawdownProductTypeOf(form.drawdownProduct),
    drawdownProduct: form.drawdownProduct,
    startDate: form.startDate,
    endDate: form.endDate,
    amount: form.amount,
    interestCategory: form.interestCategory,
    rate: form.rate,
    frequency: form.frequency,
    interestCalc: form.calcMethod,
    monthEnd: form.monthEnd,
    repaymentType: form.repaymentType,
    // Installment / EMI: how often principal is repaid; User Defined: its rows (T018).
    repaymentFreq: form.repaymentFreq || "",
    ...(form.schedule && { schedule: form.schedule }),
    // Fee/Charges rows (flow type code, plain amount, date); none is an empty list.
    fees: form.fees || [],
  });
  return { srNo: r.srNo || "", requestId: r.id, message: r.message || "" };
}

/* The maker's save of a drawdown already in SAP, on its same row: Edit & Resubmit of a returned one
   (drawdownResubmit), or Edit of one still waiting for the checker (drawdownEdit, 2026-11-17). */
export async function resubmitDrawdown(request, form, action = "drawdownResubmit") {
  const r = await runCommand(action, {
    id: request.id,
    // SAP's TRM product type by the Product Type picked: 23A / 23E / 23F (human, 2026-11-13).
    productType: drawdownProductTypeOf(form.drawdownProduct),
    drawdownProduct: form.drawdownProduct,
    startDate: form.startDate,
    endDate: form.endDate,
    amount: form.amount,
    interestCategory: form.interestCategory,
    rate: form.rate,
    frequency: form.frequency,
    interestCalc: form.calcMethod,
    monthEnd: form.monthEnd,
    repaymentType: form.repaymentType,
    // Installment / EMI: how often principal is repaid; User Defined: its rows (T018).
    repaymentFreq: form.repaymentFreq || "",
    ...(form.schedule && { schedule: form.schedule }),
    // A pending drawdown's edit may add its Fee/Charge (the server adds it only where there is none yet).
    ...(action === "drawdownEdit" && { fees: form.fees || [] }),
  });
  return { requestId: request.requestId || request.id, message: r.message || "" };
}
