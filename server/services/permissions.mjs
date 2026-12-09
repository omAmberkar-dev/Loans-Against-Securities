/* Which roles may run which command, and the pre-transaction customer-approval check. */
import { check } from "./validation.mjs";
import { can } from "./authorizations.mjs";
export const permissions = {
  customerCreate: ["maker", "admin"],
  customerDedupe: ["maker", "admin"],
  customerSubmit: ["maker", "admin"],
  // The checker's approval finishes onboarding and creates the SAP business partner; the operations
  // approval after it was dropped (human, 2026-12-09, docs/ROLE-BASED-USERS.md).
  customerApprove: ["checker", "admin"],
  customerReject: ["checker", "admin"],
  // Request customer account: the maker sends it, a different checker approves it.
  customerRequestSubmit: ["maker", "admin"],
  customerRequestApprove: ["checker", "admin"],
  customerRequestReject: ["checker", "admin"],
  customerRequestReverse: ["checker", "admin"],
  // The standard table layout every table opens with, for a user who has no layout of their own (2026-11-23).
  tableStandard: ["admin"],
  // The maker's send of an application to the checker is recorded by LAS (sent-to-checker.controller.mjs).
  sentToChecker: ["maker", "checker", "admin"],
  customerRequestReturn: ["checker", "admin"],
  // A customer's own request (Customer Central): the maker forwards it, or pushes it back to the customer (2026-12-07).
  customerRequestForward: ["maker", "admin"],
  customerRequestReturnToCustomer: ["maker", "admin"],
  customerRequestResubmit: ["maker", "admin"],
  // The maker's edit of a request still waiting for the checker (2026-11-17, as proposalEdit).
  customerRequestEdit: ["maker", "admin"],
  // Applications from the Customer Onboarding portal (portal.controller.mjs): the maker
  // submits, returns or rejects; the checker approves, returns or rejects.
  portalMakerAct: ["maker", "admin"],
  portalCheckerAct: ["checker", "admin"],
  documentAdd: ["maker", "admin"],
  proposalCreate: ["maker", "admin"],
  proposalAdvance: ["maker", "checker", "admin"],
  proposalReject: ["checker", "admin"],
  proposalReverse: ["checker", "admin"],
  // The agreement flow (src/utils/sanctionAgreement.js): the checker withdraws an offer; the maker
  // uploads the copy the customer signed on paper.
  agreementWithdraw: ["checker", "admin"],
  agreementSignedUpload: ["maker", "admin"],
  proposalResubmit: ["maker", "admin"],
  // The maker's correction of an application still pending approval (applications.mjs).
  proposalEdit: ["maker", "admin"],
  proposalDelete: ["maker", "admin"],
  // Collateral pledging (human, 2026-11-03): the maker sends the collateral to TPI; TPI
  // pledges it (no LAS approval), and the checker decides only a pledged application.
  pledgingInitiate: ["maker", "admin"],
  limitRequest: ["maker", "admin"],
  collateralAdd: ["maker", "admin"],
  // Collateral added to an approved sanction: the maker's lines, the checker's decision.
  collateralAddition: ["maker", "admin"],
  collateralAdditionDecide: ["checker", "admin"],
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
  // The maker's edit of a drawdown still waiting for the checker (2026-11-17, as proposalEdit).
  drawdownEdit: ["maker", "admin"],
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
  // A receipt's excess refunded to the customer (human, 2026-11-17): the maker asks (Prepayment →
  // Refund), a checker approves; only the approval refunds in SAP and mails the customer.
  receiptRefund: ["maker", "admin"],
  refundApprove: ["checker", "admin"],
  refundView: ["maker", "checker", "admin"],
  // Sale of Securities (docs/SALE-OF-SECURITIES.md): the checker's approval sends TPI the change of holder.
  saleApprove: ["checker", "admin"],
  saleRaise: ["maker", "admin"],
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
  // Collateral shortfall monitoring (human, 2026-11-03; collateral-monitor.mjs): the screen for
  // the maker and the checker, as the margin monitor it replaced; Run now, and a customer's
  // registered email address in full, for the checker only (the others see it masked).
  collateralMonitorView: ["maker", "checker", "admin"],
  collateralMonitorRun: ["checker", "admin"],
  collateralMonitorEmails: ["checker", "admin"],
  saleCreate: ["maker", "admin"],
  saleAdvance: ["checker", "admin"],
  releaseRequest: ["maker", "admin"],
  waiverRequest: ["maker", "admin"],
  refundRequest: ["maker", "admin"],
  closeLoan: ["checker", "admin"],
  // Loan Closure (services/closure.mjs): the maker initiates it, a different checker decides it.
  closureInitiate: ["maker", "admin"],
  closureDecide: ["checker", "admin"],
  closureResubmit: ["maker", "admin"],
  // Collateral master maintenance: a direct SAP write, no maker-checker step.
  collateralMasterCreate: ["maker", "admin"],
  collateralMasterUpdate: ["maker", "admin"],
  collateralMasterDelete: ["maker", "admin"],
  // Checks that used to be written as role lists in place (2026-12-09, role-based users step 3).
  proposalSubmit: ["maker", "admin"],
  proposalApprove: ["checker", "admin"],
  agreementNotice: ["checker", "admin"],
  sanctionJobRun: ["admin"],
  portalDrawdownAct: ["maker", "admin"],
  paymentInitiate: ["checker", "admin"],
  postingPost: ["checker", "admin"],
  // Administration and audit (docs/ROLE-BASED-USERS.md).
  userDisplay: ["admin"],
  userMaintain: ["admin"],
  roleDisplay: ["admin"],
  roleMaintain: ["admin"],
  auditExport: ["audit"],
};
/*
 * The authorisation half of customerApprove, callable BEFORE the transaction opens.
 * An SAP business partner can be blocked or archived but never deleted, so the role and
 * four-eyes rules must be enforced before the SAP write, not only inside command() after
 * it. server/integrations/sap/customer.mjs calls this; command() repeats both checks unchanged, and
 * that repetition is deliberate defence in depth. The role list itself is not duplicated:
 * both paths read `permissions`.
 */
export function checkCustomerApprovalAllowed(u, c) {
  check(can(u, "customerApprove"), "Your role cannot perform this action.");
  check(u.username !== c.createdBy, "Maker and checker must be different users.");
}
