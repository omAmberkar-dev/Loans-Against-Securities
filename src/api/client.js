/*
 * The one place the frontend talks HTTP. A payload makes the call a JSON POST;
 * a non-2xx response throws an Error carrying the server's message.
 */
import { httpFailureMessage } from "../utils/messages.js";
import { TAB_HEADER, TAB_ID } from "../sap/tab.js";
import { apiCredentials, apiReady, apiUrl, useLocal } from "./base.js";

/* One call to the API, on the backend base.js chose (after its check). A local page whose hosted
   backend fails at the network (down, or refusing this origin) switches to its own LAS server:
   a read is sent again there; a write is not (it may have reached the hosted backend), so it
   fails with a message and the user's next action goes to the local server. */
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

export async function apiFetch(path, init = {}) {
  await apiReady;
  const token = stored();
  const headers = token ? { ...(init.headers || {}), Authorization: `Bearer ${token}` } : init.headers;
  const go = () => fetch(apiUrl(path), { credentials: apiCredentials(), ...init, ...(headers && { headers }) });
  try {
    return await go();
  } catch (e) {
    if (!(e instanceof TypeError) || !useLocal(e.message)) throw e;
    if (String(init.method || "GET").toUpperCase() === "GET") return go();
    throw new Error("The hosted LAS backend could not be reached, so this was not saved. This page now uses this machine's LAS server: try again.");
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
  // Every call names this tab, so in relay mode the SAP calls it causes come back to this tab
  // to carry (src/sap/tunnel.js); otherwise the server ignores it.
  const r = await apiFetch(path, {
    ...(payload
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", [TAB_HEADER]: TAB_ID },
          body: JSON.stringify(payload),
        }
      : { headers: { [TAB_HEADER]: TAB_ID } }),
  });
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
  const r = await apiFetch(path, { headers: { [TAB_HEADER]: TAB_ID } });
  if (!r.ok) {
    const d = await r.json().catch(() => null);
    const e = new Error(d?.error || httpFailureMessage(r.status));
    e.status = r.status;
    throw e;
  }
  return r.blob();
}
