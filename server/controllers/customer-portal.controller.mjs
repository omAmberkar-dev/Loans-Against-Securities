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
 *   GET /api/customer-portal/pan-check?pan=&portalId=       whether another SAP customer already holds this PAN
 *                                                            (sap/pan-lookup.mjs): { exists }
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
import { portalReadFailure, runPortalLoanWrite } from "../integrations/sap/client.mjs";
import { resubmitPortalLoanApplication } from "../integrations/portal-loan-pushback.mjs";
import { PAN_PATTERN, normalisePan, partnersWithPan } from "../integrations/sap/pan-lookup.mjs";
import { portalCustomerId } from "../integrations/portal-customer.mjs";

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

/* GET /api/customer-portal/pan-check?pan=<PAN>&portalId=<vendor id> (human, 2026-11-20): whether a customer in SAP other
   than this portal customer (PORTAL-<portalId>) already holds the PAN, so the portal lets no second customer register
   with it. { exists: true | false } only: no partner number or name leaves LAS. SAP not answering is a 503 (the portal
   then stops the customer rather than letting an unchecked PAN through). portalId is optional (no customer of its own
   to leave out). */
export const PAN_CHECK_UNAVAILABLE = "The PAN cannot be checked against existing customers right now. Please try again in a little while.";
export async function getPanCheck({ res, url }) {
  const pan = normalisePan(url.searchParams.get("pan"));
  if (!PAN_PATTERN.test(pan)) throw new DomainError("pan must be a valid PAN (ABCDE1234F).");
  const rawId = String(url.searchParams.get("portalId") ?? "").trim();
  if (rawId && !/^\d{1,10}$/.test(rawId)) throw new DomainError("portalId must be the portal's customer id (a number).");
  let partners;
  try {
    partners = await partnersWithPan(pan);
  } catch (e) {
    console.error(`CUSTOMER_PORTAL_PAN_CHECK_FAILED portal=${rawId || "-"} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError(PAN_CHECK_UNAVAILABLE, 503);
  }
  const own = rawId ? portalCustomerId(rawId) : "";
  const others = partners.filter((p) => !own || p.externalId !== own);
  if (others.length) console.info(`CUSTOMER_PORTAL_PAN_TAKEN portal=${rawId || "-"} partners=${others.map((p) => p.partner).join(",")}`);
  return sendJson(res, 200, { exists: others.length > 0 });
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

/* PUT /api/customer-portal/loan-applications/<companyCode>-<SrNo> — the customer's correction of an application LAS returned to them
   (integrations/portal-loan-pushback.mjs): 200 { application }; 404, 409 and 400 as said, anything else a plain 503. */
export const LOAN_APPLICATION_PREFIX = "/api/customer-portal/loan-applications/";
export async function putCustomerLoanApplication({ req, res, url }) {
  const key = decodeURIComponent(url.pathname.slice(LOAN_APPLICATION_PREFIX.length));
  if (!/^[A-Za-z0-9]{1,10}-[A-Za-z0-9]{1,20}$/.test(key)) throw new DomainError("Loan application not found.", 404);
  const body = await readJsonBody(req);
  try {
    return sendJson(res, 200, { application: await runPortalLoanWrite(() => resubmitPortalLoanApplication(key, body)) });
  } catch (e) {
    if (e.customerSafe) throw e;
    console.error(`CUSTOMER_PORTAL_FAILED loan-application-resubmit portal=${String(body?.portalId ?? "").slice(0, 12)} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError("Your corrected loan application could not be submitted right now. Please try again in a little while.", 503);
  }
}

/* GET /api/customer-portal/loan-applications?portalId= — 200 { applications }. */
export async function getCustomerLoanApplications({ res, url }) {
  const portalId = portalIdOf(url);
  return sendJson(res, 200, { applications: await fromSap(portalId, () => listPortalLoanApplications(portalId)) });
}
