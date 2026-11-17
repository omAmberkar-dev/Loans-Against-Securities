/*
 * A drawdown deal's payment details (human, 2026-11-17: "refer how this document posted
 * 2000000227 same way do it"), through ZFS_SD_TRMDEALITEM (service "trmDealItem"), entity
 * PaymentDetail (TRM VTBZV), set on the checker's Approve after the deal is created and before it
 * is settled and disbursed (irate.mjs createDrawdownInstrument).
 *
 * Why: deal 9990/70000069 has payment details (house bank HDF00, account INR01, method T, payer =
 * the borrower, both directions), so TBB1 posted its disbursement as a credit to the borrower
 * (0600000251: Dr loan 110010 / Cr customer 700000762) and F110 paid it (2000000227: Dr customer /
 * Cr bank clearing 100110), the Payment Monitor's To be posted -> Posted. LAS's deals had none, so
 * TBB1 posted straight to the bank (Dr supplier / Cr bank 100100) and there was nothing for F110.
 *
 * The values per company code are config (trmDealItem.defaults.PaymentDetails); a company code
 * without them gets none, as before. The deal's existing details are read first and only a
 * missing direction is created, so an Approve run again never adds them twice.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const PAYMENT_DETAIL_SET = "PaymentDetail";
/* Incoming and outgoing, as on deal 70000069. */
export const DIRECTIONS = ["+", "-"];

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");

/* The configured details of a company code, checked; null when it has none. */
export function paymentDetailsConfig(defaults, companyCode) {
  const c = defaults?.PaymentDetails?.[text(companyCode)];
  if (!c) return null;
  const missing = ["HouseBank", "AccountId", "PaymentMethod", "Currency"].filter((k) => !text(c[k]));
  if (missing.length) throw new DomainError(`trmDealItem.defaults.PaymentDetails.${companyCode} lacks ${missing.join(", ")} (config/sap-services.json).`, 500);
  return { houseBank: text(c.HouseBank), accountId: text(c.AccountId), paymentMethod: text(c.PaymentMethod), currency: text(c.Currency) };
}

/* One direction's create body: the deal, the house bank and account, the method, the payer. */
export const buildPaymentDetail = (companyCode, deal, direction, payer, c) => ({
  CompanyCode: text(companyCode),
  FinancialTransaction: text(deal),
  Direction: direction,
  EffectiveDate: "00000000",
  FlowType: "",
  PaymentCurrency: c.currency,
  HouseBank: c.houseBank,
  AccountId: c.accountId,
  // "Payment transaction": paid through the payment program (F110), as deal 70000069.
  PaymentActivity: true,
  PaymentRequest: false,
  Payer: text(payer),
  PayerTransaction: text(payer),
  PaymentMethod: c.paymentMethod,
});

/* The directions the deal already has payment details for. */
export async function existingDirections(service, companyCode, deal) {
  const filter = `CompanyCode eq '${quote(text(companyCode))}' and FinancialTransaction eq '${quote(text(deal))}'`;
  const res = await sapRequest(service, "GET", PAYMENT_DETAIL_SET, `$filter=${encodeURIComponent(filter)}&$select=Direction`);
  if (res.status !== 200 || !Array.isArray(res.body?.value))
    throw new DomainError(`SAP's payment details of deal ${deal} could not be read: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return new Set(res.body.value.map((r) => text(r.Direction)));
}

/*
 * Gives deal companyCode/deal its payment details, payer `payer` (the borrower). Returns
 * { created: [directions], skipped? } — skipped when the company code has no configured details.
 * Throws SAP's refusal, naming the deal so the checker can Approve again (the details already
 * there are kept and not created twice).
 */
export async function ensurePaymentDetails(service, companyCode, deal, payer) {
  const c = paymentDetailsConfig(service?.defaults, companyCode);
  if (!c) return { created: [], skipped: true };
  if (!text(payer)) throw new DomainError(`Deal ${deal} has no borrower to pay, so its payment details cannot be set.`, 400);
  const have = await existingDirections(service, companyCode, deal);
  const created = [];
  for (const direction of DIRECTIONS.filter((d) => !have.has(d))) {
    const res = await sapRequest(service, "POST", PAYMENT_DETAIL_SET, "", buildPaymentDetail(companyCode, deal, direction, payer, c));
    if (res.status !== 201 && res.status !== 200)
      throw Object.assign(
        new DomainError(
          `Payment details (${direction === "+" ? "incoming" : "outgoing"}) could not be set on deal ${deal}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
          res.status === 502 ? 503 : 502,
        ),
        { audit: "SAP_PAYMENT_DETAILS_FAILED" },
      );
    created.push(direction);
  }
  return { created };
}
