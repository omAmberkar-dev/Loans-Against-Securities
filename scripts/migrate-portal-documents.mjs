/*
 * One-off: move the Customer Onboarding portal's documents from an export file into SAP (2026-11-26).
 * The files go to DMS (lasDms Upload, as server/integrations/sap/customer-documents.mjs does), and an onboarding
 * document is linked to its customer request by a ZFS_LAS_WEB_T017 row (service lasDoc, LasCustomerDocument, with State S,
 * RoundNo 1, Source MIGRATED, OriginalName, Sha256, UploadedAt and UploadedByUser MIGRATION). A communication
 * attachment gets no link: its DMS number is returned for the caller to store (T034).
 *
 *   node --env-file-if-exists=.env scripts/migrate-portal-documents.mjs export.json --dry-run
 *   node --env-file-if-exists=.env scripts/migrate-portal-documents.mjs export.json
 *
 * Run from the repository root, with the .env the server uses (SAP login). Input: a JSON array of
 *   { id, requestId, docType, fileName, mime, base64, sha256, kind?, holder? }
 *   docType  the shared document type id (pan, gstin, passport, other, ...) or a SAP code D01..D06
 *   base64   the file as standard base64
 *   sha256   hex of the file's bytes; when given it must match, else the row fails
 *   kind     "onboarding" (default: DMS + T017 link) or "communication" (DMS only)
 *   holder   who the document is about, as the link's Holder (default: the customer)
 * Output: <export>.result.json, one row per input row: { id, status: uploaded|skipped|failed|dry-run,
 *   docNumber, docVersion, message }. Idempotent: a row already "uploaded" in that file is not sent again, and an
 *   onboarding row whose request already has a link of the same type and file name is skipped. A failed row does not
 *   stop the others. The business rules of the screens (request locked, one file per type) are NOT applied here.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { sapRequest, odataErrorMessage } from "../server/integrations/sap/client.mjs";
import { sapService } from "../server/integrations/sap/customer.mjs";
import { readCustomerDocumentTypes } from "../server/integrations/sap/document-types.mjs";
import { readAll } from "../server/integrations/sap/security-class.mjs";
import { CUSTOMER_DOCUMENT_SET, undone } from "../server/integrations/sap/customer-documents.mjs";
import { labelOfType, sapCodeOf, typeIdOfSap } from "../server/services/document-requirements.mjs";
import { baseName, mimeTypeOf, requestIdProblem, toSapBase64 } from "../server/services/customer-document-rules.mjs";
import { localStamp } from "../server/services/index.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const dry = args.includes("--dry-run");
if (!file || !existsSync(file)) throw new Error("Give the export file: node scripts/migrate-portal-documents.mjs export.json [--dry-run]");

const rows = JSON.parse(readFileSync(file, "utf8"));
if (!Array.isArray(rows)) throw new Error("The export must be a JSON array of rows.");
const resultFile = file.replace(/\.json$/i, "") + ".result.json";
const before = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : [];
const results = new Map(before.map((r) => [String(r.id), r]));

const quote = (v) => String(v ?? "").replace(/'/g, "''");
const unpad = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const ok = (res) => res.status >= 200 && res.status < 300;
const save = () => writeFileSync(resultFile, JSON.stringify(rows.map((r) => results.get(String(r.id))).filter(Boolean), null, 2));

/* The type of a row: { typeId, code } from a shared id or a SAP code. */
function typeOf(row) {
  const given = String(row.docType ?? "").trim();
  if (/^D0[1-6]$/.test(given)) return { typeId: typeIdOfSap(given), code: given };
  return { typeId: given || "other", code: sapCodeOf(given || "other") };
}

function problem(row) {
  if (!row.id) return "The row has no id.";
  if (!row.fileName) return "The row has no fileName.";
  if (!row.base64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(String(row.base64))) return "The row's base64 is missing or not standard base64.";
  const bytes = Buffer.from(String(row.base64), "base64");
  if (!bytes.length) return "The file is empty.";
  if (row.sha256 && createHash("sha256").update(bytes).digest("hex") !== String(row.sha256).toLowerCase()) return "The file does not match its sha256.";
  if ((row.kind || "onboarding") === "onboarding") return requestIdProblem(row.requestId);
  return "";
}

const services = dry
  ? null
  : { documents: sapService("lasDoc"), dms: sapService("lasDms"), docTypes: sapService("lasDocTypes") };
const category = dry ? "" : (await readCustomerDocumentTypes(services.docTypes)).category;
const linksOf = new Map();
async function links(requestId) {
  if (!linksOf.has(requestId))
    linksOf.set(
      requestId,
      await readAll(services.documents, CUSTOMER_DOCUMENT_SET, `$filter=${encodeURIComponent(`RequestID eq '${quote(requestId)}'`)}`, "documents of a request"),
    );
  return linksOf.get(requestId);
}

for (const row of rows) {
  const id = String(row.id);
  const prior = results.get(id);
  if (prior?.status === "uploaded") continue;
  const kind = row.kind || "onboarding";
  const out = (status, extra = {}) => {
    results.set(id, { id, status, ...extra });
    save();
  };
  try {
    const why = problem(row);
    if (why) {
      out("failed", { message: why });
      continue;
    }
    if (dry) {
      out("dry-run", { message: "Valid; nothing sent." });
      continue;
    }
    const { typeId, code } = typeOf(row);
    const name = baseName(row.fileName);
    if (kind === "onboarding") {
      const held = (await links(row.requestId)).find((l) => (l.DocTypeId || typeIdOfSap(l.DocType)) === typeId && l.FileName === name);
      if (held) {
        out("skipped", { docNumber: unpad(held.DocNumber), docVersion: held.DocVersion || "00", message: "The request already has this file under this type." });
        continue;
      }
    }
    const description = String(labelOfType(typeId)).slice(0, 40);
    const body = { FileName: name, MimeType: row.mime || mimeTypeOf(name), Description: description, Content: toSapBase64(row.base64) };
    const up = await sapRequest(services.dms, "POST", "Document/SAP__self.Upload", "", body);
    if (!ok(up)) {
      out("failed", { message: `DMS refused the file: ${odataErrorMessage(up.body, `HTTP ${up.status}.`)}` });
      continue;
    }
    const docNumber = unpad(up.body?.DocumentNumber);
    const docVersion = up.body?.DocumentVersion || "00";
    if (!docNumber) {
      out("failed", { message: "DMS stored the file but gave no document number. Check DMS before running again." });
      continue;
    }
    if (kind !== "onboarding") {
      out("uploaded", { docNumber, docVersion, message: "DMS only; no link written." });
      continue;
    }
    const stamp = localStamp();
    const link = await sapRequest(services.documents, "POST", CUSTOMER_DOCUMENT_SET, "", {
      RequestID: row.requestId,
      DocNumber: docNumber,
      DocVersion: docVersion,
      DocCategory: category,
      DocType: code,
      Holder: String(row.holder ?? "").trim(),
      DocTypeId: typeId,
      Description: description,
      FileName: name,
      MimeType: body.MimeType,
      FileSize: Buffer.from(String(row.base64), "base64").length,
      Comments: "",
      // The no-database columns of T017 (service lasDoc, zfs_sd_lasdoc): a migrated document is submitted, round 1.
      State: "S",
      RoundNo: 1,
      Source: "MIGRATED",
      OriginalName: String(row.fileName).slice(0, 200),
      Sha256: String(row.sha256 || createHash("sha256").update(Buffer.from(String(row.base64), "base64")).digest("hex")).toLowerCase(),
      UploadedAt: new Date().toISOString(),
      UploadedByUser: "MIGRATION",
      CreatedBy: "MIGRATION",
      CreatedDate: stamp.date,
      CreatedTime: stamp.time,
    });
    if (!ok(link)) {
      const error = await undone(services, docNumber, docVersion, new Error(`The link was refused: ${odataErrorMessage(link.body, `HTTP ${link.status}.`)}`));
      out("failed", { message: error.message });
      continue;
    }
    linksOf.delete(row.requestId);
    out("uploaded", { docNumber, docVersion });
  } catch (e) {
    out("failed", { message: String(e?.message || e) });
  }
}

const all = [...results.values()];
const count = (s) => all.filter((r) => r.status === s).length;
console.log(`${rows.length} rows: ${count("uploaded")} uploaded, ${count("skipped")} skipped, ${count("failed")} failed, ${count("dry-run")} checked (dry run). Results: ${resultFile}`);
if (count("failed")) process.exitCode = 1;
