/*
 * The Customer Onboarding portal's LAS API (human, 2026-10-27; its contract is
 * supplier-portal-backend/las_integration.py): the applications customers submit on the
 * portal, which go to the LAS maker, then the LAS checker. LAS keeps none of it; every read
 * and action goes to the portal. Every request carries the shared key in X-LAS-Key, from
 * this server only, never the browser.
 *
 *   GET  /las/applications?queue=maker|checker|all
 *   GET  /las/applications/{id}            (with `history`: each round's submission, the returns and the audit trail)
 *   GET  /las/applications/{id}/documents/content?blob_name=…
 *   GET  /las/return-reasons
 *   POST /las/applications/{id}/actions   {role, action, by, remark, items, to}
 *
 * A portal refusal keeps its own message and status (400, 404, 409), so the screen shows
 * what the portal said; a missing or wrong key, or a portal that does not answer, is a 503
 * that says what to fix in LAS.
 */
import { portalApiUrl, portalLasKey } from "../config.mjs";
import { DomainError } from "../services/index.mjs";

const TIMEOUT = 20000;

function configured() {
  if (!portalApiUrl || !portalLasKey)
    throw new DomainError(
      "The Customer Onboarding portal is not connected: set PORTAL_API_URL and PORTAL_LAS_KEY in LAS's .env (the key is the portal's LAS_INTEGRATION_KEY), then restart the LAS server.",
      503,
    );
}

/* One call to the portal: the raw fetch Response, or a DomainError when it did not answer. */
async function send(path, { method = "GET", json } = {}) {
  configured();
  try {
    return await fetch(`${portalApiUrl}/las${path}`, {
      method,
      headers: { "X-LAS-Key": portalLasKey, Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}) },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch {
    throw new DomainError(`The Customer Onboarding portal did not answer at ${portalApiUrl}. Check that its backend is running, then try again.`, 503);
  }
}

/* A failed answer as a DomainError carrying the portal's own message. */
async function failure(r) {
  const body = await r.json().catch(() => null);
  const said = body?.error || `HTTP ${r.status}`;
  if (r.status === 401)
    return new DomainError("The Customer Onboarding portal refused LAS's key: PORTAL_LAS_KEY in LAS's .env must equal the portal's LAS_INTEGRATION_KEY.", 503);
  if (r.status === 503) return new DomainError(`The Customer Onboarding portal is not ready: ${said}`, 503);
  return new DomainError(said, r.status >= 500 ? 502 : r.status);
}

async function json(path, options) {
  const r = await send(path, options);
  if (!r.ok) throw await failure(r);
  return r.json();
}

const id = (value) => {
  const n = String(value ?? "").trim();
  if (!/^\d+$/.test(n)) throw new DomainError("A portal application id is a number.");
  return n;
};

export const QUEUES = ["maker", "checker", "all"];
export const listApplications = (queue) => json(`/applications?queue=${encodeURIComponent(queue)}`);
export const getApplication = (appId) => json(`/applications/${id(appId)}`);
export const getReturnReasons = () => json("/return-reasons");
export const actOnApplication = (appId, body) => json(`/applications/${id(appId)}/actions`, { method: "POST", json: body });

/* One document's file: { contentType, bytes }. */
export async function getDocument(appId, blobName) {
  const r = await send(`/applications/${id(appId)}/documents/content?blob_name=${encodeURIComponent(blobName)}`);
  if (!r.ok) throw await failure(r);
  return { contentType: r.headers.get("Content-Type") || "application/octet-stream", bytes: Buffer.from(await r.arrayBuffer()) };
}
