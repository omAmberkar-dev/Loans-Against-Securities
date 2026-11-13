/*
 * Which API routes call SAP (routes/sap-routes.mjs has their handlers), as "METHOD /path": the
 * frontend runs these itself (src/api/client.js → src/local-api/router.js) and checks this short
 * list first, so the SAP code is loaded only when a SAP route is called.
 */
export const SAP_ROUTE_KEYS = new Set([
  "GET /api/state",
  "GET /api/scenario",
  "GET /api/sanctions",
  "GET /api/tpi/collateral",
  "GET /api/pledging/preview",
  "POST /api/pledging/initiate",
  "GET /api/reports/dpd",
  "GET /api/sap/connection",
  "GET /api/sap/company-codes",
  "GET /api/sap/business-partners",
  "GET /api/sap/product-types",
  "GET /api/sap/sanction-collateral-types",
  "GET /api/sap/drawdown-product-types",
  "GET /api/sap/drawdowns",
  "GET /api/sap/trm-deal",
  "GET /api/sap/trm-facility",
  "GET /api/sap/fee-flow-types",
  "GET /api/sap/collateral-master",
  "GET /api/customer-documents/types",
  "GET /api/customer-documents",
  "GET /api/customer-documents/content",
  "POST /api/customer-documents/upload",
  "POST /api/customer-documents/replace",
  "POST /api/customer-documents/remove",
  "GET /api/sap/allocation-book",
  "GET /api/sap/invoice-report",
  "POST /api/sap/invoice-posting",
  "GET /api/sap/customer-details",
  "GET /api/sap/product-type",
  "GET /api/sap/treasury-flows",
  "POST /api/sap/flow-posting",
  "POST /api/sap/journal-entry",
  "GET /api/sap/prepayment-book",
  "GET /api/sap/prepayment-posting",
  "POST /api/command",
  "GET /api/collateral-monitoring/live",
]);
export const isSapRoute = (method, pathname) => SAP_ROUTE_KEYS.has(`${method} ${pathname}`);
