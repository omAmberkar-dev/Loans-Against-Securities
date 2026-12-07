/*
 * The sanction's agreement stage (human, 2026-11-17): the checker's Approve no longer creates the
 * facility. It offers the customer the loan agreement; once the customer signs it (on the portal, or
 * the maker uploads a signed copy), LAS initiates TPI pledging; once TPI has pledged every line, LAS
 * creates the facility in SAP (the Sanction No) and only then is the sanction drawable.
 *
 * SAP holds the stage on ZFS_LAS_WEB_T001 (SancStage, docs/abap/ZFS_LAS_WEB_T001-T015-sanction-
 * agreement.md); Status stays 01 until the facility exists. The documents are SAP DMS files linked
 * in ZFS_LAS_WEB_T015 (category C65: D03 Dossier, D04 agreement as offered, D05 as signed).
 *
 * Plain data and pure helpers, for the server and the screens alike.
 */

/* ZFS_LAS_WEB_T001 SancStage (domain ZDO_LAS_SANC_STAGE). Blank: with the maker or checker. */
export const SANC_STAGE = { offered: "10", signed: "20", pledged: "30", facility: "40", declined: "91", expired: "92" };
export const SANC_STAGE_LABELS = {
  [SANC_STAGE.offered]: "Agreement offered",
  [SANC_STAGE.signed]: "Agreement signed",
  [SANC_STAGE.pledged]: "Pledged",
  [SANC_STAGE.facility]: "Facility created",
  [SANC_STAGE.declined]: "Declined by customer",
  [SANC_STAGE.expired]: "Agreement expired",
};
/* What happens next, in words, for the screens. */
export const SANC_STAGE_NEXT = {
  [SANC_STAGE.offered]: "Waiting for the customer to sign the agreement",
  [SANC_STAGE.signed]: "Waiting for TPI to pledge the collateral",
  [SANC_STAGE.pledged]: "Creating the facility in SAP",
};
export const sancStageLabel = (code) => SANC_STAGE_LABELS[String(code ?? "").trim()] || "";
/* The stages between the checker's approval and the facility: Status 01, not the checker's any more. */
export const IN_AGREEMENT = new Set([SANC_STAGE.offered, SANC_STAGE.signed, SANC_STAGE.pledged]);
export const inAgreement = (code) => IN_AGREEMENT.has(String(code ?? "").trim());

/*
 * LAS's stage number for an application in IN_AGREEMENT (the workspace's p.stage): below 31 on
 * purpose, so nothing treats it as sanctioned (drawable, Sanctions, "Complete …"), and not 10/20/30,
 * so nothing treats it as the maker's or the checker's (pending, editable, deletable).
 */
export const AGREEMENT_STAGE = 25;
export const awaitingAgreement = (p) => !!p && p.stage === AGREEMENT_STAGE;

/* The T015 document types (DMS category C65), from lasSanctionDoc's defaults in config/sap-services.json. */
export const AGREEMENT_DOC = { dossier: "D03", offered: "D04", signed: "D05" };
// D01 / D02 are SAP's own types of category C65 (Sanction Letter, Drawdown Letter) that hold the approval memos (memo-documents.mjs): LAS's names for them only if SAP's list cannot be read.
export const AGREEMENT_DOC_LABELS = { D01: "Sanction Memo", D02: "Drawdown Memo", D03: "Sanction Dossier", D04: "Loan Agreement (as offered)", D05: "Loan Agreement (signed)" };

/* Days an offered agreement stays open (SANCTION_AGREEMENT_DAYS on the server; this is the default). */
export const AGREEMENT_DAYS = 15;

/* "<companyCode>-<srNo>-<version>" (e.g. 1000-55-1): the agreement's id on the portal. URL-safe, as the
   portal uses it as a path segment (^[A-Za-z0-9_-]{1,40}$, contract v2); the slash form is the customer-facing
   `reference` (agreementPdf.js agreementReference). The older slash form still parses. */
export const agreementId = (companyCode, srNo, version) =>
  `${String(companyCode ?? "").trim()}-${String(srNo ?? "").trim().replace(/^0+(?=\d)/, "")}-${Number(version) || 1}`;
export function parseAgreementId(id) {
  const m = /^([A-Za-z0-9]{1,4})[-/](\d{1,8})[-/](\d{1,3})$/.exec(String(id ?? "").trim());
  return m ? { companyCode: m[1], srNo: m[2], version: Number(m[3]) } : null;
}

/*
 * What T015's Comments (255) carries for every sanction document (human, 2026-11-18: T015 has no
 * DocType field, so the type travels here; SAP's DMS type list names it): "type=<D03|D04|D05>
 * v<version> sha256=<hex of the file as stored>", for an offered agreement also "sig=<page>,<x>,<y>,
 * <width>,<height>" (where the Borrower signs, PDF points from the bottom-left: agreementPdf.js), and
 * " withdrawn" once the checker withdrew that offer. About 130 characters at most.
 */
export function agreementComments({ type = "", version, sha256, signatureBlock = null, withdrawn = false }) {
  const sig = signatureBlock ? ` sig=${[signatureBlock.page, signatureBlock.x, signatureBlock.y, signatureBlock.width, signatureBlock.height].join(",")}` : "";
  return `${type ? `type=${type} ` : ""}v${Number(version) || 1} sha256=${sha256}${sig}${withdrawn ? " withdrawn" : ""}`;
}
export function parseAgreementComments(s) {
  const t = String(s ?? "");
  const type = /\btype=(\w{1,3})\b/.exec(t),
    v = /\bv(\d{1,3})\b/.exec(t),
    h = /\bsha256=([0-9a-f]{64})\b/i.exec(t),
    g = /\bsig=(\d+),([\d.]+),([\d.]+),([\d.]+),([\d.]+)\b/.exec(t);
  return {
    type: type ? type[1] : "",
    version: v ? Number(v[1]) : 0,
    sha256: h ? h[1].toLowerCase() : "",
    signatureBlock: g ? { page: Number(g[1]), x: Number(g[2]), y: Number(g[3]), width: Number(g[4]), height: Number(g[5]) } : null,
    withdrawn: /\bwithdrawn\b/.test(t),
  };
}

/* The offer's last day: the approval date plus `days` (YYYY-MM-DD). */
export function agreementExpiry(offeredOn, days = AGREEMENT_DAYS) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(offeredOn ?? ""))) return "";
  const d = new Date(`${offeredOn}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (Number(days) > 0 ? Number(days) : AGREEMENT_DAYS));
  return d.toISOString().slice(0, 10);
}

/* SHA-256 of bytes, lower-case hex (Web Crypto: the browser and Node 18+ alike). */
export async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* Standard base64 ⇄ bytes, without Buffer (the browser has none). */
export function base64ToBytes(b64) {
  const bin = atob(String(b64 ?? "").replace(/[\r\n\s]/g, "").replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function bytesToBase64(bytes) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}
/* A real PDF starts with "%PDF-". */
export const isPdf = (bytes) => bytes?.length > 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
/* The largest signed agreement LAS takes (the portal's and the maker's alike). */
export const SIGNED_PDF_MAX = 10 * 1024 * 1024;
