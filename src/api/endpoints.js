/*
 * Every call the frontend makes to the server, by name. Pages and forms use these rather
 * than building URLs, so the API surface is readable in one file (server/routes/index.mjs
 * is its other half).
 */
import { keepSessionToken, request, requestFile, requestLookup } from "./client.js";

/* The pick lists' reuse in this tab (client.js requestLookup); the server keeps its own copy too. */
const MIN = 60 * 1000;

// Session
export const getHealth = () => request("/health");
/* Whether SAP (behind the VPN) can be reached: { reachable, reason } (server/integrations/sap/connection.mjs). */
export const getSapConnection = () => request("/sap/connection");
/* The SAP URL master (addresses the server calls): its status and rows; reloadUrlConfig re-reads SAP (admin only). */
export const getUrlConfig = () => request("/sap/url-config");
export const reloadUrlConfig = () => request("/sap/url-config/reload", {});
/* An admin changes one address in SAP: { table: "urlm" | "eapi", group, key, url }. */
export const saveUrlAddress = (body) => request("/sap/url-config/save", body);

/* A reload re-reads the user's roles; when they changed the server sends a fresh token (same expiry) to keep. */
export const getCurrentUser = () =>
  request("/me").then((r) => {
    if (r?.token) keepSessionToken(r.token);
    return r;
  });
export const signIn = (username, password) =>
  request("/login", { username, password }).then((r) => {
    keepSessionToken(r?.token);
    return r;
  });
/* The signed-in user's own profile and password, and the forgot-password flow (server/controllers/profile.controller.mjs). */
export const getProfile = () => request("/me/profile", undefined, { fresh: true });
export const changePassword = (currentPassword, newPassword) => request("/me/password", { currentPassword, newPassword });
/* Is this the user's current password? Read only: the new-password fields open on yes. */
export const checkCurrentPassword = (currentPassword) => request("/me/password/check", { currentPassword });
export const forgotPassword = (username) => request("/password/forgot", { username });
export const resetPassword = (verificationId, code, newPassword) => request("/password/reset", { verificationId, code, newPassword });
export const signOut = () => request("/logout", {}).finally(() => keepSessionToken(""));

// Workspace
export const getWorkspace = () => request("/state");
export const getScenario = (shock) => request(`/scenario?shock=${shock}`);
export const getSanctions = (workspace) => workspace?.sanctions
  ? Promise.resolve(workspace.sanctions)
  : request("/sanctions");
// A sanction's collateral for TPI (by its SAP key): the body, read only ({ body, sanctionNoOmitted, sources }).
export const getTpiCollateral = ({ companyCode, srNo }) => request(`/tpi/collateral?${new URLSearchParams({ companyCode, srNo })}`, undefined, { fresh: true });
// Collateral pledging in TPI (server/controllers/pledging.controller.mjs): TPI's list read now
// (Refresh; the records come with the workspace), the body Initiate Pledging would send, and
// Initiate Pledging ({ initiated, confirmed, message, warning? }).
export const refreshPledging = () => request("/pledging?fresh=1", undefined, { fresh: true });
export const getPledgingPreview = ({ companyCode, srNo }) => request(`/pledging/preview?${new URLSearchParams({ companyCode, srNo })}`, undefined, { fresh: true });
export const initiatePledging = ({ companyCode, srNo }) => request("/pledging/initiate", { companyCode, srNo });
// SAP pick lists for the loan application (ZFS_LAS_SANC_2026_SRV).
export const getCompanyCodes = () => requestLookup("/sap/company-codes", 30 * MIN);
export const getBusinessPartners = () => requestLookup("/sap/business-partners", 5 * MIN);
// Collateral master maintenance (ZFS_SD_TRMSECCLASS); writes go through runCommand.
export const getProductTypes = () => requestLookup("/sap/product-types", 30 * MIN);
export const getSanctionCollateralTypes = () => requestLookup("/sap/sanction-collateral-types", 30 * MIN);
export const getDrawdownProductTypes = () => request("/sap/drawdown-product-types");
export const getDrawdowns = () => request("/sap/drawdowns");
// A drawdown's TRM deal as FTR_DISPLAY shows it, for the Drawdown No pop-up.
export const getTrmDeal = ({ companyCode, deal }) => request(`/sap/trm-deal?${new URLSearchParams({ companyCode, deal })}`);
// A sanction's TRM facility, for the Facility No / Sanction No pop-up.
export const getTrmFacility = ({ companyCode, facility }) => request(`/sap/trm-facility?${new URLSearchParams({ companyCode, facility })}`);
export const getFeeFlowTypes = () => request("/sap/fee-flow-types");
export const getCollateralMaster = () => requestLookup("/sap/collateral-master", 2 * MIN);
/* After sign-in, the sanction form's lists are read in the background, so the form opens at once.
   A failure is quiet here: the form reads again, and says why, when it opens. */
export const prefetchLookups = () =>
  Promise.allSettled([getCompanyCodes(), getBusinessPartners(), getSanctionCollateralTypes(), getCollateralMaster()]);
// FSDB market prices of securities by ISIN, a collateral line's per-unit value: one
// ({ isin, symbol, name, price, time, timeIst, valuationDate, source }, 404 when FSDB has
// none), or several with Refresh rates ({ rates, unavailable: [{ isin, error }] }).
// Collateral shortfall monitoring (server/controllers/collateral-monitoring.controller.mjs): the
// events and runs the daily run keeps, and Run now (checker only).
export const getCollateralMonitoring = () => request("/collateral-monitoring", undefined, { fresh: true });
export const runCollateralMonitoring = () => request("/collateral-monitoring/run", {});
// Limit Monitoring's valuation now (read only; the server keeps it 60 s, fresh reads again):
// { date, valuedAt, loans: [{ loanKey, …, previous, updated }], errors }.
// Limit monitoring's end-of-day alerts (server/controllers/limit-monitoring.controller.mjs).
export const getLimitMonitoringEod = () => request("/limit-monitoring/eod", undefined, { fresh: true });
export const runLimitMonitoringEod = () => request("/limit-monitoring/eod/run", {});
/* The Limit Monitoring Report was run: today's alerts, once per facility per day. */
/* The report's alerts: the facilities below their sanctioned amount and their customers' e-mails,
   as this tab read them from SAP; the backend only sends the e-mails (human, 2026-11-16). */
export const limitReportRun = (payload) => request("/limit-monitoring/report-run", payload);
// `date`: the Limit Monitoring Report as of that day (YYYY-MM-DD); today's when none.
export const getLiveCollateralValuation = ({ fresh = false, date = "" } = {}) => {
  const q = new URLSearchParams([...(fresh ? [["fresh", "1"]] : []), ...(date ? [["date", date]] : [])]).toString();
  return request(`/collateral-monitoring/live${q ? `?${q}` : ""}`, undefined, { fresh: true });
};
export const getFsdbRate = (isin) => request(`/fsdb/rate?${new URLSearchParams({ isin })}`, undefined, { fresh: true });
// `date`: the prices as of that day (a sanction's start date), else today's.
export const getFsdbRates = (isins, { refresh = false, date = "" } = {}) =>
  request(`/fsdb/rates?${new URLSearchParams([...isins.map((i) => ["isin", i]), ...(refresh ? [["refresh", "1"]] : []), ...(date ? [["date", date]] : [])])}`, undefined, { fresh: true });
/* FSDB's exchange tickers of up to 100 ISINs: { tickers: [{ isin, symbol, exchange }] }. */
export const getFsdbTickers = (isins) => request(`/fsdb/tickers?${new URLSearchParams(isins.map((i) => ["isin", i]))}`);
// Request customer account (Customer onboarding → New customer); Send request saves it in SAP.
const VENDOR = "/vendor-request";
export const sendEmailVerification = (email) =>
  request(`${VENDOR}/email-verification/send`, { email });
export const verifyEmailOtp = (verificationId, otp) =>
  request(`${VENDOR}/email-verification/verify-otp`, { verification_id: verificationId, otp });
export const getEmailVerificationStatus = (verificationId) =>
  request(`${VENDOR}/email-verification/status?id=${encodeURIComponent(verificationId)}`);
// WhatsApp phone verification: the Customer Onboarding portal's, relayed by LAS's server.
export const sendPhoneVerification = (phone) =>
  request(`${VENDOR}/phone-verification/send`, { phone });
export const verifyPhoneOtp = (verificationId, otp) =>
  request(`${VENDOR}/phone-verification/verify-otp`, { verification_id: verificationId, otp });
export const getPhoneVerificationStatus = (verificationId) =>
  request(`${VENDOR}/phone-verification/status?id=${encodeURIComponent(verificationId)}`);
/* A PAN, GSTIN or Aadhaar number checked by the verification service: { verified, message, fill, hidden, masked }.
   UDYAM and BANK answer { verified, message } only; `context` is the form's other values the server compares with the record. */
export const verifyIdentity = (type, value, context) =>
  request("/verification", { type, value, ...(context && { context }) });
export const lookupPincode = (pin) => request(`${VENDOR}/pincode?pin=${encodeURIComponent(pin)}`);
export const submitVendorRequest = (payload) => request(`${VENDOR}/submit`, payload);
// A customer request's supporting documents: SAP's document types (DMS category C67), the
// request's files (SAP DMS, linked in ZFS_LAS_WEB_T017), and a maker's upload / replace /
// remove, one file per call ({ requestId, docType | docNumber, fileName, size, content }).
// A customer request's key individuals (the partners, directors, co-parceners or trustees), from SAP: { keyIndividuals }.
export const getKeyIndividuals = (requestId) => request(`/key-individuals?${new URLSearchParams({ requestId })}`, undefined, { fresh: true });
const DOCS = "/customer-documents";
export const getCustomerDocumentTypes = () => request(`${DOCS}/types`);
// What a customer provided at onboarding, every request of theirs (the Sanction Dossier): { types, documents }.
export const getPartnerDocuments = (partner) => request(`${DOCS}/of-partner?${new URLSearchParams({ partner })}`, undefined, { fresh: true });
// The documents asked of this customer by what it legally is, grouped by holder, with what is held and missing: { checklist, records }.
export const getCustomerDocumentChecklist = (requestId) => request(`${DOCS}/checklist?${new URLSearchParams({ requestId })}`, undefined, { fresh: true });
export const getCustomerDocuments = (requestId) => request(`${DOCS}?${new URLSearchParams({ requestId })}`, undefined, { fresh: true });
export const uploadCustomerDocument = (payload) => request(`${DOCS}/upload`, payload);
export const replaceCustomerDocument = (payload) => request(`${DOCS}/replace`, payload);
export const removeCustomerDocument = (requestId, docNumber) => request(`${DOCS}/remove`, { requestId, docNumber });
/* The file as a Blob; disposition "inline" (View) or "attachment" (Download). */
export const getCustomerDocumentFile = (requestId, docNumber, disposition) =>
  requestFile(`${DOCS}/content?${new URLSearchParams({ requestId, docNumber, disposition })}`);
// A sanction's Dossier and loan agreement (ZFS_LAS_WEB_T015 + SAP DMS), and the agreement job's last
// run and an admin's Run now (src/utils/sanctionAgreement.js).
export const getSanctionDocuments = (companyCode, srNo) => request(`/sanction-documents?${new URLSearchParams({ companyCode, srNo })}`, undefined, { fresh: true });
export const getSanctionDocumentFile = (companyCode, srNo, docNumber, disposition) =>
  requestFile(`/sanction-documents/content?${new URLSearchParams({ companyCode, srNo, docNumber, disposition })}`);
export const getSanctionPipeline = () => request("/sanction-pipeline", undefined, { fresh: true });
// What the portal was told about an agreement (the "agreement sent" notice) and any renewal request; Send again.
export const getAgreementNotice = (agreementId) => request(`/agreement-notice?${new URLSearchParams({ agreementId })}`, undefined, { fresh: true });
export const resendAgreementNotice = (agreementId) => request("/agreement-notice/resend", { agreementId });
export const runSanctionPipeline = () => request("/sanction-pipeline/run", {});
// The open dues (T008) of a company code up to a key date, for the allocation waterfall.
export const getAllocationBook = (companyCode) => request(`/sap/allocation-book?${new URLSearchParams({ companyCode })}`);
// The Invoicing screen: the Invoice Report of a company code and due date range, and Post
// to Finance (TBB1) for one deal up to a due date, a test run unless testRun is false.
export const getInvoiceReport = ({ companyCode, dueFrom, dueTo }, options) =>
  request(`/sap/invoice-report?${new URLSearchParams({ companyCode, dueFrom, dueTo })}`, undefined, options);
export const postInvoice = ({ companyCode, deal, dueDate, flowIds, testRun = true }) =>
  request("/sap/invoice-posting", { companyCode, deal, dueDate, flowIds, testRun });
// A customer's name, address and GSTIN (API_BUSINESS_PARTNER), for its invoice PDF.
// identity: also its PAN, Aadhaar, Udyam and demat numbers, masked (the Sanction Dossier).
export const getCustomerDetails = (partner, { identity = false } = {}) =>
  request(`/sap/customer-details?${new URLSearchParams({ partner, ...(identity && { identity: "1" }) })}`);
// One TRM product type's name (ZFS_SD_TRMMASTER), for the Sanction Memo.
export const getProductType = (code) => request(`/sap/product-type?${new URLSearchParams({ code })}`);
// Reports & audit: the DPD / Ageing Report (key date required; ranges optional).
// The Statement of Account of a sanctioned facility over a period (Reports & audit).
export const getAccountStatement = ({ sanction, from, to }) =>
  request(`/reports/statement?${new URLSearchParams({ sanction, from, to })}`);
export const getDpdReport = ({ keyDate, customer = "", disbursement = "", testRun = true }) =>
  request(`/reports/dpd?${new URLSearchParams({ keyDate, customer, disbursement, testRun: String(testRun) })}`);
// Postings to SAP (checker only), each a test run unless testRun is false: a TRM deal's
// flows (TreasuryFlow), TBB1 for one deal (PostFlows), an FI journal entry (JournalEntry).
export const getDealPenal = ({ companyCode, deal }) =>
  request(`/sap/penal-charges?${new URLSearchParams({ companyCode, deal })}`);
export const postDealPenal = ({ companyCode, deal, testRun = true }) => request("/sap/penal-posting", { companyCode, deal, testRun });
export const getTreasuryFlows = ({ companyCode, deal }) =>
  request(`/sap/treasury-flows?${new URLSearchParams({ companyCode, deal })}`);
export const postTreasuryFlows = ({ companyCode, deal, dueDate = "", postingDate = "", documentDate = "", testRun = true }) =>
  request("/sap/flow-posting", { companyCode, deal, dueDate, postingDate, documentDate, testRun });
export const postJournalEntry = ({ testRun = true, ...entry }) => request("/sap/journal-entry", { ...entry, testRun });
// A company code's disbursements, dues (T008), receipts with excess (T007) and pending
// requests, for the Prepayment screen.
// Refunds (human, 2026-11-17): the maker's request, the checker's approval (SAP refund + e-mail) or rejection.
export const getRefundRequests = (companyCode) => request(`/refund-requests?${new URLSearchParams({ companyCode })}`, undefined, { fresh: true });
export const requestRefund = (payload) => request("/refund-requests", payload);
export const claimRefund = (id) => request("/refund-requests/claim", { id });
export const finishRefund = (payload) => request("/refund-requests/finish", payload);
export const rejectRefund = (id, remarks) => request("/refund-requests/reject", { id, remarks });
// A customer's refund request from the portal (server/integrations/portal-refunds.mjs): the maker's forward to the checker or decline (a remark).
export const actOnPortalRefund = (id, { action, remark }) => request("/portal/refund-action", { id, action, remark });
// One FI document with its lines, as SAP holds it (sap-posting.controller.mjs getJournalEntry).
export const getJournalEntry = ({ companyCode, document, fiscalYear }) =>
  request(`/sap/journal-entry?${new URLSearchParams({ companyCode, document, fiscalYear })}`, undefined, { fresh: true });
export const refundReceipt = (payload) => request("/sap/receipt-refund", payload);
// Sale of Securities (sale-request.controller.mjs): SAP's request, TPI's change of account holder.
export const getSaleRequests = (companyCode) => request(`/sap/sale-requests?${new URLSearchParams({ companyCode })}`, undefined, { fresh: true });
export const raiseSale = (sale) => request("/sap/sale-request", { sale });
export const approveSale = (payload) => request("/sap/sale-request/approve", payload);
export const rejectSale = (payload) => request("/sap/sale-request/reject", payload);
export const syncSales = (companyCode) => request("/sap/sale-request/sync", { companyCode });
export const settleSale = (payload) => request("/sap/sale-request/settle", payload);
// The Collateral Sale, after the ownership transfer (maker initiates, checker approves, TPI sells).
export const initiateSale = (payload) => request("/sap/sale-request/initiate-sale", payload);
export const approveSaleOrder = (payload) => request("/sap/sale-request/approve-sale", payload);
export const rejectSaleOrder = (payload) => request("/sap/sale-request/reject-sale", payload);
// TPI's change-of-account-holder requests (backend: TPI's database), for Collateral pledging's Transfer column.
export const getTpiTransfers = (companyCode = "") => request(`/svc/tpi-transfer?${new URLSearchParams({ companyCode })}`, undefined, { fresh: true });
// includeFuture: the Refund page also lists approved receipts dated after asOf; the Prepayment page does not.
export const getPrepaymentBook = (companyCode, asOf, { includeFuture = false } = {}) =>
  request(`/sap/prepayment-book?${new URLSearchParams({ companyCode, ...(asOf && { asOf }), ...(includeFuture && { includeFuture: "1" }) })}`);
// Loan Closure: what the facility owes and the customer holds on it (server/controllers/closure.controller.mjs).
export const getClosureCheck = (id) => request(`/closure/check?${new URLSearchParams({ id })}`);
// The customers' Loan Closure requests from the portal (server/integrations/portal-closures.mjs): the maker's and checker's list, and the maker's decline (a remark).
export const getPortalClosureRequests = () => request("/portal/closure-requests", undefined, { fresh: true });
export const actOnPortalClosure = (id, { action, remark }) => request("/portal/closure-action", { id, action, remark });
// The facilities ready for closure on a Key Date (the Loan Closure page): matured, nothing outstanding.
export const getClosureReady = (keyDate) => request(`/closure/ready?${new URLSearchParams({ keyDate })}`, undefined, { fresh: true });
// The Payment Monitor (after ZFS_DEMO_R010): the drawdown deals' disbursement flows, To be posted
// and Posted, and the checker's Initiate payment for one flow (a real payment run in SAP).
export const getPaymentMonitor = (companyCode) =>
  request(`/sap/payment-monitor?${new URLSearchParams({ companyCode })}`, undefined, { fresh: true });
// One transaction's selected flows (their PositionGuids), paid in turn as the payment monitor app does.
export const initiatePayment = (ids) => request("/sap/payment-monitor/initiate", { ids });
export const runCommand = (action, payload) =>
  request("/command", { action, payload });

// What an approved prepayment posted on the TRM deal (its 1108 MainFlows and the dues they prepaid).
export const getPrepaymentPosting = (companyCode, prepaymentNo) =>
  request(`/sap/prepayment-posting?${new URLSearchParams({ companyCode, prepaymentNo })}`);

// Applications from the Customer Onboarding portal (server/integrations/portal.mjs): the
// maker's and the checker's queues, one application, a document's file, the reasons a field
// can be returned for, and an action (the server adds the signed-in user as `by`).
export const getPortalApplications = (queue) => request(`/portal/applications?${new URLSearchParams({ queue })}`);
export const getPortalApplication = (id) => request(`/portal/application?${new URLSearchParams({ id })}`);
export const getPortalDocument = (id, docId) =>
  requestFile(`/portal/document?${new URLSearchParams({ id, doc_id: docId })}`);
export const getPortalReturnReasons = () => request("/portal/return-reasons");
export const actOnPortalApplication = (id, { role, action, remark, items, to }) =>
  request("/portal/action", { id, role, action, remark, items, to });
// The maker fills in the empty fields of the application (2026-11-18); the portal refuses any field the customer filled in or that is verified.
export const editPortalApplication = (id, values) => request("/portal/edit", { id, values });
// The application's SAP customer: found by its portal id, or created for an approved one.
export const getPortalSapCustomer = (id) => request(`/portal/sap-customer?${new URLSearchParams({ id })}`);
export const createPortalSapCustomer = (id) => request("/portal/sap-customer", { id });

// Applications customers made on the Customer Onboarding portal (SAP rows in the maker's queue): where
// each came from and what the customer wrote, { origins: { "<companyCode>/<SrNo>": origin } }
// (server/integrations/portal-loan-applications.mjs).
export const getPortalLoanOrigins = () => request("/portal/loan-origins");
/* Every pushback of one record, from SAP's return tables (server/controllers/pushback.controller.mjs). `type`: LOAN_APP, DRAWDOWN, RECEIPT, ... */
export const getPushbackHistory = (type, key) => request(`/pushback-history?type=${encodeURIComponent(type)}&key=${encodeURIComponent(key)}`);
// The maker's or the checker's Pushback to Customer on one of them: { id, remarks, items: [{ field_key, remark }] }; answered once the portal confirms.
export const pushbackToCustomer = (id, { remarks, items }) => request("/portal/loan-pushback", { id, remarks, items });
// Changes customers request on the portal to their saved details: the list (queue "maker",
// "checker" or "all"), one with its old / requested / current values, and an action by role
// (maker: forward | return | reject; checker: approve | return | reject; a remark for return and reject).
export const getPortalChangeRequests = (queue) => request(`/portal/change-requests?${new URLSearchParams({ queue })}`);
export const getPortalChangeRequest = (id) => request(`/portal/change-request?${new URLSearchParams({ id })}`);
export const actOnPortalChangeRequest = (id, { role, action, remark }) => request("/portal/change-action", { id, role, action, remark });
// Drawdowns customers requested on the portal (server/integrations/portal-drawdowns.mjs): each one's
// workflow { drawdowns: { "<companyCode>/<SrNo>": { stage, round, history, ... } } }, and the maker's
// action on one still with them (forward | return | reject; a remark for return and reject).
export const getPortalDrawdownOrigins = () => request("/portal/drawdown-origins");
// `fees` (forward only): the maker's Fee/Charges for the drawdown, as FeeCharges serializes them (none is fine).
export const actOnPortalDrawdown = (id, { action, remark, fees, rate, interestCalc }) =>
  request("/portal/drawdown-action", { id, action, remark, ...(fees && { fees }), ...(rate != null && { rate }), ...(interestCalc && { interestCalc }) });

// A customer's Demat / Bank details before a sanction or a drawdown (server/integrations/customer-readiness.mjs):
// what its T009 record leaves empty, and the maker's update of it.
export const getCustomerReadiness = (partner, kind) => request(`/customers/readiness?${new URLSearchParams({ partner, kind })}`, undefined, { fresh: true });
export const completeCustomerDetails = (partner, kind, values) => request("/customers/complete-details", { partner, kind, values });
// The sanction or drawdown is held for the customer's missing details: the portal is asked for them (once a day).
export const askCustomerForDetails = (partner, kind) => request("/customers/details-needed", { partner, kind });

// Demat / Bank details customers asked LAS to add to their record from the portal (server/integrations/portal-details-requests.mjs):
// the list (status Requested | Applied | Declined | all) and the maker apply / decline (a remark for decline).
export const getPortalDetailsRequests = (status = "all") => request(`/portal/details-requests?${new URLSearchParams({ status })}`, undefined, { fresh: true });
export const actOnPortalDetailsRequest = (id, { action, remark }) => request("/portal/details-request-action", { id, action, remark });
