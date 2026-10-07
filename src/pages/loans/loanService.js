/*
 * The only module the Loan & Drawdowns UI talks to for data. Facilities come read-only
 * from the Sanctions feed (the source the Sanction screen itself uses); drawdowns are
 * mocked in loanMock.js. Swap the bodies below for real calls later; the UI stays as is.
 */
import { getSanctions } from "../../api/endpoints.js";
import { DUMMY_UTILISED, dummyDrawdowns, nextDrawdownTxnNo } from "./loanMock.js";

/* Approved sanctions (Status 02; the sample rows carry it too) as workbench facilities. */
export async function loadFacilities() {
  const { records } = await getSanctions();
  const facilities = records
    .filter((r) => !r.Status || r.Status === "02")
    .map((r) => ({
      id: r.id || r.SanctionNumber || r.SrNo,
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

/* Mock create: returns the stored record with its generated Drawdown Txn No. */
export async function createDrawdown(facility, form) {
  return {
    txnNo: nextDrawdownTxnNo(),
    facilityId: facility.id,
    facilityNo: facility.txnNo,
    bp: facility.bp,
    bpName: facility.bpName,
    productType: form.productType,
    startDate: form.startDate,
    endDate: form.endDate,
    amount: form.amount,
    currency: form.currency,
    interestCategory: form.interestCategory,
    reference: "",
  };
}
