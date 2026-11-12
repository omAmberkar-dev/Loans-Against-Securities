/*
 * The one place the frontend talks HTTP. A payload makes the call a JSON POST;
 * a non-2xx response throws an Error carrying the server's message.
 */
import { httpFailureMessage } from "../utils/messages.js";
import { TAB_HEADER, TAB_ID } from "../sap/tab.js";

// Share only reads that are still running. Completed data is never cached, and a
// mutation separates reads made before it from its post-save refresh.
const pendingReads = new Map();
export function request(path, payload, { fresh = false } = {}) {
  if (payload) {
    pendingReads.clear();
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
  const r = await fetch("/api" + path, {
    credentials: "same-origin",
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
  const r = await fetch("/api" + path, { credentials: "same-origin", headers: { [TAB_HEADER]: TAB_ID } });
  if (!r.ok) {
    const d = await r.json().catch(() => null);
    const e = new Error(d?.error || httpFailureMessage(r.status));
    e.status = r.status;
    throw e;
  }
  return r.blob();
}
