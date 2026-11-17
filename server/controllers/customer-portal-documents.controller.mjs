/*
 * A portal customer's own KYC / onboarding documents held in SAP DMS (integrations/portal-documents.mjs),
 * for the Customer Onboarding portal's backend, server to server with X-Portal-Key (middleware/portal-key.mjs).
 * Read only, scoped to the customer PORTAL-<portalId> names; a document that is not theirs is 404 like a
 * missing one.
 *
 *   GET /api/customer-portal/kyc-documents?portalId=<vendor id>
 *   GET /api/customer-portal/kyc-documents/content?portalId=<vendor id>&docNumber=<DMS number>&disposition=inline|attachment
 *
 * A failure in SAP is logged here with its detail and answered with a plain 503, never SAP's text. Each
 * file served is logged (CUSTOMER_PORTAL_DOCUMENT_AUDIT), as LAS logs its own document actions.
 */
import { sendJson } from "../http/response.mjs";
import { portalCustomerDocumentContent, portalCustomerDocuments } from "../integrations/portal-documents.mjs";
import { viewMode } from "../services/customer-document-rules.mjs";
import { DomainError } from "../services/index.mjs";
import { portalReadFailure } from "../integrations/sap/client.mjs";

export const DOCUMENTS_UNAVAILABLE = "Your documents cannot be loaded right now. Please try again in a little while.";

function portalIdOf(url) {
  const id = String(url.searchParams.get("portalId") ?? "").trim();
  if (!/^\d{1,10}$/.test(id)) throw new DomainError("portalId must be the portal's customer id (a number).");
  return id;
}

async function fromSap(portalId, read) {
  try {
    return await read();
  } catch (e) {
    console.error(`CUSTOMER_PORTAL_DOCUMENTS_FAILED portal=${portalId} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError(DOCUMENTS_UNAVAILABLE, 503);
  }
}

/* GET /api/customer-portal/kyc-documents?portalId= — { onboarded, documents }. */
export async function getPortalCustomerDocuments({ res, url }) {
  const portalId = portalIdOf(url);
  return sendJson(res, 200, await fromSap(portalId, () => portalCustomerDocuments(portalId)));
}

/* GET /api/customer-portal/kyc-documents/content?portalId=&docNumber=&disposition= — the file. */
export async function getPortalCustomerDocumentContent({ res, url }) {
  const portalId = portalIdOf(url);
  const docNumber = String(url.searchParams.get("docNumber") ?? "").trim();
  if (!/^\d{1,25}$/.test(docNumber)) throw new DomainError("Document not found.", 404);
  const doc = await fromSap(portalId, () => portalCustomerDocumentContent(portalId, docNumber));
  if (!doc) throw new DomainError("Document not found.", 404);
  const view = viewMode(String(url.searchParams.get("disposition") || "inline"), doc.mimeType);
  console.log(`CUSTOMER_PORTAL_DOCUMENT_AUDIT Viewed portal=${portalId} document=${docNumber.replace(/^0+(?=\d)/, "")}`);
  res.writeHead(200, {
    "Content-Type": view.mimeType,
    "Content-Length": doc.bytes.length,
    "Content-Disposition": `${view.inline ? "inline" : "attachment"}; filename="${doc.fileName.replace(/[^\w.-]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(doc.bytes);
}
