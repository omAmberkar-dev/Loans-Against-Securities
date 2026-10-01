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
import { DomainError, command } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const FACILITY_SET = "Facility";

/*
 * Loan type → the FTR product type and transaction type of the facility. The older ABAP
 * sanction creation (BAPI_FTR_FAC_DEALCREATE) used PSL / 100, but this service refuses
 * PSL: "Product type PSL is not supported by this API (only FAC)" (DS4/100, 2026-09-30).
 * FAC / 100 is what it accepts, and what all 41 facilities on DS4 were created as.
 */
export const LOAN_TYPE_FACILITY = {
  LAS: { ProductType: "FAC", TransactionType: "100" },
};

/*
 * The saved LAS application (as proposalCreate builds it) → the Facility create body.
 * Every value is already normalised by then: `requested` is a plain number ("2.5Cr" was
 * turned into 25000000 by the form and re-checked by the server) and the dates are
 * validated YYYY-MM-DD strings. The start date is the facility's term start, contract
 * date and credit line validity, as in the ABAP flow (and on every DS4 facility,
 * ContractDate equals StartTerm).
 */
export function buildFacilityPayload(p) {
  const type = LOAN_TYPE_FACILITY[p.loanType || "LAS"];
  if (!type) throw new DomainError(`Loan type ${p.loanType} has no SAP facility product type.`);
  return {
    CompanyCode: p.companyCode,
    ...type,
    // The BP number exactly as businessPartnerSet returned it, never the name.
    Partner: p.partner,
    ContractDate: p.startDate,
    StartTerm: p.startDate,
    ...(p.endDate ? { EndTerm: p.endDate } : {}),
    Currency: p.currency || "INR",
    CreditLineValidFrom: p.startDate,
    CreditLineAmount: p.requested,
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
  const payload = buildFacilityPayload(p);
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

/* Applications whose facility is being created right now, by application id. Per
   process and in memory, like the customer create's guard (customer.mjs): it stops a
   double click on Approve reaching SAP twice, and clears itself on restart. */
const inFlight = new Set();

/*
 * The checker's sanction approval (proposalAdvance at stage 30) in live mode, run by
 * prepareCommand before the transaction opens. The approval is first run on a throwaway
 * copy of the workspace, so every LAS check (checker role, four eyes, eligible
 * collateral) passes BEFORE SAP is asked to create anything: a facility SAP creates for
 * an approval LAS then refuses would be an orphan. The facility is built from the saved
 * application, never from the request. Any failure carries `audit`, so the command
 * controller records SAP_FACILITY_FAILED for it.
 */
export async function approveApplicationFacility(s, u, b, service) {
  const failed = (error) => Object.assign(error, { audit: "SAP_FACILITY_FAILED" });
  try {
    const draft = structuredClone(s);
    command(draft, u, "proposalAdvance", b);
    const p = draft.proposals.find((x) => x.id === b.id);
    if (!p?.partner || /^SIM-/.test(p.partner))
      throw new DomainError(
        `Application ${b.id} has no SAP business partner (${p?.partner || "none"}), so SAP cannot create its facility. Applications raised from SAP's customer list carry one.`,
      );
    if (!p.companyCode) throw new DomainError(`Application ${b.id} has no company code.`);
    if (inFlight.has(p.id))
      throw new DomainError("This application is already being approved in SAP. Wait for it to finish.", 409);
    inFlight.add(p.id);
    try {
      return await createFacility(p, service);
    } finally {
      inFlight.delete(p.id);
    }
  } catch (error) {
    console.error(`SAP_FACILITY_FAILED application=${b.id}: ${error.message}`);
    throw failed(error);
  }
}
