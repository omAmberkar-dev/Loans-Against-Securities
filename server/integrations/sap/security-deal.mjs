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
 * post yet) and SecuritiesAccount is "1000". A loan closure's sale (human, 2026-11-17) is TransactionType
 * defaults.SaleTransactionType ("200"): createSaleDeal below.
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
  return postSecurityDeal(buildSecurityDealPayload(p, l, dealDefaults(service), date), p, l, service);
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const cents = (v) => Math.round(v * 100) / 100;

/* The sale's TransactionType: configuration, never a guess (a sale is a different deal in TRM). */
function saleType(service) {
  const type = String(service.defaults?.SaleTransactionType ?? "").trim();
  if (!type)
    throw new DomainError(
      `SAP service "trmSecDeal" has no default SaleTransactionType in config/sap-services.json, so no sale deal can be created.`,
      503,
    );
  return type;
}

/* A purchase deal as SAP holds it (key CompanyCode + FinancialTransaction): undefined when SAP has none. */
export async function readPurchaseDeal(p, transaction, service) {
  const quote = (v) => String(v ?? "").replace(/'/g, "''");
  const res = await sapRequest(service, "GET", `${SECURITY_DEAL_SET}(CompanyCode='${quote(p.companyCode)}',FinancialTransaction='${quote(transaction)}')`);
  if (res.status === 404) return undefined;
  if (res.status !== 200)
    throw new DomainError(
      res.status === 502
        ? `SAP could not be reached, so purchase deal ${transaction} could not be read. ${odataErrorMessage(res.body)}`
        : `SAP did not return purchase deal ${transaction}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
      res.status === 502 ? 503 : 502,
    );
  return res.body;
}

/*
 * The sale of one collateral line that closes the facility (human, 2026-11-17: at the line's purchase price, so
 * the position nets to zero). Everything but the type comes from the purchase: the line's security, product type
 * and valuation class, and the units and price of the purchase deal as SAP holds it (its price, never the line's
 * current value). `purchase` is that deal's row.
 */
export function buildSaleDealPayload(p, l, purchase, defaults, date) {
  const base = buildSecurityDealPayload(p, l, { ...defaults, TransactionType: defaults.SaleTransactionType }, date);
  const units = num(purchase?.NumberOfUnits) ?? base.NumberOfUnits;
  const price = num(purchase?.Price) ?? base.Price;
  return {
    ...base,
    ...(purchase?.ProductType && { ProductType: String(purchase.ProductType).trim() }),
    ...(purchase?.SecuritiesAccount && { SecuritiesAccount: String(purchase.SecuritiesAccount).trim() }),
    ...(String(purchase?.ValuationClass ?? "").trim() && { ValuationClass: String(purchase.ValuationClass).trim() }),
    NumberOfUnits: units,
    Price: price,
    PaymentAmount: num(purchase?.PaymentAmount) ?? cents(units * price),
  };
}

/* One sale deal for line `l` of facility `p`, whose purchase deal is `transaction`: { number, ... } as createSecurityDeal
   answers. A purchase SAP cannot show is refused in words: a sale must net a purchase, never stand alone. */
export async function createSaleDeal(p, l, transaction, service, date) {
  const defaults = { ...dealDefaults(service), SaleTransactionType: saleType(service) };
  const purchase = await readPurchaseDeal(p, transaction, service);
  if (!purchase) throw new DomainError(`Purchase deal ${transaction} of security class ${l.securityClass} was not found in SAP, so there is nothing to sell against.`, 409);
  return postSecurityDeal(buildSaleDealPayload(p, l, purchase, defaults, date), p, l, service);
}

/*
 * The sale of collateral invoked for a shortfall (Sale of Securities, settle; human, 2026-11-18: "transaction 200").
 * As a closure's sale (the purchase's security, product type, securities account and valuation class), but at what
 * the shares were actually sold for (docs/SALE-OF-SECURITIES.md 2b): `sold` = { units (SoldQty), price (SaleRate),
 * date (SettlementDate) }. Charges are not on the deal (their flow type is not given yet).
 */
export function buildCollateralSaleDealPayload(p, l, purchase, defaults, sold) {
  return {
    ...buildSaleDealPayload(p, l, purchase, defaults, sold.date),
    NumberOfUnits: sold.units,
    Price: sold.price,
    PaymentAmount: cents(sold.units * sold.price),
  };
}

/* One sale deal (TransactionType 200) for sold collateral line `l`, whose purchase deal is `transaction`. */
export async function createCollateralSaleDeal(p, l, transaction, sold, service) {
  const defaults = { ...dealDefaults(service), SaleTransactionType: saleType(service) };
  const purchase = await readPurchaseDeal(p, transaction, service);
  if (!purchase) throw new DomainError(`Purchase deal ${transaction} of security class ${l.securityClass} was not found in SAP, so there is nothing to sell against.`, 409);
  return postSecurityDeal(buildCollateralSaleDealPayload(p, l, purchase, defaults, sold), p, l, service);
}

/* The POST both deals share. */
async function postSecurityDeal(payload, p, l, service) {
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
