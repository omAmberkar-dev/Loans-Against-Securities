/*
 * A sanction's TRM facility as SAP holds it, for the Facility No / Sanction No pop-up
 * (src/pages/loans/trm-deal/FacilityDialog.jsx; human, 2026-11-02), the facility's
 * counterpart of the Drawdown No pop-up (trm-deal.mjs). Read only.
 *
 * The source is the service LAS creates the facility with: the Facility set of ZFS_SD_TRMFAC
 * (service "trmFac", facility.mjs), keyed CompanyCode and FinancialTransaction (SAP's facility
 * number, which LAS shows as the Facility No and the Sanction No). Its properties, from the
 * $metadata read on 2026-09-30: ProductType, TransactionType, Partner, ContractDate,
 * StartTerm, EndTerm, Currency, CreditLineValidFrom, CreditLineAmount, CreditLineCount,
 * ValuationClass, Portfolio, ActiveStatus, ActivityCategory. The service carries no name
 * texts, so codes are shown as SAP holds them.
 *
 * Its Other Flows tab (human, 2026-11-03: FTR_DISPLAY's Other Flows, e.g. 1901 Loan:
 * Processing Fees) are the facility's TreasuryFlow rows (service "trmFlowPost"), as the Drawdown
 * No pop-up reads a deal's, with the flow type names from ZFS_SD_TRMMASTER. Either read may
 * fail without failing the facility: `flows` is then null and `flowsError` says why.
 */
import { DomainError } from "../../services/index.mjs";
import { readFlowTypes } from "./allocation.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { FACILITY_SET } from "./facility.mjs";
import { readTransactionFlows } from "./flow-posting.mjs";

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v).replace(/'/g, "''");
// SAP keeps transaction numbers zero-padded to 13 places; LAS may hold them without the zeros.
const padded = (n) => (/^\d{1,13}$/.test(n) ? n.padStart(13, "0") : n);

/* The company code and facility number of a request, checked before anything is sent. */
export function facilityKeyOf({ companyCode, facility } = {}) {
  const cc = text(companyCode).toUpperCase(),
    f = text(facility).toUpperCase();
  if (!/^[A-Z0-9]{1,4}$/.test(cc)) throw new DomainError("Enter a valid company code.");
  if (!/^[A-Z0-9]{1,13}$/.test(f)) throw new DomainError("Enter a valid facility number.");
  return { companyCode: cc, facility: f };
}

/* SAP's row → what the pop-up shows, in LAS's names. */
export const facilityFromSap = (r) => ({
  companyCode: text(r.CompanyCode),
  facility: text(r.FinancialTransaction),
  productType: text(r.ProductType),
  transactionType: text(r.TransactionType),
  partner: text(r.Partner),
  contractDate: r.ContractDate || "",
  startTerm: r.StartTerm || "",
  endTerm: r.EndTerm || "",
  currency: text(r.Currency),
  creditLineValidFrom: r.CreditLineValidFrom || "",
  creditLineAmount: r.CreditLineAmount == null || r.CreditLineAmount === "" ? null : Number(r.CreditLineAmount),
  creditLineCount: r.CreditLineCount == null || r.CreditLineCount === "" ? null : Number(r.CreditLineCount),
  valuationClass: text(r.ValuationClass),
  portfolio: text(r.Portfolio),
  activeStatus: text(r.ActiveStatus),
  activityCategory: text(r.ActivityCategory),
});

/* The facility's TreasuryFlow rows with their names; { flows: null, flowsError } when they cannot be read. */
async function facilityFlows({ flows, master }, companyCode, number) {
  if (!flows) return { flows: null, flowsError: "The flow service (trmFlowPost) is not configured." };
  try {
    const types = master ? await readFlowTypes(master).catch(() => new Map()) : new Map();
    const rows = await readTransactionFlows(flows, { companyCode, deal: number }, types);
    return rows ? { flows: rows, flowsError: "" } : { flows: null, flowsError: "SAP refused to list the facility's flows." };
  } catch (e) {
    return { flows: null, flowsError: e.message };
  }
}

/* { companyCode, facility } → the facility, read by its number as given, then zero-padded,
   and its flows when `more` names the flow (and flow type) services. */
export async function readTrmFacility(service, input, more = {}) {
  const key = facilityKeyOf(input);
  for (const number of new Set([key.facility, padded(key.facility)])) {
    const path = `${FACILITY_SET}(CompanyCode='${quote(key.companyCode)}',FinancialTransaction='${quote(number)}')`;
    const res = await sapRequest(service, "GET", path);
    if (res.status === 502)
      throw new DomainError(`SAP could not be reached, so facility ${key.facility} could not be shown. ${odataErrorMessage(res.body)}`, 503);
    if (res.status === 200 && res.body) {
      const facility = facilityFromSap(res.body);
      return { facility, ...(await facilityFlows(more, key.companyCode, facility.facility || number)) };
    }
    if (res.status !== 404)
      throw new DomainError(`SAP refused facility ${key.facility}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  }
  throw new DomainError(`Facility ${key.facility} in company code ${key.companyCode} was not found in SAP, or you are not authorised to display it.`, 404);
}
