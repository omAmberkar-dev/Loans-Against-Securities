/*
 * A sanction application's documents (human, 2026-11-17): the Dossier the checker approved, the loan
 * agreement as offered and as signed. The files live in SAP DMS (ZFS_SB_ALMDMSDOC_O4_API, "lasDms",
 * as the customer documents do: customer-documents.mjs); which file belongs to which application is
 * a row of ZFS_LAS_WEB_T015 (ZAPI_FS_LAS_WEB_T015_O4, "lasSanctionDoc", entity set
 * LasSanctionDocument), keyed CompanyCode + SrNo + DocNumber, with DocCategory C65. T015 has no
 * DocType field (read 2026-11-18), so the type (D03 Dossier, D04 agreement as offered, D05 as signed:
 * lasSanctionDoc defaults) travels in Comments with the version and SHA-256 (agreementComments), and
 * its name is SAP's: the DMS document types of category C65 (ZFS_T_018, "lasDocTypes"), read from SAP;
 * LAS's own name only for a type SAP does not list yet. Every file is a PDF.
 *
 *   list(services, companyCode, srNo)                 the application's rows, as documents
 *   upload(services, { companyCode, srNo, docType, fileName, bytes, comments }, username)
 *                                                      DMS Upload, then the T015 row; a refused row
 *                                                      flags the DMS document for deletion
 *   setComments(services, doc, comments, username)    PATCH the row's Comments (If-Match)
 *   content(services, companyCode, srNo, docNumber)   { fileName, mimeType, bytes } of a linked file
 *
 * services: { documents (lasSanctionDoc), dms (lasDms), docTypes (lasDocTypes, optional: SAP's names) }. Nothing here decides who may do what: the
 * callers (sanction-agreement.mjs, the portal's agreements) check that first.
 */
import { DomainError, localStamp } from "../../services/index.mjs";
import { AGREEMENT_DOC_LABELS, base64ToBytes, bytesToBase64, parseAgreementComments } from "../../../src/utils/sanctionAgreement.js";
import { baseName, toSapBase64 } from "../../services/customer-document-rules.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { dmsPath, undone } from "./customer-documents.mjs";
import { readAll } from "./security-class.mjs";

export const SANCTION_DOCUMENT_SET = "LasSanctionDocument";

const quote = (v) => String(v ?? "").replace(/'/g, "''");
const unpad = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const sapUser = (username) => String(username || "").slice(0, 12);
const ok = (res) => res.status >= 200 && res.status < 300;
const refused = (what, res) =>
  res.status === 502
    ? new DomainError(`SAP could not be reached, so ${what} was not stored. ${odataErrorMessage(res.body)}`, 503)
    : new DomainError(`SAP refused ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);

/* T015's key as SAP keeps it: the SrNo without leading zeros, as LasSanction's. */
export const sanctionDocPath = (companyCode, srNo, docNumber) =>
  `${SANCTION_DOCUMENT_SET}(CompanyCode='${quote(companyCode)}',SrNo='${quote(String(srNo ?? "").trim())}',DocNumber='${quote(unpad(docNumber))}')`;

/* lasSanctionDoc's category and the three document types. */
export function sanctionDocTypes(service) {
  const d = service?.defaults || {};
  const types = d.DocTypes || {};
  const category = String(d.Category ?? "").trim();
  if (!category || !types.dossier || !types.offered || !types.signed)
    throw new DomainError("The sanction documents' DMS category and types are not configured (lasSanctionDoc defaults in config/sap-services.json).", 503);
  return { category, dossier: types.dossier, offered: types.offered, signed: types.signed };
}

/*
 * SAP's names of the category's document types (DmsDocType of C65: D01 Sanction Letter, D02 Drawdown
 * Letter, …), by code; an empty map when they cannot be read (LAS's own names are used then). Read once
 * per process: they are LMS customizing.
 */
let labels = null;
export async function sanctionDocLabels(docTypes, category) {
  if (labels) return labels;
  try {
    const rows = await readAll(docTypes, "DmsDocType", `$filter=${encodeURIComponent(`Category eq '${quote(category)}'`)}`, "sanction document types");
    labels = new Map(rows.map((t) => [String(t.DocType ?? "").trim(), String(t.Description ?? "").trim()]).filter(([k, v]) => k && v));
  } catch (e) {
    console.error(`SAP_SANCTION_DOC_TYPES_UNREAD category=${category}: ${e.message}`);
    return new Map();
  }
  return labels;
}

/* A T015 row as the screens and the agreement flow know it: its type from Comments (T015 has no DocType). */
const typeOf = (r) => String(r.DocType ?? "").trim() || parseAgreementComments(r.Comments).type;
export const toSanctionDoc = (r) => ({
  companyCode: String(r.CompanyCode ?? "").trim(),
  srNo: unpad(r.SrNo),
  docNumber: unpad(r.DocNumber),
  docVersion: r.DocVersion || "00",
  category: r.DocCategory || "",
  docType: typeOf(r),
  label: labels?.get(typeOf(r)) || AGREEMENT_DOC_LABELS[typeOf(r)] || r.Description || "Document",
  fileName: r.FileName || "",
  mimeType: r.MimeType || "",
  size: Number(r.FileSize) || 0,
  comments: r.Comments || "",
  createdBy: String(r.CreatedBy || "").toLowerCase(),
  createdOn: r.CreatedDate || "",
  etag: r["@odata.etag"] || "",
});

/* `set` is the link table's entity set: T015's LasSanctionDocument unless a caller reads another with the same columns (T016, memo-documents.mjs). */
export async function list(services, companyCode, srNo, set = SANCTION_DOCUMENT_SET) {
  if (services.docTypes) await sanctionDocLabels(services.docTypes, services.documents?.defaults?.Category || sanctionDocTypes(services.documents).category);
  const filter = `CompanyCode eq '${quote(companyCode)}' and SrNo eq '${quote(String(srNo ?? "").trim())}'`;
  const rows = await readAll(services.documents, set, `$filter=${encodeURIComponent(filter)}`, "sanction documents");
  return rows.map(toSanctionDoc).sort((a, b) => a.docType.localeCompare(b.docType) || Number(a.docNumber) - Number(b.docNumber));
}

/* input: { companyCode, srNo, docType, fileName, bytes (Uint8Array), comments }; `comments` must name
   the type (agreementComments({ type })), as T015 keeps it nowhere else. */
export async function upload(services, input, username) {
  // input.set / input.table: another link table with T015's columns (T016, memo-documents.mjs); its category is its own default.
  const set = input.set || SANCTION_DOCUMENT_SET;
  const table = input.table || "ZFS_LAS_WEB_T015";
  const category = input.set ? services.documents?.defaults?.Category : sanctionDocTypes(services.documents).category;
  if (!category) throw new DomainError(`The DMS category of ${table} is not configured (config/sap-services.json).`, 503);
  const fileName = baseName(input.fileName);
  if (!input.companyCode || !input.srNo || !input.docType || !fileName || !input.bytes?.length)
    throw new DomainError("A sanction document needs its application, type, file name and content.", 400);
  // SAP's name of the type (DmsDocType), else LAS's own.
  const named = services.docTypes ? (await sanctionDocLabels(services.docTypes, category)).get(input.docType) : "";
  const description = String(named || AGREEMENT_DOC_LABELS[input.docType] || input.docType).slice(0, 40);
  const body = { FileName: fileName, MimeType: "application/pdf", Description: description, Content: toSapBase64(bytesToBase64(input.bytes)) };
  const up = await sapRequest(services.dms, "POST", "Document/SAP__self.Upload", "", body);
  if (!ok(up)) throw refused(`the document ${fileName}`, up);
  const docNumber = unpad(up.body?.DocumentNumber),
    docVersion = up.body?.DocumentVersion || "00";
  if (!docNumber) throw new DomainError(`SAP stored ${fileName} but did not return its document number. Check DMS before trying again.`, 502);
  const stamp = localStamp();
  const row = {
    CompanyCode: input.companyCode,
    SrNo: String(input.srNo).trim(),
    DocNumber: docNumber,
    DocVersion: docVersion,
    DocCategory: category,
    // No DocType: T015 has none; the type is in Comments (agreementComments).
    Description: description,
    FileName: fileName,
    MimeType: "application/pdf",
    FileSize: input.bytes.length,
    DocDate: stamp.date,
    Comments: String(input.comments || "").slice(0, 255),
    CreatedBy: sapUser(username),
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
  };
  const link = await sapRequest(services.documents, "POST", set, "", row);
  if (!ok(link))
    throw await undone(services, docNumber, docVersion, refused(`the link of document ${docNumber} to application ${input.companyCode}/${unpad(input.srNo)} (${table})`, link));
  return toSanctionDoc({ ...row, ...(link.body && typeof link.body === "object" ? link.body : {}), DocNumber: docNumber });
}

/* The row's Comments changed (an offer withdrawn): read for its ETag, then PATCH. */
export async function setComments(services, doc, comments, username) {
  const path = sanctionDocPath(doc.companyCode, doc.srNo, doc.docNumber);
  const read = await sapRequest(services.documents, "GET", path);
  if (!ok(read)) throw refused(`the document link ${doc.docNumber}`, read);
  const stamp = localStamp();
  const res = await sapRequest(
    services.documents,
    "PATCH",
    path,
    "",
    { Comments: String(comments || "").slice(0, 255), ChangedBy: sapUser(username), ChangedDate: stamp.date, ChangedTime: stamp.time },
    { "If-Match": read.body?.["@odata.etag"] || "*" },
  );
  if (!ok(res)) throw refused(`the change of document link ${doc.docNumber}`, res);
}

/* The stored version's file, only when T015 links it to this application. */
export async function content(services, companyCode, srNo, docNumber) {
  if (!/^\d{1,25}$/.test(String(docNumber ?? ""))) throw new DomainError("Enter a valid document number.", 400);
  const res = await sapRequest(services.documents, "GET", sanctionDocPath(companyCode, srNo, docNumber));
  if (res.status === 404) throw new DomainError(`Document ${unpad(docNumber)} is not linked to application ${companyCode}/${unpad(srNo)}.`, 404);
  if (!ok(res)) throw refused(`the document link ${unpad(docNumber)}`, res);
  const row = res.body;
  const file = await sapRequest(services.dms, "GET", `${dmsPath(row.DocNumber, row.DocVersion)}/SAP__self.GetOriginal()`);
  if (!ok(file)) throw refused(`document ${unpad(row.DocNumber)}`, file);
  const bytes = base64ToBytes(file.body?.Content || "");
  if (!bytes.length) throw new DomainError(`SAP returned document ${unpad(row.DocNumber)} without its file content.`, 502);
  return { fileName: row.FileName || `document-${unpad(row.DocNumber)}.pdf`, mimeType: row.MimeType || "application/pdf", bytes, doc: toSanctionDoc(row) };
}

/* The original of a DMS document by its number (version 00 unless given), whoever linked it: { bytes }. For a file another party
   put in DMS (the portal's signed agreement) before LAS links it. */
export async function readDms(services, docNumber, docVersion = "00") {
  if (!/^\d{1,25}$/.test(String(docNumber ?? ""))) throw new DomainError("Enter a valid document number.", 400);
  const file = await sapRequest(services.dms, "GET", `${dmsPath(docNumber, docVersion)}/SAP__self.GetOriginal()`);
  if (!ok(file)) throw refused(`document ${unpad(docNumber)}`, file);
  const bytes = base64ToBytes(file.body?.Content || "");
  if (!bytes.length) throw new DomainError(`SAP returned document ${unpad(docNumber)} without its file content.`, 502);
  return { bytes, fileName: file.body?.FileName || "" };
}

/* Links a DMS document somebody else already uploaded to the application (T015 row), with no upload. input: { companyCode, srNo,
   docNumber, docVersion?, fileName, size, comments }. A refused link leaves the DMS document alone: it is not LAS's. */
export async function linkExisting(services, input, username) {
  const { category } = sanctionDocTypes(services.documents);
  const stamp = localStamp();
  const docNumber = unpad(input.docNumber);
  const named = services.docTypes ? (await sanctionDocLabels(services.docTypes, category)).get(parseAgreementComments(input.comments).type) : "";
  const description = String(named || AGREEMENT_DOC_LABELS[parseAgreementComments(input.comments).type] || "Document").slice(0, 40);
  const row = {
    CompanyCode: input.companyCode,
    SrNo: String(input.srNo).trim(),
    DocNumber: docNumber,
    DocVersion: input.docVersion || "00",
    DocCategory: category,
    Description: description,
    FileName: baseName(input.fileName),
    MimeType: "application/pdf",
    FileSize: Number(input.size) || 0,
    DocDate: stamp.date,
    Comments: String(input.comments || "").slice(0, 255),
    CreatedBy: sapUser(username),
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
  };
  const link = await sapRequest(services.documents, "POST", SANCTION_DOCUMENT_SET, "", row);
  if (!ok(link)) throw refused(`the link of document ${docNumber} to application ${input.companyCode}/${unpad(input.srNo)} (ZFS_LAS_WEB_T015)`, link);
  return toSanctionDoc({ ...row, ...(link.body && typeof link.body === "object" ? link.body : {}), DocNumber: docNumber });
}

export const sanctionDocuments = { list, upload, setComments, content, readDms, linkExisting };
