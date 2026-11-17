/*
 * Every API endpoint of the LAS backend, in one table. `method: "*"` accepts any method. `public`
 * routes need no session; every other /api route is refused 401 without one, including a path
 * that matches nothing (which is 404 only once signed in). `portalKey` routes need no session
 * either: the Customer Onboarding portal's backend calls them with its key (X-Portal-Key).
 *
 * The routes that call SAP are the frontend's (routes/sap-routes.mjs; human, 2026-11-13: "BE should
 * only be responsible for the non SAP calls"): mounted here only outside relay mode, for the tests'
 * fake SAP gateway and a server on the VPN. The routes kept here that reach SAP have no screen of
 * their own to run them (the scheduled jobs, the portal, the vendor request: human, 2026-11-13,
 * "keep these on backend"); in relay mode their SAP calls go through the job runner's relay (SAP_JOB_RELAY_URL, sap/client.mjs).
 */
import { login, logout, me } from "../controllers/auth.controller.mjs";
import { health } from "../controllers/health.controller.mjs";
import { getTpiSales, getTpiTransfers, postTpiSale, postTpiTransfer } from "../controllers/tpi-transfer.controller.mjs";
import { getRefundRequests, postRefundClaim, postRefundFinish, postRefundReject, postRefundRequest } from "../controllers/refund-requests.controller.mjs";
import { getSapConfig } from "../controllers/sap-config.controller.mjs";
import { getPledging } from "../controllers/pledging.controller.mjs";
import { getFsdbRate, getFsdbRates, getFsdbTickers } from "../controllers/fsdb.controller.mjs";
import { getCollateralMonitoring, postCollateralMonitoringRun, postLiveValue } from "../controllers/collateral-monitoring.controller.mjs";
import { getLimitMonitoringEod, postLimitMonitoringEodRun, postLimitReportRun } from "../controllers/limit-monitoring.controller.mjs";
import { getTableLayouts, saveTableLayouts } from "../controllers/table-layouts.controller.mjs";
import { postServiceMail, postServiceNotify, getServicePledging, postServicePledging, postServiceClosureSim, postServiceClosureKick } from "../controllers/frontend-services.controller.mjs";
import {
  emailVerificationStatus,
  phoneVerificationStatus,
  sendPhoneVerification,
  verifyPhoneOtp,
  verifyIdentity,
  lookupPincode,
  sendEmailVerification,
  postVendorChecks,
  verifyEmailOtp,
} from "../controllers/vendor-request.controller.mjs";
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
import { relayMode } from "../integrations/sap/client.mjs";
import { findSapRoute } from "./sap-routes.mjs";

export const routes = [
  { method: "*", path: "/api/health", handler: health, public: true },
  // The same answer at /health: Azure's Health check (and other probes) often ask there (2026-11-13).
  { method: "*", path: "/health", handler: health, public: true },
  { method: "POST", path: "/api/login", handler: login, public: true },
  { method: "*", path: "/api/me", handler: me },
  { method: "POST", path: "/api/logout", handler: logout },
  // The non-SAP parts of the frontend's SAP routes (frontend-services.controller.mjs): the e-mails
  // (the SMTP login stays here), the shared notification service and TPI's pledging (their keys).
  { method: "POST", path: "/api/svc/mail", handler: postServiceMail },
  { method: "POST", path: "/api/svc/notify", handler: postServiceNotify },
  { method: "GET", path: "/api/svc/tpi-pledging", handler: getServicePledging },
  { method: "POST", path: "/api/svc/tpi-pledging", handler: postServicePledging },
  { method: "POST", path: "/api/svc/closure-sim", handler: postServiceClosureSim },
  { method: "POST", path: "/api/svc/closure-kick", handler: postServiceClosureKick },
  // TPI's collateral pledging list (pledging.controller.mjs; config/verification-services.json PLEDGING).
  { method: "GET", path: "/api/pledging", handler: getPledging },
  // What the browser needs to reach SAP through the local relay (no host, user or password).
  { method: "GET", path: "/api/sap-config", handler: getSapConfig },
  // FSDB market prices, a collateral line's per-unit value (fsdb.controller.mjs): read only.
  { method: "GET", path: "/api/fsdb/rate", handler: getFsdbRate },
  { method: "GET", path: "/api/fsdb/rates", handler: getFsdbRates },
  { method: "GET", path: "/api/fsdb/tickers", handler: getFsdbTickers },
  // Collateral shortfall monitoring (collateral-monitoring.controller.mjs): the events and runs
  // the daily run keeps, and Run now (checker only, under the scheduler's lock).
  { method: "GET", path: "/api/collateral-monitoring", handler: getCollateralMonitoring },
  // Limit Monitoring's valuation now, of the loan book the frontend read from SAP: TPI and FSDB here
  // (GET /api/collateral-monitoring/live is the frontend's: routes/sap-routes.mjs).
  { method: "POST", path: "/api/collateral-monitoring/live-value", handler: postLiveValue },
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
  // Refund requests: the maker asks, the checker claims and finishes (refund-requests.controller.mjs).
  // TPI's change of account holder, in TPI's database (tpi-transfer.controller.mjs; backend-only credentials).
  { method: "GET", path: "/api/svc/tpi-transfer", handler: getTpiTransfers },
  { method: "POST", path: "/api/svc/tpi-transfer", handler: postTpiTransfer },
  { method: "GET", path: "/api/svc/tpi-sale", handler: getTpiSales },
  { method: "POST", path: "/api/svc/tpi-sale", handler: postTpiSale },
  { method: "GET", path: "/api/refund-requests", handler: getRefundRequests },
  { method: "POST", path: "/api/refund-requests", handler: postRefundRequest },
  { method: "POST", path: "/api/refund-requests/claim", handler: postRefundClaim },
  { method: "POST", path: "/api/refund-requests/finish", handler: postRefundFinish },
  { method: "POST", path: "/api/refund-requests/reject", handler: postRefundReject },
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
  // A customer request's checks with the verification services' keys (email, WhatsApp, PAN,
  // Aadhaar), before the frontend saves it in SAP (POST /api/vendor-request/submit is the frontend's).
  { method: "POST", path: "/api/vendor-request/checks", handler: postVendorChecks },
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
];

/* A SAP route asked of the backend in relay mode: said in words, never run here. */
export const FRONTEND_SAP_ROUTE =
  "This call reaches SAP, and SAP is called only by the LAS frontend, from the browser through the SAP local relay (localhost:3001). Reload the LAS page to get the current version.";
const sapRouteRefused = { method: "*", handler: () => {
  throw Object.assign(new Error(FRONTEND_SAP_ROUTE), { status: 410 });
} };

export function findRoute(method, pathname) {
  const own = routes.find(
    (r) =>
      (r.method === "*" || r.method === method) &&
      (r.path ? r.path === pathname : pathname.startsWith(r.prefix)),
  );
  if (own) return own;
  const sap = findSapRoute(method, pathname);
  if (!sap) return undefined;
  return relayMode() ? sapRouteRefused : sap;
}
