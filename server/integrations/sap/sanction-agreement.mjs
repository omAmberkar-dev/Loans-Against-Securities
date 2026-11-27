/*
 * The sanction's agreement flow in SAP (human, 2026-11-17; src/utils/sanctionAgreement.js):
 *
 *   offerAgreement     the checker's Approve: the LAS rules on a throwaway copy, then the Dossier and
 *                      the agreement PDF to DMS + ZFS_LAS_WEB_T015 (D03, D04), then T001 SancStage 10
 *                      with CheckerApprovedBy / On. No security deal, no facility, no pledging.
 *   withdrawAgreement  the checker takes back an offer not signed yet: its D04 row is marked withdrawn,
 *                      and the application goes back to the maker (T001 Status 04, SancStage blank)
 *   recordSignature    the customer's signed agreement (from the portal, or the maker's upload of a
 *                      copy signed on paper): D05 to DMS + T015, T001 SancStage 20 with AgreementSignedOn
 *   expireAgreement    an offer past its last day (the job): T001 Status 03, SancStage 92
 *
 * Every step can be repeated after a failure: a document already linked for this version is not
 * uploaded again, and a T001 already at the next stage is left as it is. What is uploaded is built
 * from SAP's own rows (the workspace), never from the request.
 *
 * services: { lasSanction, documents (lasSanctionDoc), dms (lasDms), bp }.
 */
import { DomainError, command, localStamp } from "../../services/index.mjs";
import {
  AGREEMENT_DAYS,
  AGREEMENT_STAGE,
  SANC_STAGE,
  SIGNED_PDF_MAX,
  agreementComments,
  agreementExpiry,
  agreementId,
  isPdf,
  parseAgreementComments,
  sha256Hex,
} from "../../../src/utils/sanctionAgreement.js";
import { readFileSync } from "node:fs";
import { agreementFileName, agreementPdf, agreementValues } from "../../../src/modals/details/agreementPdf.js";
import { dossierFileName, dossierOf } from "../../../src/modals/details/sanctionMemo.js";
import { sanctionDossierPdf } from "../../../src/modals/details/sanctionDossierPdf.js";
import { documentsOfPartner } from "./customer-documents.mjs";
import { LAS_STATUS } from "../../../src/utils/lasStatus.js";
import { readCustomerDetails } from "./bp-details.mjs";
import { readCustomerIdentity } from "../tpi-collateral.mjs";
import { patchLasSanction, remarksPropertyOf, stagePropertyOf } from "./loan-sanction.mjs";
import { sanctionDocTypes, sanctionDocuments } from "./sanction-documents.mjs";

const unpad = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");

/* The agreement's template (config/sanction-agreement-template.json), read at every offer so an edit
   reaches the next agreement without a restart; incomplete, the offer is refused (503). */
const TEMPLATE = new URL("../../../config/sanction-agreement-template.json", import.meta.url);
export function loadAgreementTemplate() {
  let t;
  try {
    t = JSON.parse(readFileSync(TEMPLATE, "utf8"));
  } catch (e) {
    throw new DomainError(`The agreement template could not be read (config/sanction-agreement-template.json): ${e.message}`, 503);
  }
  if (!t?.version || !t.company?.name || !t.clauses?.length)
    throw new DomainError("The agreement template is incomplete (config/sanction-agreement-template.json: version, company and clauses).", 503);
  return t;
}
const sapUser = (u) => String(u || "").slice(0, 12);

/* The agreement flow is on once SAP's T001 has its stage field (lasSanction defaults.StageProperty). */
export const agreementFlowOn = (lasSanction) => !!stagePropertyOf(lasSanction);
/* Days an offer stays open (lasSanctionDoc defaults.AgreementDays). */
export const agreementDaysOf = (documents) => (Number(documents?.defaults?.AgreementDays) > 0 ? Number(documents.defaults.AgreementDays) : AGREEMENT_DAYS);

function stageProperty(services) {
  const prop = stagePropertyOf(services.lasSanction);
  if (!prop)
    throw new DomainError(
      "SAP is not ready for the agreement flow: ZFS_LAS_WEB_T001 has no SancStage yet (lasSanction defaults.StageProperty in config/sap-services.json). Nothing was changed.",
      503,
    );
  return prop;
}

/*
 * An application's offers and signature, from its T015 rows: { dossier, current (the offer not
 * withdrawn, latest version), signed (the signed copy of that version), nextVersion, offers }.
 */
export function agreementState(docs, types) {
  const withMeta = (d) => ({ ...d, ...parseAgreementComments(d.comments) });
  const offers = docs.filter((d) => d.docType === types.offered).map(withMeta).sort((a, b) => a.version - b.version);
  const current = [...offers].reverse().find((d) => !d.withdrawn) || null;
  const signedAll = docs.filter((d) => d.docType === types.signed).map(withMeta);
  const signed = current ? signedAll.find((d) => d.version === current.version) || null : null;
  const dossiers = docs.filter((d) => d.docType === types.dossier).map(withMeta);
  const dossier = (current && dossiers.find((d) => d.version === current.version)) || dossiers[dossiers.length - 1] || null;
  const nextVersion = Math.max(0, ...offers.map((o) => o.version)) + 1;
  return { offers, current, signed, dossier, nextVersion };
}

/* The application's T015 rows and their agreement state. */
export async function readAgreement(services, p) {
  const types = sanctionDocTypes(services.documents);
  const docs = await sanctionDocuments.list(services, p.companyCode, p.sapSrNo);
  return { types, docs, ...agreementState(docs, types) };
}

/* The checker's Approve in the agreement flow. `s` is the workspace as SAP holds it now. */
export async function offerAgreement(s, u, b, services) {
  const prop = stageProperty(services);
  // Every LAS rule first, on a copy (checker, four eyes, eligible collateral): nothing in SAP before.
  const draft = structuredClone(s);
  command(draft, u, "proposalAdvance", b, { agreementOffer: { agreementId: "(dry run)" } });
  const p = draft.proposals.find((x) => x.id === b.id);
  if (!p?.sapSrNo || !p.companyCode) throw new DomainError(`Application ${b.id} has no SAP request number, so no agreement can be offered for it.`, 409);
  if (!p.partner) throw new DomainError(`Application ${b.id} has no SAP business partner, so no agreement can be offered for it.`, 409);
  if (!(p.collateralLines || []).length) throw new DomainError(`Application ${b.id} has no collateral lines to pledge.`, 409);
  const today = localStamp().date;
  const state = await readAgreement(services, p);
  // An offer of an earlier Approve that failed later (T001 not moved yet) is reused, never made twice.
  const version = state.current && !state.signed ? state.current.version : state.nextVersion;
  const id = agreementId(p.companyCode, p.sapSrNo, version);

  // The customer as SAP's business partner holds them, for the Dossier and the agreement. Not
  // readable: the documents carry the name alone, and the approval goes on (it is still SAP's data).
  let customer = {};
  try {
    if (services.bp) customer = await readCustomerDetails(services.bp, p.partner);
  } catch (e) {
    console.error(`SANCTION_AGREEMENT_CUSTOMER_UNREAD application=${p.id}: ${e.message}`);
  }
  // Its PAN, Aadhaar, Udyam and demat numbers for the Dossier, masked (human, 2026-11-19). Not
  // readable: the Dossier goes without them, and the approval goes on.
  try {
    if (services.customerDocs?.requests) customer = { ...customer, identity: await readCustomerIdentity(services.customerDocs.requests, p.partner) };
  } catch (e) {
    console.error(`SANCTION_AGREEMENT_IDENTITY_UNREAD application=${p.id}: ${e.message}`);
  }
  const productName = s.products?.find((x) => x.id === p.productId)?.name || "";
  // The documents the customer provided at onboarding (human, 2026-11-19). Not readable: the Dossier
  // says so, and the approval goes on.
  let documents = null;
  try {
    if (services.customerDocs) documents = await documentsOfPartner(services.customerDocs, p.partner);
  } catch (e) {
    console.error(`SANCTION_AGREEMENT_DOCUMENTS_UNREAD application=${p.id}: ${e.message}`);
  }

  let dossier = state.dossier && state.dossier.version === version ? state.dossier : null;
  if (!dossier) {
    const bytes = sanctionDossierPdf(dossierOf(p, { productName, today, customer, documents, approval: { by: u.username, on: today } }));
    dossier = await sanctionDocuments.upload(
      services,
      {
        companyCode: p.companyCode,
        srNo: p.sapSrNo,
        docType: state.types.dossier,
        fileName: dossierFileName(p),
        bytes,
        comments: agreementComments({ type: state.types.dossier, version, sha256: await sha256Hex(bytes) }),
      },
      u.username,
    );
  }
  let offered = state.current && state.current.version === version ? state.current : null;
  let agreementBytes = null;
  if (!offered) {
    const template = loadAgreementTemplate();
    const values = agreementValues(p, { template, today, version, fees: p.fees, customer });
    let built;
    try {
      built = agreementPdf(template, values);
    } catch (e) {
      throw new DomainError(`The loan agreement could not be made: ${e.message}`, 503);
    }
    agreementBytes = built.bytes;
    const sha256 = await sha256Hex(agreementBytes);
    offered = await sanctionDocuments.upload(
      services,
      {
        companyCode: p.companyCode,
        srNo: p.sapSrNo,
        docType: state.types.offered,
        fileName: agreementFileName(values),
        bytes: agreementBytes,
        comments: agreementComments({ type: state.types.offered, version, sha256, signatureBlock: built.signatureBlock }),
      },
      u.username,
    );
    offered = { ...offered, ...parseAgreementComments(offered.comments) };
  }

  await patchLasSanction(p.companyCode, p.sapSrNo, { [prop]: SANC_STAGE.offered, CheckerApprovedBy: sapUser(u.username), CheckerApprovedOn: today }, services.lasSanction);
  return {
    agreementOffer: {
      agreementId: id,
      version,
      sha256: offered.sha256,
      signatureBlock: offered.signatureBlock,
      offeredOn: today,
      expiresOn: agreementExpiry(today, agreementDaysOf(services.documents)),
      dossier: { docNumber: dossier.docNumber, fileName: dossier.fileName },
      offered: { docNumber: offered.docNumber, fileName: offered.fileName },
      customerEmail: customer.email || "",
      // The customer on the portal (SAP's BusinessPartnerIDByExtSystem is PORTAL-<id>): who the "agreement sent" notice is for.
      portalCustomerId: /^PORTAL-(\d{1,10})$/.exec(String(customer.externalId || "").trim())?.[1] || "",
      reissue: version > 1,
    },
    // The file as offered, for the customer's e-mail (command.controller.mjs); never sent back to the screen.
    ...(agreementBytes && { agreementFile: { fileName: offered.fileName, bytes: agreementBytes } }),
  };
}

/* The checker withdraws an offer the customer has not signed: back to the maker. */
export async function withdrawAgreement(s, u, b, services) {
  const prop = stageProperty(services);
  const p = s.proposals.find((x) => x.id === b.id);
  if (!p || p.stage !== AGREEMENT_STAGE || p.sancStage !== SANC_STAGE.offered)
    throw new DomainError("Only an agreement the customer has not signed yet can be withdrawn.", 409);
  const reason = String(b.reference ?? "").trim();
  if (!reason) throw new DomainError("Give the reason for withdrawing the agreement.", 400);
  const state = await readAgreement(services, p);
  if (state.signed) throw new DomainError("The customer has already signed this agreement, so it cannot be withdrawn.", 409);
  if (state.current)
    await sanctionDocuments.setComments(
      services,
      state.current,
      agreementComments({ type: state.types.offered, version: state.current.version, sha256: state.current.sha256, signatureBlock: state.current.signatureBlock, withdrawn: true }),
      u.username,
    );
  const remarks = remarksPropertyOf(services.lasSanction);
  await patchLasSanction(
    p.companyCode,
    p.sapSrNo,
    { Status: LAS_STATUS.reversed, [prop]: "", ...(remarks && { [remarks]: `Agreement withdrawn: ${reason}`.slice(0, 255) }) },
    services.lasSanction,
  );
  return { agreementWithdrawn: { agreementId: state.current ? agreementId(p.companyCode, p.sapSrNo, state.current.version) : "" } };
}

/*
 * The signed agreement of application `p` (stage AGREEMENT_STAGE, SancStage 10, the offer not past
 * its last day). `input`: { bytes, by, originalSha256? (the portal's: must be the offer's),
 * signedSha256? (must be the file's) }. Repeated with the same file, it answers what it did.
 * → { agreementId, version, sha256, signedOn, duplicate? }
 */
export async function recordSignature(p, input, services, { today = localStamp().date } = {}) {
  const prop = stageProperty(services);
  if (!p || p.stage !== AGREEMENT_STAGE) throw new DomainError("This application has no agreement waiting for a signature.", 409);
  // `input.existing` { docNumber, docVersion? }: the portal put the signed PDF in DMS itself (no-database path); its bytes are read
  // from there, checked like any upload, and LAS links that document in T015 instead of uploading another copy.
  const bytes = input.existing ? (await sanctionDocuments.readDms(services, input.existing.docNumber, input.existing.docVersion)).bytes : input.bytes;
  if (!isPdf(bytes)) throw new DomainError("The signed agreement must be a PDF file.", 422);
  if (bytes.length > SIGNED_PDF_MAX) throw new DomainError(`The signed agreement is larger than ${SIGNED_PDF_MAX / 1024 / 1024} MB.`, 422);
  const sha256 = await sha256Hex(bytes);
  if (input.signedSha256 && String(input.signedSha256).toLowerCase() !== sha256) throw new DomainError("signedPdfSha256 does not match the signed PDF.", 422);

  const state = await readAgreement(services, p);
  if (!state.current) throw new DomainError("No agreement is on offer for this application.", 409);
  const id = agreementId(p.companyCode, p.sapSrNo, state.current.version);
  if (input.originalSha256 && String(input.originalSha256).toLowerCase() !== state.current.sha256)
    throw new DomainError("The agreement signed is not the one on offer (originalSha256 does not match). Reload it and sign again.", 409);

  // Signed already: the same file again is the same answer; another file is refused.
  if (state.signed) {
    if (state.signed.sha256 !== sha256) throw new DomainError("This agreement is already signed.", 409);
    if (p.sancStage === SANC_STAGE.offered)
      await patchLasSanction(p.companyCode, p.sapSrNo, { [prop]: SANC_STAGE.signed, AgreementSignedOn: state.signed.createdOn || today }, services.lasSanction);
    return { agreementId: id, version: state.current.version, sha256, signedOn: state.signed.createdOn || today, duplicate: true };
  }
  if (p.sancStage !== SANC_STAGE.offered) throw new DomainError("This agreement can no longer be signed.", 409);
  const expires = agreementExpiry(p.checkerApprovedOn, agreementDaysOf(services.documents));
  if (expires && today > expires) throw new DomainError(`This agreement expired on ${expires}.`, 409);

  const fileName = `Loan_Agreement_${p.companyCode}_${unpad(p.sapSrNo)}_v${state.current.version}_signed.pdf`;
  const comments = agreementComments({ type: state.types.signed, version: state.current.version, sha256 });
  if (input.existing)
    await sanctionDocuments.linkExisting(
      services,
      { companyCode: p.companyCode, srNo: p.sapSrNo, docNumber: input.existing.docNumber, docVersion: input.existing.docVersion, fileName, size: bytes.length, comments },
      input.by,
    );
  else await sanctionDocuments.upload(services, { companyCode: p.companyCode, srNo: p.sapSrNo, docType: state.types.signed, fileName, bytes, comments }, input.by);
  await patchLasSanction(p.companyCode, p.sapSrNo, { [prop]: SANC_STAGE.signed, AgreementSignedOn: today }, services.lasSanction);
  return { agreementId: id, version: state.current.version, sha256, signedOn: today };
}

/* An offer past its last day (the job): rejected as expired. */
export async function expireAgreement(p, services, expires) {
  const prop = stageProperty(services);
  const remarks = remarksPropertyOf(services.lasSanction);
  await patchLasSanction(
    p.companyCode,
    p.sapSrNo,
    { Status: LAS_STATUS.rejected, [prop]: SANC_STAGE.expired, ...(remarks && { [remarks]: `Agreement not signed by ${expires}: expired` }) },
    services.lasSanction,
  );
}

/* TPI pledged every line (the job): SancStage 30 with PledgedOn. */
export async function markPledged(p, services, today = localStamp().date) {
  const prop = stageProperty(services);
  await patchLasSanction(p.companyCode, p.sapSrNo, { [prop]: SANC_STAGE.pledged, PledgedOn: today }, services.lasSanction);
}
