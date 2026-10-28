/*
 * Every API endpoint, in one table. `method: "*"` accepts any method. `public` routes
 * need no session; every other /api route is refused 401 without one, including a path
 * that matches nothing (which is 404 only once signed in). `portalKey` routes need no session
 * either: the Customer Onboarding portal's backend calls them with its key (X-Portal-Key).
 */
import { login, logout, me } from "../controllers/auth.controller.mjs";
import { runCommand } from "../controllers/command.controller.mjs";
import { health, sapConnectionStatus } from "../controllers/health.controller.mjs";
import { getSanctions } from "../controllers/sanction.controller.mjs";
import { getDpdReport } from "../controllers/report.controller.mjs";
import { getInvoiceReport, getTreasuryFlows, postInvoice, postJournalEntryRequest, postTreasuryFlows } from "../controllers/sap-posting.controller.mjs";
import {
  emailVerificationStatus,
  verifyIdentity,
  lookupPincode,
  sendEmailVerification,
  submitVendorRequest,
  verifyEmailOtp,
} from "../controllers/vendor-request.controller.mjs";
import {
  getAllocationBook,
  getCustomerDetails,
  getProductType,
  getBusinessPartners,
  getCollateralMaster,
  getCompanyCodes,
  getDrawdownProductTypes,
  getDrawdowns,
  getFeeFlowTypes,
  getPrepaymentBook,
  getPrepaymentPosting,
  getProductTypes,
  getSanctionCollateralTypes,
} from "../controllers/sap-lookup.controller.mjs";
import {
  getPortalApplication,
  getPortalApplications,
  getPortalDocument,
  getPortalReturnReasons,
  getPortalSapCustomer,
  postPortalAction,
  postPortalSapCustomer,
} from "../controllers/portal.controller.mjs";
import { getCustomerDocument, getCustomerJourney } from "../controllers/customer-portal.controller.mjs";
import {
  getScenario,
  getState,
} from "../controllers/workspace.controller.mjs";

export const routes = [
  { method: "*", path: "/api/health", handler: health, public: true },
  { method: "POST", path: "/api/login", handler: login, public: true },
  { method: "*", path: "/api/me", handler: me },
  { method: "POST", path: "/api/logout", handler: logout },
  { method: "GET", path: "/api/state", handler: getState },
  { method: "GET", path: "/api/scenario", handler: getScenario },
  { method: "GET", path: "/api/sanctions", handler: getSanctions },
  // Reports & audit: DPD / Ageing report, generated read-only from SAP dues.
  { method: "GET", path: "/api/reports/dpd", handler: getDpdReport },
  // Whether SAP can be reached (the VPN): the screens' "VPN is down" banner.
  { method: "GET", path: "/api/sap/connection", handler: sapConnectionStatus },
  { method: "GET", path: "/api/sap/company-codes", handler: getCompanyCodes },
  { method: "GET", path: "/api/sap/business-partners", handler: getBusinessPartners },
  { method: "GET", path: "/api/sap/product-types", handler: getProductTypes },
  { method: "GET", path: "/api/sap/sanction-collateral-types", handler: getSanctionCollateralTypes },
  { method: "GET", path: "/api/sap/drawdown-product-types", handler: getDrawdownProductTypes },
  { method: "GET", path: "/api/sap/drawdowns", handler: getDrawdowns },
  { method: "GET", path: "/api/sap/fee-flow-types", handler: getFeeFlowTypes },
  { method: "GET", path: "/api/sap/collateral-master", handler: getCollateralMaster },
  // Request vendor account (Customer onboarding → New customer): nothing it collects is stored.
  { method: "POST", path: "/api/vendor-request/email-verification/send", handler: sendEmailVerification },
  { method: "POST", path: "/api/vendor-request/email-verification/verify-otp", handler: verifyEmailOtp },
  { method: "GET", path: "/api/vendor-request/email-verification/status", handler: emailVerificationStatus },
  // PAN, GSTIN and Aadhaar checks (config/verification-services.json): read only.
  { method: "POST", path: "/api/verification", handler: verifyIdentity },
  { method: "GET", path: "/api/vendor-request/pincode", handler: lookupPincode },
  { method: "POST", path: "/api/vendor-request/submit", handler: submitVendorRequest },
  // Applications from the Customer Onboarding portal, through its LAS API (integrations/portal.mjs).
  { method: "GET", path: "/api/portal/applications", handler: getPortalApplications },
  { method: "GET", path: "/api/portal/application", handler: getPortalApplication },
  { method: "GET", path: "/api/portal/document", handler: getPortalDocument },
  { method: "GET", path: "/api/portal/return-reasons", handler: getPortalReturnReasons },
  { method: "POST", path: "/api/portal/action", handler: postPortalAction },
  { method: "GET", path: "/api/portal/sap-customer", handler: getPortalSapCustomer },
  { method: "POST", path: "/api/portal/sap-customer", handler: postPortalSapCustomer },
  // A portal customer's own loan journey and documents, for the portal's "My loans" page
  // (controllers/customer-portal.controller.mjs): read only, scoped to that customer.
  { method: "GET", path: "/api/customer-portal/journey", handler: getCustomerJourney, portalKey: true },
  { method: "GET", prefix: "/api/customer-portal/documents/", handler: getCustomerDocument, portalKey: true },
  { method: "GET", path: "/api/sap/allocation-book", handler: getAllocationBook },
  // The Invoicing screen (sap-posting.controller.mjs): the Invoice Report (read only) and its
  // Post to Finance (TBB1 per deal; checker only, a test run unless testRun is false).
  { method: "GET", path: "/api/sap/invoice-report", handler: getInvoiceReport },
  { method: "POST", path: "/api/sap/invoice-posting", handler: postInvoice },
  // A customer's name, address and GSTIN for its invoice PDF (read only).
  { method: "GET", path: "/api/sap/customer-details", handler: getCustomerDetails },
  // One TRM product type's name, for the Sanction Memo (read only).
  { method: "GET", path: "/api/sap/product-type", handler: getProductType },
  // Postings to SAP (sap-posting.controller.mjs): checker only, a test run unless testRun is false.
  { method: "GET", path: "/api/sap/treasury-flows", handler: getTreasuryFlows },
  { method: "POST", path: "/api/sap/flow-posting", handler: postTreasuryFlows },
  { method: "POST", path: "/api/sap/journal-entry", handler: postJournalEntryRequest },
  { method: "GET", path: "/api/sap/prepayment-book", handler: getPrepaymentBook },
  { method: "GET", path: "/api/sap/prepayment-posting", handler: getPrepaymentPosting },
  { method: "POST", path: "/api/command", handler: runCommand },
];

export function findRoute(method, pathname) {
  return routes.find(
    (r) =>
      (r.method === "*" || r.method === method) &&
      (r.path ? r.path === pathname : pathname.startsWith(r.prefix)),
  );
}
