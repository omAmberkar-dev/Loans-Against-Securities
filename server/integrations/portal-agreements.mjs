/*
 * A portal customer's loan agreements (human, 2026-11-17; the contract the portal builds against is
 * docs/CO-PROMPT-SANCTION-AGREEMENT.md). The customer is found by PORTAL-<portalId> (portal-customer.mjs);
 * only their own applications' agreements are listed, opened, signed or declined: another's is a 404,
 * like one that does not exist.
 *
 *   listAgreements(portalId)                       every agreement offered to the customer, with its status
 *   agreementContent(portalId, agreementId)        the PDF: the signed copy once signed, else as offered
 *   signAgreement(body)                            the signed PDF from the portal (sanction-agreement.mjs
 *                                                  recordSignature), its evidence kept (portal-agreement-store.mjs),
 *                                                  then pledging initiated (pledging.controller.mjs)
 *   declineAgreement(body)                         the customer's decline, with the reason
 *
 * SAP is read and written through the portal's scope of the job relay (app.mjs, sap/client.mjs
 * runPortalAgreementWrite): only this application's T001 row, its T015 rows and DMS uploads.
 */
import { DomainError, localStamp } from "../services/index.mjs";
import {
  SANC_STAGE,
  agreementExpiry,
  agreementId,
  base64ToBytes,
  parseAgreementId,
} from "../../src/utils/sanctionAgreement.js";
import { BELONGS_TO, feeFromSap, readFeeRows } from "./sap/fee-register.mjs";
import { agreementReference } from "../../src/modals/details/agreementPdf.js";
import { agreementServices, sapService } from "./sap/customer.mjs";
import { agreementDaysOf, agreementFlowOn, declineAgreement as declineInSap, readAgreement, recordSignature } from "./sap/sanction-agreement.mjs";
import { sanctionDocuments } from "./sap/sanction-documents.mjs";
import { readCustomerLoans } from "./customer-journey.mjs";
import { initiateAfterSignature } from "../controllers/pledging.controller.mjs";
import { readAgreementEvidence, recordAgreementEvidence } from "../workspace/portal-agreement-store.mjs";

const text = (v) => String(v ?? "").trim();
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");
/* A refusal the customer may read as it is. */
const refuse = (message, status) => Object.assign(new DomainError(message, status), { customerSafe: true });
const NOT_FOUND = "No such agreement for this customer.";

/* The portal status of an offer (`offer` from agreementState), by the application's stage. */
function statusOf(p, offer, today, days) {
  if (offer.withdrawn) return "withdrawn";
  if (p.sancStage === SANC_STAGE.declined) return "declined";
  if (p.sancStage === SANC_STAGE.expired) return "expired";
  if ([SANC_STAGE.signed, SANC_STAGE.pledged, SANC_STAGE.facility].includes(p.sancStage)) return "signed";
  if (p.sancStage === SANC_STAGE.offered) {
    const expires = agreementExpiry(p.checkerApprovedOn, days);
    return expires && today > expires ? "expired" : "awaiting_signature";
  }
  return "withdrawn";
}

/* The customer's applications that have been offered an agreement (now or before). */
async function customerApplications(portalId) {
  const loans = await readCustomerLoans(portalId);
  if (!loans) return [];
  return loans.proposals.filter((p) => p.sancStage || p.checkerApprovedOn);
}

/* The application and its agreement state for `agreementId`, only when it is this customer's. */
async function ownAgreement(portalId, id) {
  const key = parseAgreementId(id);
  if (!key) throw refuse("agreementId must be <companyCode>/<srNo>/<version>.", 400);
  const services = agreementServices();
  if (!agreementFlowOn(services.lasSanction)) throw refuse(NOT_FOUND, 404);
  const p = (await customerApplications(portalId)).find((x) => x.companyCode === key.companyCode && unpad(x.sapSrNo) === key.srNo);
  if (!p) throw refuse(NOT_FOUND, 404);
  const state = await readAgreement(services, p);
  const offer = state.offers.find((o) => o.version === key.version);
  if (!offer) throw refuse(NOT_FOUND, 404);
  return { p, state, offer, key, services };
}

export async function listAgreements(portalId, { today = localStamp().date } = {}) {
  const services = agreementServices();
  if (!agreementFlowOn(services.lasSanction)) return { agreements: [] };
  const applications = await customerApplications(portalId);
  if (!applications.length) return { agreements: [] };
  const days = agreementDaysOf(services.documents);
  const evidence = readAgreementEvidence();
  let fees = [];
  try {
    fees = (await readFeeRows(sapService("lasFee"))).map(feeFromSap).filter((f) => f.belongsTo === BELONGS_TO.sanction);
  } catch (e) {
    console.error(`CUSTOMER_PORTAL_AGREEMENT_FEES_UNREAD portal=${portalId}: ${e.message}`);
  }
  const agreements = [];
  for (const p of applications) {
    const state = await readAgreement(services, p);
    for (const offer of state.offers) {
      const id = agreementId(p.companyCode, p.sapSrNo, offer.version);
      const current = state.current?.version === offer.version;
      const status = current ? statusOf(p, offer, today, days) : "withdrawn";
      const signed = current ? state.signed : null;
      const e = evidence[id] || {};
      agreements.push({
        agreementId: id,
        applicationRef: `${p.companyCode}-${unpad(p.sapSrNo)}`,
        status,
        offeredAt: offer.createdOn || p.checkerApprovedOn || "",
        expiresAt: agreementExpiry(p.checkerApprovedOn || offer.createdOn, days),
        summary: {
          sanctionAmount: p.sanction ?? p.requested,
          currency: p.currency || "INR",
          startDate: p.startDate,
          endDate: p.endDate,
          penalInterest: p.penalCharges ?? null,
          fees: fees.filter((f) => f.srNo === p.sapSrNo).map((f) => ({ name: f.flowType, amount: f.amount })),
          collateral: (p.collateralLines || []).map((l) => ({ security: l.name || l.securityClass, isin: l.isin || "", quantity: l.quantity, value: l.value })),
        },
        reference: agreementReference(p.companyCode, p.sapSrNo, offer.version),
        documentSha256: offer.sha256,
        // Where the customer's signature is stamped: page, x, y, width, height in PDF points from the
        // page's bottom-left (agreementPdf.js). The Borrower alone signs: there is no Lender's block.
        signatureBlock: offer.signatureBlock,
        signedAt: signed ? e.signedAt || signed.createdOn || "" : "",
        declinedAt: status === "declined" ? e.declinedAt || "" : "",
        declineReason: status === "declined" ? e.reason || "" : "",
      });
    }
  }
  return { agreements };
}

/* The PDF to show: the signed copy of this version once there is one, else the offer. */
export async function agreementContent(portalId, id) {
  const { p, state, offer, services } = await ownAgreement(portalId, id);
  const doc = state.signed && state.signed.version === offer.version ? state.signed : offer;
  const file = await sanctionDocuments.content(services, p.companyCode, p.sapSrNo, doc.docNumber);
  return { fileName: file.fileName, mimeType: "application/pdf", bytes: file.bytes };
}

const field = (v, name, max = 300) => {
  const t = text(v);
  if (!t) throw refuse(`${name} is required.`, 422);
  return t.slice(0, max);
};

export async function signAgreement(body) {
  const portalId = text(body.portalId);
  if (!/^\d{1,10}$/.test(portalId)) throw refuse("portalId must be the portal's customer id (a number).", 400);
  const id = field(body.agreementId, "agreementId", 40);
  const originalSha256 = field(body.originalSha256, "originalSha256", 64).toLowerCase();
  const signedSha256 = field(body.signedPdfSha256, "signedPdfSha256", 64).toLowerCase();
  const method = field(body.method, "method", 20);
  const signedAt = field(body.signedAt, "signedAt", 40);
  let bytes;
  try {
    bytes = base64ToBytes(field(body.signedPdf, "signedPdf", 20 * 1024 * 1024));
  } catch (e) {
    if (e.customerSafe) throw e;
    throw refuse("signedPdf must be the PDF in base64.", 422);
  }
  const { p, state, offer, services } = await ownAgreement(portalId, id);
  if (state.current?.version !== offer.version) throw refuse("This agreement was withdrawn.", 409);
  let signed;
  try {
    signed = await recordSignature(p, { bytes, by: "PORTAL", originalSha256, signedSha256 }, services);
  } catch (e) {
    // LAS's own refusals (409 / 422) are the customer's to read; anything else stays a plain 503.
    if ([409, 422].includes(e.status)) throw refuse(e.message, e.status);
    throw e;
  }
  if (!signed.duplicate)
    await recordAgreementEvidence(signed.agreementId, {
      portalId,
      method,
      otpReference: text(body.otpReference).slice(0, 100),
      signedAt,
      ip: text(body.ip).slice(0, 64),
      userAgent: text(body.userAgent).slice(0, 300),
      signer: {
        name: text(body.signer?.name).slice(0, 200),
        mobileMasked: text(body.signer?.mobileMasked).slice(0, 40),
        emailMasked: text(body.signer?.emailMasked).slice(0, 200),
      },
      originalSha256,
      signedSha256: signed.sha256,
      receivedAt: new Date().toISOString(),
    });
  // Pledging at once (human, 2026-11-17: "the Initiate Pledging is triggered at the same time of receiving
  // the signed agreement"). Not taken now: the signature stands and LAS's job initiates it again.
  const pledging = await initiateAfterSignature({ ...p, sancStage: SANC_STAGE.signed });
  if (!pledging.initiated && !pledging.held) console.error(`SANCTION_AGREEMENT_PLEDGING_PENDING ${signed.agreementId}: ${pledging.error}`);
  return { status: "signed", agreementId: signed.agreementId, pledging: pledging.initiated || pledging.held ? "initiated" : "pending" };
}

export async function declineAgreement(body) {
  const portalId = text(body.portalId);
  if (!/^\d{1,10}$/.test(portalId)) throw refuse("portalId must be the portal's customer id (a number).", 400);
  const id = field(body.agreementId, "agreementId", 40);
  const reason = field(body.reason, "reason", 100);
  const remarks = text(body.remarks).slice(0, 140);
  const { p, state, offer, services } = await ownAgreement(portalId, id);
  if (state.current?.version !== offer.version) throw refuse("This agreement was withdrawn.", 409);
  try {
    await declineInSap(p, { reason: [reason, remarks].filter(Boolean).join(": ") }, services);
  } catch (e) {
    if (e.status === 409) throw refuse(e.message, 409);
    throw e;
  }
  await recordAgreementEvidence(id, { portalId, declinedAt: new Date().toISOString(), reason, remarks });
  return { status: "declined", agreementId: id };
}
