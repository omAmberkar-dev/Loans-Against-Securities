/*
 * Portal applications (Customer onboarding → Portal applications; human, 2026-10-27): the
 * applications customers submit on the Customer Onboarding portal, read and decided through
 * its LAS API (integrations/portal.mjs). The maker sees queue=maker and submits it for
 * approval, returns it to the customer or rejects it; the checker sees queue=checker and
 * approves it, returns it (to the customer or to the maker) or rejects it. The role an action
 * is taken as must be the signed-in user's, and `by` is always their LAS username.
 *
 * The checker's Approve creates the customer in SAP first (integrations/portal-customer.mjs),
 * and keeps it in T009 (LasWebTP, as LAS's own approved customers), then approves it on the
 * portal: a refusal by SAP approves nothing. An application approved on the portal without
 * them (before this, or when the portal step failed) gets them from Create SAP Customer.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import {
  actOnApplication,
  editApplication,
  getApplication,
  getDocument,
  getReturnReasons,
  listApplications,
  QUEUES,
  withoutContent,
} from "../integrations/portal.mjs";
import { sapPortalPath } from "../config.mjs";
import { actOnChangeRequest, getChangeRequest, listChangeRequests } from "../integrations/sap/change-requests.mjs";
import { createSapCustomerForApplication, findSapCustomerForApplication, recordInT009, storeApplicationDocuments } from "../integrations/portal-customer.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { listChangeRequestsFromSap } from "../integrations/sap/change-requests.mjs";
import { portalLoanOrigins } from "../integrations/portal-loan-applications.mjs";
import { pushbackToCustomer } from "../integrations/portal-loan-pushback.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { REQUIRED_LABELS, missingRequired } from "../services/portal-application-rules.mjs";

/* The portal roles this user may act as: maker, checker, or both (admin). */
const rolesOf = (user) => ["maker", "checker"].filter((role) => permissions[role === "maker" ? "portalMakerAct" : "portalCheckerAct"].includes(user.role));

/* The user's portal roles; a user with none (operations) is refused. */
function reviewer(user) {
  const roles = rolesOf(user);
  if (!roles.length) throw new DomainError(`You are signed in as ${user.role}; only a maker or a checker reviews portal applications.`, 403);
  return roles;
}

/* A reviewer reads their own queue, or every application ("all": the screen's Approved,
   Returned and Rejected tabs, human 2026-10-27); another role's queue is not theirs. */
function allowedQueue(user, queue) {
  const roles = reviewer(user);
  if (!QUEUES.includes(queue)) throw new DomainError("queue must be maker, checker or all.");
  if (queue !== "all" && !roles.includes(queue))
    throw new DomainError(`You are signed in as ${user.role}, so the ${queue} queue is not yours to see.`, 403);
}

/* GET /api/portal/applications?queue=maker|checker|all */
export async function getPortalApplications({ res, url, user }) {
  const queue = (url.searchParams.get("queue") || "").toLowerCase();
  allowedQueue(user, queue);
  return sendJson(res, 200, await listApplications(queue));
}

/* GET /api/portal/application?id= — every detail, demat included, and its documents. */
export async function getPortalApplication({ res, url, user }) {
  reviewer(user);
  return sendJson(res, 200, withoutContent(await getApplication(url.searchParams.get("id"))));
}

/* GET /api/portal/document?id=&doc_id= — one document's file, shown in the app. */
export async function getPortalDocument({ res, url, user }) {
  reviewer(user);
  const docId = (url.searchParams.get("doc_id") || "").trim();
  if (!docId) throw new DomainError("Which document? doc_id is missing.");
  const { contentType, bytes } = await getDocument(url.searchParams.get("id"), docId);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": bytes.length,
    "Content-Disposition": "inline",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(bytes);
}

/* GET /api/portal/return-reasons */
export async function getPortalReturnReasons({ res, user }) {
  reviewer(user);
  return sendJson(res, 200, await getReturnReasons());
}

/*
 * POST /api/portal/edit { id, values } (human, 2026-11-18): the maker fills in the fields the customer left EMPTY, while
 * the application is still with the maker. Filled-in and verified fields are refused by the portal. Only a maker
 * (portalMakerAct) may; the application stays with the maker.
 */
export async function postPortalEdit({ req, res, user }) {
  const { id, values } = await readJsonBody(req);
  if (!rolesOf(user).includes("maker"))
    throw new DomainError(`You are signed in as ${user.role}; only a maker edits a portal application.`, 403);
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new DomainError("values: the form fields to save.");
  return sendJson(res, 200, await editApplication(id, { by: user.username, values }));
}

/* POST /api/portal/action { id, role, action, remark?, items?, to? } */
export async function postPortalAction({ req, res, user }) {
  const { id, role, action, remark, items, to } = await readJsonBody(req);
  const as = String(role || "").toLowerCase();
  if (!rolesOf(user).includes(as))
    throw new DomainError(`You are signed in as ${user.role}, so you cannot act on a portal application as its ${as || "reviewer"}.`, 403);
  const act = String(action || "").toLowerCase();
  const body = {
    role: as,
    action: act,
    by: user.username,
    ...(remark ? { remark: String(remark) } : {}),
    ...(Array.isArray(items) && items.length ? { items } : {}),
    ...(to ? { to: String(to).toLowerCase() } : {}),
  };
  const submitting = as === "maker" && act === "submit";
  const approving = as === "checker" && act === "approve";
  if (!submitting && !approving) return sendJson(res, 200, await actOnApplication(id, body));

  // The Demat and Bank details were required here (2026-11-18); since 2026-11-20 they are optional (MAKER_REQUIRED is empty,
  // portal-application-rules.mjs) and asked for before a sanction and a drawdown instead (customer-readiness.mjs).
  const app = await getApplication(id);
  const missing = missingRequired(app.details || {});
  if (missing.length)
    throw new DomainError(
      `Complete the Demat and Bank details before ${submitting ? "submitting it for approval" : "approving it"}: ${missing.map((k) => REQUIRED_LABELS[k]).join(", ")}.`,
      400,
    );
  if (submitting) return sendJson(res, 200, await actOnApplication(id, body));

  // Approve: the SAP customer first, so nothing is approved on the portal that SAP refused.
  if (app.queue !== "checker")
    throw new DomainError(`The application is not with the checker (status ${app.status}). Refresh the list.`, 409);
  const { sapCustomer, adopted } = await createSapCustomerForApplication(app);
  const t009 = await recordInT009(app, sapCustomer, user.username).catch((e) => {
    throw new DomainError(`SAP customer ${sapCustomer} was ${adopted ? "found" : "created"}, but it could not be kept in T009: ${e.message} Nothing was approved on the portal; approve again (LAS reuses SAP customer ${sapCustomer}).`, e.status || 502);
  });
  // The customer's files go to SAP DMS and T017 (never blob storage), before the portal approves: a failure leaves it unapproved.
  const documents = await storeApplicationDocuments(app, t009.requestId, user.username).catch((e) => {
    throw new DomainError(`SAP customer ${sapCustomer} was ${adopted ? "found" : "created"}, but the customer's documents could not be stored in SAP: ${e.message} Nothing was approved on the portal; approve again (files already stored are not stored twice).`, e.status || 502);
  });
  let answer;
  try {
    answer = await actOnApplication(id, body);
  } catch (e) {
    throw new DomainError(
      `SAP customer ${sapCustomer} was ${adopted ? "found" : "created"}, but the portal did not approve the application: ${e.message} Approve again; LAS will reuse SAP customer ${sapCustomer}.`,
      e.status || 502,
    );
  }
  // dematConflicts: the Demat fields T009 already held differently, which LAS kept (portal-customer.mjs).
  return sendJson(res, 200, { ...answer, sapCustomer, adopted, t009RequestId: t009.requestId, documents, dematConflicts: t009.dematConflicts || [] });
}

/* GET /api/portal/sap-customer?id= — { sapCustomer } (null when SAP has none). */
export async function getPortalSapCustomer({ res, url, user }) {
  reviewer(user);
  return sendJson(res, 200, { sapCustomer: await findSapCustomerForApplication(url.searchParams.get("id")) });
}

/* POST /api/portal/sap-customer { id } — the checker creates the SAP customer of an application
   the portal already approved without one. */
export async function postPortalSapCustomer({ req, res, user }) {
  if (!rolesOf(user).includes("checker"))
    throw new DomainError(`You are signed in as ${user.role}; only a checker creates a portal application's SAP customer.`, 403);
  const { id } = await readJsonBody(req);
  const app = await getApplication(id);
  if (String(app.status).toLowerCase() !== "active")
    throw new DomainError("Only an approved application gets its SAP customer this way; approve it instead.", 409);
  const created = await createSapCustomerForApplication(app);
  const t009 = await recordInT009(app, created.sapCustomer, user.username);
  const documents = await storeApplicationDocuments(app, t009.requestId, user.username);
  return sendJson(res, 200, { ...created, t009RequestId: t009.requestId, documents, dematConflicts: t009.dematConflicts || [] });
}

/*
 * Where an application came from (human, 2026-11-16): a customer's loan application from the portal
 * is SAP's T001 row in the maker's queue like any other; what SAP cannot hold (applied through the
 * portal, by whom, when, and the customer's purpose, securities and remarks) LAS keeps
 * (integrations/portal-loan-applications.mjs). Every signed-in user reads it: the maker's list badge
 * and the application view, the checker's too.
 */

/* GET /api/portal/loan-origins — { origins: { "<companyCode>/<SrNo>": origin } }. */
export async function getPortalLoanOrigins({ res }) {
  return sendJson(res, 200, { origins: await portalLoanOrigins() });
}

/* POST /api/portal/loan-pushback { id, remarks, items? } — the maker's or the checker's Pushback to Customer on an application the
   customer made on the portal (integrations/portal-loan-pushback.mjs). Answered only once the portal has confirmed it. */
export async function postPortalLoanPushback({ req, res, user }) {
  return sendJson(res, 200, await pushbackToCustomer(user, await readJsonBody(req)));
}

/*
 * Customer change requests (human, 2026-11-16; the portal's change_requests_review.py): a portal
 * customer's request to change their details, forwarded (or returned, rejected) by the maker and
 * approved (or returned, rejected) by the checker. The portal enforces four eyes, the disbursement
 * lock and the stale-data check, and applies the values only on the checker's approval; its
 * refusals pass through with its message and status.
 */

/* GET /api/portal/change-requests?queue=maker|checker|all */
export async function getPortalChangeRequests({ res, url, user }) {
  const queue = (url.searchParams.get("queue") || "").toLowerCase();
  allowedQueue(user, queue);
  // With PORTAL_PATH_SAP=on the queue is T044/T045 in SAP (ZFS_SD_LASCHGREQ); otherwise the portal's own list, as before.
  return sendJson(res, 200, sapPortalPath() ? await listChangeRequestsFromSap(sapService("lasChangeReq"), queue) : await listChangeRequests(queue));
}

/* GET /api/portal/change-request?id= — the request, the customer's current values, its history. */
export async function getPortalChangeRequest({ res, url, user }) {
  reviewer(user);
  return sendJson(res, 200, await getChangeRequest(url.searchParams.get("id")));
}

/* POST /api/portal/change-action { id, role, action, remark? } — as a role the user holds, by their username. */
export async function postPortalChangeAction({ req, res, user }) {
  const { id, role, action, remark } = await readJsonBody(req);
  const as = String(role || "").toLowerCase();
  if (!rolesOf(user).includes(as))
    throw new DomainError(`You are signed in as ${user.role}, so you cannot act on a change request as its ${as || "reviewer"}.`, 403);
  const body = { role: as, action: String(action || "").toLowerCase(), by: user.username, ...(remark ? { remark: String(remark) } : {}) };
  return sendJson(res, 200, await actOnChangeRequest(id, body));
}
