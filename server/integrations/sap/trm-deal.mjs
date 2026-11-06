/*
 * A drawdown's TRM deal as SAP's FTR_DISPLAY shows it, for the Drawdown No pop-up
 * (src/pages/loans/trm-deal/DealDialog.jsx, the transaction pop-up of SAP Reporting,
 * D:\SAP Tool\SAP - Reporting src/pages/trm-deal). Read only.
 *
 * First the source SAP Reporting reads: the Transaction set of ZFS_SB_TRMPOSVAL26E_O4_API
 * (service "trmPosVal") with its _Flow, which carries SAP's names and texts. That service
 * lists the investment product types (26A–35B); whether it also holds the LAS loan types
 * (23A…) was not checked (VPN down, 2026-10-30). A deal it does not hold is built from the
 * services LAS makes the deal with: InterestRateInstrument (trmIrate, irate.mjs), its
 * Condition rows (trmDealItem) and its TreasuryFlow (trmFlowPost, flow-posting.mjs), under
 * the Transaction set's property names, so the pop-up draws either the same way. Texts
 * those services do not carry (partner and status names) stay blank; the flow type names come
 * from ZFS_SD_TRMMASTER (service "trmMaster") when it can be read.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readFlowTypes } from "./allocation.mjs";
import { readTransactionFlows } from "./flow-posting.mjs";
import { INTEREST_CONDITION_TYPES, instrumentPath } from "./irate.mjs";
import { SECURITY_DEAL_SET } from "./security-deal.mjs";

export const TRANSACTION_SET = "Transaction";
const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v).replace(/'/g, "''");
// SAP stores deal numbers zero-padded to 13 places; LAS keeps them as SAP answered the create.
const padded = (deal) => (/^\d{1,13}$/.test(deal) ? deal.padStart(13, "0") : deal);
const unreachable = (res) => res.status === 502;

/* The company code and deal of a request, checked as SAP Reporting checks them. */
export function dealKeyOf({ companyCode, deal } = {}) {
  const cc = text(companyCode).toUpperCase(),
    d = text(deal).toUpperCase();
  if (!/^[A-Z0-9]{1,4}$/.test(cc)) throw new DomainError("Enter a valid company code.");
  if (!/^[A-Z0-9]{1,13}$/.test(d)) throw new DomainError("Enter a valid transaction number.");
  return { companyCode: cc, deal: d };
}

/* The Transaction set's row with its _Flow, by the number as given then zero-padded; null
   when the service does not hold it or cannot be used. SAP out of reach throws. */
async function readTransaction(service, { companyCode, deal }) {
  for (const number of new Set([deal, padded(deal)])) {
    const filter = `CompanyCode eq '${quote(companyCode)}' and FinancialTransaction eq '${quote(number)}'`;
    const res = await sapRequest(service, "GET", TRANSACTION_SET, `$filter=${encodeURIComponent(filter)}&$expand=_Flow`);
    if (unreachable(res))
      throw new DomainError(`SAP could not be reached, so transaction ${deal} could not be shown. ${odataErrorMessage(res.body)}`, 503);
    // A refusal (the service not exposed, or not authorised) falls back like a deal it does not hold.
    if (res.status !== 200 || !Array.isArray(res.body?.value)) return null;
    if (res.body.value.length) return res.body.value[0];
  }
  return null;
}

/* A deal none of the services LAS reads holds (human, 2026-11-04: a purchase deal SAP shows in
   FTR_EDIT was answered "not found"): said as what it is, not as "not in SAP". */
const notShown = ({ companyCode, deal }) =>
  new DomainError(
    `Transaction ${deal} (company code ${companyCode}) cannot be displayed in LAS: none of the SAP services LAS reads deals from (SAP Reporting's positions, drawdown deals, collateral purchase deals) returned it, or your SAP user may not read it there. Open it in SAP with FTR_DISPLAY.`,
    404,
  );

/*
 * A collateral line's purchase deal (the Purchase Transaction No.) from the service LAS creates it
 * with, ZFS_SD_TRMSECDEAL's SecurityDeal (security-deal.mjs), under the Transaction set's names so
 * the pop-up draws its securities screen; null when the service does not hold it or refuses.
 */
async function readSecurityDeal(service, { companyCode, deal }) {
  for (const number of new Set([deal, padded(deal)])) {
    const filter = `CompanyCode eq '${quote(companyCode)}' and FinancialTransaction eq '${quote(number)}'`;
    const res = await sapRequest(service, "GET", SECURITY_DEAL_SET, `$filter=${encodeURIComponent(filter)}`);
    if (unreachable(res))
      throw new DomainError(`SAP could not be reached, so transaction ${deal} could not be shown. ${odataErrorMessage(res.body)}`, 503);
    if (res.status !== 200 || !Array.isArray(res.body?.value)) return null;
    const d = res.body.value[0];
    if (!d) continue;
    return {
      FinancialInstrProductCategory: text(d.ProductCategory).replace(/^0+(?=\d)/, ""),
      CompanyCode: text(d.CompanyCode) || companyCode,
      FinancialTransaction: text(d.FinancialTransaction) || deal,
      FinancialInstrumentProductType: text(d.ProductType),
      FinancialInstrTransactionType: text(d.TransactionType),
      Counterparty: text(d.Partner),
      SecurityClass: text(d.SecurityClass),
      SecurityAccount: text(d.SecuritiesAccount),
      Portfolio: text(d.Portfolio),
      ContractDate: d.ContractDate || "",
      FinTransPositionValueDate: d.PositionValueDate || "",
      CalculationDate: d.CalculationDate || "",
      FinTransFlowPaymentDate: d.PaymentDate || "",
      FinancialInstrValClassName: text(d.ValuationClass),
      FinTransTradedNumberOfUnits: d.NumberOfUnits ?? null,
      FinTransTradedPriceCrcyUnit: d.Price ?? null,
      QuotationCurrency: text(d.PriceUnit),
      PaymentAmount: d.PaymentAmount ?? null,
      PaymentCurrency: text(d.PaymentCurrency),
      ActivityCategory: text(d.ActivityCategory),
      FinancialInstrumentStatus: text(d.ActiveStatus),
      _Flow: [],
    };
  }
  return null;
}

/*
 * A purchase deal's Cash Flow tab (human, 2026-11-05: "in the application and sanction ... the
 * cash flow when i click on the transaction number it is empty"): SecurityDeal carries no flows,
 * so they are read from TreasuryFlow (trmFlowPost) by the number as given, then zero-padded.
 * When SAP holds none there, or refuses, the purchase payment the deal itself carries is listed
 * as its one flow (money out on the payment date), so the tab shows what SAP holds of the deal.
 */
async function securityDealFlows(services, { companyCode, deal }, record) {
  if (services.flows) {
    const types = services.master ? await readFlowTypes(services.master).catch(() => new Map()) : new Map();
    for (const number of new Set([deal, padded(deal), record.FinancialTransaction])) {
      const rows = await readTransactionFlows(services.flows, { companyCode, deal: number }, types).catch(() => null);
      if (rows?.length) return rows;
    }
  }
  if (record.PaymentAmount == null || record.PaymentAmount === "") return [];
  return [
    {
      FinancialInstrumentActivity: "1",
      FinTransFlowNumber: "1",
      FinTransFlowCategory: "10",
      FinTransFlowType: "",
      FinTransFlowTypeName: "Purchase payment",
      FinTransFlowPaytAmt: Math.abs(Number(record.PaymentAmount) || 0),
      FinTransFlowPaytAmtDirection: "-",
      FinTransFlowPaytAmtCrcy: record.PaymentCurrency || "",
      FinTransFlowPaymentDate: record.FinTransFlowPaymentDate || record.FinTransPositionValueDate || record.ContractDate || "",
    },
  ];
}

/* The deal from the services LAS made it with, under the Transaction set's names. */
async function readFromLasServices(services, { companyCode, deal }) {
  const res = await sapRequest(services.instrument, "GET", instrumentPath(companyCode, deal));
  if (unreachable(res))
    throw new DomainError(`SAP could not be reached, so transaction ${deal} could not be shown. ${odataErrorMessage(res.body)}`, 503);
  if (res.status === 404) throw notShown({ companyCode, deal });
  if (res.status !== 200)
    throw new DomainError(`SAP refused transaction ${deal}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  const i = res.body || {};
  const filter = encodeURIComponent(`CompanyCode eq '${quote(companyCode)}' and FinancialTransaction eq '${quote(deal)}'`);
  // The conditions and flows complete the screen; one SAP refuses leaves its boxes empty.
  const types = services.master ? await readFlowTypes(services.master).catch(() => new Map()) : new Map();
  const [conditions, flows] = await Promise.all([
    services.dealItem ? sapRequest(services.dealItem, "GET", "Condition", `$filter=${filter}`) : null,
    services.flows ? readTransactionFlows(services.flows, { companyCode, deal }, types).catch(() => null) : null,
  ]);
  const rows = (r) => (r?.status === 200 && Array.isArray(r.body?.value) ? r.body.value : []);
  const c = rows(conditions).find((x) => INTEREST_CONDITION_TYPES.includes(x.ConditionTypeCode));
  return {
    // A drawdown is an Interest Rate Instrument: SAP's loan product category 550.
    FinancialInstrProductCategory: "550",
    CompanyCode: text(i.CompanyCode) || companyCode,
    FinancialTransaction: text(i.FinancialTransaction) || deal,
    FinancialInstrumentProductType: text(i.ProductType),
    FinancialInstrTransactionType: text(i.TransactionType),
    Counterparty: text(i.Partner),
    ContractDate: i.ContractDate || "",
    TermStartDate: i.StartTerm || "",
    TermEndDate: i.EndTerm || "",
    InterestRate: i.InterestRate,
    InterestCalculationMethod: text(i.InterestCalcMethod),
    FinancialInstrValClassName: text(i.ValuationClass),
    TreasuryFacility: text(i.Facility),
    ActivityCategory: text(i.ActivityCategory),
    FinancialInstrumentStatus: text(i.ActiveStatus),
    ...(c && {
      InterestConditionType: text(c.ConditionTypeCode),
      InterestFrequency: text(c.Frequency),
      InterestFrequencyUnit: text(c.FrequencyUnit),
      InterestDueDate: c.DueDate || "",
      InterestCalculationDate: c.CalcDate || "",
      InterestDueMonthEnd: c.CalcDateMonthEnd ? "X" : "",
    }),
    _Flow: flows || [],
  };
}

/*
 * { companyCode, deal } → { source, deal }: source "position" when the Transaction set held
 * it, "las" when it was built from LAS's deal services, "securityDeal" when it is a collateral
 * line's purchase deal. `services`: { position (may be missing: not configured), instrument,
 * dealItem, flows, master (flow type names; optional), securityDeal (optional) }.
 */
export async function readTrmDeal(services, input) {
  const key = dealKeyOf(input);
  const record = services.position ? await readTransaction(services.position, key) : null;
  if (record) return { source: "position", deal: record };
  // A purchase deal (a collateral line's) is no Interest Rate Instrument: tried there next.
  try {
    return { source: "las", deal: await readFromLasServices(services, key) };
  } catch (e) {
    if (e.status !== 404 || !services.securityDeal) throw e;
    const deal = await readSecurityDeal(services.securityDeal, key);
    if (deal) return { source: "securityDeal", deal: { ...deal, _Flow: await securityDealFlows(services, key, deal) } };
    throw e;
  }
}
