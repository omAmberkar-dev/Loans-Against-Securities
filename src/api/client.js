/*
 * The one place the frontend calls the API. A payload makes the call a JSON POST; a non-2xx
 * response throws an Error carrying the server's message.
 *
 * Every route is the LAS backend's (base.js), SAP's included: the browser never calls SAP, a relay or
 * a bridge itself, and holds no SAP login (docs/SAP-CONNECTION-MODES.md).
 */
import { httpFailureMessage } from "../utils/messages.js";
import { apiCredentials, apiReady, apiUrl } from "./base.js";
import { bridgeHeaders } from "../sap/bridge.js";

/* One call to the API: always the hosted backend (base.js), never the page's own origin. */
/* The session token, kept for this tab (sessionStorage) and sent as a Bearer header: the hosted API
   is another site, so the browser may refuse its session cookie as third-party (human,
   2026-11-13). Set on sign-in, cleared on sign-out or when the server no longer accepts it. */
const TOKEN_KEY = "las-session-token";
const stored = () => {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
};
export function keepSessionToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // no storage (private mode): the cookie alone, as before
  }
}

export const ACCESS_CHANGED_EVENT = "las-access-changed";
const ACCESS_CHANGED_EVENT_HEADER = "X-Access-Changed";

/* The server ended a signed-in session (idle for 30 minutes, or the 8-hour limit): App.jsx returns to sign-in. */
export const SESSION_ENDED_EVENT = "las-session-ended";
const SESSION_TOKEN_HEADER = "X-Session-Token";

export async function apiFetch(path, init = {}) {
  await apiReady;
  const token = stored();
  // SAP Bridge: this browser's bridge email, when one is set (sap/bridge.js); an explicit header is never overridden.
  const headers = { ...bridgeHeaders(), ...(init.headers || {}), ...(token && { Authorization: `Bearer ${token}` }) };
  try {
    const r = await fetch(apiUrl(path), { credentials: apiCredentials(), ...init, headers });
    // Every answer to a signed-in call carries the renewed token: the idle limit starts again from this call.
    const renewed = r.headers?.get?.(SESSION_TOKEN_HEADER);
    if (renewed) keepSessionToken(renewed);
    // A signed-in call the server refuses: the session has ended. (A wrong password at sign-in has no token: not this.)
    if (r.status === 401 && token && typeof window !== "undefined") {
      keepSessionToken("");
      window.dispatchEvent(new Event(SESSION_ENDED_EVENT));
    }
    // An admin changed this user's roles: the server ran this call with the new access and says so, so the open screen
    // asks who the user is now and hides what is no longer theirs (App.jsx listens).
    if (r.headers?.get?.(ACCESS_CHANGED_EVENT_HEADER) && typeof window !== "undefined") window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
    return r;
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
    throw new Error("The LAS backend could not be reached (no network, or it does not allow this page's address). Try again shortly.");
  }
}

// Share only reads that are still running. Completed data is never cached, and a
// mutation separates reads made before it from its post-save refresh.
const pendingReads = new Map();
/* The pick lists' SAP reference data, kept in this tab (human, 2026-11-12: "fetching faster"): a
   list read once is reused for ttlMs, and any save clears them all, so what was just saved shows at
   once. The server keeps its own shared copy (server/services/lookup-cache.mjs). */
const lookups = new Map(); // path → { at, promise }
export function requestLookup(path, ttlMs) {
  const hit = lookups.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = request(path).catch((e) => {
    if (lookups.get(path)?.promise === promise) lookups.delete(path);
    throw e;
  });
  lookups.set(path, { at: Date.now(), promise });
  return promise;
}
export const clearLookups = () => lookups.clear();

export function request(path, payload, { fresh = false } = {}) {
  if (payload) {
    pendingReads.clear();
    // A save may change SAP's master data: the pick lists are read again.
    lookups.clear();
    return sendRequest(path, payload).finally(() => pendingReads.clear());
  }
  if (fresh) pendingReads.delete(path);
  if (pendingReads.has(path)) return pendingReads.get(path);
  const pending = sendRequest(path).finally(() => {
    if (pendingReads.get(path) === pending) pendingReads.delete(path);
  });
  pendingReads.set(path, pending);
  return pending;
}

async function sendRequest(path, payload) {
  const r = await apiFetch(path, payload ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {});
  /* An empty or non-JSON body (the LAS server down behind the dev proxy, or a gateway
     error page) must surface as a readable message, not a JSON parse error. */
  let d;
  try {
    d = await r.json();
  } catch {
    d = null;
  }
  if (!r.ok) {
    const e = new Error(
      d?.error ||
        (r.status >= 500 && !d
          ? `The LAS server did not answer (HTTP ${r.status}). Check that it is running (npm run dev) and try again.`
          : httpFailureMessage(r.status)),
    );
    /* For a caller that reads more than the message: the status, the server's whole answer
       and, when it asks the caller to wait, the seconds (email verification's resend limit). */
    e.status = r.status;
    // The form field the server says is wrong, so the screen can take the user to it.
    if (d?.field) e.field = d.field;
    e.body = d;
    e.retryAfter = Number(d?.retry_after ?? r.headers?.get("Retry-After")) || 0;
    throw e;
  }
  if (!d) throw new Error("The LAS server answered with a response the screen could not read.");
  return d;
}

/* A file the server passes through (a portal application's document), as a Blob; a failure
   throws an Error with the server's message, as request() does. */
export async function requestFile(path) {
  const r = await apiFetch(path);
  if (!r.ok) {
    const d = await r.json().catch(() => null);
    const e = new Error(d?.error || httpFailureMessage(r.status));
    e.status = r.status;
    throw e;
  }
  return r.blob();
}
