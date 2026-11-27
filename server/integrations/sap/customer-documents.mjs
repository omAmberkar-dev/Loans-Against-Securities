/*
 * The supporting documents of a customer request. The files live in SAP DMS
 * (ZFS_SB_ALMDMSDOC_O4_API, registry key "lasDms": document type TRM, one original per version);
 * which DMS document belongs to which request is a row of ZFS_LAS_WEB_T017
 * (ZAPI_FS_LAS_WEB_T017_O4, "lasCustomerDoc", entity set LasCustomerDocument), keyed by the
 * request's RequestID (the key of ZFS_LAS_WEB_T009) and the DMS DocNumber, with the latest
 * DocVersion, the DMS category (DocCategory, C67) and the document type (DocType, D01..D06).
 * The same pattern as the sanction and drawdown documents of the LAS Application (T015 / T016).
 *
 *   types    SAP's types of category C67 (document-types.mjs).
 *   list     The request's link rows, by type.
 *   upload   Only a type of category C67, and no more files of a type than it takes (maxFiles).
 *            DMS Upload, then POST the link. A refused link flags the new DMS document for
 *            deletion (DMS has no physical delete), so nothing is left unlinked; if even that
 *            flag fails, the error says so.
 *   replace  DMS CreateNewVersion of the stored version, then PATCH the link's DocVersion and
 *            file details with If-Match. A refused PATCH flags the new version for deletion.
 *   content  Only a document linked to this request: the link row is read first (404 if not).
 *   remove   DELETE the link with If-Match, then flag every version 00..DocVersion. A flag that
 *            fails after the link is gone is reported as a warning, not an error.
 * Writes are refused once the request is approved or rejected (assertWritable): 409.
 *
 * DMS rules: Content is base64url WITH "=" padding (L-707); DocumentNumber is padded to 25 in
 * URLs (L-701). The link service takes and answers numbers without the leading zeros, as the DMS
 * Upload answers them. SAP answers a GET on the HTTP session that just did a PATCH or DELETE of
 * a link with 501 on this release (2026-10-28); client.mjs drops the session and reads again.
 */
import { DomainError, localStamp } from "../../services/index.mjs";
import {
  LOCKED_MESSAGE, baseName, docNumberProblem, documentFileProblem, documentsLocked, mimeTypeOf, requestIdProblem, toSapBase64,
} from "../../services/customer-document-rules.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { getRequest, listRequests, rowToRequest } from "./customer-requests.mjs";
import { readCustomerDocumentTypes } from "./document-types.mjs";
import { labelOfType, maxFilesOf, sapCodeOf, typeIdOfSap } from "../../services/document-requirements.mjs";
import { checklist, holderProblem, typeProblem } from "../../services/document-checklist.mjs";
import { listKeyIndividuals } from "./key-individuals.mjs";
import { readAll } from "./security-class.mjs";

export const CUSTOMER_DOCUMENT_SET = "LasCustomerDocument";

const quote = (v) => String(v ?? "").replace(/'/g, "''");
const unpad = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
export const dmsPath = (number, version) =>
  `Document(DocumentNumber='${quote(unpad(number).padStart(25, "0"))}',DocumentVersion='${quote(version)}')`;
export const linkPath = (requestId, docNumber) =>
  `${CUSTOMER_DOCUMENT_SET}(RequestID='${quote(requestId)}',DocNumber='${quote(unpad(docNumber))}')`;

const sapUser = (username) => String(username || "").slice(0, 12);
const ok = (res) => res.status >= 200 && res.status < 300;
const refused = (what, res) =>
  res.status === 502
    ? new DomainError(`SAP could not be reached, so ${what}. ${odataErrorMessage(res.body)}`, 503)
    : new DomainError(`SAP refused ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
const check = (problem) => {
  if (problem) throw new DomainError(problem, 400);
};

/* A link row's shared type id. SAP keeps DocTypeId in upper case (a plain CHAR, 2026-11-27: PAN, BANK), the ids here are lower
   case, so it is read lower-cased; a row from before the column is the type its SAP code stands for. */
const typeIdOfRow = (r) => String(r.DocTypeId || "").trim().toLowerCase() || typeIdOfSap(r.DocType);

/* A link row as the screens know a document. */
const toDoc = (r) => ({
  requestId: r.RequestID,
  docNumber: unpad(r.DocNumber),
  docVersion: r.DocVersion || "00",
  category: r.DocCategory || "",
  docType: r.DocType || "",
  // The shared document type id and who the document is about (SAP's DocTypeId and Holder, since 2026-11-24); a row from
  // before them is the type its SAP code stands for, held by the customer itself.
  typeId: typeIdOfRow(r),
  holder: r.Holder || "",
  description: r.Description || "",
  fileName: r.FileName || "",
  mimeType: r.MimeType || "",
  size: Number(r.FileSize) || 0,
  createdBy: String(r.CreatedBy || "").toLowerCase(),
  createdOn: r.CreatedDate || "",
  changedBy: String(r.ChangedBy || "").toLowerCase(),
  changedOn: r.ChangedDate || "",
});

/* Sets the DMS deletion flag; never throws. "" when done, else SAP's words. */
async function flagDeleted(services, number, version) {
  const res = await sapRequest(services.dms, "POST", `${dmsPath(number, version)}/SAP__self.SetDeletionFlag`, "", {});
  if (ok(res)) return "";
  const why = odataErrorMessage(res.body, `HTTP ${res.status}.`);
  console.error(`SAP_DMS_FLAG_FAILED document=${unpad(number)} version=${version}: ${why}`);
  return why;
}
/* A link refused after DMS took the file: flag the new document/version for deletion, and if even
   that fails, add it to the error, so nobody assumes DMS is clean. */
export async function undone(services, number, version, error) {
  const why = await flagDeleted(services, number, version);
  if (why) error.message += ` Document ${unpad(number)} (version ${version}) could not be flagged for deletion in DMS either: ${why}`;
  return error;
}
/* What DMS stores: the file's own name, its type from its extension, the type's name (DMS
   Description holds 40). */
const fileBody = (input, description) => ({
  FileName: baseName(input.fileName),
  MimeType: mimeTypeOf(input.fileName),
  Description: String(description || "").slice(0, 40),
  Content: toSapBase64(input.content),
});

/* The request must exist in SAP (T009) and be neither approved nor rejected. */
export async function assertRequestWritable(services, requestId) {
  const row = await getRequest(services.requests, requestId);
  if (!row) throw new DomainError(`Customer request ${requestId} was not found in SAP.`, 404);
  if (documentsLocked(rowToRequest(row))) throw new DomainError(LOCKED_MESSAGE, 409);
}

/*
 * services: { documents (lasCustomerDoc), dms (lasDms), docTypes (lasDocTypes), requests (lasWeb) }.
 * options.assertWritable(services, requestId): throws 404/409/503 when the request may not be
 * changed; assertRequestWritable unless a caller (the live check, which has no request row)
 * gives its own.
 */
export function makeCustomerDocumentStore({ assertWritable = assertRequestWritable } = {}) {
  async function readLink(services, requestId, docNumber) {
    const res = await sapRequest(services.documents, "GET", linkPath(requestId, docNumber));
    if (res.status === 404) throw new DomainError(`Document ${unpad(docNumber)} is not linked to customer request ${requestId}.`, 404);
    if (!ok(res)) throw refused("the document link could not be read", res);
    return res.body;
  }
  async function readLinks(services, requestId) {
    check(requestIdProblem(requestId));
    const filter = `RequestID eq '${quote(requestId)}'`;
    return readAll(
      services.documents,
      CUSTOMER_DOCUMENT_SET,
      `$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent("DocType,DocNumber")}`,
      "customer request's documents",
    );
  }

  const types = (services) => readCustomerDocumentTypes(services.docTypes);

  async function list(services, requestId) {
    return (await readLinks(services, requestId)).map(toDoc);
  }

  /* The checklist of a request from what SAP holds now: its entity type, its people and its documents (links). */
  async function checklistFor(services, requestId, links) {
    const row = await getRequest(services.requests, requestId);
    const v = row ? rowToRequest(row).values : {};
    const people = services.keyIndividuals ? await listKeyIndividuals(services.keyIndividuals, requestId).catch(() => []) : [];
    return checklist({
      entityType: v.legalEntityType,
      vendorType: v.vendorType,
      keyIndividuals: people,
      gstRegistered: Boolean(String(v.gstin ?? "").trim()),
      registered: Boolean(String(v.registrationNumber ?? "").trim()),
      documents: links.map((l) => ({ docNumber: unpad(l.DocNumber), typeId: typeIdOfRow(l), holder: l.Holder || "" })),
    });
  }
  /* The checklist with the documents: { checklist, records } (each record with its type id and holder). */
  async function checklistOf(services, requestId) {
    check(requestIdProblem(requestId));
    const links = await readLinks(services, requestId);
    return { checklist: await checklistFor(services, requestId, links), records: links.map(toDoc) };
  }

  /* input: { requestId, docType | typeId, holder?, fileName, size, content }. A bare SAP code (the form's slots) is the type it
     names; a shared type id (passport, partnership_deed, ...) is filed under its SAP type, D06 where SAP has no code of its own,
     and carries its id and its holder (the customer, "signatory" or "ki:<PAN>") on the link, the holder checked against the
     customer's checklist ("Invalid document holder"). A type takes one file per holder; "other" takes many. */
  async function upload(services, input, username) {
    check(requestIdProblem(input.requestId) || documentFileProblem(input));
    const { category, types: known } = await types(services);
    const given = String(input.typeId ?? "").trim();
    const typeId = given || typeIdOfSap(input.docType);
    check(typeProblem(typeId));
    const type = known.find((t) => t.code === (given ? sapCodeOf(typeId) : input.docType));
    check(type ? "" : "Choose a document type from the list.");
    const holder = String(input.holder ?? "").trim();
    await assertWritable(services, input.requestId);
    const links = await readLinks(services, input.requestId);
    if (holder) check(holderProblem(holder, typeId, await checklistFor(services, input.requestId, links)));
    // "" and "signatory" are one slot (the signatory's kit).
    const sameHolder = (r) => {
      const h = String(r.Holder ?? "").trim();
      return h === holder || (!h && holder === "signatory") || (h === "signatory" && !holder);
    };
    const held = links.filter((r) => typeIdOfRow(r) === typeId && sameHolder(r)).length;
    const max = maxFilesOf(typeId);
    const label = given ? labelOfType(typeId) : type.label;
    if (held >= max)
      throw new DomainError(
        max === 1 ? `${label} already has its file. Replace it instead.` : `${label} already has ${held} files, the most it takes. Remove or replace one first.`,
        409,
      );
    const body = fileBody(input, label);
    const up = await sapRequest(services.dms, "POST", "Document/SAP__self.Upload", "", body);
    if (!ok(up)) throw refused(`the document ${body.FileName}`, up);
    const docNumber = unpad(up.body?.DocumentNumber), docVersion = up.body?.DocumentVersion || "00";
    if (!docNumber) throw new DomainError("SAP stored the document but did not return its number. Check DMS before uploading again.", 502);
    const stamp = localStamp();
    const row = {
      RequestID: input.requestId,
      DocNumber: docNumber,
      DocVersion: docVersion,
      DocCategory: category,
      DocType: type.code,
      Holder: holder,
      DocTypeId: typeId,
      Description: body.Description,
      FileName: body.FileName,
      MimeType: body.MimeType,
      FileSize: Number(input.size),
      // The document's own comments (TEXT255, not nullable): not asked for by the form yet.
      Comments: "",
      CreatedBy: sapUser(username),
      CreatedDate: stamp.date,
      CreatedTime: stamp.time,
    };
    const link = await sapRequest(services.documents, "POST", CUSTOMER_DOCUMENT_SET, "", row);
    if (!ok(link)) throw await undone(services, docNumber, docVersion, refused(`the link of document ${docNumber} to customer request ${input.requestId}`, link));
    return toDoc({ ...row, ...(link.body && typeof link.body === "object" ? link.body : {}), DocNumber: docNumber });
  }

  /* input: { requestId, docNumber, fileName, size, content }: a new version of a linked document. */
  async function replace(services, input, username) {
    check(requestIdProblem(input.requestId) || docNumberProblem(input.docNumber) || documentFileProblem(input));
    await assertWritable(services, input.requestId);
    const row = await readLink(services, input.requestId, input.docNumber);
    const body = fileBody(input, row.Description);
    const up = await sapRequest(services.dms, "POST", `${dmsPath(row.DocNumber, row.DocVersion)}/SAP__self.CreateNewVersion`, "", body);
    if (!ok(up)) throw refused(`a new version of document ${unpad(row.DocNumber)}`, up);
    const docVersion = up.body?.DocumentVersion;
    if (!docVersion)
      throw new DomainError(`SAP made a new version of document ${unpad(row.DocNumber)} but did not return its version number. Check DMS before replacing again.`, 502);
    const stamp = localStamp();
    const change = {
      DocVersion: docVersion,
      FileName: body.FileName,
      MimeType: body.MimeType,
      FileSize: Number(input.size),
      ChangedBy: sapUser(username),
      ChangedDate: stamp.date,
      ChangedTime: stamp.time,
    };
    const patch = await sapRequest(services.documents, "PATCH", linkPath(input.requestId, row.DocNumber), "", change, {
      "If-Match": row["@odata.etag"] || "*",
    });
    if (!ok(patch))
      throw await undone(services, row.DocNumber, docVersion, refused(`the link of document ${unpad(row.DocNumber)} to its new version`, patch));
    return toDoc({ ...row, ...change, ...(patch.status === 200 ? patch.body : {}) });
  }

  /* The stored version's file: { fileName, mimeType, bytes }. */
  async function content(services, requestId, docNumber) {
    check(requestIdProblem(requestId) || docNumberProblem(docNumber));
    const row = await readLink(services, requestId, docNumber);
    const res = await sapRequest(services.dms, "GET", `${dmsPath(row.DocNumber, row.DocVersion)}/SAP__self.GetOriginal()`);
    if (!ok(res)) throw refused(`document ${unpad(row.DocNumber)}`, res);
    // base64url, padded or not: back to standard base64.
    const bytes = Buffer.from(String(res.body?.Content || "").replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (!bytes.length) throw new DomainError(`SAP returned document ${unpad(row.DocNumber)} without its file content.`, 502);
    return {
      fileName: row.FileName || res.body?.FileName || `document-${unpad(row.DocNumber)}`,
      mimeType: row.MimeType || res.body?.MimeType || "application/octet-stream",
      bytes,
    };
  }

  /* DELETE the link (If-Match), then flag every version 00..DocVersion. */
  async function remove(services, requestId, docNumber) {
    check(requestIdProblem(requestId) || docNumberProblem(docNumber));
    await assertWritable(services, requestId);
    const row = await readLink(services, requestId, docNumber);
    const del = await sapRequest(services.documents, "DELETE", linkPath(requestId, row.DocNumber), "", undefined, {
      "If-Match": row["@odata.etag"] || "*",
    });
    if (!ok(del)) throw refused(`the removal of document ${unpad(row.DocNumber)}`, del);
    const failures = [];
    for (let v = 0; v <= Number(row.DocVersion || 0); v++) {
      const version = String(v).padStart(2, "0");
      const why = await flagDeleted(services, row.DocNumber, version);
      if (why) failures.push(`version ${version}: ${why}`);
    }
    return failures.length
      ? { removed: true, warning: `The document was removed from the request, but SAP did not set its DMS deletion flag (${failures.join("; ")}).` }
      : { removed: true };
  }

  return { types, list, upload, replace, content, remove, checklistOf };
}

export const customerDocuments = makeCustomerDocumentStore();

/*
 * What a customer provided at onboarding, for the Sanction Dossier (human, 2026-11-19): SAP's types of
 * category C67 and every file linked (T017) to the customer requests (T009) that hold this business
 * partner. A customer created without a LAS request has none: documents []. Read only.
 * services: { requests (lasWeb), documents (lasCustomerDoc), docTypes (lasDocTypes) }.
 */
const MAX_PARTNER_REQUESTS = 20;
export async function documentsOfPartner(services, partner) {
  const bp = unpad(partner);
  if (!/^\d{1,10}$/.test(bp)) throw new DomainError("Enter the customer's business partner number.", 400);
  const [{ types }, { rows }] = await Promise.all([
    readCustomerDocumentTypes(services.docTypes),
    listRequests(services.requests, { where: `BusinessPartner eq '${quote(bp)}'`, top: MAX_PARTNER_REQUESTS }),
  ]);
  const ids = [...new Set(rows.filter((r) => unpad(r.BusinessPartner) === bp).map((r) => String(r.RequestID ?? "").trim()).filter(Boolean))];
  const documents = [];
  for (const id of ids) documents.push(...(await customerDocuments.list(services, id)));
  return { types, documents };
}
