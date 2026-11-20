/*
 * The Customer Onboarding portal's LAS API (human, 2026-10-27; its contract is
 * supplier-portal-backend/las_integration.py): the applications customers submit on the
 * portal, which go to the LAS maker, then the LAS checker. LAS keeps none of it; every read
 * and action goes to the portal. Every request carries the shared key in X-LAS-Key, from
 * this server only, never the browser.
 *
 *   GET  /las/applications?queue=maker|checker|all
 *   GET  /las/applications/{id}            (with `history`: each round's submission, the returns and the audit trail)
 *                                          (its `documents` carry each file as content_base64: nothing is read from blob storage)
 *   GET  /las/return-reasons
 *   POST /las/applications/{id}/actions   {role, action, by, remark, items, to}
 *   POST /las/applications/{id}/edit      {by, values}: the maker's correction of the form, still with the maker
 *
 * Its customer change requests and Notification Center (human, 2026-11-16; the portal's
 * change_requests_review.py, notification_center.py). Its loan applications are no longer the
 * portal's: they are SAP rows the portal creates through LAS (integrations/portal-loan-applications.mjs).
 *
 *   GET  /las/change-requests?queue=maker|checker|all
 *   GET  /las/change-requests/{id}
 *   POST /las/change-requests/{id}/actions     {role, action, by, remark}
 *   POST /las/notifications                    one communication LAS sent the customer, with its PDFs as
 *                                              emailed (`attachments`, base64) (201, or 200 {duplicate})
 *
 * Its customer change requests and Notification Center (human, 2026-11-16; the portal's
 * change_requests_review.py, notification_center.py). Its loan applications are no longer the
 * portal's: they are SAP rows the portal creates through LAS (integrations/portal-loan-applications.mjs).
 *
 *   GET  /las/change-requests?queue=maker|checker|all
 *   GET  /las/change-requests/{id}
 *   POST /las/change-requests/{id}/actions     {role, action, by, remark}
 *   POST /las/notifications                    one communication LAS sent the customer, with its PDFs as
 *                                              emailed (`attachments`, base64) (201, or 200 {duplicate})
 *
 * A portal refusal keeps its own message and status (400, 404, 409), so the screen shows
 * what the portal said; a missing or wrong key, or a portal that does not answer, is a 503
 * that says what to fix in LAS.
 */
import { portalApiUrl, portalLasKey } from "../config.mjs";
import { DomainError } from "../services/index.mjs";
import { mimeTypeOf } from "../services/customer-document-rules.mjs";
import { readHeldFile } from "../workspace/portal-document-store.mjs";

const TIMEOUT = 20000;

function configured() {
  if (!portalApiUrl || !portalLasKey)
    throw new DomainError(
      "The Customer Onboarding portal is not connected: set PORTAL_API_URL and PORTAL_LAS_KEY in LAS's .env (the key is the portal's LAS_INTEGRATION_KEY), then restart the LAS server.",
      503,
    );
}

/* One call to the portal: the raw fetch Response, or a DomainError when it did not answer. */
async function send(path, { method = "GET", json, timeout = TIMEOUT } = {}) {
  configured();
  try {
    return await fetch(`${portalApiUrl}/las${path}`, {
      method,
      headers: { "X-LAS-Key": portalLasKey, Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}) },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new DomainError(`The Customer Onboarding portal did not answer at ${portalApiUrl}. Check that its backend is running, then try again.`, 503);
  }
}

/* What a portal that crashed said, in one line: a Flask/Werkzeug error page names the exception in
   its <title>; anything else is its text with the tags stripped. Kept short for the log. */
const decode = (s) =>
  s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
export function crashCause(text) {
  const title = /<title>([\s\S]*?)<\/title>/i.exec(text || "")?.[1];
  const said = title ? title.replace(/\/\/\s*Werkzeug Debugger/i, "") : String(text || "").replace(/<[^>]*>/g, " ");
  return decode(said).replace(/\s+/g, " ").trim().slice(0, 300);
}

/* A failed answer as a DomainError carrying the portal's own message. An answer with no JSON
   `error` is the portal crashing (HTTP 500 and an HTML error page): its cause goes to LAS's log,
   and the screen says what failed, or what to fix when the cause is one LAS recognises. */
async function failure(r, method, path) {
  const text = await r.text().catch(() => "");
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  const said = body?.error || `HTTP ${r.status}`;
  if (r.status === 401)
    return new DomainError("The Customer Onboarding portal refused LAS's key: PORTAL_LAS_KEY in LAS's .env must equal the portal's LAS_INTEGRATION_KEY.", 503);
  if (r.status >= 500) console.error(`PORTAL_REQUEST_FAILED ${method} /las${path} HTTP ${r.status}: ${body?.error || crashCause(text) || "(no body)"}`);
  if (r.status === 503) return new DomainError(`The Customer Onboarding portal is not ready: ${said}`, 503);
  if (body?.error) return new DomainError(body.error, r.status >= 500 ? 502 : r.status);
  const missing = /1146 \(42S02\): Table '([^']+)' doesn't exist/.exec(crashCause(text))?.[1];
  if (missing)
    return new DomainError(
      `The Customer Onboarding portal's database is missing the table ${missing}. Its schema update has not been run: run supplier-portal-backend/portal_las_sync.sql on the portal database (it only adds missing tables), then try again.`,
      502,
    );
  if (r.status >= 500)
    return new DomainError(`The Customer Onboarding portal failed (HTTP ${r.status}) while answering ${method} /las${path.split("?")[0]}. The portal backend's log has the cause.`, 502);
  return new DomainError(said, r.status);
}

async function json(path, options) {
  const r = await send(path, options);
  if (!r.ok) throw await failure(r, options?.method || "GET", path);
  return r.json();
}

const id = (value, what = "application") => {
  const n = String(value ?? "").trim();
  if (!/^\d+$/.test(n)) throw new DomainError(`A portal ${what} id is a number.`);
  return n;
};

export const QUEUES = ["maker", "checker", "all"];
export const listApplications = (queue) => json(`/applications?queue=${encodeURIComponent(queue)}`);
export const getApplication = (appId) => json(`/applications/${id(appId)}`);
export const getReturnReasons = () => json("/return-reasons");
export const actOnApplication = (appId, body) => json(`/applications/${id(appId)}/actions`, { method: "POST", json: body });
export const editApplication = (appId, body) => json(`/applications/${id(appId)}/edit`, { method: "POST", json: body });

/* The application's documents as the portal sends them with it (no blob storage, human, 2026-11-20):
   { id, type, original_name, size, content_base64 }. */
export const documentsOf = (app) => (Array.isArray(app?.documents) ? app.documents : []);

/* The application for the browser: its documents without their bytes (a file is read by id, getDocument). */
export const withoutContent = (app) =>
  app && Array.isArray(app.documents) ? { ...app, documents: app.documents.map(({ content_base64, ...doc }) => doc) } : app;

/* One document's file: { contentType, bytes }. The file the portal pushed to LAS (workspace/portal-document-store.mjs)
   when LAS holds it; else the one carried by GET /las/applications/{id}, when the portal sent it there. */
export async function getDocument(appId, docId) {
  const held = readHeldFile(appId, docId);
  if (held) return { contentType: mimeTypeOf(held.original_name) || "application/octet-stream", bytes: held.bytes };
  const doc = documentsOf(await getApplication(appId)).find((d) => String(d.id) === String(docId));
  if (!doc?.content_base64) throw new DomainError("The portal did not send this document's file.", 404);
  return { contentType: mimeTypeOf(doc.original_name) || "application/octet-stream", bytes: Buffer.from(doc.content_base64, "base64") };
}

/* The changes customers ask to make to their details: the maker's queue, the checker's, or all. */
export const listChangeRequests = (queue) => json(`/change-requests?queue=${encodeURIComponent(queue)}`);
export const getChangeRequest = (requestId) => json(`/change-requests/${id(requestId, "change request")}`);
export const actOnChangeRequest = (requestId, body) => json(`/change-requests/${id(requestId, "change request")}/actions`, { method: "POST", json: body });

/* One communication LAS sent the customer, for the portal's Notification Center: { pushed, id } or
   { duplicate: true } (the same source_key again). A short wait: an approval never waits on it. */
export async function pushNotification(body, { timeout = 5000 } = {}) {
  const r = await send("/notifications", { method: "POST", json: body, timeout });
  if (!r.ok) throw await failure(r, "POST", "/notifications");
  const answer = await r.json().catch(() => ({}));
  return answer?.duplicate ? { duplicate: true } : { pushed: true, ...(answer?.id && { id: answer.id }) };
}
