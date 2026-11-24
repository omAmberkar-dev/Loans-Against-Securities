/*
 * POST /api/vendor-request/submit (the maker's Send request): a SAP route, run by the frontend
 * (routes/sap-routes.mjs; human, 2026-11-13: "this also calls SAP, should be relay if it calls SAP").
 *
 *   1. the request's own checks (services/vendor-request.mjs), with the document types SAP requires
 *   2. the email, WhatsApp, PAN and Aadhaar checks, by the backend (integrations/vendor-checks.mjs)
 *   3. the request saved in SAP (ZFS_LAS_WEB_T009), from the browser through the relay
 *   4. the checker emailed, by the backend (notifications.mjs)
 */
import { appUrlFor, readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { notifyRequestSent } from "../integrations/notifications.mjs";
import { checkChangedEmail, checkChangedPhone, checkKeyIndividualProofs, checkNewRequest } from "../integrations/vendor-checks.mjs";
import { listKeyIndividuals, replaceKeyIndividuals } from "../integrations/sap/key-individuals.mjs";
import { checkKeyIndividuals, completionRequirements, roleOf } from "../services/key-individuals-rules.mjs";
import { optionalSapService, sapService } from "../integrations/sap/customer.mjs";
import { mandatoryDocTypes } from "../integrations/sap/document-types.mjs";
import { createInSap, saveRequestInSap } from "./customer-request-sap.controller.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { assertValidRequest } from "../services/vendor-request.mjs";
import { mandatoryCodesFor } from "../services/customer-document-rules.mjs";

/* The document types a request must name a file of: lasDocTypes MandatoryDocTypes, with the customer
   type's identity card in place of the PAN and Aadhaar cards (customer-document-rules.mjs
   mandatoryCodesFor, 2026-11-17: an Individual's Aadhaar card, an Organization's PAN card). None when
   SAP's document types are not set up (no document could then be attached), as before. */
const requiredDocuments = (values) => {
  let service;
  try {
    service = optionalSapService("lasDocTypes");
  } catch {
    return [];
  }
  return service ? mandatoryCodesFor(mandatoryDocTypes(service), values) : [];
};

const allowed = (user) => {
  if (!permissions.customerCreate.includes(user.role))
    throw new DomainError(
      `You are signed in as ${user.role}, and only a maker can send a customer request. If this browser has another tab signed in as a different role, sign in again as maker.`,
      403,
    );
};

/*
 * The key individuals of an Organization whose legal entity type has them (the partners of a firm, the directors of a
 * company, ...; services/key-individuals-rules.mjs): checked BEFORE anything is written, then saved to SAP after the
 * request (docs/KEY-INDIVIDUALS-PLAN.md). Their formats are checked; each PAN must be verified, by a proof the backend
 * checks (integrations/vendor-checks.mjs checkKeyIndividualProofs) or because SAP already holds it verified for the same
 * PAN (an edit); and there must be at least one. null when the request has none to keep.
 */
async function prepareKeyIndividuals(body, requestId = "") {
  const values = body?.values || {};
  const entityType = values.vendorType === "Organization" ? String(values.legalEntityType ?? "") : "";
  if (!roleOf(entityType)) return null;
  const checked = checkKeyIndividuals(entityType, body.keyIndividuals ?? []);
  if (checked.problem) throw new DomainError(checked.problem, 400, { field: "keyIndividuals" });
  const service = sapService("lasKeyInd");
  const verified = (await checkKeyIndividualProofs(body))?.keyIndividuals?.verified || {};
  const held = requestId ? await listKeyIndividuals(service, requestId) : [];
  const rows = checked.rows.map((r) => ({ ...r, panVerified: !!verified[r.pan] || held.some((h) => h.pan === r.pan && h.panVerified) }));
  const missing = completionRequirements(entityType, rows);
  if (missing.length) throw new DomainError(`Key individuals: ${missing.join("; ")}.`, 400, { field: "keyIndividuals" });
  return { service, entityType, rows: body.keyIndividuals ?? [], verified };
}
const saveKeyIndividuals = (keys, requestId, user) => replaceKeyIndividuals(keys.service, requestId, keys.entityType, keys.rows, { by: user.username, verified: keys.verified });

/* POST /api/vendor-request/submit (the maker's Send request) — checks the request, and that its
   email was verified, then saves it as a Pending request for the checker (customerRequestSubmit). */
export async function submitVendorRequest({ req, res, user }) {
  allowed(user);
  const body = await readJsonBody(req);
  // An Individual's request needs the Aadhaar card, an Organization's the PAN card (mandatoryCodesFor).
  assertValidRequest(body, { required: requiredDocuments(body?.values) });
  /* A body naming `requestId` is the maker's correction of a returned request: the same request
     is updated, not a new one made. Its email was verified when it was first sent, so it needs
     no new verification unless the maker changed it. */
  const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
  /* A save onto SAP's own row (customer-request-sap.controller.mjs saveRequestInSap): a returned
     request's Edit & Reapply (Status 01 again, the checker and the customer emailed), or the maker's
     Edit of one still waiting for the checker (still Status 01; nobody emailed, as a sanction's Edit).
     Its email and phone were verified when it was first sent; a changed one needs verifying again. */
  if (requestId) {
    const { values } = body;
    // The key individuals are checked first too, so a refusal leaves SAP as it was.
    const keys = await prepareKeyIndividuals(body, requestId);
    // A changed email must be verified before SAP's row is touched; an unchanged one was verified already.
    const verifyNewEmail = () => checkChangedEmail(body, values);
    // A changed phone number must be verified on WhatsApp again; an unchanged one was verified already.
    const verifyNewPhone = () => checkChangedPhone(body, values);
    const { request, edited } = await saveRequestInSap(requestId, values, user, verifyNewEmail, verifyNewPhone);
    // The request is saved: a refusal of the people says so, and the maker edits and saves again.
    if (keys) {
      try {
        await saveKeyIndividuals(keys, requestId, user);
      } catch (e) {
        throw new DomainError(`The request was saved, but its key individuals were not: ${e.message}`, e.status || 502, { field: "keyIndividuals" });
      }
    }
    if (edited)
      return sendJson(res, 200, {
        requestId,
        message: `Successfully updated — Customer RAQ No. ${requestId}`,
        vendorName: request.name,
        submittedAt: new Date().toISOString(),
        status: "Pending",
        edited: true,
      });
    let notificationError = "";
    try {
      await notifyRequestSent({
        requestId,
        customerName: request.name,
        // The customer's own address and type (without them the customer's copy went to the fallback address).
        customerEmail: request.email,
        customerType: request.type,
        sentBy: user.username,
        reviewUrl: `${appUrlFor(req)}/#customers`,
      });
    } catch (e) {
      notificationError = e.message;
      console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${requestId}: ${e.message}`);
    }
    return sendJson(res, 200, {
      requestId,
      message: `Successfully resubmitted — Customer RAQ No. ${requestId}`,
      vendorName: request.name,
      submittedAt: new Date().toISOString(),
      status: "Pending",
      resubmitted: true,
      ...(notificationError && { notificationError }),
    });
  }
  await checkNewRequest(body);
  const { values, documents } = body;
  const keys = await prepareKeyIndividuals(body);
  // SAP is the store: the request exists only if SAP says it was saved (an error here is the maker's to see and retry).
  const { id } = await createInSap(values, user);
  // The people go to SAP once the request has its number. A refusal never fails the saved request: it is said beside the success.
  let keyIndividualsWarning = "";
  if (keys) {
    try {
      await saveKeyIndividuals(keys, id, user);
    } catch (e) {
      keyIndividualsWarning = `The request was saved, but its key individuals were not: ${e.message} Open it and save the key individuals again.`;
      console.error(`KEY_INDIVIDUALS_NOT_SAVED request=${id}: ${e.message}`);
    }
  }
  const customerName = String(values.vendorLegalName).trim();
  /* The request is saved, so an email failure never fails it (as the vendor app does for its
     emails): it is reported beside the success, and logged without the customer's details. */
  /* Only the checker is emailed here. The customer's email waits for the checker's approval. */
  let notificationError = "";
  try {
    await notifyRequestSent({
      requestId: id,
      customerName,
      customerEmail: values.vendorEmail,
      customerType: values.vendorType,
      sentBy: user.username,
      reviewUrl: `${appUrlFor(req)}/#customers`,
    });
  } catch (e) {
    notificationError = e.message;
    console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${id}: ${e.message}`);
  }
  return sendJson(res, 201, {
    requestId: id,
    // SAP's number for the request (RequestID, numbered by SAP on create); the SAP customer
    // number comes only with the checker's approval.
    message: `Successfully created — Customer RAQ No. ${id}`,
    vendorName: customerName,
    submittedAt: new Date().toISOString(),
    status: "Pending",
    ...(requestId && { resubmitted: true }),
    ...(notificationError && { notificationError }),
    ...(keyIndividualsWarning && { keyIndividualsWarning }),
  });
}
