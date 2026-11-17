/*
 * A Customer Onboarding portal customer's own KYC / onboarding documents as LAS holds them in SAP
 * (2026-11-16): the files in SAP DMS that ZFS_LAS_WEB_T017 links to the customer's request(s) in
 * ZFS_LAS_WEB_T009 (sap/customer-documents.mjs). READ ONLY: nothing here uploads, replaces or removes.
 *
 * Scope: the portal names its customer by portalId; their business partner is found by
 * PORTAL-<portalId> (portal-customer.mjs), and their requests are the T009 rows carrying that
 * partner (recordInT009 writes one at the checker's approve). Only a DMS document linked to one of
 * those requests is listed or returned; any other number is "not found", never "not yours".
 *
 * What goes back is for the customer: the type's name, the file's name, type, size, version and
 * dates. Never the SAP user who uploaded or changed it, nor SAP's own error text.
 *
 *   portalCustomerDocuments(portalId)            { onboarded, documents: [...] }
 *   portalCustomerDocumentContent(portalId, no)  { fileName, mimeType, bytes } or null
 *
 * `deps` lets the tests point it at a fake SAP: { services, findPartner }.
 */
import { docNumberProblem } from "../services/customer-document-rules.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { customerDocuments } from "./sap/customer-documents.mjs";
import { sapService } from "./sap/customer.mjs";
import { listRequests } from "./sap/customer-requests.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
/* recordInT009 keeps one row per partner; a few more are tolerated (a re-applied customer), not an unbounded read. */
const MAX_REQUESTS = 20;

const defaultServices = () => ({
  requests: sapService("lasWeb"),
  documents: sapService("lasCustomerDoc"),
  dms: sapService("lasDms"),
});

function resolve(deps = {}) {
  return {
    services: deps.services || defaultServices(),
    findPartner: deps.findPartner || ((portalId) => findSapCustomerForApplication(portalId)),
  };
}

/* The customer's T009 request ids: only rows that hold their business partner. */
export async function customerRequestIds(services, partner) {
  const bp = text(partner);
  if (!bp) return [];
  const { rows } = await listRequests(services.requests, { where: `BusinessPartner eq '${bp.replace(/'/g, "''")}'`, top: MAX_REQUESTS });
  return [...new Set(rows.filter((r) => unpadded(r.BusinessPartner) === unpadded(bp)).map((r) => text(r.RequestID)).filter(Boolean))];
}

/* A link row as the customer sees it: no SAP user, no request id. */
export const toPortalDocument = (d) => ({
  id: d.docNumber,
  docType: d.docType,
  typeLabel: d.description || d.docType || "Document",
  fileName: d.fileName,
  mimeType: d.mimeType,
  size: d.size,
  version: d.docVersion,
  uploadedOn: d.createdOn,
  changedOn: d.changedOn,
  heldBy: "LAS",
});

/* Every document LAS holds for the customer, by type then number. Not a SAP customer yet: onboarded false. */
export async function portalCustomerDocuments(portalId, deps) {
  const { services, findPartner } = resolve(deps);
  const partner = await findPartner(portalId);
  if (!partner) return { onboarded: false, documents: [] };
  const documents = [];
  for (const requestId of await customerRequestIds(services, partner)) {
    documents.push(...(await customerDocuments.list(services, requestId)).map(toPortalDocument));
  }
  documents.sort((a, b) => a.docType.localeCompare(b.docType) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return { onboarded: true, documents };
}

/* One document's file, or null when it is not one of the customer's (or not a valid number). */
export async function portalCustomerDocumentContent(portalId, docNumber, deps) {
  const number = unpadded(docNumber);
  if (docNumberProblem(number)) return null;
  const { services, findPartner } = resolve(deps);
  const partner = await findPartner(portalId);
  if (!partner) return null;
  for (const requestId of await customerRequestIds(services, partner)) {
    const linked = (await customerDocuments.list(services, requestId)).some((d) => d.docNumber === number);
    if (linked) return customerDocuments.content(services, requestId, number);
  }
  return null;
}
