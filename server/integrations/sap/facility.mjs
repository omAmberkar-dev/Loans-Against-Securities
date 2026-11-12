/*
 * The loan application's SAP half: creating the TRM/FTR facility (the sanction) through
 * the OData V4 service ZFS_SD_TRMFAC (service "trmFac" in config/sap-services.json).
 * SAP owns the creation logic; LAS only maps the saved application onto the service's
 * contract and posts it. It never calls BAPI_FTR_FAC_DEALCREATE itself.
 *
 * The contract, from the service's $metadata read on 2026-09-30 (FacilityType, the only
 * entity; no navigation properties, no child entities, so creation is one POST):
 *
 *   key       CompanyCode (4), FinancialTransaction (13, Computed — SAP's facility number)
 *   required  CompanyCode, ProductType (3), TransactionType (3), Partner (10),
 *             StartTerm (Edm.Date), Currency (3)
 *   optional  ContractDate, EndTerm, CreditLineValidFrom (Edm.Date), CreditLineAmount
 *             (Edm.Decimal 23,4), ValuationClass, Portfolio, StartInclusive
 *   computed  FinancialTransaction, CreditLineCount, ActiveStatus, ActivityCategory
 *
 * Edm.Date travels as "YYYY-MM-DD" and Edm.Decimal as a JSON number, which is how SAP
 * returns them (e.g. "StartTerm":"2026-08-01", "CreditLineAmount":50000000.0000).
 *
 * What the service does NOT carry, so what stays on the LAS application only:
 *   - Penal interest (the application's penalCharges; zpenal_charges in the older ABAP
 *     sanction flow). FacilityType has no penal, interest or condition property, and no
 *     related entity to hold one.
 *   - Collateral type, collateral value, LTV % and max loan amount. There is no collateral
 *     property and no navigation to a collateral entity, so no second call is possible.
 *   - Loan type. There is no loanType property; "LAS" is expressed through the FTR
 *     ProductType / TransactionType pair below.
 * These values are validated and stored on the LAS record as before; they reach SAP only
 * if the service is extended.
 */
import { DomainError, command, today } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { collateralSanctionOn, readCollateralLines, recordCollateralSanction, recordSecurityDeal, updateLasSanction } from "./loan-sanction.mjs";
import { createSecurityDeal } from "./security-deal.mjs";
import { ensureTreasuryRole } from "./bp-roles.mjs";
import { postFees } from "./fees.mjs";
import { markFeePosted } from "./fee-register.mjs";

export const FACILITY_SET = "Facility";

/*
 * Loan type → the FTR product type and transaction type of the facility. The older ABAP
 * sanction creation (BAPI_FTR_FAC_DEALCREATE) used PSL / 100, but this service refuses
 * PSL: "Product type PSL is not supported by this API (only FAC)" (DS4/100, 2026-09-30).
 * FAC / 100 is what it accepts, and what all 41 facilities on DS4 were created as.
 * LAS (TRMMASTER: "Facility - Loan Against Sec", category 560) is refused too, probed on
 * 2026-10-13: "Product type LAS is not supported by this API (only FAC)" (ZFS_TRM_MSG/060,
 * the service's own check); the Interest Rate Instrument service refuses it as well
 * ("Product type LAS not defined as Interest Rate Instrument"). So the sanction is a FAC
 * facility again (human, 2026-10-13: its 100000-series number is the Sanction No, not a
 * 23A instrument's 70000000-series one). On 2026-10-14 SAP's service was opened to LAS
 * (ZCL_FS_TRM_FAC_QUERY=>is_supported_product: FAC and LAS; every other category-560
 * type still refused with 060), and LAS facilities are listed and read (9990/100035,
 * LAS/100 "Loan Application (Sanction)"). The sanction is now a LAS facility (human,
 * 2026-10-14). The product type sent is the service's defaults.ProductType in
 * config/sap-services.json (LAS), else the loan type's own below.
 */
/* The facility is created as LAS / 100 whatever the application's Product Type (human,
   2026-11-12): the Product Type's own code (20A / 20B / 20C, config/product-types.json) is the
   sanction row's LoanType, since this service still accepts only FAC and LAS (ZFS_TRM_MSG/060).
   Sending 20A / 20B / 20C here needs ZCL_FS_TRM_FAC_QUERY=>is_supported_product to allow them
   first; then the configured defaults.ProductType can name them. */
export const FACILITY_TYPE = { ProductType: "LAS", TransactionType: "100" };

/*
 * The facility's general valuation class (VTBFHA-RCOMVALCL): 006, long term (human,
 * 2026-10-06). Sent, not left to SAP, because without it SAP looks for a derivation
 * procedure for the partner and refuses the facility when there is none ("Fill the
 * following required field: VTBFHA-RCOMVALCL"). The field is numeric on DS4: "006"
 * matches the facilities SAP returns as "6".
 */
export const FACILITY_VALUATION_CLASS = "006";

/*
 * The saved LAS application (as proposalCreate builds it) → the Facility create body.
 * Every value is already normalised by then: `requested` is a plain number ("2.5Cr" was
 * turned into 25000000 by the form and re-checked by the server) and the dates are
 * validated YYYY-MM-DD strings. The start date is the facility's term start, contract
 * date and credit line validity, as in the ABAP flow (and on every DS4 facility,
 * ContractDate equals StartTerm).
 */
export function buildFacilityPayload(p, defaults = {}) {
  const type = FACILITY_TYPE;
  // The configured product type (defaults.ProductType), else LAS.
  const productType = String(defaults?.ProductType ?? "").trim();
  return {
    CompanyCode: p.companyCode,
    ...type,
    ...(productType && { ProductType: productType }),
    // The BP number exactly as businessPartnerSet returned it, never the name.
    Partner: p.partner,
    ContractDate: p.startDate,
    StartTerm: p.startDate,
    ...(p.endDate ? { EndTerm: p.endDate } : {}),
    Currency: p.currency || "INR",
    CreditLineValidFrom: p.startDate,
    CreditLineAmount: p.requested,
    ValuationClass: FACILITY_VALUATION_CLASS,
  };
}

export const facilityErrorMessage = (
  body,
  fallback = "SAP refused the facility without a readable message. Check the SAP Gateway error log (/IWFND/ERROR_LOG).",
) => odataErrorMessage(body, fallback);

/*
 * One POST to Facility. Success is SAP's 201 carrying the FinancialTransaction it
 * generated; anything else throws with SAP's own message. The POST is never retried:
 * the service carries no LAS reference to reconcile an uncertain outcome against, so a
 * blind repost after a timeout could create a second facility.
 */
export async function createFacility(p, service) {
  const payload = buildFacilityPayload(p, service.defaults);
  const res = await sapRequest(service, "POST", FACILITY_SET, "", payload);
  if (res.status === 502)
    throw new DomainError(
      `SAP could not be reached, so the facility was not confirmed. ${facilityErrorMessage(res.body)} SAP may still have created it: check the facilities for business partner ${p.partner} in company code ${p.companyCode} before submitting again.`,
      503,
    );
  if (res.status !== 201 && res.status !== 200)
    throw new DomainError(`SAP did not create the facility: ${facilityErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  const number = String(res.body?.FinancialTransaction ?? "").trim();
  if (!number)
    throw new DomainError(
      `SAP answered HTTP ${res.status} without a facility number (FinancialTransaction). Check the facilities for business partner ${p.partner} in company code ${p.companyCode} before submitting again.`,
      502,
    );
  return {
    number,
    companyCode: String(res.body.CompanyCode || payload.CompanyCode),
    // SAP's own warnings and information on the create (SAP__Messages), kept for the audit.
    messages: (Array.isArray(res.body.SAP__Messages) ? res.body.SAP__Messages : [])
      .map((m) => String(m?.message ?? "").trim())
      .filter(Boolean),
  };
}

/*
 * Settle: the facility's bound action Settle (ZFS_SD_TRMFAC, BAPI_FTR_FAC_SETTLE; added on
 * 2026-10-28, human: "after creation use the same odata to settle it"). No parameters, it
 * answers the facility: ActivityCategory 10 (contract) becomes 20 (settled). SAP refuses a
 * second settlement with T4/018 "Settlement already carried out", which is the outcome
 * wanted, so it counts as settled: a retry after a lost answer never settles twice and
 * needs no read first. SAP's W FTR0/035 "No payment details entered" does not stop it.
 */
export const FACILITY_SETTLE_ACTION = "com.sap.gateway.srvd_a2x.zfs_sd_trmfac.v0001.Settle";
const ALREADY_SETTLED = "T4/018";
export async function settleFacility(companyCode, number, service) {
  const path = `${FACILITY_SET}(CompanyCode='${String(companyCode).replace(/'/g, "''")}',FinancialTransaction='${String(number).replace(/'/g, "''")}')`;
  const res = await sapRequest(service, "POST", `${path}/${FACILITY_SETTLE_ACTION}`, "", {});
  if (res.status >= 200 && res.status <= 299) return { activityCategory: String(res.body?.ActivityCategory ?? "").trim() };
  const err = res.body?.error;
  if ([err?.code, ...(err?.details || []).map((d) => d?.code)].includes(ALREADY_SETTLED)) return { activityCategory: "", alreadySettled: true };
  // No answer (502, client.mjs) or the gateway's timeout (504): SAP may have settled it.
  if (res.status === 502 || res.status === 504)
    throw new DomainError(`SAP did not answer the settlement, so it may or may not have happened. ${facilityErrorMessage(res.body)} Approve again: a facility already settled is not settled twice.`, 503);
  throw new DomainError(facilityErrorMessage(res.body, `HTTP ${res.status}.`), 502);
}

/* Applications being approved in SAP right now, by application id. Per process and in
   memory, like the customer create's guard (customer.mjs): it stops a double click on
   Approve reaching SAP twice, and clears itself on restart. */
const inFlight = new Set();

/*
 * A failed stage → the error the checker sees, one statement per line (the approval
 * pop-up shows each on its own): what failed and where, SAP's own words, what SAP
 * already holds and in which table, and what that leaves in ZFS_LAS_WEB_T001. The
 * security deals are not the sanction: only the facility's number is the Sanction No.
 */
const sentence = (t) => String(t).trim().replace(/([^.!?])$/, "$1.");
function stageError(error, headline, progress, auditAction, { details = [], t001 } = {}) {
  const deals = progress.securityDeals.map((d) => `${d.number} (collateral ${d.securityClass})`);
  const done = [
    ...(deals.length ? [`Security deals created in SAP and saved on ZFS_LAS_WEB_T003: ${deals.join(", ")}.`] : []),
    ...(progress.facility ? [`Facility created in SAP: Sanction No ${progress.facility.number}${progress.facilitySettled ? ", settled" : ""}.`] : []),
  ];
  const lines = [
    sentence(headline),
    ...details,
    ...(details.length ? [] : [`SAP said: ${sentence(error.message)}`]),
    ...done,
    t001 ||
      "ZFS_LAS_WEB_T001 gets no Sanction No and the application stays pending (Status 01) until SAP creates the facility.",
    ...(done.length ? ["Approve again to continue: what SAP already created is reused, never created twice."] : []),
  ];
  return Object.assign(new DomainError(lines.join("\n"), error.status || 502), { audit: auditAction });
}

/*
 * The checker's Approve in live mode (proposalAdvance with approve, or at stage 30), run
 * by prepareCommand before the transaction opens. Three SAP stages, strictly in order,
 * each only after the one before has succeeded:
 *
 *   1. SecurityDeal — one per collateral line (security-deal.mjs), each followed at once
 *                     by its T003 line taking the deal's company code, product type,
 *                     number and quantity (loan-sanction.mjs recordSecurityDeal). A line
 *                     SAP already holds a deal for (PurTransaction filled) is skipped;
 *                     a line that fails does not stop the others, but the stage fails
 *                     with a summary of every line, and nothing after it runs
 *   2. Facility     — SAP's FinancialTransaction is the Sanction No; its fees are posted
 *                     on it, then it is settled (action Settle), since SAP draws no
 *                     drawdown on a facility still a contract
 *   3. LasSanction  — the application's row gets that Sanction No and Status 02
 *
 * The approval is first run on a throwaway copy of the workspace, so every LAS check
 * (checker role, four eyes, eligible collateral) passes BEFORE SAP is asked to create
 * anything. Everything sent is built from the saved application, never the request: the
 * Sanction No and Status come from SAP's facility and LAS's own rule. A failed stage stops
 * the approval (LAS saves nothing); what SAP already created is returned on the error
 * (`sapProgress`) so the controller can keep it on the application, and the next Approve
 * reuses it instead of creating it twice.
 */
export async function approveApplication(s, u, b, services) {
  const progress = { securityDeals: [], facility: null, feesPosted: 0, facilitySettled: false };
  try {
    const draft = structuredClone(s);
    // The dry run stands in for the facility SAP has not made yet; this copy is never saved.
    command(draft, u, "proposalAdvance", b, { facility: { number: "(dry run)" }, securityDeals: [] });
    const p = draft.proposals.find((x) => x.id === b.id);
    if (!p?.partner)
      throw new DomainError(
        `Application ${b.id} has no SAP business partner (${p?.partner || "none"}), so SAP cannot create its security deals or facility. Applications raised from SAP's customer list carry one.`,
      );
    if (!p.companyCode) throw new DomainError(`Application ${b.id} has no company code.`);
    const lines = p.collateralLines || [];
    if (!lines.length)
      throw new DomainError(`Application ${b.id} has no collateral lines, so no security deal can be created for it.`);
    if (inFlight.has(p.id))
      throw new DomainError("This application is already being approved in SAP. Wait for it to finish.", 409);
    inFlight.add(p.id);
    try {
      // What an earlier, failed Approve already created in SAP.
      const earlier = s.proposals.find((x) => x.id === p.id)?.sapApproval || {};
      progress.securityDeals = [...(earlier.securityDeals || [])];
      progress.facility = earlier.facility || null;
      progress.feesPosted = earlier.feesPosted || 0;
      progress.facilitySettled = !!earlier.facilitySettled;
      const date = today();

      // Stage 0: the borrower in SAP's Treasury role (TR0151), which every deal below needs
      // (bp-roles.mjs). Nothing is made in SAP before it, so a failure leaves nothing behind.
      if (services.bp) await ensureTreasuryRole(services.bp, p.partner);

      // Stage 1: per collateral line, its security deal, then the deal on its T003 line.
      const saved = p.sapSrNo ? await readCollateralLines(p, services.lasSanction) : new Map();
      const results = [];
      for (const [i, l] of lines.entries()) {
        const n = `collateral line ${i + 1}, security class ${l.securityClass}`;
        let deal = progress.securityDeals.find((d) => d.securityClass === l.securityClass);
        const onLine = String(saved.get(l.securityClass)?.PurTransaction ?? "").trim();
        if (!deal && onLine) {
          // SAP's line already names its deal: never a second one.
          const c = saved.get(l.securityClass);
          deal = { securityClass: l.securityClass, number: onLine, companyCode: c.PurCoCode, productType: c.PurPrdType, quantity: c.Quantity, recorded: true };
          progress.securityDeals.push(deal);
          results.push({ ok: true, line: `${n}: deal ${onLine} already recorded, skipped` });
          continue;
        }
        if (!deal) {
          try {
            deal = await createSecurityDeal(p, l, services.securityDeal, date);
            progress.securityDeals.push(deal);
          } catch (e) {
            results.push({ ok: false, line: `${n}: SecurityDeal creation failed. ${String(e.message).trim()}` });
            continue;
          }
        }
        if (deal.recorded || !p.sapSrNo) {
          results.push({ ok: true, line: `${n}: deal ${deal.number}` });
          continue;
        }
        try {
          await recordSecurityDeal(p, l, deal, services.lasSanction);
          deal.recorded = true;
          results.push({ ok: true, line: `${n}: deal ${deal.number} recorded` });
        } catch (e) {
          // The deal exists: the next Approve repeats only this write, never the deal.
          results.push({ ok: false, line: `${n}: Deal ${deal.number} created, but saving it to collateral ${l.securityClass} failed: ${String(e.message).trim()}` });
        }
      }
      if (results.some((r) => !r.ok)) {
        const failed = results.filter((r) => !r.ok).length;
        throw stageError(
          new DomainError("", 502),
          `Sanction No not generated: ${failed} of ${lines.length} collateral line(s) failed at the security deal step in company code ${p.companyCode}, so the facility was not created`,
          progress,
          "SAP_SECURITY_DEAL_FAILED",
          { details: results.map((r) => (r.ok ? "✓ " : "✗ ") + sentence(r.line)) },
        );
      }

      // Stage 2: the facility, whose number is the Sanction No.
      if (!progress.facility) {
        try {
          progress.facility = await createFacility(p, services.facility);
        } catch (e) {
          // SAP's words only: the headline already says the facility was not created.
          const said = Object.assign(new DomainError(String(e.message).replace(/^SAP did not create the facility:\s*/, ""), e.status), {});
          throw stageError(said, `Sanction No not generated: SAP did not create the facility in company code ${p.companyCode}`, progress, "SAP_FACILITY_FAILED");
        }
      }

      // Stage 2b: the maker's Fee/Charges (T005) on the facility, now that SAP has numbered
      // it; a fee whose T005 row already names its deal was posted before.
      const fees = (p.fees || []).filter((f) => !f.posted);
      if (progress.feesPosted < fees.length) {
        try {
          progress.feesPosted = await postFees(services.dealItem, p.companyCode, progress.facility.number, fees, progress.feesPosted);
        } catch (e) {
          progress.feesPosted = e.feesPosted ?? progress.feesPosted;
          throw stageError(e, `Sanction No ${progress.facility.number} generated, but its Fee/Charges were not all posted (${progress.feesPosted} of ${fees.length})`, progress, "SAP_FEE_FAILED", {
            t001: `ZFS_LAS_WEB_T001 is not updated yet; Approve again to post the remaining fees, then Sanction No ${progress.facility.number} is written.`,
          });
        }
      }
      // Stage 2c: each posted fee's T005 row gets the Sanction No and the deal it was posted on.
      for (const f of fees.filter((x) => x.srNo)) {
        try {
          await markFeePosted(services.feeRegister, f.srNo, { sanctionNo: progress.facility.number, transactionNo: progress.facility.number }, u);
        } catch (e) {
          throw stageError(e, `Sanction No ${progress.facility.number} generated and its Fee/Charge posted, but ZFS_LAS_WEB_T005 was not updated`, progress, "SAP_FEE_REGISTER_FAILED", {
            t001: `ZFS_LAS_WEB_T001 is not updated yet; Approve again to update T005 row ${f.srNo} (the fee is not posted twice), then Sanction No ${progress.facility.number} is written.`,
          });
        }
      }

      // Stage 2d: the facility is settled (contract → settlement), after its fees, as a
      // drawdown's deal is. A refusal fails the approval; the next Approve settles only.
      if (!progress.facilitySettled) {
        try {
          await settleFacility(progress.facility.companyCode, progress.facility.number, services.facility);
          progress.facilitySettled = true;
        } catch (e) {
          throw stageError(e, `Sanction No ${progress.facility.number} generated, but SAP did not settle the facility`, progress, "SAP_FACILITY_SETTLE_FAILED", {
            t001: `ZFS_LAS_WEB_T001 is not updated yet; Approve again to settle facility ${progress.facility.number} (it is not created again), then Sanction No ${progress.facility.number} is written.`,
          });
        }
      }

      // Stage 3: the application's row — the Sanction No and Status 02 (approved).
      if (p.sapSrNo) {
        try {
          await updateLasSanction({ ...p, sanctionNo: progress.facility.number }, services.lasSanction);
        } catch (e) {
          throw stageError(e, `Sanction No ${progress.facility.number} generated, but ZFS_LAS_WEB_T001 was not updated with it`, progress, "SAP_LAS_SANCTION_FAILED", {
            t001: `ZFS_LAS_WEB_T001 row ${p.sapSrNo} (company code ${p.companyCode}) still has no Sanction No and Status 01; Approve again writes Sanction No ${progress.facility.number} and Status 02.`,
          });
        }
      }
      // Stage 4: the collateral lines (T003) get the Sanction No and Currency INR. The
      // approval already stands in SAP, so a refusal here is a warning, not a failure.
      let collateralWarning = "";
      if (p.sapSrNo && collateralSanctionOn(services.lasSanction))
        try {
          await recordCollateralSanction(p, progress.facility.number, services.lasSanction);
        } catch (e) {
          collateralWarning = `Sanction No ${progress.facility.number} was not written to the collateral lines (ZFS_LAS_WEB_T003): ${e.message}`;
          console.error(`SAP_COLLATERAL_SANCTION_FAILED application=${b.id}: ${e.message}`);
        }
      return {
        facility: progress.facility,
        securityDeals: progress.securityDeals,
        feesPosted: progress.feesPosted,
        facilitySettled: progress.facilitySettled,
        lasSanctionUpdated: !!p.sapSrNo,
        ...(collateralWarning && { collateralWarning }),
      };
    } finally {
      inFlight.delete(p.id);
    }
  } catch (error) {
    console.error(`${error.audit || "SAP_APPROVAL_FAILED"} application=${b.id}: ${error.message}`);
    if (progress.securityDeals.length || progress.facility || progress.feesPosted) error.sapProgress = progress;
    if (!error.audit) error.audit = "SAP_APPROVAL_FAILED";
    throw error;
  }
}
