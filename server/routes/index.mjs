/*
 * Every API endpoint, in one table. `method: "*"` accepts any method. `public` routes
 * need no session; every other /api route is refused 401 without one, including a path
 * that matches nothing (which is 404 only once signed in). `portalKey` routes need no session
 * either: the Customer Onboarding portal's backend calls them with its key (X-Portal-Key).
 */
import { login, logout, me } from "../controllers/auth.controller.mjs";
import { runCommand } from "../controllers/command.controller.mjs";
import { health, sapConnectionStatus } from "../controllers/health.controller.mjs";
import { getSapConfig, getSapTunnel, getSapTunnelPoll, postSapTunnelReply } from "../controllers/sap-config.controller.mjs";
import { getSanctions } from "../controllers/sanction.controller.mjs";
import { getTpiCollateral } from "../controllers/tpi-collateral.controller.mjs";
import { getPledging, getPledgingPreview, postPledgingInitiate } from "../controllers/pledging.controller.mjs";
import { getFsdbRate, getFsdbRates, getFsdbTickers } from "../controllers/fsdb.controller.mjs";
import { getCollateralMonitoring, getLiveValuation, postCollateralMonitoringRun } from "../controllers/collateral-monitoring.controller.mjs";
import { getLimitMonitoringEod, postLimitMonitoringEodRun, postLimitReportRun } from "../controllers/limit-monitoring.controller.mjs";
import { postJobsCatchUp } from "../controllers/jobs.controller.mjs";
import { getTableLayouts, saveTableLayouts } from "../controllers/table-layouts.controller.mjs";
import { getDpdReport } from "../controllers/report.controller.mjs";
import { getInvoiceReport, getTreasuryFlows, postInvoice, postJournalEntryRequest, postTreasuryFlows } from "../controllers/sap-posting.controller.mjs";
import {
  emailVerificationStatus,
  phoneVerificationStatus,
  sendPhoneVerification,
  verifyPhoneOtp,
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
  getTrmDeal,
  getTrmFacility,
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
import { getCustomerDocument, getCustomerFinance, getCustomerJourney } from "../controllers/customer-portal.controller.mjs";
import {
  getCustomerDocumentContent,
  getCustomerDocumentTypes,
  getCustomerDocuments,
  postCustomerDocumentRemove,
  postCustomerDocumentReplace,
  postCustomerDocumentUpload,
} from "../controllers/customer-document.controller.mjs";
import {
  getScenario,
  getState,
} from "../controllers/workspace.controller.mjs";

export const routes = [
  { method: "*", path: "/api/health", handler: health, public: true },
  // The same answer at /health: Azure's Health check (and other probes) often ask there (2026-11-13).
  { method: "*", path: "/health", handler: health, public: true },
  { method: "POST", path: "/api/login", handler: login, public: true },
  { method: "*", path: "/api/me", handler: me },
  { method: "POST", path: "/api/logout", handler: logout },
  { method: "GET", path: "/api/state", handler: getState },
  { method: "GET", path: "/api/scenario", handler: getScenario },
  { method: "GET", path: "/api/sanctions", handler: getSanctions },
  // A sanction's collateral as TPI receives it (tpi-collateral.controller.mjs): the body, read only.
  { method: "GET", path: "/api/tpi/collateral", handler: getTpiCollateral },
  // Collateral pledging in TPI (pledging.controller.mjs; config/verification-services.json
  // PLEDGING): TPI's list, the body Initiate Pledging would send, and Initiate Pledging.
  { method: "GET", path: "/api/pledging", handler: getPledging },
  { method: "GET", path: "/api/pledging/preview", handler: getPledgingPreview },
  { method: "POST", path: "/api/pledging/initiate", handler: postPledgingInitiate },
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
  // A drawdown's TRM deal for the Drawdown No pop-up (read only).
  { method: "GET", path: "/api/sap/trm-deal", handler: getTrmDeal },
  // A sanction's TRM facility for the Facility No / Sanction No pop-up (read only).
  { method: "GET", path: "/api/sap/trm-facility", handler: getTrmFacility },
  // What the browser needs to reach SAP through the local relay (no host, user or password).
  { method: "GET", path: "/api/sap-config", handler: getSapConfig },
  // SAP through the browser (SAP_TRANSPORT=relay): the tab's line (Server-Sent Events) and its answers.
  { method: "GET", path: "/api/sap-tunnel", handler: getSapTunnel },
  // The same calls, long-polled, for hosts that buffer responses (Azure Functions): exact path match.
  { method: "GET", path: "/api/sap-tunnel/poll", handler: getSapTunnelPoll },
  { method: "POST", path: "/api/sap-tunnel/reply", handler: postSapTunnelReply },
  { method: "GET", path: "/api/sap/fee-flow-types", handler: getFeeFlowTypes },
  { method: "GET", path: "/api/sap/collateral-master", handler: getCollateralMaster },
  // FSDB market prices, a collateral line's per-unit value (fsdb.controller.mjs): read only.
  { method: "GET", path: "/api/fsdb/rate", handler: getFsdbRate },
  { method: "GET", path: "/api/fsdb/rates", handler: getFsdbRates },
  { method: "GET", path: "/api/fsdb/tickers", handler: getFsdbTickers },
  // Collateral shortfall monitoring (collateral-monitoring.controller.mjs): the events and runs
  // the daily run keeps, and Run now (checker only, under the scheduler's lock).
  { method: "GET", path: "/api/collateral-monitoring", handler: getCollateralMonitoring },
  // Limit Monitoring's valuation now: read only (no email, nothing stored), kept 60 s.
  { method: "GET", path: "/api/collateral-monitoring/live", handler: getLiveValuation },
  { method: "POST", path: "/api/collateral-monitoring/run", handler: postCollateralMonitoringRun },
  // Limit monitoring's end-of-day alerts (limit-monitoring.controller.mjs): the EOD days and alerts
  // kept, and Run EOD check (checker only, after the run time, under the run's lock).
  { method: "GET", path: "/api/limit-monitoring/eod", handler: getLimitMonitoringEod },
  // Saved table layouts, per user (table-layouts.controller.mjs).
  { method: "GET", path: "/api/table-layouts", handler: getTableLayouts },
  { method: "POST", path: "/api/table-layouts", handler: saveTableLayouts },
  { method: "POST", path: "/api/limit-monitoring/eod/run", handler: postLimitMonitoringEodRun },
  // The report run's same-day alerts (human, 2026-11-11).
  { method: "POST", path: "/api/limit-monitoring/report-run", handler: postLimitReportRun },
  // The scheduled SAP jobs, carried by a signed-in tab in relay mode (human, 2026-11-13).
  { method: "POST", path: "/api/jobs/catch-up", handler: postJobsCatchUp },
  // Request customer account (Customer onboarding → New customer): the lookups store nothing;
  // Send request saves the request in SAP (ZFS_LAS_WEB_T009).
  { method: "POST", path: "/api/vendor-request/email-verification/send", handler: sendEmailVerification },
  { method: "POST", path: "/api/vendor-request/email-verification/verify-otp", handler: verifyEmailOtp },
  { method: "GET", path: "/api/vendor-request/email-verification/status", handler: emailVerificationStatus },
  { method: "POST", path: "/api/vendor-request/phone-verification/send", handler: sendPhoneVerification },
  { method: "POST", path: "/api/vendor-request/phone-verification/verify-otp", handler: verifyPhoneOtp },
  { method: "GET", path: "/api/vendor-request/phone-verification/status", handler: phoneVerificationStatus },
  // PAN, GSTIN and Aadhaar checks (config/verification-services.json): read only.
  { method: "POST", path: "/api/verification", handler: verifyIdentity },
  { method: "GET", path: "/api/vendor-request/pincode", handler: lookupPincode },
  { method: "POST", path: "/api/vendor-request/submit", handler: submitVendorRequest },
  // A customer request's supporting documents: files in SAP DMS, linked in ZFS_LAS_WEB_T017
  // (customer-document.controller.mjs). Read by any signed-in user; changed by a maker only.
  { method: "GET", path: "/api/customer-documents/types", handler: getCustomerDocumentTypes },
  { method: "GET", path: "/api/customer-documents", handler: getCustomerDocuments },
  { method: "GET", path: "/api/customer-documents/content", handler: getCustomerDocumentContent },
  { method: "POST", path: "/api/customer-documents/upload", handler: postCustomerDocumentUpload },
  { method: "POST", path: "/api/customer-documents/replace", handler: postCustomerDocumentReplace },
  { method: "POST", path: "/api/customer-documents/remove", handler: postCustomerDocumentRemove },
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
  { method: "GET", path: "/api/customer-portal/finance", handler: getCustomerFinance, portalKey: true },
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
