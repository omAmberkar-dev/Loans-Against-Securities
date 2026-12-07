/*
 * The memos the checker's Approve emails, kept as documents in SAP (human, 2026-12-07):
 *
 *   Sanction Memo   -> ZFS_LAS_WEB_T015 (service "lasSanctionDoc", entity set LasSanctionDocument), keyed by the application (CompanyCode + SrNo)
 *   Drawdown Memo  -> ZFS_LAS_WEB_T016 (service "lasDrawdownDoc", entity set LasDrawdownDocument), keyed by the drawdown request
 *
 * The same write the agreement's Dossier uses (sanction-documents.mjs upload): the PDF to SAP DMS (lasDms), then the link row. T015 and T016
 * have no DocType column, so the type is in Comments (agreementComments). The types already exist in SAP's category C65 (DmsDocType read
 * 2026-12-07): D01 "Sanction Letter" for the Sanction Memo, D02 "Drawdown Letter" for the Drawdown Memo; config/sap-services.json holds them
 * (defaults.DocTypes.memo), so no new type is created.
 *
 * Once per memo: a link row of that type for the application is the answer to a replayed approval. A failure is logged and never fails the
 * approval or holds the email (saveMemoDocumentQuietly); MEMO_DOCS=off skips the save (tests, rollback).
 */
import { DomainError } from "../../services/errors.mjs";
import { sha256Hex } from "../../services/sha256.mjs";
import { agreementComments } from "../../../src/utils/sanctionAgreement.js";
import { optionalSapService } from "./customer.mjs";
import { sanctionDocuments } from "./sanction-documents.mjs";

export const MEMO_KINDS = {
  sanction: { service: "lasSanctionDoc", set: undefined, table: "ZFS_LAS_WEB_T015", label: "Sanction Memo" },
  drawdown: { service: "lasDrawdownDoc", set: "LasDrawdownDocument", table: "ZFS_LAS_WEB_T016", label: "Drawdown Memo" },
};
export const memoDocsOn = () => String(process.env.MEMO_DOCS || "").toLowerCase() !== "off";

const text = (v) => String(v ?? "").trim();
const isPdf = (bytes) => Buffer.from(bytes || []).subarray(0, 5).toString() === "%PDF-";

/*
 * Saves the memo: { kind: "sanction" | "drawdown", companyCode, srNo, fileName, bytes, username }. Resolves { existing, docNumber }; throws when
 * SAP cannot store it. `deps` swaps the services and the two SAP operations for the tests.
 */
export async function saveMemoDocument({ kind, companyCode, srNo, fileName, bytes, username }, deps = {}) {
  const spec = MEMO_KINDS[kind];
  if (!spec) throw new DomainError(`Unknown memo kind "${kind}".`, 500);
  if (!isPdf(bytes)) throw new DomainError(`The ${spec.label} is not a PDF, so it was not stored in SAP.`, 500);
  const documents = deps.documents ?? optionalSapService(spec.service);
  const dms = deps.dms ?? optionalSapService("lasDms");
  if (!documents || !dms) throw new DomainError(`SAP is not set up for the ${spec.label} (${spec.service} / lasDms in config/sap-services.json).`, 503);
  const type = text(documents.defaults?.DocTypes?.memo);
  if (!type) throw new DomainError(`The ${spec.label}'s DMS type is not configured (${spec.service} defaults.DocTypes.memo).`, 503);

  const services = { documents, dms, docTypes: deps.docTypes ?? optionalSapService("lasDocTypes") };
  const rows = await (deps.list || sanctionDocuments.list)(services, companyCode, srNo, spec.set);
  const held = rows.find((d) => d.docType === type);
  if (held) return { existing: true, docNumber: held.docNumber };

  const doc = await (deps.upload || sanctionDocuments.upload)(
    services,
    {
      ...(spec.set && { set: spec.set, table: spec.table }),
      companyCode,
      srNo,
      docType: type,
      fileName,
      bytes,
      comments: agreementComments({ type, version: 1, sha256: sha256Hex(bytes) }),
    },
    username,
  );
  return { existing: false, docNumber: doc.docNumber };
}

/* The approval's call: never throws. { skipped } | { existing, docNumber } | { error }. */
export async function saveMemoDocumentQuietly(args, deps) {
  if (!memoDocsOn() || !text(args?.companyCode) || !text(args?.srNo)) return { skipped: true };
  try {
    return await saveMemoDocument(args, deps);
  } catch (e) {
    console.error(`MEMO_DOCUMENT_FAILED ${args.kind} ${args.companyCode}-${args.srNo}: ${e.message}`);
    return { error: e.message };
  }
}
