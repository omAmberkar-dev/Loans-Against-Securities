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
import { getStandardTableLayout, getTableLayouts, saveStandardTableLayout, saveTableLayouts } from "../controllers/table-layouts.controller.mjs";
import { getSentToChecker, postSentToChecker } from "../controllers/sent-to-checker.controller.mjs";
import { postServiceMail, postServiceNotify, getServicePledging, postServicePledging } from "../controllers/frontend-services.controller.mjs";
import { postServiceAgreementSent, postServicePortalNotify, postServiceClosureSim, postServiceClosureKick } from "../controllers/frontend-services.controller.mjs";
import {
  getPortalChangeRequest,
  getPortalChangeRequests,
  getPortalLoanOrigins,
  postPortalLoanPushback,
  postPortalChangeAction,
} from "../controllers/portal.controller.mjs";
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
  postPortalEdit,
  postPortalSapCustomer,
} from "../controllers/portal.controller.mjs";
import {
  getCustomerDocument,
  getCustomerFinance,
  getCustomerInvoices,
  getCustomerJourney,
  getPanCheck,
  getCustomerLoanApplications,
  postCustomerLoanApplication,
  putCustomerLoanApplication,
  LOAN_APPLICATION_PREFIX,
} from "../controllers/customer-portal.controller.mjs";
import { getPortalCustomerDocumentContent, getPortalCustomerDocuments } from "../controllers/customer-portal-documents.controller.mjs";
import {
  DRAWDOWN_PREFIX,
  getPortalDrawdownOptions,
  getPortalDrawdownOrigins,
  getPortalDrawdowns,
  postPortalDrawdown,
  postPortalDrawdownAction,
  putPortalDrawdown,
} from "../controllers/customer-portal-drawdowns.controller.mjs";
import { PORTAL_APPLICATION_PREFIX, putPortalApplicationDocuments } from "../controllers/portal-application-documents.controller.mjs";
import { getPortalRefundOptions, getPortalRefundRequests, postPortalRefundAction, postPortalRefundRequest } from "../controllers/customer-portal-refunds.controller.mjs";
import { getMakerPortalClosures, getPortalClosureOptions, getPortalClosureRequests, postPortalClosureAction, postPortalClosureRequest } from "../controllers/customer-portal-closures.controller.mjs";
import { getPortalDetailsRequests, getPortalReadiness, postPortalDetailsRequest, postPortalDetailsRequestAction } from "../controllers/customer-portal-details.controller.mjs";
import { LAS_MIRROR_PREFIX, getLasDrawdownContext, getLasMirror, postPortalSanction } from "../controllers/customer-portal-las-forms.controller.mjs";
import { V1_PREFIX, getAgreementApi, postAgreementEvent } from "../controllers/portal-agreements-v1.controller.mjs";
import { getAgreementNotice, postAgreementNoticeResend } from "../controllers/agreement-notice.controller.mjs";
import { getSanctionPipeline, postSanctionPipelineRun } from "../controllers/sanction-pipeline.controller.mjs";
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
  // The applications the maker has sent to the checker, kept by LAS (sent-to-checker.controller.mjs).
  { method: "GET", path: "/api/sent-to-checker", handler: getSentToChecker },
  { method: "POST", path: "/api/sent-to-checker", handler: postSentToChecker },
  // The standard layout all tables open with; the POST is admin only (table-layouts.controller.mjs).
  { method: "GET", path: "/api/table-layouts/standard", handler: getStandardTableLayout },
  { method: "POST", path: "/api/table-layouts/standard", handler: saveStandardTableLayout },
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
  { method: "POST", path: "/api/portal/edit", handler: postPortalEdit },
  { method: "GET", path: "/api/portal/sap-customer", handler: getPortalSapCustomer },
  { method: "POST", path: "/api/portal/sap-customer", handler: postPortalSapCustomer },
  // Which applications customers made on the portal, with what they wrote (the maker's Portal badge
  // and the application view; integrations/portal-loan-applications.mjs), and the portal's customer
  // change requests (maker, then checker).
  { method: "GET", path: "/api/portal/loan-origins", handler: getPortalLoanOrigins },
  { method: "POST", path: "/api/portal/loan-pushback", handler: postPortalLoanPushback },
  { method: "GET", path: "/api/portal/change-requests", handler: getPortalChangeRequests },
  { method: "GET", path: "/api/portal/change-request", handler: getPortalChangeRequest },
  { method: "POST", path: "/api/portal/change-action", handler: postPortalChangeAction },
  // The portal's key for the frontend's SAP routes (portal-sync.mjs): the Notification Center's
  // copy of each customer e-mail.
  { method: "POST", path: "/api/svc/portal-notify", handler: postServicePortalNotify },
  { method: "POST", path: "/api/svc/agreement-sent", handler: postServiceAgreementSent },
  // A portal customer's own loan journey and documents, for the portal's "My loans" page
  // (controllers/customer-portal.controller.mjs): read only, scoped to that customer.
  { method: "GET", path: "/api/customer-portal/journey", handler: getCustomerJourney, portalKey: true },
  { method: "GET", path: "/api/customer-portal/pan-check", handler: getPanCheck, portalKey: true },
  { method: "GET", path: "/api/customer-portal/finance", handler: getCustomerFinance, portalKey: true },
  { method: "GET", path: "/api/customer-portal/invoices", handler: getCustomerInvoices, portalKey: true },
  { method: "GET", prefix: "/api/customer-portal/documents/", handler: getCustomerDocument, portalKey: true },
  // A customer's loan application: a T001 row (Status 01) in the maker's queue, and their own list
  // (human, 2026-11-16; integrations/portal-loan-applications.mjs). The POST is the portal's only SAP write.
  { method: "POST", path: "/api/customer-portal/loan-applications", handler: postCustomerLoanApplication, portalKey: true },
  { method: "GET", path: "/api/customer-portal/loan-applications", handler: getCustomerLoanApplications, portalKey: true },
  // The customer's correction of an application LAS returned to them (Pushback to Customer; integrations/portal-loan-pushback.mjs).
  { method: "PUT", prefix: LOAN_APPLICATION_PREFIX, handler: putCustomerLoanApplication, portalKey: true },
  // The customer's own KYC / onboarding documents held in SAP DMS (T017 links to their T009 request):
  // read only, scoped to that customer (controllers/customer-portal-documents.controller.mjs).
  { method: "GET", path: "/api/customer-portal/kyc-documents", handler: getPortalCustomerDocuments, portalKey: true },
  { method: "GET", path: "/api/customer-portal/kyc-documents/content", handler: getPortalCustomerDocumentContent, portalKey: true },
  // A customer's drawdown requests (human, 2026-11-16; integrations/portal-drawdowns.mjs): LAS's own
  // drawdownRequest, Customer → maker → checker; the writes are LasDrawdown rows only.
  { method: "GET", path: "/api/customer-portal/drawdowns/options", handler: getPortalDrawdownOptions, portalKey: true },
  { method: "GET", path: "/api/customer-portal/drawdowns", handler: getPortalDrawdowns, portalKey: true },
  { method: "POST", path: "/api/customer-portal/drawdowns", handler: postPortalDrawdown, portalKey: true },
  { method: "PUT", prefix: DRAWDOWN_PREFIX, handler: putPortalDrawdown, portalKey: true },
  // The portal pushes an application's documents here; they wait for the checker's Approve (portal-document-store.mjs).
  { method: "PUT", prefix: PORTAL_APPLICATION_PREFIX, handler: putPortalApplicationDocuments, portalKey: true },
  // A customer's refund requests (2026-11-20; integrations/portal-refunds.mjs): the customer asks, the maker (POST
  // /api/portal/refund-action) forwards it to the existing checker approval or declines it. Amounts in rupees.
  { method: "GET", path: "/api/customer-portal/refund-options", handler: getPortalRefundOptions, portalKey: true },
  { method: "GET", path: "/api/customer-portal/refund-requests", handler: getPortalRefundRequests, portalKey: true },
  { method: "POST", path: "/api/customer-portal/refund-requests", handler: postPortalRefundRequest, portalKey: true },
  // A customer's Loan Closure requests (2026-11-23; integrations/portal-closures.mjs): the customer asks, the maker runs LAS's own Initiate
  // Closure (or declines it), the checker approves it as ever. Status is read from SAP's closure row.
  { method: "GET", path: "/api/customer-portal/closure-options", handler: getPortalClosureOptions, portalKey: true },
  { method: "GET", path: "/api/customer-portal/closure-requests", handler: getPortalClosureRequests, portalKey: true },
  { method: "POST", path: "/api/customer-portal/closure-requests", handler: postPortalClosureRequest, portalKey: true },
  // A customer missing Demat / Bank details asks LAS to add them (2026-11-21; integrations/portal-details-requests.mjs): the portal
  // only STORES the request (its key never writes T009); the maker applies or declines it (POST /api/portal/details-request-action).
  { method: "GET", path: "/api/customer-portal/readiness", handler: getPortalReadiness, portalKey: true },
  { method: "POST", path: "/api/customer-portal/details-update-requests", handler: postPortalDetailsRequest, portalKey: true },
  // LAS's own New loan application and New drawdown forms, run by the portal (human, 2026-11-16;
  // controllers/customer-portal-las-forms.controller.mjs): the read APIs those forms call, this customer's
  // drawdown workspace, and the application through LAS's proposalCreate (Customer → maker → checker).
  { method: "GET", prefix: LAS_MIRROR_PREFIX, handler: getLasMirror, portalKey: true },
  { method: "GET", path: "/api/customer-portal/las-drawdown-context", handler: getLasDrawdownContext, portalKey: true },
  { method: "POST", path: "/api/customer-portal/sanctions", handler: postPortalSanction, portalKey: true },
  // Agreement signing, contract v2 (human, 2026-11-18; controllers/portal-agreements-v1.controller.mjs): the portal reads the
  // customer's agreements and their PDFs from LAS Central and posts the signed agreement and renewal events,
  // with X-Integration-Key. The POST writes only that application's T001 row, its T015 rows and DMS uploads (app.mjs).
  { method: "GET", prefix: `${V1_PREFIX}/customers/`, handler: getAgreementApi, integrationKey: true },
  { method: "POST", path: `${V1_PREFIX}/agreement-events`, handler: postAgreementEvent, integrationKey: true },
  // The agreement stage's job: its last run, and an admin's Run now (integrations/sanction-pipeline.mjs).
  { method: "GET", path: "/api/agreement-notice", handler: getAgreementNotice },
  { method: "POST", path: "/api/agreement-notice/resend", handler: postAgreementNoticeResend },
  { method: "GET", path: "/api/sanction-pipeline", handler: getSanctionPipeline },
  { method: "POST", path: "/api/sanction-pipeline/run", handler: postSanctionPipelineRun },
  // The portal drawdowns' workflow for LAS's screens and the checker's guard, and the maker's actions on them.
  { method: "GET", path: "/api/portal/drawdown-origins", handler: getPortalDrawdownOrigins },
  { method: "POST", path: "/api/portal/drawdown-action", handler: postPortalDrawdownAction },
  // The customers' Loan Closure requests for the Loan Closure page, and the maker's decline of one.
  { method: "GET", path: "/api/portal/closure-requests", handler: getMakerPortalClosures },
  { method: "POST", path: "/api/portal/closure-action", handler: postPortalClosureAction },
  // The maker's forward / decline of a customer's refund request from the portal.
  { method: "POST", path: "/api/portal/refund-action", handler: postPortalRefundAction },
  // The maker's view of customers' Demat / Bank details update requests, and their apply / decline.
  { method: "GET", path: "/api/portal/details-requests", handler: getPortalDetailsRequests },
  { method: "POST", path: "/api/portal/details-request-action", handler: postPortalDetailsRequestAction },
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
