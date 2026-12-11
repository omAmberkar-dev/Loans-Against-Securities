/*
 * The LAS authorization catalog and checks, shared by the server and the screens (docs/ROLE-BASED-USERS.md).
 *
 *   area      SAP's authorization object (customer, drawdown, userAdmin, ...)
 *   activity  SAP's ACTVT (display, create, approve, ...)
 *   grant     "area:activity"; "*:*" is SAP_ALL's equivalent (role SUPERUSER)
 *
 * Whitelisting: a user may do what their grants allow, nothing else; the screens hide what the user cannot do and
 * the server refuses it (server/services/authorizations.mjs re-exports these).
 */
export const AREAS = Object.freeze({
  session: "Sign-in",
  customer: "Customer onboarding",
  customerRequest: "Customer Portal Requests",
  proposal: "Applications & sanctions",
  collateral: "Collateral master maintenance",
  limit: "Limit monitoring",
  mandate: "Mandates",
  drawdown: "Loans & drawdowns",
  receipt: "Collections",
  allocation: "Allocations",
  prepayment: "Prepayment",
  refund: "Refund",
  sale: "Sale of Securities",
  closure: "Loan closure",
  invoice: "Invoicing",
  margin: "Margin calls",
  monitoring: "Collateral and limit monitoring",
  payment: "Payment Monitor",
  operations: "End of day and jobs",
  masterData: "Master data",
  settings: "Settings",
  tableLayout: "Table layouts",
  reports: "Reports & audit",
  userAdmin: "Users & roles",
  roleAdmin: "Role administration",
  audit: "Audit",
});

/* The four activities the role table shows; the rest are carried by them (services/authorizations.mjs expandGrants). */
export const VISIBLE_ACTIVITY = Object.freeze({ submit: "edit", advance: "edit", return: "edit", sendBack: "edit", reverse: "edit", post: "edit", reject: "delete" });
export const visibleActivity = (activity) => VISIBLE_ACTIVITY[activity] || activity;

export const ACTIVITIES = Object.freeze({
  display: "Display",
  create: "Create",
  edit: "Change",
  delete: "Delete",
  submit: "Submit",
  advance: "Advance",
  approve: "Approve",
  reject: "Reject",
  return: "Return to maker",
  sendBack: "Return to customer",
  reverse: "Reverse",
  post: "Post",
  run: "Run",
  reveal: "Unmask",
  maintain: "Maintain",
  export: "Export",
  login: "Sign in",
});

/* Every command key LAS checks → the grant it needs. Each key keeps its maker/checker/admin list in
   permissions.mjs; the seed builds the MAKER, CHECKER and ADMIN roles from those lists. */
export const COMMANDS = Object.freeze({
  customerCreate: ["customer", "create"],
  customerDedupe: ["customer", "create"],
  customerSubmit: ["customer", "submit"],
  customerApprove: ["customer", "approve"],
  customerReject: ["customer", "reject"],
  documentAdd: ["customer", "edit"],
  customerRequestSubmit: ["customerRequest", "submit"],
  customerRequestForward: ["customerRequest", "submit"],
  customerRequestResubmit: ["customerRequest", "submit"],
  customerRequestEdit: ["customerRequest", "edit"],
  customerRequestReturnToCustomer: ["customerRequest", "sendBack"],
  customerRequestApprove: ["customerRequest", "approve"],
  customerRequestReject: ["customerRequest", "reject"],
  customerRequestReturn: ["customerRequest", "return"],
  customerRequestReverse: ["customerRequest", "reverse"],
  portalMakerAct: ["customerRequest", "submit"],
  portalCheckerAct: ["customerRequest", "approve"],
  sentToChecker: ["proposal", "advance"],
  proposalCreate: ["proposal", "create"],
  proposalAdvance: ["proposal", "advance"],
  proposalSubmit: ["proposal", "submit"],
  proposalResubmit: ["proposal", "submit"],
  proposalEdit: ["proposal", "edit"],
  proposalDelete: ["proposal", "delete"],
  proposalApprove: ["proposal", "approve"],
  proposalReject: ["proposal", "reject"],
  proposalReverse: ["proposal", "reverse"],
  agreementWithdraw: ["proposal", "reverse"],
  agreementSignedUpload: ["proposal", "edit"],
  agreementNotice: ["proposal", "approve"],
  sanctionJobRun: ["operations", "maintain"],
  pledgingInitiate: ["collateral", "submit"],
  pledgeAdvance: ["collateral", "submit"],
  collateralAdd: ["collateral", "create"],
  collateralAddition: ["collateral", "create"],
  substituteRequest: ["collateral", "edit"],
  releaseRequest: ["collateral", "edit"],
  collateralAdditionDecide: ["collateral", "approve"],
  collateralConfirm: ["collateral", "approve"],
  pledgeReject: ["collateral", "reject"],
  limitRequest: ["limit", "create"],
  mandateRegister: ["mandate", "create"],
  mandateApprove: ["mandate", "approve"],
  presentationResult: ["mandate", "approve"],
  drawdownRequest: ["drawdown", "create"],
  drawdownResubmit: ["drawdown", "submit"],
  portalDrawdownAct: ["drawdown", "submit"],
  drawdownEdit: ["drawdown", "edit"],
  requestDecide: ["drawdown", "approve"],
  receiptSubmit: ["receipt", "submit"],
  receiptResubmit: ["receipt", "submit"],
  receiptApprove: ["receipt", "approve"],
  receiptReject: ["receipt", "reject"],
  receiptReturn: ["receipt", "return"],
  receiptAllocate: ["allocation", "post"],
  allocationPost: ["allocation", "post"],
  allocationView: ["allocation", "display"],
  prepaymentSubmit: ["prepayment", "submit"],
  prepaymentResubmit: ["prepayment", "submit"],
  prepaymentApprove: ["prepayment", "approve"],
  prepaymentReject: ["prepayment", "reject"],
  prepaymentPushBack: ["prepayment", "return"],
  receiptRefund: ["refund", "create"],
  refundRequest: ["refund", "create"],
  refundApprove: ["refund", "approve"],
  refundView: ["refund", "display"],
  saleCreate: ["sale", "create"],
  saleRaise: ["sale", "create"],
  saleApprove: ["sale", "approve"],
  saleAdvance: ["sale", "approve"],
  closureInitiate: ["closure", "create"],
  closureResubmit: ["closure", "submit"],
  closureDecide: ["closure", "approve"],
  closeLoan: ["closure", "approve"],
  invoice: ["invoice", "create"],
  waiverRequest: ["invoice", "edit"],
  marginNotice: ["margin", "create"],
  collateralMonitorView: ["monitoring", "display"],
  collateralMonitorRun: ["monitoring", "run"],
  collateralMonitorEmails: ["monitoring", "reveal"],
  paymentInitiate: ["payment", "create"],
  postingPost: ["payment", "post"],
  eod: ["operations", "run"],
  collateralMasterCreate: ["masterData", "create"],
  collateralMasterUpdate: ["masterData", "edit"],
  collateralMasterDelete: ["masterData", "delete"],
  securitySave: ["settings", "maintain"],
  settingsSave: ["settings", "maintain"],
  tableStandard: ["tableLayout", "maintain"],
  userDisplay: ["userAdmin", "display"],
  userMaintain: ["userAdmin", "edit"],
  roleDisplay: ["roleAdmin", "display"],
  roleMaintain: ["roleAdmin", "edit"],
  auditExport: ["audit", "export"],
});

export const grantKey = (area, activity) => `${area}:${activity}`;
export const SUPERUSER_GRANT = grantKey("*", "*");

/* Whether `grants` (an array or Set of "area:activity") allow area × activity, wildcards included. */
export function holds(grants, area, activity) {
  const g = grants instanceof Set ? grants : new Set(grants || []);
  return g.has(grantKey(area, activity)) || g.has(grantKey(area, "*")) || g.has(grantKey("*", activity)) || g.has(SUPERUSER_GRANT);
}

/* Whether `user` may run command `key`. Unknown keys are refused (whitelisting). */
export function can(user, key) {
  const pair = COMMANDS[key];
  return Boolean(pair && user && holds(user.grants, pair[0], pair[1]));
}

/* Holds SAP_ALL's equivalent: may do anything, and may override four-eyes with a reason. */
export const isSuperuser = (user) => (user?.grants || []).includes(SUPERUSER_GRANT);

/* How a user is named in messages: their role ids, else their old single role. */
export const roleLabel = (user) => (user?.roles?.length ? user.roles.join(", ") : user?.role || "no role");

