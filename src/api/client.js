/*
 * The one place the frontend talks HTTP. A payload makes the call a JSON POST;
 * a non-2xx response throws an Error carrying the server's message.
 */
import { httpFailureMessage } from "../utils/messages.js";
import { TAB_HEADER, TAB_ID } from "../sap/tab.js";
import { apiCredentials, apiReady, apiUrl } from "./base.js";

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

export async function apiFetch(path, init = {}) {
  await apiReady;
  const token = stored();
  const headers = token ? { ...(init.headers || {}), Authorization: `Bearer ${token}` } : init.headers;
  try {
    return await fetch(apiUrl(path), { credentials: apiCredentials(), ...init, ...(headers && { headers }) });
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
    throw new Error("The LAS backend could not be reached (no network, or it does not allow this page's address). Try again shortly.");
  }
}

/*
 * At most API_SLOTS of the screens' calls in flight at once (human, 2026-11-13: View Cashflow
 * failed with "the browser tab … closed"). A browser opens at most 6 connections to one server
 * (HTTP/1.1). In relay mode every SAP call a request causes comes back to this tab through the
 * tunnel's poll and reply (src/sap/tunnel.js, apiFetch directly, never queued here): when six
 * calls that each wait on SAP hold all six connections, the poll cannot get one, the server hears
 * nothing from the tab for a minute, drops it, and every one of those calls fails. The cashflow
 * drawer reads each of a customer's deals at once (one per deal), so a customer with six or more
 * deals locked it up. Four leaves two connections for the poll and the replies; calls beyond that
 * wait their turn, in order.
 */
export const API_SLOTS = 4;
let inFlight = 0;
const queued = [];
async function inSlot(call) {
  if (inFlight >= API_SLOTS) await new Promise((go) => queued.push(go));
  inFlight++;
  try {
    return await call();
  } finally {
    inFlight--;
    queued.shift()?.();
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
  // The body is read inside the slot: a connection is free only once its answer is read.
  const [r, d] = await inSlot(async () => {
    const res = await apiFetch(path, {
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
    let body;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return [res, body];
  });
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
export function requestFile(path) {
  return inSlot(async () => {
    const r = await apiFetch(path, { headers: { [TAB_HEADER]: TAB_ID } });
    if (!r.ok) {
      const d = await r.json().catch(() => null);
      const e = new Error(d?.error || httpFailureMessage(r.status));
      e.status = r.status;
      throw e;
    }
    return r.blob();
  });
}
