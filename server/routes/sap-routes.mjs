/*
 * The API routes that call SAP (human, 2026-11-13: "FE is the only thing that should ever call SAP
 * but only via the 3001. BE should only be responsible for the non SAP calls").
 *
 * The frontend runs these itself, in the browser, as plain function calls (src/local-api/router.js):
 * the same handlers, their SAP calls going from the tab straight to the SAP local relay. The LAS
 * backend refuses them in relay mode (routes/index.mjs); it mounts them only with SAP_TRANSPORT
 * unset ("server": straight to SAP, as the tests' fake SAP gateway and a server on the VPN use).
 *
 * Each handler's non-SAP parts go to the backend as calls of their own: the e-mails, TPI's pledging
 * and the shared notification service (routes/index.mjs /api/svc/*).
 */
import {
  getSaleRequests,
  postSaleApprove,
  postSaleApproveOrder,
  postSaleInitiate,
  postSaleReject,
  postSaleRejectOrder,
  postSaleRequest,
  postSaleSettle,
  postSaleSync,
} from "../controllers/sale-request.controller.mjs";
import { postReceiptRefund } from "../controllers/receipt-refund.controller.mjs";
import { runCommand } from "../controllers/command.controller.mjs";
import { sapConnectionStatus } from "../controllers/health.controller.mjs";
import { getSanctions } from "../controllers/sanction.controller.mjs";
import { getPushbackHistory } from "../controllers/pushback.controller.mjs";
import { getTpiCollateral } from "../controllers/tpi-collateral.controller.mjs";
import { getPledgingPreview, postPledgingInitiate } from "../controllers/pledging.controller.mjs";
import { getDpdReport } from "../controllers/report.controller.mjs";
import { getAccountStatement } from "../controllers/account-statement.controller.mjs";
import { getDealPenal, getInvoiceReport, getTreasuryFlows, postInvoice, postPenal, getJournalEntry, postJournalEntryRequest, postTreasuryFlows } from "../controllers/sap-posting.controller.mjs";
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
import { getCustomerReadiness, postCompleteCustomerDetails, postCustomerDetailsNeeded } from "../controllers/customer-readiness.controller.mjs";
import {
  getCustomerDocumentChecklist,
  getCustomerDocumentContent,
  getCustomerDocumentTypes,
  getCustomerDocuments,
  getPartnerDocuments,
  postCustomerDocumentRemove,
  postCustomerDocumentReplace,
  postCustomerDocumentUpload,
} from "../controllers/customer-document.controller.mjs";
import { getKeyIndividuals } from "../controllers/key-individuals.controller.mjs";
import { getScenario, getState } from "../controllers/workspace.controller.mjs";
import { getSanctionDocumentContent, getSanctionDocuments } from "../controllers/sanction-document.controller.mjs";
import { getClosureCheck, getClosureReady } from "../controllers/closure.controller.mjs";
import { getPaymentMonitor, postInitiatePayment } from "../controllers/payment-monitor.controller.mjs";
import { getLiveValuation } from "../controllers/collateral-live.controller.mjs";
import { submitVendorRequest } from "../controllers/vendor-submit.controller.mjs";

export const sapRoutes = [
  { method: "GET", path: "/api/state", handler: getState },
  { method: "GET", path: "/api/scenario", handler: getScenario },
  { method: "GET", path: "/api/sanctions", handler: getSanctions },
  // Every pushback of one record, from SAP's return tables (pushback.controller.mjs).
  { method: "GET", path: "/api/pushback-history", handler: getPushbackHistory },
  // A sanction's collateral as TPI receives it (tpi-collateral.controller.mjs): the body, read only.
  { method: "GET", path: "/api/tpi/collateral", handler: getTpiCollateral },
  // The body Initiate Pledging would send, and Initiate Pledging (pledging.controller.mjs).
  { method: "GET", path: "/api/pledging/preview", handler: getPledgingPreview },
  { method: "POST", path: "/api/pledging/initiate", handler: postPledgingInitiate },
  // Reports & audit: DPD / Ageing report, generated read-only from SAP dues.
  { method: "GET", path: "/api/reports/dpd", handler: getDpdReport },
  // Reports & audit: the Statement of Account of a facility over a period (account-statement.controller.mjs).
  { method: "GET", path: "/api/reports/statement", handler: getAccountStatement },
  // Loan Closure: what a facility owes and the customer holds on it, read-only (closure.controller.mjs).
  { method: "GET", path: "/api/closure/check", handler: getClosureCheck },
  // The facilities ready for closure on a Key Date (the Loan Closure page).
  { method: "GET", path: "/api/closure/ready", handler: getClosureReady },
  // Whether SAP can be reached (the relay and the VPN): the screens' "VPN is down" banner.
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
  { method: "GET", path: "/api/sap/fee-flow-types", handler: getFeeFlowTypes },
  { method: "GET", path: "/api/sap/collateral-master", handler: getCollateralMaster },
  // A customer request's supporting documents: files in SAP DMS, linked in ZFS_LAS_WEB_T017
  // (customer-document.controller.mjs). Read by any signed-in user; changed by a maker only.
  // A customer request's key individuals (partners, directors, ...), read from SAP ZFS_LAS_WEB_T023.
  { method: "GET", path: "/api/key-individuals", handler: getKeyIndividuals },
  { method: "GET", path: "/api/customer-documents/types", handler: getCustomerDocumentTypes },
  { method: "GET", path: "/api/customer-documents", handler: getCustomerDocuments },
  { method: "GET", path: "/api/customer-documents/checklist", handler: getCustomerDocumentChecklist },
  { method: "GET", path: "/api/customer-documents/of-partner", handler: getPartnerDocuments },
  // A customer's Demat / Bank details before a sanction or a drawdown, and the maker's update of them in T009.
  { method: "GET", path: "/api/customers/readiness", handler: getCustomerReadiness },
  { method: "POST", path: "/api/customers/complete-details", handler: postCompleteCustomerDetails },
  { method: "POST", path: "/api/customers/details-needed", handler: postCustomerDetailsNeeded },
  { method: "GET", path: "/api/customer-documents/content", handler: getCustomerDocumentContent },
  { method: "POST", path: "/api/customer-documents/upload", handler: postCustomerDocumentUpload },
  { method: "POST", path: "/api/customer-documents/replace", handler: postCustomerDocumentReplace },
  { method: "POST", path: "/api/customer-documents/remove", handler: postCustomerDocumentRemove },
  // A sanction's Dossier and agreement (ZFS_LAS_WEB_T015 + DMS), read only (sanction-document.controller.mjs).
  { method: "GET", path: "/api/sanction-documents", handler: getSanctionDocuments },
  { method: "GET", path: "/api/sanction-documents/content", handler: getSanctionDocumentContent },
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
  { method: "GET", path: "/api/sap/penal-charges", handler: getDealPenal },
  { method: "POST", path: "/api/sap/penal-posting", handler: postPenal },
  { method: "POST", path: "/api/sap/flow-posting", handler: postTreasuryFlows },
  { method: "GET", path: "/api/sap/journal-entry", handler: getJournalEntry },
  { method: "POST", path: "/api/sap/journal-entry", handler: postJournalEntryRequest },
  { method: "GET", path: "/api/sap/prepayment-book", handler: getPrepaymentBook },
  { method: "GET", path: "/api/sap/prepayment-posting", handler: getPrepaymentPosting },
  // The Payment Monitor page (payment-monitor.controller.mjs, after ZFS_DEMO_R010): the drawdown
  // deals' disbursement flows To be posted / Posted (read only), and Initiate payment (checker only).
  { method: "GET", path: "/api/sap/payment-monitor", handler: getPaymentMonitor },
  { method: "POST", path: "/api/sap/payment-monitor/initiate", handler: postInitiatePayment },
  // Prepayment → Refund: a receipt's excess refunded, the customer e-mailed (human, 2026-11-17).
  { method: "POST", path: "/api/sap/receipt-refund", handler: postReceiptRefund },
  // Sale of Securities (sale-request.controller.mjs): SAP's request, TPI's change of account holder.
  { method: "GET", path: "/api/sap/sale-requests", handler: getSaleRequests },
  { method: "POST", path: "/api/sap/sale-request", handler: postSaleRequest },
  { method: "POST", path: "/api/sap/sale-request/approve", handler: postSaleApprove },
  { method: "POST", path: "/api/sap/sale-request/reject", handler: postSaleReject },
  { method: "POST", path: "/api/sap/sale-request/sync", handler: postSaleSync },
  { method: "POST", path: "/api/sap/sale-request/settle", handler: postSaleSettle },
  // The Collateral Sale, after the ownership transfer: maker initiates, checker approves (TPI sells).
  { method: "POST", path: "/api/sap/sale-request/initiate-sale", handler: postSaleInitiate },
  { method: "POST", path: "/api/sap/sale-request/approve-sale", handler: postSaleApproveOrder },
  { method: "POST", path: "/api/sap/sale-request/reject-sale", handler: postSaleRejectOrder },
  { method: "POST", path: "/api/command", handler: runCommand },
  // Limit Monitoring's valuation now: the loan book from SAP here, TPI and FSDB by the backend
  // (collateral-live.controller.mjs; human, 2026-11-13: "SAP call first via FE, then the other 2 via BE").
  { method: "GET", path: "/api/collateral-monitoring/live", handler: getLiveValuation },
  // Request customer account's Send request: saved in SAP (ZFS_LAS_WEB_T009) here; its email,
  // WhatsApp, PAN and Aadhaar checks and the checker's email by the backend (vendor-submit.controller.mjs).
  { method: "POST", path: "/api/vendor-request/submit", handler: submitVendorRequest },
];

export const findSapRoute = (method, pathname) => sapRoutes.find((r) => (r.method === "*" || r.method === method) && r.path === pathname);
