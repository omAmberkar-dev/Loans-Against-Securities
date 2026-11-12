/*
 * The HTTP request pipeline: same-origin check → API route (with session) → built
 * frontend. Any error becomes a JSON response; a DomainError keeps its message and
 * status, anything unexpected is logged and reported generically. A `portalKey` route is
 * the portal's backend calling server to server: its key instead of a session.
 */
import { sendJson } from "./http/response.mjs";
import { serveFrontend } from "./http/static.mjs";
import { requireUser } from "./middleware/auth.mjs";
import { requirePortalKey } from "./middleware/portal-key.mjs";
import { assertSameOrigin } from "./middleware/same-origin.mjs";
import { findRoute } from "./routes/index.mjs";
import { DomainError } from "./services/index.mjs";
import { runInTab } from "./integrations/sap/tunnel.mjs";

export async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = url.pathname;
    assertSameOrigin(req);
    const match = findRoute(req.method, route);
    if (match?.public) return await match.handler({ req, res, url });
    if (match?.portalKey) {
      requirePortalKey(req);
      return await match.handler({ req, res, url });
    }
    if (route.startsWith("/api/")) {
      const user = requireUser(req);
      if (!match) throw new DomainError("API route not found.", 404);
      // The SAP calls this request causes go through the browser tab that made it (x-las-tab) when
      // SAP_TRANSPORT=relay (integrations/sap/tunnel.mjs); otherwise this changes nothing.
      return await runInTab(req, user, () => match.handler({ req, res, url, user }));
    }
    return serveFrontend(req, res, route);
  } catch (e) {
    if (!res.headersSent)
      sendJson(res, e.status || 500, {
        // An unexpected failure: what it means for the user, never its technical detail
        // (that is in the server log, below).
        error: e.status
          ? e.message
          : "The LAS server ran into an unexpected problem and could not finish this. It may not have been saved: refresh to check, then try again. If it keeps happening, report the time it occurred.",
        ...(e.status && e.field && { field: e.field }),
      });
    if (!e.status) console.error(e);
  }
}
