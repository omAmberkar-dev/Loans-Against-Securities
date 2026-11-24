/*
 * The supporting documents of a customer request (Request customer account, step 3), stored in SAP:
 * the files in DMS, their link to the request in ZFS_LAS_WEB_T017 (integrations/sap/customer-documents.mjs).
 *
 *   GET  /api/customer-documents/types                    SAP's document types (DMS category C67)
 *   GET  /api/customer-documents?requestId=               the request's documents
 *   GET  /api/customer-documents/of-partner?partner=      a customer's documents, all requests (the Sanction Dossier)
 *   GET  /api/customer-documents/content?requestId=&docNumber=&disposition=inline|attachment
 *   POST /api/customer-documents/upload   { requestId, docType, fileName, size, content }
 *   POST /api/customer-documents/replace  { requestId, docNumber, fileName, size, content }
 *   POST /api/customer-documents/remove   { requestId, docNumber }
 *
 * Reading needs only a signed-in user (everyone who can see the queue can see a request's files);
 * upload, replace and remove need a role that may send a customer request (customerCreate: maker,
 * admin), 403 otherwise, and a request that is neither approved nor rejected, 409 otherwise. The
 * wizard uploads the files once Send request has the request's id from SAP, one call per file.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { optionalSapService, sapService } from "../integrations/sap/customer.mjs";
import { customerDocuments, documentsOfPartner } from "../integrations/sap/customer-documents.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { UPLOAD_BODY_LIMIT, viewMode } from "../services/customer-document-rules.mjs";

const services = () => ({
  documents: sapService("lasCustomerDoc"),
  dms: sapService("lasDms"),
  docTypes: sapService("lasDocTypes"),
  requests: sapService("lasWeb"),
  // The key individuals, for the checklist and a holder's check; without the service the checklist has no people.
  keyIndividuals: optionalSapService("lasKeyInd"),
});

const mayChange = (user) => {
  if (!permissions.customerCreate.includes(user.role))
    throw new DomainError(`You are signed in as ${user.role}, and only a maker can change a customer request's documents.`, 403);
};
const auditLog = (user, action, requestId, detail) =>
  console.log(`CUSTOMER_DOCUMENT_AUDIT ${action} request=${requestId} by=${user.username} ${detail}`);

/* GET /api/customer-documents/types — { category, types: [{ code, label, hint, required, max }] }. */
export async function getCustomerDocumentTypes({ res }) {
  return sendJson(res, 200, await customerDocuments.types(services()));
}

/* GET /api/customer-documents?requestId= — { records }. */
export async function getCustomerDocuments({ res, url }) {
  const requestId = (url.searchParams.get("requestId") || "").trim();
  return sendJson(res, 200, { records: await customerDocuments.list(services(), requestId) });
}

/* GET /api/customer-documents/checklist?requestId= — { checklist, records }: the documents asked of this customer by what it
   legally is, grouped by holder (the entity, each key individual, the signatory, banking), what each holds and what is missing
   (services/document-checklist.mjs); the records carry each file's type id and holder. */
export async function getCustomerDocumentChecklist({ res, url }) {
  return sendJson(res, 200, await customerDocuments.checklistOf(services(), (url.searchParams.get("requestId") || "").trim()));
}

/* GET /api/customer-documents/of-partner?partner= — { types, documents }: what the customer provided at
   onboarding, for the Sanction Dossier (human, 2026-11-19). */
export async function getPartnerDocuments({ res, url }) {
  return sendJson(res, 200, await documentsOfPartner(services(), (url.searchParams.get("partner") || "").trim()));
}

/* GET /api/customer-documents/content — the file. View (disposition=inline) shows a PDF or an
   image in the browser; anything else, and Download, is an attachment. */
export async function getCustomerDocumentContent({ res, url }) {
  const q = (name) => (url.searchParams.get(name) || "").trim();
  const { fileName, mimeType, bytes } = await customerDocuments.content(services(), q("requestId"), q("docNumber"));
  const view = viewMode(q("disposition"), mimeType);
  res.writeHead(200, {
    "Content-Type": view.mimeType,
    "Content-Length": bytes.length,
    "Content-Disposition": `${view.inline ? "inline" : "attachment"}; filename="${fileName.replace(/[^\w.-]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(bytes);
}

/* POST /api/customer-documents/upload — 201 { ok, record }. */
export async function postCustomerDocumentUpload({ req, res, user }) {
  mayChange(user);
  const body = await readJsonBody(req, UPLOAD_BODY_LIMIT);
  const record = await customerDocuments.upload(services(), body, user.username);
  auditLog(user, "Uploaded", record.requestId, `document=${record.docNumber} type=${record.docType}`);
  return sendJson(res, 201, { ok: true, record });
}

/* POST /api/customer-documents/replace — { ok, record } with the new version. */
export async function postCustomerDocumentReplace({ req, res, user }) {
  mayChange(user);
  const body = await readJsonBody(req, UPLOAD_BODY_LIMIT);
  const record = await customerDocuments.replace(services(), body, user.username);
  auditLog(user, "Replaced", record.requestId, `document=${record.docNumber} version=${record.docVersion}`);
  return sendJson(res, 200, { ok: true, record });
}

/* POST /api/customer-documents/remove — { ok, removed, warning? }. */
export async function postCustomerDocumentRemove({ req, res, user }) {
  mayChange(user);
  const { requestId, docNumber } = await readJsonBody(req);
  const result = await customerDocuments.remove(services(), String(requestId ?? "").trim(), String(docNumber ?? "").trim());
  auditLog(user, "Removed", requestId, `document=${docNumber}${result.warning ? " (DMS flag failed)" : ""}`);
  return sendJson(res, 200, { ok: true, ...result });
}
