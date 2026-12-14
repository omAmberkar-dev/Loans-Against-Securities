/*
 * The HTTP request pipeline: same-origin check → API route (with session). The API only: the
 * frontend is a static site of its own, never served from here (human, 2026-11-13: "split FE and
 * BE locally like deployment"; vite.config.mjs). Any error becomes a JSON response; a DomainError keeps its message and
 * status, anything unexpected is logged and reported generically. A `portalKey` route is
 * the portal's backend calling server to server: its key instead of a session.
 *
 * SAP Bridge (SAP_CONNECTION_MODE=bridge): each request runs as the bridge its X-Bridge-User header names
 * (connectors/bridge/bridge-hub.mjs), so every SAP call it makes, after any await, goes through that machine.
 * GET /bridge/status answers before sign-in (the chip polls it); in another mode it is a 404, so the chip hides.
 */
import { sendJson } from "./http/response.mjs";
import { SESSION_COOKIE, SESSION_TOKEN_HEADER, requireUser } from "./middleware/auth.mjs";
import { SESSION_HOURS, siteRules } from "./controllers/auth.controller.mjs";
import { renewSession } from "./workspace/sessions.mjs";
import { requireIntegrationKey, requirePortalKey } from "./middleware/portal-key.mjs";
import { applyCors } from "./middleware/cors.mjs";
import { ACCESS_CHANGED_HEADER, withCurrentAccess } from "./middleware/access.mjs";
import { assertSameOrigin } from "./middleware/same-origin.mjs";
import { findRoute } from "./routes/index.mjs";
import { DomainError } from "./services/index.mjs";
import { runPortalAgreementWrite, runPortalLoanWrite, runPortalRead } from "./integrations/sap/client.mjs";
import { invalidateLookups } from "./services/lookup-cache.mjs";
import { connectionMode } from "./integrations/sap/client.mjs";
import { BRIDGE_STATUS_PATH, bridgeHub } from "./integrations/sap/connectors/index.mjs";

const NO_DATA_CHANGE = new Set(["/api/login", "/api/logout"]);

export const handleRequest = (req, res) => bridgeHub.runRequest(req, () => handle(req, res));

async function handle(req, res) {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = url.pathname;
    if (applyCors(req, res)) return;
    if (route === BRIDGE_STATUS_PATH && req.method === "GET") {
      if (connectionMode() === "bridge") return bridgeHub.status(req, res);
      throw new DomainError("Not found: SAP Bridge is not this server's connection to SAP.", 404);
    }
    assertSameOrigin(req);
    const match = findRoute(req.method, route);
    if (match?.public) return await match.handler({ req, res, url });
    if (match?.integrationKey) {
      requireIntegrationKey(req);
      // The agreement API (contract v2): reads as the portal's other reads; the signed agreement writes only that
      // application's T001 row, its T015 rows and DMS uploads (integrations/sap/client.mjs runPortalAgreementWrite).
      return await (req.method === "POST" ? runPortalAgreementWrite : runPortalRead)(() => match.handler({ req, res, url }));
    }
    if (match?.portalKey) {
      requirePortalKey(req);
      // The customer portal's reads: in relay mode, with no tab, through the job relay as the
      // technical user, read only (integrations/sap/client.mjs runPortalRead).
      if (req.method === "GET" && route.startsWith("/api/customer-portal/")) return await runPortalRead(() => match.handler({ req, res, url }));
      // Its loan application: the same, plus writing that customer's T001 / T003 rows only (runPortalLoanWrite).
      if (req.method === "POST" && route === "/api/customer-portal/loan-applications") return await runPortalLoanWrite(() => match.handler({ req, res, url }));
      // A closure request only READS SAP (the facility's dues, as LAS's own Initiate checks them) and writes LAS's own store: read access.
      if (req.method === "POST" && route === "/api/customer-portal/closure-requests") return await runPortalRead(() => match.handler({ req, res, url }));
      return await match.handler({ req, res, url });
    }
    // Anything but the API is not here: the screens are the static frontend's.
    if (!route.startsWith("/api/")) throw new DomainError("Not found: this is the LAS API; open the LAS frontend instead.", 404);
    const tokenUser = requireUser(req);
    if (!match) throw new DomainError("API route not found.", 404);
    // The user's roles as SAP holds them now (middleware/access.mjs). /api/me and sign-out do their own.
    // A signed-in call renews the idle limit: the answer carries a fresh token (header and cookie), so 30 minutes
    // without a call ends the session (workspace/sessions.mjs). Sign-out is not an activity: it ends the session.
    if (route !== "/api/logout") {
      const renewed = renewSession(tokenUser);
      res.setHeader(SESSION_TOKEN_HEADER, renewed);
      res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${renewed}; HttpOnly; ${siteRules(req)}; Path=/; Max-Age=${SESSION_HOURS * 3600}`);
    }
    const user = route === "/api/me" || route === "/api/logout" ? tokenUser : await withCurrentAccess(tokenUser);
    if (user.accessChanged) res.setHeader(ACCESS_CHANGED_HEADER, "1");
    const done = await match.handler({ req, res, url, user });
    // A save may have changed SAP's master data: the cached pick lists are read again (lookup-cache.mjs).
    // (Not signing in or out: those change no SAP data.)
    if (req.method !== "GET" && res.statusCode < 400 && !NO_DATA_CHANGE.has(route)) invalidateLookups();
    return done;
  } catch (e) {
    if (!res.headersSent)
      sendJson(res, e.status || 500, {
        // An unexpected failure: what it means for the user, never its technical detail
        // (that is in the server log, below).
        error: e.status
          ? e.message
          : "The LAS server ran into an unexpected problem and could not finish this. It may not have been saved: refresh to check, then try again. If it keeps happening, report the time it occurred.",
        ...(e.status && e.field && { field: e.field }),
        ...(e.status && e.details && { details: e.details }),
      });
    if (!e.status) console.error(e);
  }
}
