/*
 * The agreement API of contract v2 (the portal's docs/LAS-AGREEMENT-INTEGRATION.md; human, 2026-11-18), for the
 * Customer Onboarding portal's backend, server to server with X-Integration-Key (middleware/portal-key.mjs):
 *
 *   GET  /api/integrations/customer-portal/v1/customers/{customer_id}/agreements                       { items }
 *   GET  .../customers/{customer_id}/agreements/{agreement_id}/document          the PDF as issued (X-Content-SHA256)
 *   GET  .../customers/{customer_id}/agreements/{agreement_id}/signed-document   the PDF as signed
 *   POST .../agreement-events      portal.agreement.signed.v1 | portal.agreement.renewal_requested.v1 |
 *                                  portal.agreement.renewal_withdrawn.v1
 *
 * A refusal is { error, code, field? } with the contract's status. Anything SAP or the relay did is a 503
 * `temporarily_unavailable` (the portal tells the customer to try again), its reason in the server log.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { AgreementError, ingestEvent, issuedDocument, listAgreements, signedDocument } from "../integrations/portal-agreements.mjs";
import { portalReadFailure } from "../integrations/sap/client.mjs";

export const V1_PREFIX = "/api/integrations/customer-portal/v1";
/* The signed PDF (5 MB) in base64, with the rest of the event. */
const EVENT_BODY_LIMIT = 8 * 1024 * 1024;

function refusal(res, e) {
  return sendJson(res, e.status, { error: e.message, code: e.code, ...(e.field && { field: e.field }) });
}

async function safely(res, what, run) {
  try {
    return await run();
  } catch (e) {
    if (e instanceof AgreementError) return refusal(res, e);
    if (e.status === 413) return refusal(res, new AgreementError(413, "payload_too_large", e.message));
    if (e.status === 400 && /JSON/.test(e.message)) return refusal(res, new AgreementError(422, "invalid_event", e.message));
    console.error(`PORTAL_AGREEMENT_API_FAILED ${what} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    return refusal(res, new AgreementError(503, "temporarily_unavailable", "LAS cannot process the agreement right now. Try again in a little while."));
  }
}

const GET_ROUTE = /^\/customers\/(\d{1,10})\/agreements(?:\/([A-Za-z0-9_-]{1,40})\/(document|signed-document))?$/;

export function getAgreementApi({ res, url }) {
  const m = GET_ROUTE.exec(url.pathname.slice(V1_PREFIX.length));
  if (!m) return sendJson(res, 404, { error: "No such route.", code: "not_found" });
  const [, customerId, id, kind] = m;
  return safely(res, `GET ${kind || "list"}`, async () => {
    if (!id) return sendJson(res, 200, await listAgreements(customerId));
    const doc = await (kind === "document" ? issuedDocument : signedDocument)(customerId, id);
    res.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Length": doc.bytes.length,
      "Content-Disposition": `attachment; filename="${doc.fileName.replace(/[^\w.-]+/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Content-SHA256": doc.sha256,
    });
    res.end(doc.bytes);
  });
}

export async function postAgreementEvent({ req, res }) {
  return safely(res, "POST agreement-events", async () => {
    const body = await readJsonBody(req, EVENT_BODY_LIMIT);
    const out = await ingestEvent(body);
    // Only the id and the outcome in the log: never the PDF, the proof or the signer.
    console.log(`PORTAL_AGREEMENT_EVENT ${body?.event_type} ${body?.agreement_id} -> ${out.status} ${JSON.stringify(out.body)}`);
    return sendJson(res, out.status, out.body);
  });
}
