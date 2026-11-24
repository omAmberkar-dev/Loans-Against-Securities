/*
 * The checker's Approve on a drawdown, SAP side: the drawdown's TRM deal is an Interest
 * Rate Instrument (API 1, ZFS_SD_TRMIRATE, service "trmIrate"), and its interest
 * frequency is set on the deal's interest condition (API 2, ZFS_SD_TRMDEALITEM, service
 * "trmDealItem"). Both from their $metadata and a test deal, read on 2026-10-08:
 *
 * API 1 InterestRateInstrument — key CompanyCode, FinancialTransaction (Computed: SAP's
 *   deal number). Required: CompanyCode, ProductType, TransactionType, Partner, Currency,
 *   StartTerm, NominalAmount. Also ContractDate, EndTerm, ValuationClass, InterestRate,
 *   InterestCalcMethod (1), Frequency (3, "in days/months"). Bound action Settle, on one
 *   deal, no parameters, answering the deal (no ETag): the checker's Approve settles the
 *   deal once it is complete (human 2026-10-15; before, approval made the contract only).
 *   Unsettled LAS deals read ActiveStatus "0", ActivityCategory "10". FacilityCompanyCode (4) and
 *   Facility (13), added by SAP by 2026-10-15 ($metadata): the facility the deal draws,
 *   sent as the sanction's company code and Sanction No (the facility's own
 *   FinancialTransaction, facility.mjs), so SAP links every drawdown to its facility.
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
 *
 * The Approve, in order: create the deal (API 1), set its frequency (API 2), post its
 * Fee/Charges and name the deal on their T005 rows, then Settle it, so the deal is settled
 * as it stands complete, then disburse it (disbursement.mjs: TBB1 posts its disbursement
 * flow; human, 2026-10-27); only then the LasDrawdown row and LAS. Each step done is kept, so
 * the next Approve does only what is left.
 */
import { DomainError, command, localStamp } from "../../services/index.mjs";
import { addMonths } from "../../services/schedule.mjs";
import { CALC_METHODS, keyOf } from "../../services/commands/loans.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { postFees, readFeeFlowTypes } from "./fees.mjs";
import { markFeePosted } from "./fee-register.mjs";
import { disburseDeal, documentsText } from "./disbursement.mjs";
import { ensurePaymentDetails } from "./payment-details.mjs";
import { REPAYMENT, plannedSchedule } from "../../../src/utils/repaymentSchedule.js";

export const INSTRUMENT_SET = "InterestRateInstrument";
export const SETTLE_ACTION = "com.sap.gateway.srvd_a2x.zfs_sd_trmirate.v0001.Settle";
export const instrumentPath = (companyCode, number) =>
  `${INSTRUMENT_SET}(CompanyCode='${String(companyCode).replace(/'/g, "''")}',FinancialTransaction='${String(number).replace(/'/g, "''")}')`;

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

/* The deal's contract date: today, or the drawdown's start date when it starts earlier (human,
   2026-11-15: a drawdown may start before today, e.g. on its sanction's start date). SAP refuses a
   deal whose term starts before its contract date ("Contract date is after start of term",
   2026-11-13), so a backdated drawdown is contracted on its own start date. */
export const contractDateOf = (startDate, today = localStamp().date) => (startDate && startDate < today ? startDate : today);

/* The request as LAS saved it (values) → API 1's create body (keys where SAP wants them). */
export function buildInstrumentPayload(p, r, defaults) {
  const t = r.terms;
  return {
    CompanyCode: p.companyCode,
    ProductType: t.productType,
    TransactionType: defaults.TransactionType,
    Partner: p.partner,
    ContractDate: contractDateOf(t.startDate),
    Currency: p.currency || "INR",
    StartTerm: t.startDate,
    EndTerm: t.endDate,
    NominalAmount: r.amount,
    InterestRate: t.rate,
    InterestCalcMethod: keyOf(CALC_METHODS, t.interestCalc),
    ...(defaults.ValuationClass ? { ValuationClass: defaults.ValuationClass } : {}),
    // Persist the facility link on the deal so it is available in FTR_EDIT.
    ...(linksFacility(defaults) && { FacilityCompanyCode: p.companyCode, Facility: String(p.sanctionNo ?? "").trim() }),
    ...repaymentFields(r, defaults),
  };
}

/*
 * The drawdown's principal repayment on the deal's create (trmIrate.defaults.Repayment; ABAP in
 * docs/abap/ZFS_SD_LASDRAWDOWN-repayment-schedule.md). Off (Enabled false, until those fields
 * are active in ZFS_CE_TrmIrateTP): nothing, the deal as before. On:
 *   Installment / EMI  the Repay* fields: SAP's instalment (1130) or annuity (1140) repayment,
 *                      the instalment as src/utils/repaymentSchedule.js works it out (the
 *                      schedule the maker saw), every N months from the first due date.
 *   User Defined       ScheduleSrNo: SAP reads the drawdown's rows in ZFS_LAS_WEB_T018 into
 *                      1110 principal flows, and refuses a schedule that is missing or does not
 *                      add up to the nominal amount (ZFS_TRM_MSG 176 / 177).
 *   Bullet             nothing: SAP's final repayment.
 */
export function repaymentFields(r, defaults) {
  const cfg = defaults?.Repayment;
  if (cfg?.Enabled !== true) return {};
  const t = r.terms || {};
  if (t.repaymentType === REPAYMENT.userDefined) {
    if (!r.sapSrNo) throw failed("Drawdown / Interest Rate Instrument creation failed.", "The User Defined drawdown has no Drawdown Request ID (SrNo) in SAP, so its schedule cannot be found.", 400);
    return { ScheduleSrNo: String(r.sapSrNo).trim() };
  }
  const codes = t.repaymentType === REPAYMENT.installment ? cfg.Installment : t.repaymentType === REPAYMENT.emi ? cfg.EMI : null;
  if (!codes) return {};
  const plan = plannedSchedule({ type: t.repaymentType, frequency: t.repaymentFreq, amount: r.amount, rate: t.rate, startDate: t.startDate, endDate: t.endDate });
  if (plan.error) throw failed("Drawdown / Interest Rate Instrument creation failed.", `The ${t.repaymentType} schedule cannot be worked out: ${plan.error}`, 400);
  return {
    RepayStructure: codes.Structure,
    RepayConditionType: codes.ConditionType,
    RepayAmount: plan.instalment,
    RepayFrequencyCat: cfg.FrequencyCategory,
    RepayFrequency: String(plan.months),
    RepayFrequencyUnit: cfg.FrequencyUnit,
    RepayEffectiveFrom: t.startDate,
    RepayFirstDueDate: plan.firstDueDate,
  };
}
/* Whether the deal is linked to its facility (trmIrate.defaults.LinkFacility). */
export const linksFacility = (defaults) => defaults?.LinkFacility === true;

/* The interest condition's update for a frequency SAP sets through API 2. */
export function buildConditionPatch(t, strategy) {
  const first = firstPeriodEnd(t.startDate, t.endDate, strategy.months, t.monthEnd === "Yes");
  return {
    Frequency: String(strategy.months),
    FrequencyUnit: MONTHS_UNIT,
    CalcDate: first,
    DueDate: first,
    CalcDateMonthEnd: t.monthEnd === "Yes",
    // Month End ticked: the due date is a month end too (human, 2026-11-24), so SAP puts every later flow on the last day of
    // its month; with CalcDateMonthEnd alone it repeated the first due date's day (the 30th). "X" is SAP's flag value.
    ...(t.monthEnd === "Yes" && { DueDateMonthEnd: "X" }),
  };
}

const conditionPath = (c) =>
  `Condition(CompanyCode='${c.CompanyCode}',FinancialTransaction='${c.FinancialTransaction}',Side='${c.Side}',ConditionKey='${c.ConditionKey}')`;
const failed = (headline, e, code = 502) =>
  Object.assign(new DomainError(`${headline} ${String(e).trim()}`, code), { audit: "SAP_DRAWDOWN_INSTRUMENT_FAILED" });

/* API 1: one POST, never retried (SAP numbers the deal). Returns its FinancialTransaction. */
/*
 * The facility the deal draws must be settled (human, 2026-10-27): SAP refuses a deal linked
 * to a facility still a contract (ActivityCategory "10") with "Facility … is in status
 * Contract … No payment details entered for transaction … Date . . contains invalid
 * characters", after the facility's own messages. Since 2026-10-28 the sanction's Approve
 * settles its facility (facility.mjs, action Settle), so this only still catches a facility
 * approved before then: it is read first (Facility, service "trmFac") and a contract is
 * refused in words before anything is created.
 */
export const FACILITY_CONTRACT = "10";
async function checkFacilitySettled(p, service) {
  const headline = "Drawdown / Interest Rate Instrument creation failed.";
  const sanctionNo = String(p.sanctionNo ?? "").trim();
  const path = `Facility(CompanyCode='${String(p.companyCode).replace(/'/g, "''")}',FinancialTransaction='${sanctionNo.replace(/'/g, "''")}')`;
  const res = await sapRequest(service, "GET", path, "$select=ActivityCategory");
  if (res.status !== 200)
    throw failed(headline, `Facility ${sanctionNo} (company code ${p.companyCode}) could not be read from SAP: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  if (String(res.body?.ActivityCategory ?? "").trim() === FACILITY_CONTRACT)
    throw failed(
      headline,
      `Facility ${sanctionNo} (the Sanction No of application ${p.id}) is still a contract in SAP, not settled, and SAP draws no drawdown on an unsettled facility. Settle facility ${sanctionNo} in company code ${p.companyCode} in SAP (FTR_EDIT), then approve the drawdown again. Nothing was created.`,
      409,
    );
}

async function createInstrument(p, r, service) {
  const headline = "Drawdown / Interest Rate Instrument creation failed.";
  /* A drawdown starting before today is contracted on its start date (contractDateOf), so SAP's
     "Contract date is after start of term" (2026-11-13) does not arise. */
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

/*
 * Settle: the complete deal is settled. The deal is read first: when an earlier Settle's
 * answer was lost (`lostAt`, the ActivityCategory before it), a different category now
 * means SAP did settle it, and it is not settled twice. Returns SAP's ActivityCategory and
 * ActiveStatus after. A lost answer throws with `settleCheck`, the category before, for the
 * next Approve to compare.
 */
export const settling = new Set(); // "<company code>/<deal>" being settled right now (Approve or the auto-settle)
export async function settleInstrument(p, number, service, lostAt = "") {
  const key = `${p.companyCode}/${number}`;
  if (settling.has(key)) throw Object.assign(new DomainError(`Deal ${key} is being settled right now; refresh in a moment.`, 409), { audit: "SAP_DRAWDOWN_SETTLE_FAILED" });
  settling.add(key);
  try {
    return await settleOnce(p, number, service, lostAt);
  } finally {
    settling.delete(key);
  }
}
async function settleOnce(p, number, service, lostAt) {
  const headline = `Drawdown settlement failed. Instrument ${number} was created in SAP (company code ${p.companyCode}) but is not settled; Approve again to settle it.`;
  const settleFailed = (message, code) => Object.assign(failed(headline, message, code), { audit: "SAP_DRAWDOWN_SETTLE_FAILED" });
  const path = instrumentPath(p.companyCode, number);
  const read = await sapRequest(service, "GET", path, "$select=ActivityCategory,ActiveStatus");
  if (read.status !== 200) throw settleFailed(odataErrorMessage(read.body, `HTTP ${read.status}.`), read.status === 502 ? 503 : 502);
  const before = String(read.body?.ActivityCategory ?? "").trim();
  const state = (b) => ({ activityCategory: String(b?.ActivityCategory ?? "").trim(), activeStatus: String(b?.ActiveStatus ?? "").trim() });
  if (lostAt && before !== lostAt) return state(read.body);
  const res = await sapRequest(service, "POST", `${path}/${SETTLE_ACTION}`, "", {});
  if (res.status === 200 || res.status === 201) return state(res.body);
  if (res.status === 204) return { activityCategory: "", activeStatus: "" };
  // No answer (502, client.mjs) or the gateway's timeout (504): SAP may have settled it.
  if (res.status === 502 || res.status === 504)
    throw Object.assign(
      settleFailed(`SAP did not answer the settlement, so it may or may not have happened. ${odataErrorMessage(res.body)} Approve again: LAS checks the deal before settling, so it is never settled twice.`, 503),
      { settleCheck: before },
    );
  throw settleFailed(odataErrorMessage(res.body, `HTTP ${res.status}.`));
}

/*
 * The fees the disbursement posts are invoiced automatically (disbursement.mjs): the invoice
 * register (service "lasInvoice") numbers them, named by SAP's fee flow types. null without a
 * register: the disbursement posts as before. A name SAP cannot give leaves the flow type code.
 */
async function feeInvoicing(p, r, number, services) {
  const register = services.register;
  if (!register) return null;
  let names = new Map();
  try {
    const codes = services.dealItem?.defaults?.FeeFlowTypes || [];
    if (services.master) names = new Map((await readFeeFlowTypes(services.master, codes)).map((x) => [x.code, x.name]));
  } catch (e) {
    console.error(`SAP_FEE_FLOW_TYPES_READ_FAILED ${e.message}`);
  }
  return {
    register,
    names,
    productType: r.terms?.productType || "",
    deal: {
      deal: String(number).trim(),
      sanctionNo: String(p.sanctionNo ?? "").trim(),
      customer: String(p.partner ?? "").trim().replace(/^0+(?=\d)/, ""),
      rate: r.terms?.rate ?? null,
      calcMethod: r.terms?.interestCalc || "",
    },
  };
}

/* Approvals at SAP right now, by request, so a double click cannot make two deals. */
const inFlight = new Set();

/*
 * The checker's Approve on a drawdown (live mode), run by prepareCommand before the
 * transaction opens, after the decision passed every LAS check on a throwaway copy:
 * API 1 creates the deal (or reuses the one an earlier Approve made), then API 2 sets
 * its frequency where the strategy says so, its fees are posted, and the deal is settled.
 * Only then may the LasDrawdown row and LAS record the approval. A failure keeps what SAP
 * made on the request (sapProgress).
 * Then the settled deal is disbursed; like the settlement, a refusal does not stop the
 * approval (the result says why, and drawdown-settler.mjs tries again).
 * Returns { number, companyCode, frequency, via, feesPosted, settled, activityCategory,
 * disbursement? | disburseError? }.
 */
export async function createDrawdownInstrument(s, u, b, services) {
  const r = s.requests.find((x) => x.id === b.id);
  const p = s.proposals.find((x) => x.id === r.proposalId);
  command(structuredClone(s), u, "requestDecide", b);
  const strategy = FREQUENCY_STRATEGY[r.terms?.frequency];
  if (!strategy)
    throw failed("Drawdown / Interest Rate Instrument creation failed.", `The drawdown's interest frequency (${r.terms?.frequency || "none"}) has no SAP handling.`, 400);
  if (!r.terms?.productType) throw failed("Drawdown / Interest Rate Instrument creation failed.", "The drawdown has no product type.", 400);
  // A deal linked to its facility (Facility) needs the facility's number from SAP.
  if (linksFacility(services.instrument?.defaults) && !r.sapInstrument?.number && !String(p.sanctionNo ?? "").trim())
    throw failed("Drawdown / Interest Rate Instrument creation failed.", `Application ${p.id} has no Sanction No (facility) in SAP yet, so the deal cannot be linked to its facility. Approve the sanction first.`, 400);
  if (inFlight.has(r.id)) throw new DomainError("This drawdown is already being approved in SAP. Wait for it to finish.", 409);
  inFlight.add(r.id);
  const progress = {
    number: r.sapInstrument?.number || "",
    companyCode: p.companyCode,
    frequencySet: !!r.sapInstrument?.frequencySet,
    feesPosted: r.sapInstrument?.feesPosted || 0,
    settled: !!r.sapInstrument?.settled,
    // An earlier Settle whose answer was lost: the deal's ActivityCategory before it.
    settleCheck: r.sapInstrument?.settleCheck || "",
    activityCategory: r.sapInstrument?.activityCategory || "",
  };
  try {
    if (!progress.number) {
      if (linksFacility(services.instrument?.defaults) && services.facility) await checkFacilitySettled(p, services.facility);
      progress.number = await createInstrument(p, r, services.instrument);
    }
    if (strategy.via === "condition" && !progress.frequencySet) {
      await configureFrequency(p, r, progress.number, strategy, services.dealItem);
      progress.frequencySet = true;
    }
    // The maker's Fee/Charges (T005) on the deal, now that SAP has numbered it; a fee whose
    // T005 row already names its deal was posted before.
    const fees = (r.fees || []).filter((f) => !f.posted);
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
    // Each posted fee's T005 row gets the Sanction No and the deal it was posted on.
    for (const f of fees.filter((x) => x.srNo)) {
      try {
        await markFeePosted(services.feeRegister, f.srNo, { sanctionNo: p.sanctionNo, transactionNo: progress.number }, u);
      } catch (e) {
        throw Object.assign(e, {
          message: `${e.message} Instrument ${progress.number} was created and its Fee/Charge posted; Approve again to update T005 (the fee is not posted twice).`,
          audit: "SAP_FEE_REGISTER_FAILED",
        });
      }
    }
    // Its payment details before it is settled and disbursed (payment-details.mjs, human
    // 2026-11-17): TBB1 then credits the borrower and F110 pays it from the Payment Monitor,
    // as deal 70000069 / 2000000227. Read first, so an Approve run again never adds them twice.
    if (!progress.settled) {
      try {
        await ensurePaymentDetails(services.dealItem, p.companyCode, progress.number, p.partner);
      } catch (e) {
        throw Object.assign(e, {
          message: `${e.message} Instrument ${progress.number} was created in SAP (company code ${p.companyCode}) and is not settled; Approve again to set them and continue.`,
        });
      }
    }
    // The deal is complete: settle it (human, 2026-10-15), once. SAP refusing (or not
    // answering) does not stop the approval: the deal stands as a contract, its flows blocked
    // for posting until it is settled (tools/settle-deals.mjs), and the result says why.
    let settleError = "";
    if (!progress.settled) {
      try {
        const after = await settleInstrument(p, progress.number, services.instrument, progress.settleCheck);
        Object.assign(progress, { settled: true, settleCheck: "", activityCategory: after.activityCategory });
      } catch (e) {
        if (e.settleCheck !== undefined) progress.settleCheck = e.settleCheck;
        settleError = String(e.message || "").replace(/^Drawdown settlement failed\. Instrument \S+ was created in SAP \(company code \S+\) but is not settled; Approve again to settle it\. /, "");
        console.error(`SAP_DRAWDOWN_SETTLE_FAILED deal=${p.companyCode}/${progress.number}: ${e.message}`);
      }
    }
    // The settled deal is disbursed: its disbursement flow posted to Finance (TBB1).
    let disbursement, disburseError = "";
    if (progress.settled && services.flowPost) {
      try {
        disbursement = await disburseDeal(p.companyCode, progress.number, services.flowPost, undefined, await feeInvoicing(p, r, progress.number, services));
        if (disbursement.documents) console.log(`SAP_DRAWDOWN_DISBURSED deal=${p.companyCode}/${progress.number} documents=${documentsText(disbursement.documents) || "none"}`);
      } catch (e) {
        disburseError = e.message;
        console.error(`SAP_DRAWDOWN_DISBURSE_FAILED deal=${p.companyCode}/${progress.number}: ${e.message}`);
      }
    }
    return {
      number: progress.number,
      companyCode: p.companyCode,
      frequency: r.terms.frequency,
      via: strategy.via,
      feesPosted: progress.feesPosted,
      settled: progress.settled,
      activityCategory: progress.activityCategory,
      ...(settleError && { settleError }),
      ...(disbursement && { disbursement }),
      ...(disburseError && { disburseError }),
    };
  } catch (e) {
    if (progress.number) e.sapProgress = progress;
    throw e;
  } finally {
    inFlight.delete(r.id);
  }
}
