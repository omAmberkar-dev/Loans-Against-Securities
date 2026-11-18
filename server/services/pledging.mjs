/*
 * Collateral pledging's workflow rules (human, 2026-11-03), between the Sanction Maker and the
 * Sanction Checker. Pure: TPI is read and written by integrations/tpi-pledging.mjs, and the
 * status of an application follows from TPI's lines (src/utils/pledging.js).
 *
 *   initiate   the maker's: only an application waiting for the checker (SAP Status 01, not
 *              returned), never one TPI already holds a record for (409)
 *   decide     the checker's Approve, Reject and Pushback: only a Pledged application (409);
 *              a pledging approval never approves the sanction, the checker still does
 */
import { alphaOut } from "../../src/utils/sapNumber.js";
import { keyOfRecord, pledgingKey, pledgingOf } from "../../src/utils/pledging.js";
import { DomainError } from "./errors.mjs";
import { SANC_STAGE, awaitingAgreement } from "../../src/utils/sanctionAgreement.js";
import { buildTpiCollateralRequest } from "./tpi-collateral.mjs";

/* The checker's decisions on a pending application (command.controller.mjs refuses each one
   for an application TPI has not pledged). */
export const CHECKER_DECISIONS = new Set(["proposalAdvance", "proposalReject", "proposalReverse"]);
export const awaitingChecker = (p) => !!p && [10, 20, 30].includes(p.stage) && !p.returned;
const requestId = (p) => alphaOut(String(p?.sapSrNo ?? "")) || p?.id;

/* Pledging's options for the TPI body: SanctionNo carries the application's SAP SrNo (decided
   2026-11-03; SAP's Sanction No exists only after the checker's approval). */
export const pledgingBodyOptions = (p) => ({ sanctionNo: alphaOut(String(p?.sapSrNo ?? "")) });

/* The checked body TPI's POST takes for application `p`: buildTpiCollateralRequest's every rule,
   and a SanctionNo always (a 422 when SAP has not numbered the application). */
export function buildPledgingRequest(p, options = {}) {
  if (!pledgingBodyOptions(p).sanctionNo)
    throw new DomainError("The application has no SAP request number (SrNo) yet, so its collateral cannot be sent for pledging.", 422);
  return buildTpiCollateralRequest(p, { ...options, ...pledgingBodyOptions(p) });
}

/* Why application `p` may not be initiated now ("" when it may). In the agreement flow (human,
   2026-11-17; `agreementFlow`) only once the customer has signed the agreement (SancStage 20). */
export function initiateRefusal(p, { agreementFlow = false } = {}) {
  if (!p) return "";
  if (awaitingAgreement(p))
    return p.sancStage === SANC_STAGE.signed
      ? ""
      : p.sancStage === SANC_STAGE.offered
        ? `Application ${requestId(p)} waits for the customer's signed agreement; its collateral is pledged after that.`
        : `Application ${requestId(p)} is already pledged.`;
  if (agreementFlow)
    return `Collateral of application ${requestId(p)} is pledged once the checker has approved it and the customer has signed the agreement.`;
  if (p.returned) return `Application ${requestId(p)} was pushed back to the maker: resubmit it first.`;
  if (!awaitingChecker(p)) return `Only an application waiting for the checker's approval can be initiated for pledging; ${requestId(p)} is not.`;
  return "";
}

/* TPI's records under the application's key, refused as a duplicate (409) when there are any. */
export function checkNoDuplicate(list, { companyCode, srNo }) {
  const key = pledgingKey(companyCode, srNo);
  const held = (list?.records || []).filter((r) => keyOfRecord(r) === key);
  if (!held.length) return;
  const lines = held.flatMap((r) => r.lines);
  const status = [...new Set(lines.map((l) => l.statusDesc || l.status).filter(Boolean))].join(", ") || "no lines";
  throw new DomainError(
    `TPI already holds a pledging record for Request Id ${alphaOut(String(srNo))} in company code ${companyCode} (${lines.length} collateral line${lines.length === 1 ? "" : "s"}: ${status}). It was not sent again.`,
    409,
  );
}

/* Why the checker may not decide `p` with TPI's list `list` ("" when it is Pledged). */
export function checkerRefusal(p, list) {
  const v = pledgingOf(p, list);
  const name = `Application ${requestId(p)}`;
  const tail = " The checker decides only an application whose collateral TPI has pledged.";
  if (v.code === "pledged" || v.code === "extra") return "";
  if (v.code === "none")
    return `${name} has not been initiated for collateral pledging in TPI${v.incomplete ? " (TPI's list is truncated, so it may be incomplete)" : ""}.${tail}`;
  if (v.code === "initiated") return `${name} is still awaiting collateral pledging in TPI (Initiated).${tail}`;
  if (v.code === "changed")
    return `${name}'s collateral is no longer what TPI pledged (its securities or quantities were changed).${tail}`;
  return `TPI holds ${name}'s collateral as "${v.label}", not Pledged.${tail}`;
}
