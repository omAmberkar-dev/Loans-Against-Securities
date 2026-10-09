/*
 * The checker's Approve on a drawdown, SAP side: the drawdown's TRM deal is an Interest
 * Rate Instrument (API 1, ZFS_SD_TRMIRATE, service "trmIrate"), and its interest
 * frequency is set on the deal's interest condition (API 2, ZFS_SD_TRMDEALITEM, service
 * "trmDealItem"). Both from their $metadata and a test deal, read on 2026-10-08:
 *
 * API 1 InterestRateInstrument — key CompanyCode, FinancialTransaction (Computed: SAP's
 *   deal number). Required: CompanyCode, ProductType, TransactionType, Partner, Currency,
 *   StartTerm, NominalAmount. Also ContractDate, EndTerm, ValuationClass, InterestRate,
 *   InterestCalcMethod (1), Frequency (3, "in days/months"). Bound action Settle (not used:
 *   approval creates the contract only, human 2026-10-08). No facility reference.
 *   Test deal 9990/70000000 (product 23A): Frequency "3" was IGNORED — SAP answered
 *   Frequency "0" and gave the interest condition one date, the end date. So for 23A,
 *   API 1 alone can only produce interest at the end of term.
 *
 * API 2 Condition — key CompanyCode, FinancialTransaction, Side, ConditionKey (Computed);
 *   read only with a filter on CompanyCode and FinancialTransaction; updatable. The deal's
 *   interest condition (type 1230 for 23A, 1200 for 20A) holds Frequency + FrequencyUnit
 *   ("0" with 1 is monthly on every existing 20A deal: months), CalcDate and DueDate (the
 *   first period's end), CalcDateMonthEnd. On the test deal a PATCH of Frequency "3",
 *   FrequencyUnit "0", CalcDate and DueDate was accepted and read back.
 *
 * The link: API 1's FinancialTransaction is the key of the deal's API 2 records.
 * Neither API is transactional across calls: a deal API 1 created stays if API 2 fails;
 * it is kept on the request and the next Approve finishes it instead of creating another.
 */
import { DomainError, command, localStamp } from "../../services/index.mjs";
import { addMonths } from "../../services/schedule.mjs";
import { CALC_METHODS, keyOf } from "../../services/commands/loans.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { postFees } from "./fees.mjs";

export const INSTRUMENT_SET = "InterestRateInstrument";

/*
 * Interest frequency → how SAP gets it. `months` is the condition's frequency in months
 * (FrequencyUnit "0"); `via` is "native" when API 1's deal already has it (End of Term:
 * one interest date, the end date) or "condition" when API 2 sets it on the interest
 * condition. A frequency SAP handles differently later is one line here.
 */
export const FREQUENCY_STRATEGY = {
  Monthly: { months: 1, via: "condition" },
  Quarterly: { months: 3, via: "condition" },
  "Semi-Annually": { months: 6, via: "condition" },
  Annually: { months: 12, via: "condition" },
  "End of Term": { months: 0, via: "native" },
};
/* FrequencyUnit for months, as on every existing monthly deal (Frequency 1, unit "0"). */
export const MONTHS_UNIT = "0";
/* The interest condition types: 1230 on product 23A (test deal), 1200 on 20A (existing). */
export const INTEREST_CONDITION_TYPES = ["1230", "1200"];

const lastDayOf = (iso) => {
  const d = new Date(iso.slice(0, 7) + "-01T12:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
};
/*
 * The first interest period's end. Month End "Yes" credits interest at the end of each
 * month: the period ends on the last day of the month it runs into. "No" credits it on the
 * same day as the start date, period after period (human, 2026-10-08). Never after the
 * end date.
 */
export function firstPeriodEnd(startDate, endDate, months, monthEnd) {
  const date = monthEnd ? lastDayOf(addMonths(startDate, months - 1)) : addMonths(startDate, months);
  return endDate && date > endDate ? endDate : date;
}

/* The request as LAS saved it (values) → API 1's create body (keys where SAP wants them). */
export function buildInstrumentPayload(p, r, defaults) {
  const t = r.terms;
  return {
    CompanyCode: p.companyCode,
    ProductType: t.productType,
    TransactionType: defaults.TransactionType,
    Partner: p.partner,
    ContractDate: localStamp().date,
    Currency: p.currency || "INR",
    StartTerm: t.startDate,
    EndTerm: t.endDate,
    NominalAmount: r.amount,
    InterestRate: t.rate,
    InterestCalcMethod: keyOf(CALC_METHODS, t.interestCalc),
    ...(defaults.ValuationClass ? { ValuationClass: defaults.ValuationClass } : {}),
  };
}

/*
 * The sanction's SAP transaction (human, 2026-10-09): a 23A ("Loan Txn: LAS") Interest
 * Rate Instrument, in place of the FAC facility ZFS_SD_TRMFAC made — that API accepts
 * only FAC (it refuses 23A and LAS: "only FAC", probed 2026-10-09). Its number is the
 * Sanction No. Made from the saved application: the sanctioned amount, its term, the
 * borrower. No InterestRate: the loan application asks for none (LAS's 12% is the
 * product's default, not entered), so SAP keeps its own; no Frequency: SAP's 23A default
 * (interest at the end of the term) stands.
 */
export const SANCTION_PRODUCT_TYPE = "23A";
export function buildSanctionInstrumentPayload(p, defaults) {
  return {
    CompanyCode: p.companyCode,
    ProductType: SANCTION_PRODUCT_TYPE,
    TransactionType: defaults.TransactionType,
    // The BP number exactly as businessPartnerSet returned it, never the name.
    Partner: p.partner,
    ContractDate: p.startDate,
    Currency: p.currency || "INR",
    StartTerm: p.startDate,
    ...(p.endDate ? { EndTerm: p.endDate } : {}),
    NominalAmount: p.requested,
    ...(defaults.ValuationClass ? { ValuationClass: defaults.ValuationClass } : {}),
  };
}
/* The sanction's instrument: one POST, never retried (SAP numbers the deal). */
export async function createSanctionInstrument(p, service) {
  if (!String(service.defaults?.TransactionType ?? "").trim())
    throw new DomainError('SAP service "trmIrate" has no default TransactionType in config/sap-services.json.', 503);
  const payload = buildSanctionInstrumentPayload(p, service.defaults);
  const res = await sapRequest(service, "POST", INSTRUMENT_SET, "", payload);
  if (res.status === 502)
    throw new DomainError(
      `SAP could not be reached, so the Interest Rate Instrument was not confirmed. ${odataErrorMessage(res.body)} SAP may still have created it: check the deals for business partner ${p.partner} in company code ${p.companyCode} before approving again.`,
      503,
    );
  if (res.status !== 201 && res.status !== 200) throw new DomainError(odataErrorMessage(res.body, `HTTP ${res.status}.`), 502);
  const number = String(res.body?.FinancialTransaction ?? "").trim();
  if (!number)
    throw new DomainError(`SAP answered HTTP ${res.status} without a deal number (FinancialTransaction). Check the deals for business partner ${p.partner} in company code ${p.companyCode} before approving again.`, 502);
  return {
    number,
    companyCode: String(res.body.CompanyCode || payload.CompanyCode),
    messages: (Array.isArray(res.body.SAP__Messages) ? res.body.SAP__Messages : []).map((m) => String(m?.message ?? "").trim()).filter(Boolean),
  };
}

/* The interest condition's update for a frequency SAP sets through API 2. */
export function buildConditionPatch(t, strategy) {
  const first = firstPeriodEnd(t.startDate, t.endDate, strategy.months, t.monthEnd === "Yes");
  return {
    Frequency: String(strategy.months),
    FrequencyUnit: MONTHS_UNIT,
    CalcDate: first,
    DueDate: first,
    CalcDateMonthEnd: t.monthEnd === "Yes",
  };
}

const conditionPath = (c) =>
  `Condition(CompanyCode='${c.CompanyCode}',FinancialTransaction='${c.FinancialTransaction}',Side='${c.Side}',ConditionKey='${c.ConditionKey}')`;
const failed = (headline, e, code = 502) =>
  Object.assign(new DomainError(`${headline} ${String(e).trim()}`, code), { audit: "SAP_DRAWDOWN_INSTRUMENT_FAILED" });

/* API 1: one POST, never retried (SAP numbers the deal). Returns its FinancialTransaction. */
async function createInstrument(p, r, service) {
  const headline = "Drawdown / Interest Rate Instrument creation failed.";
  if (!String(service.defaults?.TransactionType ?? "").trim())
    throw failed(headline, 'SAP service "trmIrate" has no default TransactionType in config/sap-services.json.', 503);
  const res = await sapRequest(service, "POST", INSTRUMENT_SET, "", buildInstrumentPayload(p, r, service.defaults));
  if (res.status === 502)
    throw failed(headline, `SAP could not be reached, so the instrument was not confirmed. ${odataErrorMessage(res.body)} Check the deals for business partner ${p.partner} in company code ${p.companyCode} before approving again.`, 503);
  if (res.status !== 201 && res.status !== 200) throw failed(headline, odataErrorMessage(res.body, `HTTP ${res.status}.`));
  const number = String(res.body?.FinancialTransaction ?? "").trim();
  if (!number) throw failed(headline, `SAP answered HTTP ${res.status} without a deal number (FinancialTransaction).`);
  return number;
}

/* API 2: the deal's interest condition gets the frequency and its first period. */
async function configureFrequency(p, r, number, strategy, service) {
  const headline = `Conditional frequency configuration failed. Instrument ${number} was created in SAP (company code ${p.companyCode}); Approve again to finish it.`;
  const filter = encodeURIComponent(`CompanyCode eq '${p.companyCode}' and FinancialTransaction eq '${number}'`);
  const read = await sapRequest(service, "GET", "Condition", `$filter=${filter}`);
  if (read.status !== 200) throw failed(headline, odataErrorMessage(read.body, `HTTP ${read.status}.`), read.status === 502 ? 503 : 502);
  const c = (read.body?.value || []).find((x) => INTEREST_CONDITION_TYPES.includes(x.ConditionTypeCode));
  if (!c)
    throw failed(headline, `SAP's deal has no interest condition of type ${INTEREST_CONDITION_TYPES.join(" or ")} to set the frequency on.`);
  const res = await sapRequest(service, "PATCH", conditionPath(c), "", buildConditionPatch(r.terms, strategy), { "if-match": c["@odata.etag"] || "*" });
  if (res.status < 200 || res.status > 299)
    throw failed(headline, odataErrorMessage(res.body, `HTTP ${res.status}.`), res.status === 502 ? 503 : 502);
}

/* Approvals at SAP right now, by request, so a double click cannot make two deals. */
const inFlight = new Set();

/*
 * The checker's Approve on a drawdown (live mode), run by prepareCommand before the
 * transaction opens, after the decision passed every LAS check on a throwaway copy:
 * API 1 creates the deal (or reuses the one an earlier Approve made), then API 2 sets
 * its frequency where the strategy says so. Only then may the LasDrawdown row and LAS
 * record the approval. A failure keeps what SAP made on the request (sapProgress).
 * Returns { number, companyCode, frequency, via }.
 */
export async function createDrawdownInstrument(s, u, b, services) {
  const r = s.requests.find((x) => x.id === b.id);
  const p = s.proposals.find((x) => x.id === r.proposalId);
  command(structuredClone(s), u, "requestDecide", b);
  const strategy = FREQUENCY_STRATEGY[r.terms?.frequency];
  if (!strategy)
    throw failed("Drawdown / Interest Rate Instrument creation failed.", `The drawdown's interest frequency (${r.terms?.frequency || "none"}) has no SAP handling.`, 400);
  if (!r.terms?.productType) throw failed("Drawdown / Interest Rate Instrument creation failed.", "The drawdown has no product type.", 400);
  if (inFlight.has(r.id)) throw new DomainError("This drawdown is already being approved in SAP. Wait for it to finish.", 409);
  inFlight.add(r.id);
  const progress = {
    number: r.sapInstrument?.number || "",
    companyCode: p.companyCode,
    frequencySet: !!r.sapInstrument?.frequencySet,
    feesPosted: r.sapInstrument?.feesPosted || 0,
  };
  try {
    if (!progress.number) progress.number = await createInstrument(p, r, services.instrument);
    if (strategy.via === "condition" && !progress.frequencySet) {
      await configureFrequency(p, r, progress.number, strategy, services.dealItem);
      progress.frequencySet = true;
    }
    // The maker's Fee/Charges on the deal, now that SAP has numbered it.
    const fees = r.fees || [];
    if (progress.feesPosted < fees.length) {
      try {
        progress.feesPosted = await postFees(services.dealItem, p.companyCode, progress.number, fees, progress.feesPosted);
      } catch (e) {
        progress.feesPosted = e.feesPosted ?? progress.feesPosted;
        throw Object.assign(e, {
          message: `${e.message} Instrument ${progress.number} was created in SAP (company code ${p.companyCode}); Approve again to post the remaining fees.`,
        });
      }
    }
    return { number: progress.number, companyCode: p.companyCode, frequency: r.terms.frequency, via: strategy.via, feesPosted: progress.feesPosted };
  } catch (e) {
    if (progress.number) e.sapProgress = progress;
    throw e;
  } finally {
    inFlight.delete(r.id);
  }
}
