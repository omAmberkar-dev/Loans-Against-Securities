/*
 * The loan application's own SAP record: the maker's save writes it, in live mode,
 * through the RAP service ZFS_SD_LASSANCTION (OData V4, service "lasSanction" in
 * config/sap-services.json). The customer and loan terms are the LasSanction header
 * (T001); each collateral line is a LasSanctionCollateral child (T003), sent in the same
 * POST through the _Collateral composition, so SAP stores both or neither.
 *
 * The contract, from the service's $metadata read on 2026-10-05:
 *
 *   LasSanction            key CompanyCode (4, Immutable), SrNo (8, Computed — SAP numbers it)
 *                          Status (2), ProposalDate, CustomerCode (10), CustomerName (255),
 *                          CustomerType (20), PenalInterest (Decimal 10,7), LoanType (3),
 *                          RequestedAmount, StartDate, EndDate, Currency (3), SanctionNo (13),
 *                          and CollateralType, Security, Quantity, CollateralValue, LtvPct,
 *                          MaxLoanAmount (still on the header; see below)
 *   LasSanctionCollateral  key CompanyCode, SrNo, Security (13); Quantity, CollateralValue,
 *                          LtvPct (Decimal 10,7), MaxLoanAmount, Currency. Insertable only
 *                          through LasSanction/_Collateral; CompanyCode and SrNo come from
 *                          the header.
 *   No actions or functions: the service has no bound "approve" yet.
 *
 * What LAS deliberately does not send:
 *   - Status and SanctionNo. Both are SAP's (the approval sets them). The service does not
 *     yet mark either read-only, so LAS simply never names them.
 *   - The header's collateral properties. Collateral belongs on T003; with one or many
 *     lines the header has no single value to hold.
 *   - The collateral type (product type). LasSanctionCollateral has no product type
 *     property, so it stays on the LAS record (collateralLines[].productType).
 *
 * The correlation between the two tables is SAP's own key: the child rows share the
 * header's CompanyCode and SrNo. LAS keeps that pair on its application (sapSrNo,
 * companyCode), the only reference back, since the service carries no LAS id.
 */
import { DomainError, command } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const LAS_SANCTION_SET = "LasSanction";

/* SAP's CustomerType values are upper case ("ORGANIZATION" on DS4). */
const customerType = (t) => String(t || "").toUpperCase();

/*
 * The saved LAS application (as proposalCreate builds it) → the deep-insert body. Values
 * are already validated and normalised by then; the BP number is exactly as
 * businessPartnerSet returned it, and each Security is the SAP security class the
 * collateral master lists.
 */
export function buildLasSanctionPayload(p) {
  const currency = p.currency || "INR";
  const lines = p.collateralLines || [];
  for (const l of lines)
    if (!l.securityClass || String(l.securityClass).length > 13)
      throw new DomainError(`Security class "${l.securityClass}" cannot be stored in SAP (up to 13 characters).`);
  return {
    CompanyCode: p.companyCode,
    ...(p.proposalDate ? { ProposalDate: p.proposalDate } : {}),
    CustomerCode: p.partner,
    CustomerName: String(p.partnerDesc || "").slice(0, 255),
    CustomerType: customerType(p.customerType),
    LoanType: p.loanType || "LAS",
    RequestedAmount: p.requested,
    ...(p.startDate ? { StartDate: p.startDate } : {}),
    ...(p.endDate ? { EndDate: p.endDate } : {}),
    ...(p.penalCharges != null ? { PenalInterest: p.penalCharges } : {}),
    Currency: currency,
    _Collateral: lines.map((l) => ({
      Security: String(l.securityClass),
      Quantity: l.quantity,
      CollateralValue: l.value,
      LtvPct: l.ltvPercent,
      MaxLoanAmount: l.maxLoanAmount,
      Currency: currency,
    })),
  };
}

export const lasSanctionErrorMessage = (
  body,
  fallback = "SAP refused the loan application without a readable message. Check the SAP Gateway error log (/IWFND/ERROR_LOG).",
) => odataErrorMessage(body, fallback);

/*
 * One deep-insert POST. Success is SAP's 201 carrying the SrNo it generated; anything
 * else throws with SAP's own message. Never retried: nothing on the record identifies
 * the LAS application, so a blind repost after a lost answer could store it twice.
 */
export async function createLasSanction(p, service) {
  const payload = buildLasSanctionPayload(p);
  const res = await sapRequest(service, "POST", LAS_SANCTION_SET, "", payload);
  if (res.status === 502)
    throw new DomainError(
      `SAP could not be reached, so the loan application was not confirmed. ${lasSanctionErrorMessage(res.body)} SAP may still have stored it: check LasSanction for customer ${p.partner} in company code ${p.companyCode} before submitting again.`,
      503,
    );
  if (res.status !== 201 && res.status !== 200)
    throw new DomainError(`SAP did not store the loan application: ${lasSanctionErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  const srNo = String(res.body?.SrNo ?? "").trim();
  if (!srNo)
    throw new DomainError(
      `SAP answered HTTP ${res.status} without a serial number (SrNo). Check LasSanction for customer ${p.partner} in company code ${p.companyCode} before submitting again.`,
      502,
    );
  return {
    srNo,
    companyCode: String(res.body.CompanyCode || payload.CompanyCode),
    lines: Array.isArray(res.body._Collateral) ? res.body._Collateral.length : payload._Collateral.length,
    messages: (Array.isArray(res.body.SAP__Messages) ? res.body.SAP__Messages : [])
      .map((m) => String(m?.message ?? "").trim())
      .filter(Boolean),
  };
}

/* Saves in flight, by maker, company code and partner: a double click on Save must not
   reach SAP twice. Per process and in memory, like facility.mjs's guard. */
const inFlight = new Set();

/*
 * proposalCreate in live mode, run by prepareCommand before the transaction opens and
 * after the pick lists and collateral master were confirmed (`pre`). The application is
 * first built on a throwaway copy of the workspace, so every LAS check passes before SAP
 * is asked to store anything, and the record SAP receives is the validated one, never
 * the request. Any failure carries `audit`, so the command controller records
 * SAP_LAS_SANCTION_FAILED for it.
 */
export async function prepareLasSanction(s, u, b, pre, service) {
  const failed = (error) => Object.assign(error, { audit: "SAP_LAS_SANCTION_FAILED" });
  try {
    const draft = structuredClone(s);
    const { id } = command(draft, u, "proposalCreate", b, pre);
    const p = draft.proposals.find((x) => x.id === id);
    if (!p?.partner || /^SIM-/.test(p.partner))
      throw new DomainError("The application has no SAP business partner, so SAP cannot store it. Choose the customer from SAP's list.");
    if (!p.companyCode) throw new DomainError("Select a company code.");
    const claim = `${u.username}|${p.companyCode}|${p.partner}`;
    if (inFlight.has(claim))
      throw new DomainError("This application is already being saved in SAP. Wait for it to finish.", 409);
    inFlight.add(claim);
    try {
      return await createLasSanction(p, service);
    } finally {
      inFlight.delete(claim);
    }
  } catch (error) {
    console.error(`SAP_LAS_SANCTION_FAILED partner=${b.partner}: ${error.message}`);
    throw failed(error);
  }
}
