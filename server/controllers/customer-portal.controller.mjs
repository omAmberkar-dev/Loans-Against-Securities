/*
 * The customer journey API (human, 2026-10-28): the Customer Onboarding portal's backend reads
 * a signed-in customer's loans and documents from here, server to server, with its key in
 * X-Portal-Key (middleware/portal-key.mjs; no LAS session). Read only, and scoped to the one
 * customer the portal names: their business partner is found by PORTAL-<portalId>, and a
 * document that is not theirs is refused like one that does not exist.
 *
 *   GET /api/customer-portal/journey?portalId=<vendor id>
 *   GET /api/customer-portal/documents/<sanction|drawdown|invoice>/<id>?portalId=<vendor id>
 *   GET /api/customer-portal/invoices?portalId=<vendor id>  the customer's LAS invoices with SAP's invoice
 *                                                            number and payment status (the Invoice screen)
 *   GET /api/customer-portal/finance?portalId=<vendor id>   facilities, drawdowns, dues, payments
 *                                                            and transactions (customer-finance.mjs)
 *   POST /api/customer-portal/loan-applications             the customer's loan application, made a
 *   GET  /api/customer-portal/loan-applications?portalId=   T001 row (Status 01) in the maker's queue,
 *                                                            and their own (portal-loan-applications.mjs)
 *
 * What reaches the portal is for the customer to read: a failure in SAP is logged here with
 * its detail and answered with a plain 503, never SAP's own text.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { createPortalLoanApplication, listPortalLoanApplications } from "../integrations/portal-loan-applications.mjs";
import { customerFinance } from "../integrations/customer-finance.mjs";
import { customerDocument, customerInvoices, customerJourney, DOCUMENT_KINDS } from "../integrations/customer-journey.mjs";
import { DomainError } from "../services/index.mjs";
import { portalReadFailure } from "../integrations/sap/client.mjs";

const PREFIX = "/api/customer-portal/documents/";
export const UNAVAILABLE = "Your loan details cannot be loaded right now. Please try again in a little while.";

function portalIdOf(url) {
  const id = String(url.searchParams.get("portalId") ?? "").trim();
  if (!/^\d{1,10}$/.test(id)) throw new DomainError("portalId must be the portal's customer id (a number).");
  return id;
}

/* SAP's answer, or the plain 503 when it failed. */
async function fromSap(portalId, read) {
  try {
    return await read();
  } catch (e) {
    // reason: why the job relay road failed (integrations/sap/client.mjs portalReadFailure), else SAP's own error.
    console.error(`CUSTOMER_PORTAL_FAILED portal=${portalId} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError(UNAVAILABLE, 503);
  }
}

/* GET /api/customer-portal/journey?portalId= */
export async function getCustomerJourney({ res, url }) {
  const portalId = portalIdOf(url);
  return sendJson(res, 200, await fromSap(portalId, () => customerJourney(portalId)));
}

/* GET /api/customer-portal/invoices?portalId= */
export async function getCustomerInvoices({ res, url }) {
  const portalId = portalIdOf(url);
  return sendJson(res, 200, await fromSap(portalId, () => customerInvoices(portalId)));
}

/* GET /api/customer-portal/finance?portalId= */
export async function getCustomerFinance({ res, url }) {
  const portalId = portalIdOf(url);
  return sendJson(res, 200, await fromSap(portalId, () => customerFinance(portalId)));
}

/* GET /api/customer-portal/documents/<kind>/<id>?portalId= — the PDF, inline. */
export async function getCustomerDocument({ res, url }) {
  const portalId = portalIdOf(url);
  const [kind, id, ...rest] = url.pathname.slice(PREFIX.length).split("/").map((part) => decodeURIComponent(part));
  if (!DOCUMENT_KINDS.includes(kind) || !/^[\w-]{1,200}$/.test(id || "") || rest.length) throw new DomainError("Document not found.", 404);
  const doc = await fromSap(portalId, () => customerDocument(portalId, kind, id));
  if (!doc) throw new DomainError("Document not found.", 404);
  const bytes = Buffer.from(doc.bytes);
  res.writeHead(200, {
    "Content-Type": "application/pdf",
    "Content-Length": bytes.length,
    "Content-Disposition": `inline; filename="${doc.fileName.replace(/[^\w.-]+/g, "_")}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(bytes);
}

/* POST /api/customer-portal/loan-applications — 201 { application }; 400, 409 and 422 as said;
   anything SAP or the relay did is a plain 503, its reason in the log. */
export const NOT_SUBMITTED = "Your loan application could not be submitted right now. Please try again in a little while.";
export async function postCustomerLoanApplication({ req, res }) {
  const body = await readJsonBody(req);
  try {
    return sendJson(res, 201, { application: await createPortalLoanApplication(body) });
  } catch (e) {
    if (e.customerSafe) throw e;
    console.error(`CUSTOMER_PORTAL_FAILED loan-application portal=${String(body?.portalId ?? "").slice(0, 12)} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError(NOT_SUBMITTED, 503);
  }
}

/* GET /api/customer-portal/loan-applications?portalId= — 200 { applications }. */
export async function getCustomerLoanApplications({ res, url }) {
  const portalId = portalIdOf(url);
  return sendJson(res, 200, { applications: await fromSap(portalId, () => listPortalLoanApplications(portalId)) });
}
