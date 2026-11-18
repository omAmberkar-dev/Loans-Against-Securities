/*
 * The portal's loan agreements (human, 2026-11-17; integrations/portal-agreements.mjs, contract in
 * docs/CO-PROMPT-SANCTION-AGREEMENT.md). Server to server with X-Portal-Key, scoped to one customer:
 *
 *   GET  /api/customer-portal/agreements?portalId=                         { agreements }
 *   GET  /api/customer-portal/agreements/content?portalId=&agreementId=&disposition=inline|attachment
 *   POST /api/customer-portal/agreements/sign      { portalId, agreementId, originalSha256, signedPdf,
 *                                                     signedPdfSha256, signer, method, otpReference,
 *                                                     signedAt, ip, userAgent }
 *   POST /api/customer-portal/agreements/decline   { portalId, agreementId, reason, remarks }
 *
 * LAS's refusals the customer may read (400, 404, 409, 422) go as they are; anything SAP or the relay
 * did is a plain 503, its reason in the server log, never SAP's own words.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { agreementContent, declineAgreement, listAgreements, signAgreement } from "../integrations/portal-agreements.mjs";
import { portalReadFailure } from "../integrations/sap/client.mjs";
import { DomainError } from "../services/index.mjs";

export const AGREEMENTS_UNAVAILABLE = "Your loan agreement cannot be processed right now. Please try again in a little while.";
/* The signed PDF in base64, with the rest of the body: up to 10 MB of PDF. */
const SIGN_BODY_LIMIT = 15 * 1024 * 1024;

function portalIdOf(url) {
  const id = String(url.searchParams.get("portalId") ?? "").trim();
  if (!/^\d{1,10}$/.test(id)) throw new DomainError("portalId must be the portal's customer id (a number).");
  return id;
}

async function safely(what, portalId, run) {
  try {
    return await run();
  } catch (e) {
    if (e.customerSafe || [400, 404, 409, 422].includes(e.status)) throw e;
    console.error(`CUSTOMER_PORTAL_FAILED agreements-${what} portal=${String(portalId ?? "").slice(0, 12)} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError(AGREEMENTS_UNAVAILABLE, 503);
  }
}

export async function getPortalAgreements({ res, url }) {
  const portalId = portalIdOf(url);
  return sendJson(res, 200, await safely("list", portalId, () => listAgreements(portalId)));
}

export async function getPortalAgreementContent({ res, url }) {
  const portalId = portalIdOf(url);
  const id = String(url.searchParams.get("agreementId") ?? "").trim();
  const doc = await safely("content", portalId, () => agreementContent(portalId, id));
  const bytes = Buffer.from(doc.bytes);
  const inline = url.searchParams.get("disposition") !== "attachment";
  res.writeHead(200, {
    "Content-Type": "application/pdf",
    "Content-Length": bytes.length,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${doc.fileName.replace(/[^\w.-]+/g, "_")}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(bytes);
}

export async function postPortalAgreementSign({ req, res }) {
  const body = await readJsonBody(req, SIGN_BODY_LIMIT);
  const out = await safely("sign", body?.portalId, () => signAgreement(body || {}));
  // Only the id and the outcome in the log: never the PDF, the OTP or the signer.
  console.log(`CUSTOMER_PORTAL_AGREEMENT_SIGNED ${out.agreementId} pledging=${out.pledging}`);
  return sendJson(res, 200, out);
}

export async function postPortalAgreementDecline({ req, res }) {
  const body = await readJsonBody(req);
  const out = await safely("decline", body?.portalId, () => declineAgreement(body || {}));
  console.log(`CUSTOMER_PORTAL_AGREEMENT_DECLINED ${out.agreementId}`);
  return sendJson(res, 200, out);
}
