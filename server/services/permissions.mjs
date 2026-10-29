/* Which roles may run which command, and the pre-transaction ops-approval check. */
import { check } from "./validation.mjs";
export const permissions = {
  customerCreate: ["maker", "admin"],
  customerDedupe: ["maker", "admin"],
  customerSubmit: ["maker", "admin"],
  customerApprove: ["checker", "admin"],
  // Request customer account: the maker sends it, a different checker approves it.
  customerRequestSubmit: ["maker", "admin"],
  customerRequestApprove: ["checker", "admin"],
  customerRequestReject: ["checker", "admin"],
  customerRequestReverse: ["checker", "admin"],
  customerRequestReturn: ["checker", "admin"],
  customerRequestResubmit: ["maker", "admin"],
  customerOpsApprove: ["operations", "admin"],
  // Applications from the Customer Onboarding portal (portal.controller.mjs): the maker
  // submits, returns or rejects; the checker approves, returns or rejects.
  portalMakerAct: ["maker", "admin"],
  portalCheckerAct: ["checker", "admin"],
  customerOpsReject: ["operations", "admin"],
  documentAdd: ["maker", "admin"],
  proposalCreate: ["maker", "admin"],
  proposalAdvance: ["maker", "checker", "admin"],
  proposalReject: ["checker", "admin"],
  proposalReverse: ["checker", "admin"],
  proposalResubmit: ["maker", "admin"],
  // The maker's correction of an application still pending approval (applications.mjs).
  proposalEdit: ["maker", "admin"],
  proposalDelete: ["maker", "admin"],
  limitRequest: ["maker", "admin"],
  collateralAdd: ["maker", "admin"],
  pledgeAdvance: ["maker", "admin"],
  pledgeReject: ["checker", "admin"],
  collateralConfirm: ["checker", "admin"],
  substituteRequest: ["maker", "admin"],
  mandateRegister: ["maker", "admin"],
  mandateApprove: ["checker", "admin"],
  presentationResult: ["checker", "admin"],
  drawdownRequest: ["maker", "admin"],
  requestDecide: ["checker", "admin"],
  drawdownResubmit: ["maker", "admin"],
  receiptSubmit: ["maker", "admin"],
  receiptApprove: ["checker", "admin"],
  receiptReject: ["checker", "admin"],
  receiptReturn: ["checker", "admin"],
  receiptResubmit: ["maker", "admin"],
  // Only the checker allocates an approved receipt, with no second approval (human,
  // 2026-10-13); the maker views the result. Admin holds both roles, as everywhere here.
  receiptAllocate: ["checker", "admin"],
  // SAP's allocation of approved receipts (sap/allocation.mjs, action `allocate`): checker only.
  allocationPost: ["checker", "admin"],
  // A prepayment from a receipt's excess: the maker raises it, for approval (prepayment.mjs).
  prepaymentSubmit: ["maker", "admin"],
  // A request the checker pushed back: the maker edits and resubmits it (prepayment.mjs).
  prepaymentResubmit: ["maker", "admin"],
  // Only a checker decides a prepayment request, never its own maker (prepayment.mjs).
  prepaymentApprove: ["checker", "admin"],
  prepaymentReject: ["checker", "admin"],
  prepaymentPushBack: ["checker", "admin"],
  eod: ["maker", "admin"],
  invoice: ["maker", "admin"],
  securitySave: ["admin"],
  settingsSave: ["admin"],
  marginNotice: ["maker", "admin"],
  saleCreate: ["maker", "admin"],
  saleAdvance: ["checker", "admin"],
  releaseRequest: ["maker", "admin"],
  waiverRequest: ["maker", "admin"],
  refundRequest: ["maker", "admin"],
  closeLoan: ["checker", "admin"],
  // Collateral master maintenance: a direct SAP write, no maker-checker step.
  collateralMasterCreate: ["maker", "admin"],
  collateralMasterUpdate: ["maker", "admin"],
  collateralMasterDelete: ["maker", "admin"],
};
/*
 * The authorisation half of customerOpsApprove, callable BEFORE the transaction opens.
 * An SAP business partner can be blocked or archived but never deleted, so the role and
 * four-eyes rules must be enforced before the SAP write, not only inside command() after
 * it. server/integrations/sap/customer.mjs calls this; command() repeats both checks unchanged, and
 * that repetition is deliberate defence in depth. The role list itself is not duplicated:
 * both paths read `permissions`.
 */
export function checkOpsApprovalAllowed(u, c) {
  check(
    permissions.customerOpsApprove.includes(u.role),
    "Your role cannot perform this action.",
  );
  check(
    u.username !== c.createdBy && u.username !== c.verifiedBy,
    "Maker, checker and operations approver must be different users.",
  );
}
