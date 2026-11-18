/*
 * A sanction application's documents in SAP (integrations/sap/sanction-documents.mjs): the Dossier the
 * checker approved, the agreement as offered and as signed, for LAS's screens. Read only here: they
 * are written by the checker's Approve and the signature (sap/sanction-agreement.mjs).
 *
 *   GET /api/sanction-documents?companyCode=&srNo=                     { records, agreement }
 *   GET /api/sanction-documents/content?companyCode=&srNo=&docNumber=&disposition=inline|attachment
 */
import { sendJson } from "../http/response.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { agreementState } from "../integrations/sap/sanction-agreement.mjs";
import { sanctionDocTypes, sanctionDocuments } from "../integrations/sap/sanction-documents.mjs";
import { DomainError } from "../services/index.mjs";
import { viewMode } from "../services/customer-document-rules.mjs";

const services = () => ({ documents: sapService("lasSanctionDoc"), dms: sapService("lasDms"), docTypes: sapService("lasDocTypes") });
function keyOf(url) {
  const companyCode = (url.searchParams.get("companyCode") || "").trim(),
    srNo = (url.searchParams.get("srNo") || "").trim();
  if (!/^[A-Za-z0-9]{1,4}$/.test(companyCode) || !/^\d{1,8}$/.test(srNo)) throw new DomainError("Name the application by its company code and Request Id.", 400);
  return { companyCode, srNo };
}

export async function getSanctionDocuments({ res, url }) {
  const { companyCode, srNo } = keyOf(url);
  const s = services();
  const records = await sanctionDocuments.list(s, companyCode, srNo);
  const { current, signed, dossier } = agreementState(records, sanctionDocTypes(s.documents));
  // What the screens need of each document: never the row's ETag.
  const strip = (d) => d && { docNumber: d.docNumber, docType: d.docType, label: d.label, fileName: d.fileName, createdBy: d.createdBy, createdOn: d.createdOn, version: d.version, withdrawn: d.withdrawn };
  return sendJson(res, 200, { records: records.map(strip), agreement: { current: strip(current), signed: strip(signed), dossier: strip(dossier) } });
}

export async function getSanctionDocumentContent({ res, url }) {
  const { companyCode, srNo } = keyOf(url);
  const { fileName, mimeType, bytes } = await sanctionDocuments.content(services(), companyCode, srNo, (url.searchParams.get("docNumber") || "").trim());
  const view = viewMode(url.searchParams.get("disposition"), mimeType);
  res.writeHead(200, {
    "Content-Type": view.mimeType,
    "Content-Length": bytes.length,
    "Content-Disposition": `${view.inline ? "inline" : "attachment"}; filename="${fileName.replace(/[^\w.-]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(bytes);
}
