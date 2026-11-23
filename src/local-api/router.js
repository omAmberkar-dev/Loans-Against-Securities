/*
 * The SAP routes, run in this tab as plain function calls (human, 2026-11-13: "FE is the only thing
 * that should ever call SAP but only via the 3001 ... Any functionality needed for this can go via a
 * normal function call internally in the FE, never a self API call").
 *
 * The handlers are the LAS server's own (server/routes/sap-routes.mjs), built into the frontend with
 * their SAP client swapped for the browser's (vite.config.mjs, browser/sap-client.js): each SAP call
 * goes from this tab to the SAP local relay. Their non-SAP parts (e-mails, notifications, TPI) are
 * calls to the LAS backend (browser/backend.js). The signed-in user is the backend's (GET /api/me):
 * the same role checks as on the server.
 *
 * runLocal answers a Response, as fetch would, so the API client treats both alike (api/client.js).
 */
import "./node/globals.js";
import { findSapRoute } from "../../server/routes/sap-routes.mjs";
import { invalidateLookups } from "../../server/services/lookup-cache.mjs";
import { apiFetch, request } from "../api/client.js";
import { setSentToCheckerStore } from "../../server/services/sent-to-checker.mjs";

/* The applications the maker has sent to the checker are kept by the LAS server (2026-11-23): in this tab, where the
   SAP routes run, the record is read and written through the backend (routes: /api/sent-to-checker). */
setSentToCheckerStore({
  read: () => request("/sent-to-checker", undefined, { fresh: true }).then((r) => r?.ids || []),
  write: (id, by, sent) => request("/sent-to-checker", { id, sent }),
});

let signedIn = null;
/* Who is signed in, asked of the backend once per session (forgotten on sign-in and sign-out). */
const currentUser = () =>
  (signedIn ??= apiFetch("/me")
    .then(async (r) => {
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.user) throw Object.assign(new Error(d?.error || "Sign in again."), { status: r.status || 401 });
      return d.user;
    })
    .catch((e) => {
      signedIn = null;
      throw e;
    }));
export const forgetUser = () => {
  signedIn = null;
};

/* The server's response object, as far as the handlers use it. */
function responseRecorder() {
  const out = { status: 200, headers: {}, chunks: [], headersSent: false };
  const res = {
    get statusCode() {
      return out.status;
    },
    set statusCode(s) {
      out.status = s;
    },
    get headersSent() {
      return out.headersSent;
    },
    setHeader: (k, v) => (out.headers[String(k).toLowerCase()] = v),
    getHeader: (k) => out.headers[String(k).toLowerCase()],
    writeHead(status, headers = {}) {
      out.status = status;
      for (const [k, v] of Object.entries(headers || {})) out.headers[k.toLowerCase()] = v;
      out.headersSent = true;
      return res;
    },
    write(chunk) {
      out.headersSent = true;
      out.chunks.push(chunk);
      return true;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) out.chunks.push(chunk);
      out.headersSent = true;
      return res;
    },
    on: () => res,
    once: () => res,
  };
  return { res, out };
}

const bytesOf = (chunks) =>
  chunks.length === 1 && typeof chunks[0] === "string"
    ? chunks[0]
    : new Blob(chunks.map((c) => (typeof c === "string" ? c : c instanceof Uint8Array ? c : new Uint8Array(c))));

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

/* One SAP route, here: { method, path ("/state?…"), body }. */
export async function runLocal(method, path, body) {
  const url = new URL("/api" + path, window.location.origin);
  const route = findSapRoute(method, url.pathname);
  if (!route) return json(404, { error: "API route not found." });
  let user;
  try {
    user = await currentUser();
  } catch (e) {
    return json(e.status === 401 || !e.status ? 401 : e.status, { error: e.message });
  }
  const req = {
    method,
    url: url.pathname + url.search,
    headers: { origin: window.location.origin, host: window.location.host, ...(body !== undefined && { "content-type": "application/json" }) },
    body,
    socket: { remoteAddress: "browser" },
    on: () => req,
  };
  const { res, out } = responseRecorder();
  try {
    await route.handler({ req, res, url, user });
    // A save may have changed SAP's master data: the cached pick lists are read again.
    if (method !== "GET" && out.status < 400) invalidateLookups();
  } catch (e) {
    if (out.headersSent) return new Response(bytesOf(out.chunks), { status: out.status, headers: out.headers });
    if (!e?.status) console.error(e);
    return json(e?.status || 500, {
      error: e?.status
        ? e.message
        : "LAS ran into an unexpected problem and could not finish this. It may not have been saved: refresh to check, then try again. If it keeps happening, report the time it occurred.",
      ...(e?.status && e.field && { field: e.field }),
      ...(e?.status && e.details && { details: e.details }),
    });
  }
  return new Response(out.status === 204 ? null : bytesOf(out.chunks), { status: out.status, headers: out.headers });
}
