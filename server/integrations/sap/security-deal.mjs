/*
 * One TRM security deal per collateral line of an application, created when the checker
 * approves it, through the OData V4 service ZFS_SD_TRMSECDEAL (service "trmSecDeal" in
 * config/sap-services.json). The contract, from its $metadata read on 2026-10-05:
 *
 *   entity set  SecurityDeal (SecurityDealType); no navigation properties
 *   key         CompanyCode (4), FinancialTransaction (13, Computed — SAP's deal number)
 *   required    CompanyCode, ProductType (3), TransactionType (3), Partner (10),
 *               SecurityClass (13), SecuritiesAccount (10)   (InsertRestrictions)
 *   optional    ContractDate, PositionValueDate, CalculationDate, PaymentDate (Edm.Date),
 *               ValuationClass (4), Portfolio (10), NominalAmount, NumberOfUnits, Price,
 *               PriceUnit (5), PaymentCurrency (3), PaymentAmount
 *   computed    FinancialTransaction, ProductCategory, ActiveStatus, ActivityCategory
 *   actions     Settle, FixPrice (bound; LAS uses neither)
 *
 * The mapping follows the deals already on DS4 (200 read on 2026-10-05): ProductType is
 * the security class's own product type, the four dates are the same day, ValuationClass
 * is "3", Portfolio is blank, PriceUnit and PaymentCurrency are the currency, and
 * PaymentAmount = NumberOfUnits × Price — the line's quantity × its collateral value,
 * i.e. its total value (loan-application.mjs lineValue). Partner is the borrower's
 * business partner, as on the facility (human, 2026-10-05).
 *
 * TransactionType, SecuritiesAccount and ValuationClass are not LAS data: they come from
 * the service's "defaults" in config/sap-services.json. Confirmed with a senior on
 * 2026-10-06: TransactionType "100" is a purchase ("200", a sale, which LAS does not
 * post yet) and SecuritiesAccount is "1000".
 *
 * A stock's deal takes its own valuation class (defaults.ValuationClassBy, by the line's
 * entity set; human, 2026-10-27): a 23C equity deal sent with "3" was refused with "Fill out
 * all required entry fields", and SAP's stock deals in 9990 (26E, 2026-10-27) carry "7", but
 * for one with a portfolio. Any other line keeps defaults.ValuationClass.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const SECURITY_DEAL_SET = "SecurityDeal";

/* The service's fixed values; a missing one is a configuration error, never a guess. */
function dealDefaults(service) {
  const d = service.defaults || {};
  for (const k of ["TransactionType", "SecuritiesAccount"])
    if (!String(d[k] ?? "").trim())
      throw new DomainError(
        `SAP service "trmSecDeal" has no default ${k} in config/sap-services.json, so no security deal can be created.`,
        503,
      );
  return d;
}

/* The line's valuation class: its entity set's own (ValuationClassBy), else the default. */
const valuationClassOf = (l, defaults) => String(defaults.ValuationClassBy?.[l.entitySet] ?? defaults.ValuationClass ?? "").trim();

/* One collateral line of the saved application → its SecurityDeal create body. */
export function buildSecurityDealPayload(p, l, defaults, date) {
  const currency = p.currency || "INR";
  // A line stored before quantity × value carried only its total.
  const price = l.unitValue ?? Math.round((l.value / l.quantity) * 100) / 100;
  return {
    CompanyCode: p.companyCode,
    ProductType: l.productType,
    TransactionType: defaults.TransactionType,
    Partner: p.partner,
    SecurityClass: l.securityClass,
    SecuritiesAccount: defaults.SecuritiesAccount,
    ...(valuationClassOf(l, defaults) ? { ValuationClass: valuationClassOf(l, defaults) } : {}),
    ContractDate: date,
    PositionValueDate: date,
    CalculationDate: date,
    PaymentDate: date,
    NumberOfUnits: l.quantity,
    Price: price,
    PriceUnit: currency,
    PaymentCurrency: currency,
    PaymentAmount: l.value,
  };
}

/*
 * One POST to SecurityDeal; SAP's 201 carries the deal number it generated. Never
 * retried: SAP numbers the deal, so a blind repost after a timeout could make two.
 */
export async function createSecurityDeal(p, l, service, date) {
  const payload = buildSecurityDealPayload(p, l, dealDefaults(service), date);
  const res = await sapRequest(service, "POST", SECURITY_DEAL_SET, "", payload);
  if (res.status === 502)
    throw new DomainError(
      `SAP could not be reached, so the security deal for security class ${l.securityClass} was not confirmed. ${odataErrorMessage(res.body)} SAP may still have created it: check the security deals for business partner ${p.partner} before approving again.`,
      503,
    );
  if (res.status !== 201 && res.status !== 200)
    throw new DomainError(odataErrorMessage(res.body, `HTTP ${res.status}.`), 502);
  const number = String(res.body?.FinancialTransaction ?? "").trim();
  if (!number)
    throw new DomainError(
      `SAP answered HTTP ${res.status} without a deal number (FinancialTransaction) for security class ${l.securityClass}. Check the security deals for business partner ${p.partner} before approving again.`,
      502,
    );
  /* What the collateral line records of it (loan-sanction.mjs recordSecurityDeal), as
     SAP answered it: CompanyCode and ProductType (both Immutable), FinancialTransaction
     (Computed, the deal number) and NumberOfUnits (verified on DS4, 2026-10-06). */
  return {
    securityClass: l.securityClass,
    number,
    companyCode: String(res.body.CompanyCode ?? p.companyCode).trim(),
    productType: String(res.body.ProductType ?? l.productType).trim(),
    quantity: res.body.NumberOfUnits != null ? Number(res.body.NumberOfUnits) : l.quantity,
  };
}
